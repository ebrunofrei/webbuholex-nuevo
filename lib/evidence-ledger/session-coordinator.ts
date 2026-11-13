/**
 * DURABLE EVIDENCE SESSION COORDINATOR FOUNDATION
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P4-R1
 *
 * Inactive production foundation composing:
 * - P1: Process Runtime Identity (`ownerBootId`, `workerId`)
 * - P2: Docker Daemon Identity Discovery (read-only discovery & context validation)
 * - P3: Ed25519 Operator Authorization Verification (operation-bound verifier)
 * - C2-I1: Durable Evidence Session Registration (PostgreSQL ownership & latch safety)
 *
 * ARCHITECTURAL INVARIANTS & SECURITY GUARANTEES:
 * 1. PURE INACTIVE COMPOSITION: No direct physical Docker calls, no child_process execution,
 *    no direct SQL or database connection creation, no network requests, no OpenAI calls.
 * 2. SEPARATION OF TRUST INPUTS:
 *    - Process identity (P1)
 *    - Discovered daemon metadata (P2)
 *    - Cryptographically verified operator authorization (P3)
 *    - Durable session registration (C2-I1)
 *    Neither process identity nor daemon metadata establishes operator authority.
 *    A validated signature alone does not authorize execution.
 *    Durable registration alone does not authorize execution.
 * 3. ZERO DISPATCH OR EXECUTION AUTHORITY (REGISTRATION-ONLY):
 *    Every result path (both success and failure) hard-codes `executionAuthorityGranted: false`.
 *    Successful coordination certifies solely that durable session registration succeeded
 *    and cryptographic claims were verified. It confers ZERO single-use grant consumption,
 *    ZERO verified key revocation, ZERO physical channel provenance, ZERO container execution
 *    authority, and ZERO worker dispatch capability.
 * 4. ACCURATE REPLAY STATE REPORTING:
 *    The durable database schema enforces uniqueness only on `session_id`. It does not record
 *    or enforce atomic consumption of `ticketId` or `sessionNonce` across distinct sessions.
 *    The coordinator accurately reports `replayState: "DURABLE_GRANT_REPLAY_PROTECTION_NOT_ENFORCED"`
 *    and reports `revocationStatus: "REVOCATION_CHECK_UNAVAILABLE"`.
 * 5. CANONICAL EXECUTION SEQUENCE:
 *    Input Validation -> Process Identity (P1) -> Docker Discovery (P2) ->
 *    Operator Authorization (P3) -> Durable Registration (C2-I1).
 *    If any upstream check fails, subsequent stages (especially DB transactions) are never invoked.
 * 6. FAIL-CLOSED TRANSACTION SAFETY: UNKNOWN_OUTCOME is never collapsed into success.
 *    Rejected registrations or conflicts are never reported as successful coordination.
 * 7. FIXED SAFE DIAGNOSTICS:
 *    All failure paths use fixed, typed, context-independent diagnostic messages.
 *    No raw exception messages, thrown strings, database errors, transport errors,
 *    untrusted operation names, bearer tokens, passwords, or connection strings are
 *    ever interpolated or exposed in public diagnostics.
 * 8. STRICT TYPE DISCIPLINE: Zero type assertions (as any, as unknown as, as never),
 *    compiler directives (@ts-ignore, @ts-expect-error), or linter suppressions.
 */

import {
  getProcessBootId,
  resolveWorkerIdentity,
  type TrustedWorkerRuntimeConfig,
} from "./process-runtime";
import {
  discoverDockerDaemonIdentity,
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
  type DockerDaemonIdentityDiscoveryResult,
  type ReadonlyDockerDiscoveryTransport,
} from "./docker-identity";
import {
  verifyOperationBoundAuthorization,
  type AuthorizationSessionGrantPayload,
  type OperatorTrustStore,
  type SignedAuthorizationSessionGrant,
} from "./operator-trust";
import {
  registerDurableEvidenceSession,
  type DurableSessionRegistrationOutcome,
  type RegisterDurableEvidenceSessionResult,
  type SafeSanitizedDiagnostic,
} from "./session-registration";
import {
  AUTHORIZED_OPERATION_TYPES,
  type AuthorizedOperationType,
} from "./contracts/evidence-ledger-primitives";
import type {
  DurableHistoricalSessionOwnership,
  DurableInitialOwnershipReadBackDecision,
  DurableSessionOwnershipRecord,
} from "./contracts/durable-coordination-contract";
import type {
  EvidenceLedgerRoleDatabaseScope,
  EvidenceLedgerRoleTransactionScope,
} from "./client";

