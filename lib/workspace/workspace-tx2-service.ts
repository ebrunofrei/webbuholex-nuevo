/**
 * Workspace TX2 Orchestration Service
 * Governing: EVII-01B.3C / EVII-01B.3C-FIX-01
 *
 * Implements TX2 for workspace_conversation operations, reusing canonical
 * Hermes Control components under least-privilege hermes_control_runtime:
 * - Atomic row-level claim/CAS with SQL verification
 * - Concurrency lease acquisition (V1 policy: max 1 active per subject)
 * - Provider daily call accounting under workspace_conversation feature key
 * - Durable transaction commit strictly BEFORE external provider dispatch
 * - Single-use HMAC-signed executionToken with server-side validation and replay rejection
 * - Authoritative PostgreSQL CAS consumption of executionToken across instances & restarts
 * - At-most-once provider dispatch outside of PostgreSQL transactions
 * - Deterministic outcome_unknown marking with policy_pending quota on provider failure
 * - Retains concurrency lease on provider dispatch success for future TX3 finalization
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { eq, and, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import { withHermesControlRole } from "@/database/roles";
import type { HermesControlRoleRunner } from "@/lib/hermes/control/hermes-subject-repository";
import type {
  HermesProviderBoundaryCoordinator,
  HermesProviderBoundaryLimits,
  HermesProviderBoundaryResult,
} from "@/lib/hermes/control/hermes-provider-boundary-coordinator";
import type {
  HermesQuotaCoordinator,
} from "@/lib/hermes/control/hermes-quota-coordinator";
import {
  type WorkspaceTx2AuthorizeInput,
  type WorkspaceTx2AuthorizeResult,
  type WorkspaceTx2DispatchResult,
  type WorkspaceTx2ConsumptionResult,
  type WorkspaceTx2ConsumptionHandler,
  type WorkspaceConversationProviderPort,
  type WorkspaceExecutionTokenPayload,
  workspaceTx2AuthorizeInputSchema,
  WorkspaceTx2ValidationError,
  WorkspaceTx2SecurityError,
  WorkspaceTx2ExecutionError,
  WORKSPACE_CONVERSATION_FEATURE,
  computeResponseFingerprint,
} from "./workspace-tx2-types";

export interface WorkspaceTx2ServiceDependencies {
  readonly db?: PostgresJsDatabase<typeof schema> | undefined;
  readonly roleRunner?: HermesControlRoleRunner | undefined;
  readonly consumptionHandler?: WorkspaceTx2ConsumptionHandler | undefined;
  readonly boundaryCoordinator: HermesProviderBoundaryCoordinator;
  readonly quotaCoordinator: HermesQuotaCoordinator;
  readonly providerPort: WorkspaceConversationProviderPort;
  readonly limits: HermesProviderBoundaryLimits;
  readonly tokenSecret: string;
  readonly now?: (() => Date) | undefined;
}

const MIN_TOKEN_SECRET_LENGTH = 32 as const;
const TOKEN_PREFIX = "v1" as const;

export class PostgresWorkspaceTx2Service {
  readonly #db: PostgresJsDatabase<typeof schema> | undefined;
  readonly #roleRunner: HermesControlRoleRunner | undefined;
  readonly #consumptionHandler: WorkspaceTx2ConsumptionHandler | undefined;
  readonly #boundaryCoordinator: HermesProviderBoundaryCoordinator;
  readonly #quotaCoordinator: HermesQuotaCoordinator;
  readonly #providerPort: WorkspaceConversationProviderPort;
  readonly #limits: HermesProviderBoundaryLimits;
  readonly #tokenSecret: string;
  readonly #now: () => Date;
  readonly #consumedTokens: Set<string>;

  constructor(deps: WorkspaceTx2ServiceDependencies) {
    if (!deps.boundaryCoordinator) {
      throw new WorkspaceTx2ValidationError("boundary_coordinator_required");
    }
    if (!deps.quotaCoordinator) {
      throw new WorkspaceTx2ValidationError("quota_coordinator_required");
    }
    if (!deps.providerPort) {
      throw new WorkspaceTx2ValidationError("provider_port_required");
    }
    if (
      !deps.tokenSecret ||
      typeof deps.tokenSecret !== "string" ||
      deps.tokenSecret.length < MIN_TOKEN_SECRET_LENGTH
    ) {
      throw new WorkspaceTx2SecurityError(
        `token_secret_must_have_at_least_${MIN_TOKEN_SECRET_LENGTH}_characters`
      );
    }
    this.#db = deps.db;
    this.#roleRunner = deps.roleRunner;
    this.#consumptionHandler = deps.consumptionHandler;
    this.#boundaryCoordinator = deps.boundaryCoordinator;
    this.#quotaCoordinator = deps.quotaCoordinator;
    this.#providerPort = deps.providerPort;
    this.#limits = deps.limits;
    this.#tokenSecret = deps.tokenSecret;
    this.#now = deps.now ?? (() => new Date());
    this.#consumedTokens = new Set<string>();
  }

  #resolveRunner(): HermesControlRoleRunner {
    if (this.#roleRunner) {
      return this.#roleRunner;
    }
    const db = this.#db;
    if (db) {
      return (cb) => withHermesControlRole(db, cb);
    }
    throw new WorkspaceTx2ExecutionError("database_or_role_runner_required");
  }

  /**
   * TX2.A: Atomically validates, acquires lease, consumes daily slot, and claims the operation.
   * Commits durably in PostgreSQL before returning the authorization token.
   */
  async authorizeDispatch(
    rawInput: unknown
  ): Promise<WorkspaceTx2AuthorizeResult> {
    const parseResult = workspaceTx2AuthorizeInputSchema.safeParse(rawInput);
    if (!parseResult.success) {
      const firstIssue = parseResult.error.issues[0];
      throw new WorkspaceTx2ValidationError(
        firstIssue?.message ?? "invalid_authorize_input"
      );
    }
    const input: WorkspaceTx2AuthorizeInput = parseResult.data;

    let boundaryRes: HermesProviderBoundaryResult;
    try {
      boundaryRes = await this.#boundaryCoordinator.beginProviderDispatch(
        input.operationId,
        this.#limits,
        {
          expectedSubjectId: input.subjectId,
          feature: WORKSPACE_CONVERSATION_FEATURE,
        }
      );
    } catch {
      return {
        kind: "control_unavailable",
        reason: "usage_control_unavailable",
      };
    }

    if (boundaryRes.kind !== "started") {
      switch (boundaryRes.kind) {
        case "already_started":
          return { kind: "already_started", operationId: input.operationId };
        case "already_finalized":
          return {
            kind: "already_finalized",
            operationId: input.operationId,
            existingStatus: boundaryRes.existingStatus,
          };
        case "not_found":
          return { kind: "not_found", operationId: input.operationId };
        case "owner_mismatch":
          return { kind: "owner_mismatch", operationId: input.operationId };
        case "feature_mismatch":
          return { kind: "feature_mismatch", operationId: input.operationId };
        case "reservation_expired":
          return {
            kind: "reservation_expired",
            operationId: input.operationId,
            reservedExpiresAt: boundaryRes.reservedExpiresAt,
          };
        case "subject_concurrency_conflict":
          return { kind: "subject_concurrency_conflict" };
        case "concurrency_capacity_exceeded":
          return { kind: "concurrency_capacity_exceeded" };
        case "daily_limit_exhausted":
          return { kind: "daily_limit_exhausted" };
        case "control_unavailable":
          return { kind: "control_unavailable", reason: boundaryRes.reason };
      }
    }

    // Single-use execution token securely minted after transaction COMMIT
    const executionToken = this.#mintExecutionToken({
      operationId: boundaryRes.operationId,
      subjectId: input.subjectId,
      leaseId: boundaryRes.leaseId,
      issuedAt: this.#now().getTime(),
    });

    return {
      kind: "authorized",
      operationId: boundaryRes.operationId,
      subjectId: input.subjectId,
      leaseId: boundaryRes.leaseId,
      executionToken,
      status: boundaryRes.status,
      platformCostStatus: boundaryRes.platformCostStatus,
      userQuotaStatus: boundaryRes.userQuotaStatus,
      dispatchStartedAt: boundaryRes.dispatchStartedAt,
    };
  }

  /**
   * Authoritative PostgreSQL CAS Consumption of Execution Token.
   * Atomically verifies the lease and operation state and transitions
   * dispatch_consumed_at to clock_timestamp() under hermes_control_runtime.
   */
  async #consumeAuthorization(
    payload: WorkspaceExecutionTokenPayload
  ): Promise<WorkspaceTx2ConsumptionResult> {
    if (this.#consumptionHandler) {
      return await this.#consumptionHandler(payload);
    }

    const runner = this.#resolveRunner();

    return await runner(async (tx) => {
      // 1. Verify active lease in concurrency_leases
      const leaseRows = await tx
        .select({
          leaseId: schema.concurrencyLeases.leaseId,
          subjectId: schema.concurrencyLeases.subjectId,
          expiresAt: schema.concurrencyLeases.expiresAt,
        })
        .from(schema.concurrencyLeases)
        .where(
          and(
            eq(schema.concurrencyLeases.leaseId, payload.leaseId),
            eq(schema.concurrencyLeases.operationId, payload.operationId)
          )
        );

      if (leaseRows.length === 0) {
        return { kind: "rejected", code: "lease_authority_lost" };
      }

      const lease = leaseRows[0]!;
      if (lease.subjectId !== payload.subjectId) {
        return { kind: "rejected", code: "token_mismatch" };
      }

      const now = this.#now();
      if (lease.expiresAt.getTime() <= now.getTime()) {
        return { kind: "rejected", code: "lease_expired" };
      }

      // 2. Atomic CAS update on analysis_operations
      const updateRes = await tx
        .update(schema.analysisOperations)
        .set({
          dispatchConsumedAt: sql`clock_timestamp()`,
          updatedAt: sql`clock_timestamp()`,
        })
        .where(
          and(
            eq(schema.analysisOperations.id, payload.operationId),
            eq(schema.analysisOperations.subjectId, payload.subjectId),
            eq(schema.analysisOperations.feature, WORKSPACE_CONVERSATION_FEATURE),
            eq(schema.analysisOperations.status, "provider_dispatch_started"),
            sql`${schema.analysisOperations.dispatchConsumedAt} IS NULL`
          )
        )
        .returning({
          id: schema.analysisOperations.id,
        });

      if (updateRes.length === 1) {
        return { kind: "consumed" };
      }

      // 3. Differentiate why update affected 0 rows
      const opRows = await tx
        .select({
          id: schema.analysisOperations.id,
          subjectId: schema.analysisOperations.subjectId,
          feature: schema.analysisOperations.feature,
          status: schema.analysisOperations.status,
          dispatchConsumedAt: schema.analysisOperations.dispatchConsumedAt,
        })
        .from(schema.analysisOperations)
        .where(eq(schema.analysisOperations.id, payload.operationId));

      if (opRows.length === 0) {
        return { kind: "rejected", code: "not_found" };
      }

      const op = opRows[0]!;
      if (op.subjectId !== payload.subjectId) {
        return { kind: "rejected", code: "owner_mismatch" };
      }
      if (op.feature !== WORKSPACE_CONVERSATION_FEATURE) {
        return { kind: "rejected", code: "feature_mismatch" };
      }
      if (op.dispatchConsumedAt !== null) {
        return { kind: "rejected", code: "token_already_consumed" };
      }
      if (op.status === "reserved") {
        return { kind: "rejected", code: "authorization_not_granted" };
      }
      return { kind: "rejected", code: "already_finalized" };
    });
  }

  /**
   * TX2.B: Dispatches to provider boundary strictly OUTSIDE of any database transaction.
   * Validates server-side execution token and enforces at-most-once consumption
   * backed by authoritative PostgreSQL CAS.
   */
  async dispatchWithToken(
    executionToken: string,
    request: { operationId: string; subjectId: string; payload?: unknown }
  ): Promise<WorkspaceTx2DispatchResult> {
    if (!executionToken || typeof executionToken !== "string") {
      return { kind: "dispatch_rejected", code: "token_invalid" };
    }

    const payload = this.#verifyAndParseExecutionToken(executionToken);
    if (!payload) {
      return { kind: "dispatch_rejected", code: "token_invalid" };
    }

    if (
      payload.operationId !== request.operationId ||
      payload.subjectId !== request.subjectId
    ) {
      return {
        kind: "dispatch_rejected",
        code: "token_mismatch",
        operationId: request.operationId,
      };
    }

    // In-memory fast-path protection (non-authoritative)
    if (this.#consumedTokens.has(executionToken)) {
      return {
        kind: "dispatch_rejected",
        code: "token_already_consumed",
        operationId: request.operationId,
      };
    }

    // Authoritative Durable PostgreSQL CAS Consumption
    let consumptionResult: WorkspaceTx2ConsumptionResult;
    try {
      consumptionResult = await this.#consumeAuthorization(payload);
    } catch {
      return {
        kind: "dispatch_rejected",
        code: "control_unavailable",
        operationId: request.operationId,
        reason: "usage_control_unavailable",
      };
    }

    if (consumptionResult.kind !== "consumed") {
      return {
        kind: "dispatch_rejected",
        code: consumptionResult.code ?? "token_already_consumed",
        operationId: request.operationId,
      };
    }

    // Commit confirmed durably in PostgreSQL: record in-memory fast-path cache
    this.#consumedTokens.add(executionToken);

    // TX2.B: Invoke provider port strictly OUTSIDE of any PostgreSQL transaction
    try {
      const outcome = await this.#providerPort.dispatchWorkspaceConversation({
        operationId: request.operationId,
        subjectId: request.subjectId,
        payload: request.payload,
      });

      if (!outcome.ok) {
        // Provider returned transport error or timeout: outcome is uncertain
        await this.#quotaCoordinator.markPolicyPendingWithLease(
          request.operationId,
          "outcome_unknown",
          payload.leaseId
        );

        return {
          kind: "dispatch_uncertain_outcome",
          operationId: request.operationId,
          leaseId: payload.leaseId,
          status: "outcome_unknown",
          userQuotaStatus: "policy_pending",
          platformCostStatus: "indeterminate",
          reason: outcome.message,
        };
      }

      // Successful dispatch: do NOT release concurrency lease or quota.
      // Lease authority remains held for TX3 to finalize assistant response and committed quota.
      const responseFingerprint = computeResponseFingerprint(outcome.rawResponse);
      const responseAuthorityToken = this.#mintResponseAuthorityToken({
        operationId: request.operationId,
        subjectId: request.subjectId,
        leaseId: payload.leaseId,
        responseFingerprint,
        issuedAt: this.#now().getTime(),
      });

      return {
        kind: "dispatch_completed",
        operationId: request.operationId,
        subjectId: request.subjectId,
        leaseId: payload.leaseId,
        providerResponse: outcome.rawResponse,
        responseAuthorityToken,
      };
    } catch (error) {
      // Unhandled exception from provider: mark outcome_unknown with policy_pending quota
      const errorMessage =
        error instanceof Error ? error.message : "provider_invocation_threw";
      await this.#quotaCoordinator.markPolicyPendingWithLease(
        request.operationId,
        "outcome_unknown",
        payload.leaseId
      );

      return {
        kind: "dispatch_uncertain_outcome",
        operationId: request.operationId,
        leaseId: payload.leaseId,
        status: "outcome_unknown",
        userQuotaStatus: "policy_pending",
        platformCostStatus: "indeterminate",
        reason: errorMessage,
      };
    }
  }

  /**
   * End-to-end coordinated TX2 execution (TX2.A + TX2.B).
   */
  async executeTx2(
    rawInput: unknown
  ): Promise<WorkspaceTx2DispatchResult> {
    const authRes = await this.authorizeDispatch(rawInput);
    if (authRes.kind !== "authorized") {
      return {
        kind: "dispatch_rejected",
        code: authRes.kind,
        operationId: "operationId" in authRes ? authRes.operationId : undefined,
      };
    }

    return await this.dispatchWithToken(authRes.executionToken, {
      operationId: authRes.operationId,
      subjectId: authRes.subjectId,
    });
  }

  #mintResponseAuthorityToken(payload: {
    operationId: string;
    subjectId: string;
    leaseId: string;
    responseFingerprint: string;
    issuedAt: number;
  }): string {
    const data = `resp_auth:${payload.operationId}:${payload.subjectId}:${payload.leaseId}:${payload.responseFingerprint}:${payload.issuedAt}`;
    const hmac = createHmac("sha256", this.#tokenSecret)
      .update(data)
      .digest("hex");
    return `${TOKEN_PREFIX}.resp.${payload.operationId}.${payload.subjectId}.${payload.leaseId}.${payload.responseFingerprint}.${payload.issuedAt}.${hmac}`;
  }

  #mintExecutionToken(payload: WorkspaceExecutionTokenPayload): string {
    const data = `${payload.operationId}:${payload.subjectId}:${payload.leaseId}:${payload.issuedAt}`;
    const hmac = createHmac("sha256", this.#tokenSecret)
      .update(data)
      .digest("hex");
    return `${TOKEN_PREFIX}.${payload.operationId}.${payload.subjectId}.${payload.leaseId}.${payload.issuedAt}.${hmac}`;
  }

  #verifyAndParseExecutionToken(
    token: string
  ): WorkspaceExecutionTokenPayload | null {
    const parts = token.split(".");
    if (parts.length !== 6 || parts[0] !== TOKEN_PREFIX) {
      return null;
    }
    const [, operationId, subjectId, leaseId, issuedAtStr, receivedHmac] = parts;
    if (!operationId || !subjectId || !leaseId || !issuedAtStr || !receivedHmac) {
      return null;
    }

    const issuedAt = Number(issuedAtStr);
    if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0) {
      return null;
    }

    const expectedData = `${operationId}:${subjectId}:${leaseId}:${issuedAt}`;
    const expectedHmac = createHmac("sha256", this.#tokenSecret)
      .update(expectedData)
      .digest("hex");

    if (receivedHmac.length !== expectedHmac.length) {
      return null;
    }

    const valid = timingSafeEqual(
      Buffer.from(receivedHmac),
      Buffer.from(expectedHmac)
    );
    if (!valid) {
      return null;
    }

    return {
      operationId,
      subjectId,
      leaseId,
      issuedAt,
    };
  }
}
