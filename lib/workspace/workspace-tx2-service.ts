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
import { eq, and, isNull, gte, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "@/database/schema";
import type { HermesControlRoleRunner } from "@/lib/hermes/control/hermes-subject-repository";
import {
  PostgresWorkspaceCrossSchemaCoordinator,
  type WorkspaceCrossSchemaTransactionCoordinator,
} from "./workspace-cross-schema-coordinator";
import type { WorkspaceCoordinatorTransaction } from "@/database/roles";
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
  readonly coordinator?: WorkspaceCrossSchemaTransactionCoordinator | undefined;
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface ExtractedPayloadOperationBinding {
  readonly operationId?: string | undefined;
  readonly subjectId?: string | undefined;
  readonly conversationId?: string | undefined;
  readonly scopeKind?: string | undefined;
  readonly projectId?: string | null | undefined;
}

function extractPayloadOperationBinding(
  rawPayload: unknown
): ExtractedPayloadOperationBinding | null {
  if (!isPlainRecord(rawPayload)) {
    return null;
  }
  const operationVal = rawPayload["operation"];
  if (!isPlainRecord(operationVal)) {
    return null;
  }
  return {
    operationId:
      typeof operationVal["operationId"] === "string"
        ? operationVal["operationId"]
        : undefined,
    subjectId:
      typeof operationVal["subjectId"] === "string"
        ? operationVal["subjectId"]
        : undefined,
    conversationId:
      typeof operationVal["conversationId"] === "string"
        ? operationVal["conversationId"]
        : undefined,
    scopeKind:
      typeof operationVal["scopeKind"] === "string"
        ? operationVal["scopeKind"]
        : undefined,
    projectId:
      typeof operationVal["projectId"] === "string" ||
      operationVal["projectId"] === null
        ? operationVal["projectId"]
        : undefined,
  };
}

export class PostgresWorkspaceTx2Service {
  readonly #coordinator: WorkspaceCrossSchemaTransactionCoordinator | undefined;
  readonly #db: PostgresJsDatabase<typeof schema> | undefined;
  readonly #consumptionHandler: WorkspaceTx2ConsumptionHandler | undefined;
  readonly #boundaryCoordinator: HermesProviderBoundaryCoordinator;
  readonly #quotaCoordinator: HermesQuotaCoordinator;
  readonly #providerPort: WorkspaceConversationProviderPort;
  readonly #limits: HermesProviderBoundaryLimits;
  readonly #tokenSecret: string;
  readonly #now: () => Date;
  readonly #consumedTokens: Set<string>;
  #memoizedCoordinator: WorkspaceCrossSchemaTransactionCoordinator | undefined;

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
    this.#coordinator = deps.coordinator;
    this.#db = deps.db;
    this.#consumptionHandler = deps.consumptionHandler;
    this.#boundaryCoordinator = deps.boundaryCoordinator;
    this.#quotaCoordinator = deps.quotaCoordinator;
    this.#providerPort = deps.providerPort;
    this.#limits = deps.limits;
    this.#tokenSecret = deps.tokenSecret;
    this.#now = deps.now ?? (() => new Date());
    this.#consumedTokens = new Set<string>();
  }

  #resolveCoordinator(): WorkspaceCrossSchemaTransactionCoordinator {
    if (this.#coordinator) {
      return this.#coordinator;
    }
    if (this.#memoizedCoordinator) {
      return this.#memoizedCoordinator;
    }
    if (this.#db) {
      this.#memoizedCoordinator = new PostgresWorkspaceCrossSchemaCoordinator(
        this.#db
      );
      return this.#memoizedCoordinator;
    }
    throw new WorkspaceTx2ExecutionError("coordinator_or_database_required");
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
   * Authoritative PostgreSQL CAS Consumption of Execution Token (TX2.B Barrier).
   * Atomically locks and verifies the operation, parent project (when project-scoped),
   * conversation, linked user message, and concurrency lease under
   * workspace_coordinator_runtime before consuming dispatch_consumed_at.
   *
   * Canonical Lock Order (aligned with TX3, TX2.A, HermesQuotaCoordinator, and
   * top-down parent-to-child FK hierarchy in workspace_private):
   * 1. hermes_control.analysis_operations (FOR UPDATE)
   * 2. workspace_private.projects (FOR UPDATE, when scope_kind = 'project')
   * 3. workspace_private.conversations (FOR UPDATE)
   * 4. workspace_private.messages (FOR UPDATE)
   * 5. hermes_control.concurrency_leases (FOR UPDATE)
   * 6. hermes_control.analysis_operations (CAS UPDATE dispatch_consumed_at)
   */
  async #consumeAuthorization(
    payload: WorkspaceExecutionTokenPayload,
    requestPayload?: unknown
  ): Promise<WorkspaceTx2ConsumptionResult> {
    if (this.#consumptionHandler) {
      return await this.#consumptionHandler(payload);
    }

    const coordinator = this.#resolveCoordinator();
    const callerBinding = extractPayloadOperationBinding(requestPayload);
    if (callerBinding) {
      if (
        (callerBinding.operationId !== undefined &&
          callerBinding.operationId !== payload.operationId) ||
        (callerBinding.subjectId !== undefined &&
          callerBinding.subjectId !== payload.subjectId)
      ) {
        return { kind: "rejected", code: "token_mismatch" };
      }
    }

    return await coordinator.withTransaction(async (tx) => {
      // 1. Lock and verify analysis_operations row (owner-scoped, feature-scoped, state-verified)
      const opRows = await tx
        .select({
          id: schema.analysisOperations.id,
          subjectId: schema.analysisOperations.subjectId,
          feature: schema.analysisOperations.feature,
          status: schema.analysisOperations.status,
          dispatchConsumedAt: schema.analysisOperations.dispatchConsumedAt,
          units: schema.analysisOperations.units,
          quotaPeriodStart: schema.analysisOperations.quotaPeriodStart,
          quotaPeriodEnd: schema.analysisOperations.quotaPeriodEnd,
        })
        .from(schema.analysisOperations)
        .where(eq(schema.analysisOperations.id, payload.operationId))
        .for("update");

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
      if (op.status !== "provider_dispatch_started") {
        return { kind: "rejected", code: "already_finalized" };
      }

      // 2. Resolve immutable linkage (user message -> conversation -> optional parent project)
      //    before acquiring FOR UPDATE locks top-down on workspace_private hierarchy.
      const msgLinkRows = await tx
        .select({
          id: schema.workspaceMessages.id,
          conversationId: schema.workspaceMessages.conversationId,
        })
        .from(schema.workspaceMessages)
        .where(
          and(
            eq(schema.workspaceMessages.operationId, payload.operationId),
            eq(schema.workspaceMessages.subjectId, payload.subjectId),
            eq(schema.workspaceMessages.messageRole, "user")
          )
        );

      if (msgLinkRows.length !== 1) {
        await this.#cancelAuthorizationPreDispatch(tx, payload, op);
        return { kind: "rejected", code: "message_unlinked" };
      }

      const msgLink = msgLinkRows[0]!;
      const authoritativeConversationId = msgLink.conversationId;

      if (
        callerBinding?.conversationId !== undefined &&
        callerBinding.conversationId !== authoritativeConversationId
      ) {
        return { kind: "rejected", code: "token_mismatch" };
      }

      const convLinkRows = await tx
        .select({
          id: schema.workspaceConversations.id,
          scopeKind: schema.workspaceConversations.scopeKind,
          projectId: schema.workspaceConversations.projectId,
        })
        .from(schema.workspaceConversations)
        .where(
          and(
            eq(schema.workspaceConversations.id, authoritativeConversationId),
            eq(schema.workspaceConversations.subjectId, payload.subjectId)
          )
        );

      if (convLinkRows.length !== 1) {
        await this.#cancelAuthorizationPreDispatch(tx, payload, op);
        return { kind: "rejected", code: "conversation_not_found" };
      }

      const convLink = convLinkRows[0]!;
      if (convLink.scopeKind === "general" && convLink.projectId !== null) {
        await this.#cancelAuthorizationPreDispatch(tx, payload, op);
        return { kind: "rejected", code: "conversation_not_found" };
      }
      if (convLink.scopeKind === "project" && !convLink.projectId) {
        await this.#cancelAuthorizationPreDispatch(tx, payload, op);
        return { kind: "rejected", code: "conversation_not_found" };
      }

      // 3. Top-Down Lock 1 in workspace_private: If scope_kind = 'project', lock and verify parent project
      if (convLink.scopeKind === "project") {
        const projRows = await tx
          .select({
            id: schema.workspaceProjects.id,
            subjectId: schema.workspaceProjects.subjectId,
            lifecycleStatus: schema.workspaceProjects.lifecycleStatus,
          })
          .from(schema.workspaceProjects)
          .where(
            and(
              eq(schema.workspaceProjects.id, convLink.projectId!),
              eq(schema.workspaceProjects.subjectId, payload.subjectId)
            )
          )
          .for("update");

        if (projRows.length !== 1) {
          await this.#cancelAuthorizationPreDispatch(tx, payload, op);
          return { kind: "rejected", code: "conversation_not_found" };
        }

        const proj = projRows[0]!;
        if (proj.lifecycleStatus !== "active") {
          await this.#cancelAuthorizationPreDispatch(tx, payload, op);
          return { kind: "rejected", code: "conversation_inactive" };
        }
      }

      // 4. Top-Down Lock 2 in workspace_private: Lock and verify authoritative owner-scoped conversation
      const convRows = await tx
        .select({
          id: schema.workspaceConversations.id,
          subjectId: schema.workspaceConversations.subjectId,
          scopeKind: schema.workspaceConversations.scopeKind,
          projectId: schema.workspaceConversations.projectId,
          lifecycleStatus: schema.workspaceConversations.lifecycleStatus,
        })
        .from(schema.workspaceConversations)
        .where(
          and(
            eq(schema.workspaceConversations.id, authoritativeConversationId),
            eq(schema.workspaceConversations.subjectId, payload.subjectId)
          )
        )
        .for("update");

      if (convRows.length !== 1) {
        await this.#cancelAuthorizationPreDispatch(tx, payload, op);
        return { kind: "rejected", code: "conversation_not_found" };
      }

      const conv = convRows[0]!;
      // Authoritative revalidation under conversation lock (EVII-04 Section IV):
      // Verify that linkage has not drifted between unlocked snapshot and lock acquisition
      if (
        conv.scopeKind !== convLink.scopeKind ||
        conv.projectId !== convLink.projectId
      ) {
        await this.#cancelAuthorizationPreDispatch(tx, payload, op);
        return { kind: "rejected", code: "conversation_not_found" };
      }

      if (
        callerBinding?.scopeKind !== undefined &&
        callerBinding.scopeKind !== conv.scopeKind
      ) {
        return { kind: "rejected", code: "token_mismatch" };
      }
      if (
        callerBinding?.projectId !== undefined &&
        callerBinding.projectId !== conv.projectId
      ) {
        return { kind: "rejected", code: "token_mismatch" };
      }

      if (conv.lifecycleStatus !== "active") {
        await this.#cancelAuthorizationPreDispatch(tx, payload, op);
        return { kind: "rejected", code: "conversation_inactive" };
      }

      // 5. Top-Down Lock 3 in workspace_private: Lock and verify USER message lifecycle_status = 'active'
      const userMsgRows = await tx
        .select({
          id: schema.workspaceMessages.id,
          subjectId: schema.workspaceMessages.subjectId,
          conversationId: schema.workspaceMessages.conversationId,
          turnSequence: schema.workspaceMessages.turnSequence,
          messageRole: schema.workspaceMessages.messageRole,
          lifecycleStatus: schema.workspaceMessages.lifecycleStatus,
        })
        .from(schema.workspaceMessages)
        .where(
          and(
            eq(schema.workspaceMessages.id, msgLink.id),
            eq(schema.workspaceMessages.operationId, payload.operationId),
            eq(schema.workspaceMessages.subjectId, payload.subjectId),
            eq(schema.workspaceMessages.messageRole, "user")
          )
        )
        .for("update");

      if (userMsgRows.length !== 1) {
        await this.#cancelAuthorizationPreDispatch(tx, payload, op);
        return { kind: "rejected", code: "message_unlinked" };
      }

      const userMsg = userMsgRows[0]!;
      // Authoritative revalidation under message lock (EVII-04 Section IV):
      if (userMsg.conversationId !== authoritativeConversationId) {
        await this.#cancelAuthorizationPreDispatch(tx, payload, op);
        return { kind: "rejected", code: "message_unlinked" };
      }

      if (userMsg.lifecycleStatus !== "active") {
        await this.#cancelAuthorizationPreDispatch(tx, payload, op);
        return { kind: "rejected", code: "conversation_inactive" };
      }

      // 6. Lock and verify concurrency lease using PostgreSQL authoritative clock
      const leaseRows = await tx
        .select({
          leaseId: schema.concurrencyLeases.leaseId,
          subjectId: schema.concurrencyLeases.subjectId,
          operationId: schema.concurrencyLeases.operationId,
          expiresAt: schema.concurrencyLeases.expiresAt,
          isExpired: sql<boolean>`(${schema.concurrencyLeases.expiresAt} <= clock_timestamp())`,
        })
        .from(schema.concurrencyLeases)
        .where(
          and(
            eq(schema.concurrencyLeases.leaseId, payload.leaseId),
            eq(schema.concurrencyLeases.operationId, payload.operationId)
          )
        )
        .for("update");

      if (leaseRows.length === 0) {
        return { kind: "rejected", code: "lease_authority_lost" };
      }

      const lease = leaseRows[0]!;
      if (lease.subjectId !== payload.subjectId) {
        return { kind: "rejected", code: "token_mismatch" };
      }

      if (lease.isExpired) {
        return { kind: "rejected", code: "lease_expired" };
      }

      // 7. Single-write CAS update on analysis_operations.dispatch_consumed_at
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

      if (updateRes.length !== 1) {
        return { kind: "rejected", code: "token_already_consumed" };
      }

      return { kind: "consumed" };
    });
  }

  /**
   * Terminal pre-dispatch cancellation executed within the same authoritative transaction.
   * Irreversibly transitions the operation to 'released', releases the reserved quota in
   * subject_quota_usage, and deletes the concurrency lease, permanently blocking token reuse.
   *
   * ATOMICITY GUARANTEES (EVII-04-PRIVACY-03-PHASE-A2.2-B1-FIX-ATOMICITY-01):
   * 1. Operation CAS: Mutates status = 'released', user_quota_status = 'released',
   *    platform_cost_status = 'none' ONLY IF status = 'provider_dispatch_started' AND dispatch_consumed_at IS NULL.
   *    If 0 rows matched (concurrent cancellation or dispatch consumption), returns false immediately
   *    to prevent duplicate quota release.
   * 2. Quota decrement: Decrements reserved_units where reserved_units >= op.units.
   *    Enforces EXACTLY 1 row updated with RETURNING. If 0 rows (missing aggregate or insufficient
   *    units), throws WorkspaceTx2ExecutionError to force full transaction ROLLBACK.
   * 3. Lease cleanup: Inspects concurrency_leases FOR UPDATE.
   *    - If present: verifies subjectId and leaseId ownership (rolls back on mismatch), then deletes
   *      with RETURNING asserting exactly 1 row deleted.
   *    - If absent: LEASE_MISSING_BEHAVIOR: The lease was already purged/expired by a concurrent
   *      sweeper. Operation release and quota decrement proceed to avoid leaving quota units orphaned.
   */
  async #cancelAuthorizationPreDispatch(
    tx: WorkspaceCoordinatorTransaction,
    payload: WorkspaceExecutionTokenPayload,
    op: {
      units: number;
      quotaPeriodStart: Date;
      quotaPeriodEnd: Date;
    }
  ): Promise<boolean> {
    const cancelRes = await tx
      .update(schema.analysisOperations)
      .set({
        status: "released",
        userQuotaStatus: "released",
        platformCostStatus: "none",
        completedAt: sql`clock_timestamp()`,
        updatedAt: sql`clock_timestamp()`,
      })
      .where(
        and(
          eq(schema.analysisOperations.id, payload.operationId),
          eq(schema.analysisOperations.subjectId, payload.subjectId),
          eq(schema.analysisOperations.feature, WORKSPACE_CONVERSATION_FEATURE),
          eq(schema.analysisOperations.status, "provider_dispatch_started"),
          isNull(schema.analysisOperations.dispatchConsumedAt)
        )
      )
      .returning({ id: schema.analysisOperations.id });

    if (cancelRes.length === 0) {
      return false;
    }

    if (cancelRes.length !== 1) {
      throw new WorkspaceTx2ExecutionError(
        "Pre-dispatch cancellation failed: unexpected analysis_operations mutation cardinality"
      );
    }

    // 2. Concurrency lease inspection and deletion under row lock (BEFORE quota modification to respect canonical lock hierarchy)
    const leaseRows = await tx
      .select({
        leaseId: schema.concurrencyLeases.leaseId,
        subjectId: schema.concurrencyLeases.subjectId,
        operationId: schema.concurrencyLeases.operationId,
        expiresAt: schema.concurrencyLeases.expiresAt,
      })
      .from(schema.concurrencyLeases)
      .where(eq(schema.concurrencyLeases.operationId, payload.operationId))
      .for("update");

    if (leaseRows.length > 0) {
      const lease = leaseRows[0]!;
      if (
        lease.subjectId !== payload.subjectId ||
        lease.leaseId !== payload.leaseId
      ) {
        throw new WorkspaceTx2SecurityError(
          "Pre-dispatch cancellation failed: concurrency lease ownership mismatch"
        );
      }

      const delLeaseRes = await tx
        .delete(schema.concurrencyLeases)
        .where(
          and(
            eq(schema.concurrencyLeases.leaseId, payload.leaseId),
            eq(schema.concurrencyLeases.operationId, payload.operationId),
            eq(schema.concurrencyLeases.subjectId, payload.subjectId)
          )
        )
        .returning({ leaseId: schema.concurrencyLeases.leaseId });

      if (delLeaseRes.length !== 1) {
        throw new WorkspaceTx2ExecutionError(
          "Pre-dispatch cancellation failed: concurrency lease deletion mismatch"
        );
      }
    }
    // LEASE_MISSING_BEHAVIOR: Concurrency lease was already purged/expired by a concurrent
    // sweeper. The operation was successfully marked 'released' and reserved quota units
    // will be decremented below. Proceeding guarantees no orphaned units remain held.

    // 3. Strict atomic quota update with cardinality check (AFTER lease to avoid deadlocks)
    const quotaRes = await tx
      .update(schema.subjectQuotaUsage)
      .set({
        reservedUnits: sql`${schema.subjectQuotaUsage.reservedUnits} - ${op.units}`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(schema.subjectQuotaUsage.subjectId, payload.subjectId),
          eq(schema.subjectQuotaUsage.periodStart, op.quotaPeriodStart),
          eq(schema.subjectQuotaUsage.periodEnd, op.quotaPeriodEnd),
          gte(schema.subjectQuotaUsage.reservedUnits, op.units)
        )
      )
      .returning({ subjectId: schema.subjectQuotaUsage.subjectId });

    if (quotaRes.length !== 1) {
      throw new WorkspaceTx2ExecutionError(
        "Pre-dispatch cancellation failed: subject quota aggregate row missing or insufficient reserved units"
      );
    }

    return true;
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

    // Authoritative Durable PostgreSQL CAS Consumption & Lifecycle Barrier
    let consumptionResult: WorkspaceTx2ConsumptionResult;
    try {
      consumptionResult = await this.#consumeAuthorization(
        payload,
        request.payload
      );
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