export const SESSION_COORDINATOR_CONTRACT_VERSION = "P3-I2-C2-I2-P4" as const;

export const COORDINATOR_REPLAY_STATE = "DURABLE_GRANT_REPLAY_PROTECTION_NOT_ENFORCED" as const;
export type CoordinatorReplayState = typeof COORDINATOR_REPLAY_STATE;

export const COORDINATOR_REVOCATION_STATUS = "REVOCATION_CHECK_UNAVAILABLE" as const;
export type CoordinatorRevocationStatus = typeof COORDINATOR_REVOCATION_STATUS;

export {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
  AUTHORIZED_OPERATION_TYPES,
  type DurableSessionRegistrationOutcome,
};

/**
 * Coordination lifecycle stage indicator for structured failure tracing.
 */
export type DurableSessionCoordinationStage =
  | "INPUT_VALIDATION"
  | "PROCESS_IDENTITY"
  | "DOCKER_DISCOVERY"
  | "OPERATOR_AUTHORIZATION"
  | "DURABLE_REGISTRATION";

/**
 * Request parameters supplied to the durable session coordinator.
 */
export interface CoordinateDurableEvidenceSessionRequest {
  readonly sessionId: string;
  readonly runId: string;
  readonly expectedOperatorIdentity: string;
  readonly requiredOperation: AuthorizedOperationType;
  readonly signedGrant: SignedAuthorizationSessionGrant | unknown;
  readonly registeredAtIso?: string | undefined;
}

/**
 * External dependencies and ports required by the durable session coordinator.
 */
export interface CoordinateDurableEvidenceSessionDependencies {
  readonly database: EvidenceLedgerRoleDatabaseScope<EvidenceLedgerRoleTransactionScope>;
  readonly dockerTransport: ReadonlyDockerDiscoveryTransport;
  readonly operatorTrustStore: OperatorTrustStore;
  readonly environmentSnapshot?: Record<string, string | undefined> | undefined;
  readonly workerConfig?: TrustedWorkerRuntimeConfig | undefined;
  readonly getNow?: (() => Date) | undefined;
  readonly clockSkewToleranceMs?: number | undefined;
}

/**
 * Complete options for coordinating durable evidence session registration.
 */
export interface CoordinateDurableEvidenceSessionOptions {
  // Operational Request Context
  readonly sessionId: string;
  readonly runId: string;
  readonly expectedOperatorIdentity: string;
  readonly requiredOperation: AuthorizedOperationType | string;
  readonly signedGrant: SignedAuthorizationSessionGrant | unknown;
  readonly registeredAtIso?: string | undefined;

  // Injected Ports & Dependencies
  readonly database: EvidenceLedgerRoleDatabaseScope<EvidenceLedgerRoleTransactionScope>;
  readonly dockerTransport: ReadonlyDockerDiscoveryTransport;
  readonly operatorTrustStore: OperatorTrustStore;
  readonly environmentSnapshot?: Record<string, string | undefined> | undefined;
  readonly workerConfig?: TrustedWorkerRuntimeConfig | undefined;
  readonly getNow?: (() => Date) | undefined;
  readonly clockSkewToleranceMs?: number | undefined;
}

/**
 * Discriminated result of coordinating durable evidence session registration.
 *
 * GUARANTEE BOUNDARY:
 * `COORDINATION_SUCCESSFUL` represents verified session registration under the daemon anchor
 * and valid cryptographic verification of operator claims. It grants ZERO execution authority
 * (`executionAuthorityGranted: false` unconditionally). Replay protection across sessions is
 * not enforced at this layer (`DURABLE_GRANT_REPLAY_PROTECTION_NOT_ENFORCED`).
 */
export type DurableEvidenceSessionCoordinationResult =
  | {
      readonly status: "COORDINATION_SUCCESSFUL";
      readonly registrationOutcome:
        | "NEW_REGISTRATION_VERIFIED"
        | "IDEMPOTENT_EXISTING_VERIFIED";
      readonly sessionId: string;
      readonly daemonServerId: string;
      readonly ownerBootId: string;
      readonly workerId: string;
      readonly verifiedOwnership: DurableSessionOwnershipRecord;
      readonly readBackDecision: DurableInitialOwnershipReadBackDecision & {
        readonly status: "OWNERSHIP_COMMIT_READ_BACK_VERIFIED";
      };
      readonly verifiedAuthorizationClaims: Readonly<AuthorizationSessionGrantPayload>;
      readonly discoveredDaemonMetadata: Readonly<{
        readonly serverVersion?: string | undefined;
        readonly operatingSystem?: string | undefined;
        readonly architecture?: string | undefined;
      }>;
      readonly replayState: typeof COORDINATOR_REPLAY_STATE;
      readonly revocationStatus: typeof COORDINATOR_REVOCATION_STATUS;
      readonly executionAuthorityGranted: false;
    }
  | {
      readonly status: "COORDINATION_FAILED";
      readonly stage: DurableSessionCoordinationStage;
      readonly code: string;
      readonly detail: string;
      readonly sessionId?: string | undefined;
      readonly daemonServerId?: string | null | undefined;
      readonly keyId?: string | undefined;
      readonly historicalOwnership?: DurableHistoricalSessionOwnership | null | undefined;
      readonly cause?: SafeSanitizedDiagnostic | undefined;
      readonly executionAuthorityGranted: false;
    };

const uuidRegex =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function isRecordObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function isAuthorizedOperationType(op: string): op is AuthorizedOperationType {
  return (
    op === "CREATE_VOLUME" ||
    op === "RUN_CONTAINER" ||
    op === "STOP_CONTAINER" ||
    op === "REMOVE_CONTAINER" ||
    op === "REMOVE_VOLUME" ||
    op === "PURGE_SECRETS"
  );
}

/**
 * Validates coordinator options structure at runtime without unsafe casts.
 */
function isValidCoordinatorOptions(
  options: unknown
): options is CoordinateDurableEvidenceSessionOptions {
  if (!isRecordObject(options)) {
    return false;
  }

  // 1. Validate dependencies
  if (!("database" in options) || !isRecordObject(options.database)) {
    return false;
  }
  if (typeof options.database.transaction !== "function") {
    return false;
  }

  if (!("dockerTransport" in options) || !isRecordObject(options.dockerTransport)) {
    return false;
  }
  if (typeof options.dockerTransport.query !== "function") {
    return false;
  }

  if (!("operatorTrustStore" in options) || !isRecordObject(options.operatorTrustStore)) {
    return false;
  }
  if (
    typeof options.operatorTrustStore.getPublicKey !== "function" &&
    typeof options.operatorTrustStore.getKeyRecord !== "function"
  ) {
    return false;
  }

  // 2. Validate request properties
  if (typeof options.sessionId !== "string" || !uuidRegex.test(options.sessionId)) {
    return false;
  }

  if (typeof options.runId !== "string" || options.runId.trim().length === 0) {
    return false;
  }

  if (
    typeof options.expectedOperatorIdentity !== "string" ||
    !/^[a-zA-Z0-9_.:@-]{3,128}$/.test(options.expectedOperatorIdentity)
  ) {
    return false;
  }

  if (typeof options.requiredOperation !== "string" || options.requiredOperation.length === 0) {
    return false;
  }

  if (!("signedGrant" in options) || !isRecordObject(options.signedGrant)) {
    return false;
  }

  return true;
}

/**
 * Coordinates durable Evidence Bridge session registration.
 *
 * Execution Order:
 * 1. Input Validation: Strictly validates request context and dependency ports.
 * 2. Process Identity (P1): Retrieves immutable ownerBootId and resolves workerId.
 * 3. Docker Discovery (P2): Discovers daemon metadata, validates desktop-linux context,
 *    and enforces local named-pipe endpoint policy.
 * 4. Operator Authorization (P3): Validates Ed25519 signature over verbatim payload bytes,
 *    enforces signer-to-operator binding in trust store, matches daemon/session/run/operator
 *    bindings, and verifies operation-specific temporal validity.
 * 5. Durable Session Registration (C2-I1): Acquires daemon lock, evaluates existing rows,
 *    verifies safety latch absence, inserts ownership row, and performs post-commit read-back.
 */
export async function coordinateDurableEvidenceSession(
  rawOptions: unknown
): Promise<DurableEvidenceSessionCoordinationResult> {
  // -------------------------------------------------------------------------
  // STAGE 1: INPUT VALIDATION
  // -------------------------------------------------------------------------
  if (!isValidCoordinatorOptions(rawOptions)) {
    return Object.freeze({
      status: "COORDINATION_FAILED",
      stage: "INPUT_VALIDATION",
      code: "INVALID_COORDINATOR_OPTIONS",
      detail:
        "Coordinator options failed runtime shape validation: missing required dependencies or malformed request",
      executionAuthorityGranted: false,
    });
  }
  const options = rawOptions;

  if (!isAuthorizedOperationType(options.requiredOperation)) {
    return Object.freeze({
      status: "COORDINATION_FAILED",
      stage: "INPUT_VALIDATION",
      code: "UNKNOWN_OPERATION_TYPE",
      detail: "Requested operation is not recognized by the authorization contract",
      sessionId: options.sessionId,
      executionAuthorityGranted: false,
    });
  }
  const validatedOperation: AuthorizedOperationType = options.requiredOperation;

  // -------------------------------------------------------------------------
  // STAGE 2: PROCESS RUNTIME IDENTITY (P1)
  // -------------------------------------------------------------------------
  const ownerBootId = getProcessBootId();
  let workerId: string;
  try {
    workerId = resolveWorkerIdentity(options.workerConfig);
  } catch {
    return Object.freeze({
      status: "COORDINATION_FAILED",
      stage: "PROCESS_IDENTITY",
      code: "INVALID_WORKER_ID",
      detail: "Failed to resolve canonical worker runtime identity",
      sessionId: options.sessionId,
      executionAuthorityGranted: false,
    });
  }

  // -------------------------------------------------------------------------
  // STAGE 3: DOCKER DAEMON IDENTITY DISCOVERY (P2)
  // -------------------------------------------------------------------------
  let discoveryResult: DockerDaemonIdentityDiscoveryResult;
  try {
    discoveryResult = await discoverDockerDaemonIdentity({
      transport: options.dockerTransport,
      environmentSnapshot: options.environmentSnapshot,
    });
  } catch {
    return Object.freeze({
      status: "COORDINATION_FAILED",
      stage: "DOCKER_DISCOVERY",
      code: "TRANSPORT_FAILURE",
      detail: "Docker daemon discovery transport threw unexpected error",
      sessionId: options.sessionId,
      daemonServerId: null,
      executionAuthorityGranted: false,
    });
  }

  if (
    discoveryResult.status !== "DISCOVERED_AND_VALIDATED" ||
    discoveryResult.daemonServerId === null
  ) {
    return Object.freeze({
      status: "COORDINATION_FAILED",
      stage: "DOCKER_DISCOVERY",
      code: discoveryResult.code,
      detail: discoveryResult.detail,
      sessionId: options.sessionId,
      daemonServerId: discoveryResult.daemonServerId,
      executionAuthorityGranted: false,
    });
  }
  const daemonServerId = discoveryResult.daemonServerId;

  // -------------------------------------------------------------------------
  // STAGE 4: OPERATOR AUTHORIZATION VERIFICATION (P3)
  // -------------------------------------------------------------------------
  let authResult: Awaited<ReturnType<typeof verifyOperationBoundAuthorization>>;
  try {
    authResult = await verifyOperationBoundAuthorization({
      grant: options.signedGrant,
      trustStore: options.operatorTrustStore,
      expectedDaemonServerId: daemonServerId,
      expectedSessionId: options.sessionId,
      expectedRunId: options.runId,
      expectedOperatorIdentity: options.expectedOperatorIdentity,
      requiredOperation: validatedOperation,
      clockSkewToleranceMs: options.clockSkewToleranceMs,
      getNow: options.getNow,
    });
  } catch {
    return Object.freeze({
      status: "COORDINATION_FAILED",
      stage: "OPERATOR_AUTHORIZATION",
      code: "TRUST_STORE_ERROR",
      detail: "Operator authorization verifier threw unexpected error",
      sessionId: options.sessionId,
      daemonServerId,
      executionAuthorityGranted: false,
    });
  }

  if (authResult.status !== "VERIFICATION_SUCCESSFUL") {
    return Object.freeze({
      status: "COORDINATION_FAILED",
      stage: "OPERATOR_AUTHORIZATION",
      code: authResult.code,
      detail: authResult.detail,
      sessionId: options.sessionId,
      daemonServerId,
      keyId: authResult.keyId,
      executionAuthorityGranted: false,
    });
  }

  // -------------------------------------------------------------------------
  // STAGE 5: DURABLE SESSION REGISTRATION (C2-I1)
  // -------------------------------------------------------------------------
  let regResult: RegisterDurableEvidenceSessionResult;
  try {
    regResult = await registerDurableEvidenceSession(options.database, {
      daemonServerId,
      sessionId: options.sessionId,
      ownerBootId,
      workerId,
      registeredAtIso: options.registeredAtIso,
    });
  } catch {
    return Object.freeze({
      status: "COORDINATION_FAILED",
      stage: "DURABLE_REGISTRATION",
      code: "TRANSACTION_TRANSPORT_UNCERTAIN",
      detail: "Durable session registration failed with unexpected transport exception",
      sessionId: options.sessionId,
      daemonServerId,
      executionAuthorityGranted: false,
    });
  }

  // Map durable outcomes
  if (
    regResult.outcome === "NEW_REGISTRATION_VERIFIED" ||
    regResult.outcome === "IDEMPOTENT_EXISTING_VERIFIED"
  ) {
    return Object.freeze({
      status: "COORDINATION_SUCCESSFUL",
      registrationOutcome: regResult.outcome,
      sessionId: options.sessionId,
      daemonServerId,
      ownerBootId,
      workerId,
      verifiedOwnership: regResult.verifiedOwnership,
      readBackDecision: regResult.readBackDecision,
      verifiedAuthorizationClaims: authResult.verifiedClaims,
      discoveredDaemonMetadata: discoveryResult.metadata,
      replayState: COORDINATOR_REPLAY_STATE,
      revocationStatus: COORDINATOR_REVOCATION_STATUS,
      executionAuthorityGranted: false,
    });
  }

  if (regResult.outcome === "REJECTED_CONFLICT") {
    return Object.freeze({
      status: "COORDINATION_FAILED",
      stage: "DURABLE_REGISTRATION",
      code: regResult.code,
      detail: regResult.detail,
      sessionId: options.sessionId,
      daemonServerId,
      historicalOwnership: regResult.historicalOwnership,
      executionAuthorityGranted: false,
    });
  }

  if (regResult.outcome === "REJECTED_LATCHED") {
    return Object.freeze({
      status: "COORDINATION_FAILED",
      stage: "DURABLE_REGISTRATION",
      code: "SESSION_LATCHED",
      detail: regResult.detail,
      sessionId: options.sessionId,
      daemonServerId,
      historicalOwnership: null,
      executionAuthorityGranted: false,
    });
  }

  // regResult.outcome === "UNKNOWN_OUTCOME"
  return Object.freeze({
    status: "COORDINATION_FAILED",
    stage: "DURABLE_REGISTRATION",
    code: regResult.code,
    detail:
      regResult.code === "OWNERSHIP_READ_BACK_UNAVAILABLE_OR_UNKNOWN"
        ? "Session ownership read-back verification was unavailable or returned unverified state"
        : "Durable session registration failed with unexpected transport exception",
    sessionId: options.sessionId,
    daemonServerId,
    historicalOwnership: null,
    executionAuthorityGranted: false,
  });
}

/**
 * Object-oriented coordinator wrapper bound to persistent dependency ports.
 */
export class DurableEvidenceSessionCoordinator {
  constructor(
    private readonly _dependencies: CoordinateDurableEvidenceSessionDependencies
  ) {
    if (
      !_dependencies ||
      typeof _dependencies !== "object" ||
      Array.isArray(_dependencies)
    ) {
      throw new Error(
        "DurableEvidenceSessionCoordinator requires a non-null dependencies object"
      );
    }
    if (
      !_dependencies.database ||
      typeof _dependencies.database !== "object" ||
      typeof _dependencies.database.transaction !== "function"
    ) {
      throw new Error(
        "DurableEvidenceSessionCoordinator requires a valid database dependency"
      );
    }
    if (
      !_dependencies.dockerTransport ||
      typeof _dependencies.dockerTransport !== "object" ||
      typeof _dependencies.dockerTransport.query !== "function"
    ) {
      throw new Error(
        "DurableEvidenceSessionCoordinator requires a valid dockerTransport dependency"
      );
    }
    if (
      !_dependencies.operatorTrustStore ||
      typeof _dependencies.operatorTrustStore !== "object"
    ) {
      throw new Error(
        "DurableEvidenceSessionCoordinator requires a valid operatorTrustStore dependency"
      );
    }
  }

  async coordinate(
    request: CoordinateDurableEvidenceSessionRequest
  ): Promise<DurableEvidenceSessionCoordinationResult> {
    return coordinateDurableEvidenceSession({
      ...request,
      ...this._dependencies,
    });
  }
}
