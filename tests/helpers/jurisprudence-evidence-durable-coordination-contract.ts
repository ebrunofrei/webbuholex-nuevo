/**
 * DURABLE COORDINATION INTEGRATION CONTRACT
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-A-R3
 *
 * Versioned, pure TypeScript coordination contract for the future durable
 * PostgreSQL implementation. Specifies session ownership (including distinct
 * initial registration vs. subsequent committed-row anchoring with explicit
 * anchor kind and target identity bindings), persistent daemon reservation,
 * two-stage authorization freshness gates with exact transition-bound boundary
 * commit proofs, canonical lock ordering, atomic post-commit read-back
 * verification (separating expected transition proof from full observed
 * history and current-state companion verification), session-wide crash
 * recovery with P3-I1 generation semantics and inventory consistency checks,
 * and the versioned adapter boundary relative to the committed P3-I1
 * `DurableDispatchLedgerPort`.
 *
 * SAFETY INVARIANTS:
 * 1. PURE SPECIFICATION & VALIDATION ONLY: No PostgreSQL, SQL, migrations,
 *    Docker, subprocess, filesystem, network, or wall-clock (`Date.now`) calls.
 * 2. P3-I1 PRESERVED UNCHANGED: `DurableDispatchLedgerPort` and its seven
 *    committed operations remain untouched. Proposed V2 coordination operations
 *    are defined separately and explicitly versioned.
 * 3. STRICT ARCHITECTURAL SEPARATION:
 *    - Pure durable ledger policy
 *    - Future PostgreSQL adapter
 *    - Future durable coordinator
 *    - Future external Docker executor
 *    Never mixed with Hermes LLM message dispatch, TX1/TX2/TX3, quotas, or
 *    time-based leases.
 * 4. IMMUTABLE BOOT-SCOPED SESSION OWNERSHIP: A session owned by a previous
 *    process boot (`ownerBootId`) never regains execution authority
 *    automatically. Initial ownership registration coordinates on the stable
 *    daemon anchor with a unique session constraint and grants no execution
 *    authority before post-commit read-back verification. Subsequent operations
 *    require the committed session ownership row.
 * 5. PERSISTENT DAEMON RESERVATION: At most one unresolved post-boundary
 *    attempt may reserve a daemon. Reservations never expire or release due to
 *    elapsed time, lost heartbeat, or process restart, and are never execution
 *    capabilities.
 * 6. TWO FRESHNESS GATES: Separate Boundary Persistence Gate (Gate A) and
 *    External Execution Gate (Gate B). Gate B requires a verified transition
 *    proof specifically for `CLAIMED -> DISPATCH_BOUNDARY_ENTERED` bound to the
 *    exact claim, attempt, boundaryEventId, and active daemon reservation.
 *    Admission proofs (`UNCLAIMED -> CLAIMED`) are always rejected at Gate B.
 * 7. CANONICAL LOCK ORDER: DAEMON -> SESSION -> CLAIM -> RELATED_RECORDS.
 *    A missing latch row is never an adequate locking anchor.
 * 8. STRICT TYPE DISCIPLINE: Zero unsafe type assertions, compiler directives,
 *    or linter suppressions.
 */

import { z } from "zod";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
} from "./jurisprudence-evidence-docker-controller";
import {
  AUTHORIZED_OPERATION_TYPES,
  DISPATCH_CLAIM_STATUSES,
  canTransitionClaimStatus,
  type AuthorizedOperationType,
  type DispatchClaimStatus,
} from "./jurisprudence-evidence-operator-authorizer";
import {
  DURABLE_LEDGER_CONTRACT_VERSION,
  buildRecoverySnapshotFromReadModel,
  classifyDurableCrashRecovery,
  decideDurableClaimAdmission,
  decideDurableClaimTransition,
  durableClaimTransitionProposalSchema,
  durableDispatchAttemptIdentitySchema,
  durableDispatchClaimRecordSchema,
  durableDispatchOutcomeEvidenceSchema,
  durableSessionSafetyLatchSchema,
  validateDurableEventChain,
  type DurableAcceptedTransitionDecision,
  type DurableAtomicWrite,
  type DurableAuthorizationReference,
  type DurableAuthorizationRevalidation,
  type DurableClaimAdmissionSnapshot,
  type DurableClaimReadModel,
  type DurableClaimTransitionProposal,
  type DurableCrashRecoveryClassification,
  type DurableDispatchAttemptIdentity,
  type DurableDispatchClaimRecord,
  type DurableDispatchLedgerPort,
  type DurableDispatchOutcomeEvidence,
  type DurableDispatchTransitionEvent,
  type DurableReadResult,
  type DurableSessionSafetyLatch,
  type DurableWriteResult,
} from "./jurisprudence-evidence-durable-ledger-contract";

export const DURABLE_COORDINATION_CONTRACT_VERSION = "P2-I2-P3-I2-A" as const;

// =========================================================================
// SECTION I: SHARED PRIMITIVES & ARCHITECTURAL SEPARATION
// =========================================================================

const uuidSchema = z.string().uuid();
const sha256HexSchema = z.string().regex(/^[a-f0-9]{64}$/);
const isoTimestampSchema = z.string().datetime({ offset: true });
const nonBlankIdentifierSchema = z.string().min(1).max(128).regex(/\S/);
const daemonServerIdSchema = z.string().min(8).max(128).regex(/\S/);
const authorizedOperationTypeSchema = z.enum(AUTHORIZED_OPERATION_TYPES);
const dispatchClaimStatusSchema = z.enum(DISPATCH_CLAIM_STATUSES);

const TERMINAL_STATUSES: readonly DispatchClaimStatus[] = Object.freeze([
  "SUCCEEDED",
  "FAILED_CONFIRMED",
  "BLOCKED",
]);

function isTerminalClaimStatus(status: DispatchClaimStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export type DurableCoordinationLayer =
  | "PURE_DURABLE_LEDGER_POLICY"
  | "FUTURE_POSTGRESQL_ADAPTER"
  | "FUTURE_DURABLE_COORDINATOR"
  | "FUTURE_EXTERNAL_DOCKER_EXECUTOR";

export interface DurableCoordinationLayerBoundary {
  readonly layer: DurableCoordinationLayer;
  readonly responsibility: string;
  readonly implementedInThisIncrement: boolean;
  readonly physicalExecutionPermitted: false;
}

export const DURABLE_COORDINATION_LAYER_BOUNDARIES: readonly DurableCoordinationLayerBoundary[] =
  Object.freeze([
    {
      layer: "PURE_DURABLE_LEDGER_POLICY",
      responsibility:
        "Pure deterministic rules for session ownership, daemon reservation, two-stage authorization freshness, lock ordering, read-back verification, and session-wide crash recovery.",
      implementedInThisIncrement: true,
      physicalExecutionPermitted: false,
    },
    {
      layer: "FUTURE_POSTGRESQL_ADAPTER",
      responsibility:
        "Future transactional SQL storage implementing canonical lock order (DAEMON -> SESSION -> CLAIM -> RELATED_RECORDS) and read-back verification.",
      implementedInThisIncrement: false,
      physicalExecutionPermitted: false,
    },
    {
      layer: "FUTURE_DURABLE_COORDINATOR",
      responsibility:
        "Future runtime coordinator invoking live OperatorAuthorizer outside DB locks, enforcing Gate A and Gate B, and driving adapter transactions.",
      implementedInThisIncrement: false,
      physicalExecutionPermitted: false,
    },
    {
      layer: "FUTURE_EXTERNAL_DOCKER_EXECUTOR",
      responsibility:
        "Future single-command Docker subprocess runner gated by Gate B and post-state inspection.",
      implementedInThisIncrement: false,
      physicalExecutionPermitted: false,
    },
  ]);

export const DURABLE_COORDINATION_NON_MIXING_INVARIANTS = Object.freeze({
  isolatedFromHermesLlmMessageDispatch: true,
  isolatedFromTx1Tx2Tx3Workflows: true,
  isolatedFromQuotaSubsystems: true,
  timeBasedLeasesProhibited: true,
  heartbeatBasedOwnershipExpiryProhibited: true,
  genericMultiResourceLockManagerProhibited: true,
} as const);

// =========================================================================
// SECTION II: SESSION OWNERSHIP CONTRACT & INITIAL REGISTRATION PROTOCOL
// =========================================================================

export type DurableOwnershipCommitVerification =
  | "COMMITTED_AND_VERIFIED"
  | "COMMIT_UNVERIFIED";

export interface DurableSessionOwnershipRecord {
  readonly sessionId: string;
  readonly daemonServerId: string;
  readonly ownerBootId: string;
  readonly workerId: string;
  readonly registeredAt: string;
  readonly commitVerification: DurableOwnershipCommitVerification;
  readonly immutableOwnership: true;
  readonly implicitTransferPermitted: false;
}

export const durableSessionOwnershipRecordSchema: z.ZodType<DurableSessionOwnershipRecord> =
  z
    .object({
      sessionId: uuidSchema,
      daemonServerId: daemonServerIdSchema,
      ownerBootId: uuidSchema,
      workerId: nonBlankIdentifierSchema,
      registeredAt: isoTimestampSchema,
      commitVerification: z.enum(["COMMITTED_AND_VERIFIED", "COMMIT_UNVERIFIED"]),
      immutableOwnership: z.literal(true),
      implicitTransferPermitted: z.literal(false),
    })
    .strict();

export interface DurableHistoricalSessionOwnership {
  readonly sessionId: string;
  readonly daemonServerId: string;
  readonly historicalOwnerBootId: string;
  readonly currentProcessBootId: string;
  readonly registeredAt: string;
  readonly authorityMode: "RECOVERY_AND_AUDIT_ONLY";
  readonly executionAuthorityPermitted: false;
  readonly automaticReacquisitionPermitted: false;
}

export const durableHistoricalSessionOwnershipSchema: z.ZodType<DurableHistoricalSessionOwnership> =
  z
    .object({
      sessionId: uuidSchema,
      daemonServerId: daemonServerIdSchema,
      historicalOwnerBootId: uuidSchema,
      currentProcessBootId: uuidSchema,
      registeredAt: isoTimestampSchema,
      authorityMode: z.literal("RECOVERY_AND_AUDIT_ONLY"),
      executionAuthorityPermitted: z.literal(false),
      automaticReacquisitionPermitted: z.literal(false),
    })
    .strict();

export type DurableSessionOwnershipRejectionCode =
  | "MALFORMED_OWNERSHIP_RECORD"
  | "OWNERSHIP_COMMIT_UNVERIFIED"
  | "SESSION_LATCHED"
  | "SESSION_OWNERSHIP_CONFLICT"
  | "OWNERSHIP_TRANSFER_PROHIBITED"
  | "UNKNOWN_SESSION_OWNER"
  | "OWNER_BOOT_ID_MISMATCH"
  | "SESSION_ID_MISMATCH"
  | "DAEMON_IDENTITY_MISMATCH"
  | "INITIAL_REGISTRATION_LOCK_ANCHOR_INVALID";

export type DurableSessionOwnershipRegistrationDecision =
  | {
    readonly accepted: true;
    readonly ownership: DurableSessionOwnershipRecord;
    readonly idempotentExistingMatch: boolean;
    readonly registrationProtocol:
    | "INITIAL_UNIQUE_INSERT_UNDER_DAEMON_ANCHOR"
    | "EXISTING_SAME_BOOT_IDEMPOTENT_MATCH";
  }
  | {
    readonly accepted: false;
    readonly code: DurableSessionOwnershipRejectionCode;
    readonly detail: string;
    readonly historicalOwnership: DurableHistoricalSessionOwnership | null;
  };

export interface DecideSessionOwnershipRegistrationInput {
  readonly candidate: DurableSessionOwnershipRecord;
  readonly existingOwnership: DurableSessionOwnershipRecord | null;
  readonly sessionLatch: DurableSessionSafetyLatch | null;
  /** Explicit flag if caller is attempting to transfer/rebind an existing session to a new boot. */
  readonly attemptedTransferAfterRestart?: boolean;
}

export function decideSessionOwnershipRegistration(
  input: DecideSessionOwnershipRegistrationInput
): DurableSessionOwnershipRegistrationDecision {
  const parsedCandidate = durableSessionOwnershipRecordSchema.safeParse(input.candidate);
  if (!parsedCandidate.success) {
    return Object.freeze({
      accepted: false,
      code: "MALFORMED_OWNERSHIP_RECORD",
      detail: "Candidate session ownership record failed strict schema validation",
      historicalOwnership: null,
    });
  }
  const candidate = parsedCandidate.data;

  if (input.sessionLatch !== null) {
    if (!durableSessionSafetyLatchSchema.safeParse(input.sessionLatch).success) {
      return Object.freeze({
        accepted: false,
        code: "MALFORMED_OWNERSHIP_RECORD",
        detail: "Persisted session latch failed strict schema validation",
        historicalOwnership: null,
      });
    }
    return Object.freeze({
      accepted: false,
      code: "SESSION_LATCHED",
      detail: "Latched sessions prohibit new ownership registration or execution authority",
      historicalOwnership: null,
    });
  }

  if (candidate.commitVerification !== "COMMITTED_AND_VERIFIED") {
    return Object.freeze({
      accepted: false,
      code: "OWNERSHIP_COMMIT_UNVERIFIED",
      detail:
        "Session ownership registration requires a separately verified durable commit before conferring authority",
      historicalOwnership: null,
    });
  }

  if (input.existingOwnership !== null) {
    const parsedExisting = durableSessionOwnershipRecordSchema.safeParse(input.existingOwnership);
    if (!parsedExisting.success) {
      return Object.freeze({
        accepted: false,
        code: "MALFORMED_OWNERSHIP_RECORD",
        detail: "Existing persisted session ownership record is malformed",
        historicalOwnership: null,
      });
    }
    const existing = parsedExisting.data;

    if (existing.sessionId !== candidate.sessionId) {
      return Object.freeze({
        accepted: false,
        code: "SESSION_ID_MISMATCH",
        detail: "Existing ownership record belongs to a different sessionId",
        historicalOwnership: null,
      });
    }

    if (
      input.attemptedTransferAfterRestart === true ||
      existing.ownerBootId !== candidate.ownerBootId
    ) {
      const historical: DurableHistoricalSessionOwnership = Object.freeze({
        sessionId: existing.sessionId,
        daemonServerId: existing.daemonServerId,
        historicalOwnerBootId: existing.ownerBootId,
        currentProcessBootId: candidate.ownerBootId,
        registeredAt: existing.registeredAt,
        authorityMode: "RECOVERY_AND_AUDIT_ONLY",
        executionAuthorityPermitted: false,
        automaticReacquisitionPermitted: false,
      });
      return Object.freeze({
        accepted: false,
        code:
          input.attemptedTransferAfterRestart === true
            ? "OWNERSHIP_TRANSFER_PROHIBITED"
            : "SESSION_OWNERSHIP_CONFLICT",
        detail:
          "Session ownership is immutable to its original ownerBootId; ownership transfer or rebinding after restart is prohibited",
        historicalOwnership: historical,
      });
    }

    if (
      existing.daemonServerId !== candidate.daemonServerId ||
      existing.workerId !== candidate.workerId ||
      existing.registeredAt !== candidate.registeredAt
    ) {
      return Object.freeze({
        accepted: false,
        code: "SESSION_OWNERSHIP_CONFLICT",
        detail: "Existing ownership record for the same boot conflicts on daemon, worker, or timestamp",
        historicalOwnership: null,
      });
    }

    if (existing.commitVerification !== "COMMITTED_AND_VERIFIED") {
      return Object.freeze({
        accepted: false,
        code: "OWNERSHIP_COMMIT_UNVERIFIED",
        detail: "Existing ownership registration commit has not been verified",
        historicalOwnership: null,
      });
    }

    return Object.freeze({
      accepted: true,
      ownership: Object.freeze({ ...existing }),
      idempotentExistingMatch: true,
      registrationProtocol: "EXISTING_SAME_BOOT_IDEMPOTENT_MATCH",
    });
  }

  return Object.freeze({
    accepted: true,
    ownership: Object.freeze({ ...candidate }),
    idempotentExistingMatch: false,
    registrationProtocol: "INITIAL_UNIQUE_INSERT_UNDER_DAEMON_ANCHOR",
  });
}

/**
 * Distinct initial ownership registration protocol when no prior session
 * ownership row exists yet. Coordinates using the stable daemon anchor and
 * unique session constraint, producing an unverified record that confers NO
 * execution authority until post-commit read-back verification succeeds.
 */
export interface EvaluateInitialSessionOwnershipRegistrationInput {
  readonly sessionId: string;
  readonly daemonServerId: string;
  readonly ownerBootId: string;
  readonly workerId: string;
  readonly registeredAt: string;
  readonly existingOwnershipUnderDaemonLock: DurableSessionOwnershipRecord | null;
  readonly sessionLatch: DurableSessionSafetyLatch | null;
  readonly lockSteps: readonly DurableLockAcquisitionStep[];
}

export type DurableInitialOwnershipRegistrationStageDecision =
  | {
    readonly accepted: true;
    readonly stage: "INITIAL_INSERT_READY_AWAITING_READ_BACK";
    readonly pendingRecordToInsert: DurableSessionOwnershipRecord;
    readonly requiredLockAnchor: "STABLE_DAEMON_ANCHOR_AND_SESSION_UNIQUE_CONSTRAINT";
    readonly requiredAtomicWrites: readonly ["SESSION_OWNERSHIP_INSERT_UNIQUE"];
    readonly requiresPostCommitReadBackVerification: true;
    readonly executionAuthorityGrantedBeforeReadBack: false;
  }
  | {
    readonly accepted: false;
    readonly code: DurableSessionOwnershipRejectionCode;
    readonly detail: string;
    readonly executionAuthorityGrantedBeforeReadBack: false;
    readonly historicalOwnership: DurableHistoricalSessionOwnership | null;
  };

export function evaluateInitialSessionOwnershipRegistration(
  input: EvaluateInitialSessionOwnershipRegistrationInput
): DurableInitialOwnershipRegistrationStageDecision {
  const lockValidation = validateInitialOwnershipRegistrationLockOrder(input.lockSteps);
  if (!lockValidation.valid) {
    return Object.freeze({
      accepted: false,
      code: "INITIAL_REGISTRATION_LOCK_ANCHOR_INVALID",
      detail: lockValidation.detail,
      executionAuthorityGrantedBeforeReadBack: false,
      historicalOwnership: null,
    });
  }

  const daemonLockStep = input.lockSteps.find((s) => s.level === "DAEMON");
  const sessionLockStep = input.lockSteps.find((s) => s.level === "SESSION");
  if (
    daemonLockStep === undefined ||
    daemonLockStep.targetIdentity !== input.daemonServerId ||
    sessionLockStep === undefined ||
    sessionLockStep.targetIdentity !== input.sessionId
  ) {
    return Object.freeze({
      accepted: false,
      code: "INITIAL_REGISTRATION_LOCK_ANCHOR_INVALID",
      detail:
        "Initial ownership registration lock steps must bind DAEMON targetIdentity to daemonServerId and SESSION targetIdentity to sessionId",
      executionAuthorityGrantedBeforeReadBack: false,
      historicalOwnership: null,
    });
  }

  const pendingRecord: DurableSessionOwnershipRecord = {
    sessionId: input.sessionId,
    daemonServerId: input.daemonServerId,
    ownerBootId: input.ownerBootId,
    workerId: input.workerId,
    registeredAt: input.registeredAt,
    commitVerification: "COMMIT_UNVERIFIED",
    immutableOwnership: true,
    implicitTransferPermitted: false,
  };

  if (!durableSessionOwnershipRecordSchema.safeParse(pendingRecord).success) {
    return Object.freeze({
      accepted: false,
      code: "MALFORMED_OWNERSHIP_RECORD",
      detail: "Initial session ownership candidate failed strict schema validation",
      executionAuthorityGrantedBeforeReadBack: false,
      historicalOwnership: null,
    });
  }

  if (input.sessionLatch !== null) {
    return Object.freeze({
      accepted: false,
      code: "SESSION_LATCHED",
      detail: "Cannot register ownership for a latched session",
      executionAuthorityGrantedBeforeReadBack: false,
      historicalOwnership: null,
    });
  }

  if (input.existingOwnershipUnderDaemonLock !== null) {
    const parsedExisting = durableSessionOwnershipRecordSchema.safeParse(
      input.existingOwnershipUnderDaemonLock
    );
    if (!parsedExisting.success) {
      return Object.freeze({
        accepted: false,
        code: "MALFORMED_OWNERSHIP_RECORD",
        detail: "Existing ownership record under daemon lock is malformed",
        executionAuthorityGrantedBeforeReadBack: false,
        historicalOwnership: null,
      });
    }
    const existing = parsedExisting.data;
    const historical: DurableHistoricalSessionOwnership | null =
      existing.ownerBootId !== input.ownerBootId
        ? Object.freeze({
          sessionId: existing.sessionId,
          daemonServerId: existing.daemonServerId,
          historicalOwnerBootId: existing.ownerBootId,
          currentProcessBootId: input.ownerBootId,
          registeredAt: existing.registeredAt,
          authorityMode: "RECOVERY_AND_AUDIT_ONLY",
          executionAuthorityPermitted: false,
          automaticReacquisitionPermitted: false,
        })
        : null;

    return Object.freeze({
      accepted: false,
      code: "SESSION_OWNERSHIP_CONFLICT",
      detail:
        "Initial ownership registration rejected because a session ownership row already exists under the daemon anchor",
      executionAuthorityGrantedBeforeReadBack: false,
      historicalOwnership: historical,
    });
  }

  return Object.freeze({
    accepted: true,
    stage: "INITIAL_INSERT_READY_AWAITING_READ_BACK",
    pendingRecordToInsert: Object.freeze(pendingRecord),
    requiredLockAnchor: "STABLE_DAEMON_ANCHOR_AND_SESSION_UNIQUE_CONSTRAINT",
    requiredAtomicWrites: Object.freeze(["SESSION_OWNERSHIP_INSERT_UNIQUE"] as const),
    requiresPostCommitReadBackVerification: true,
    executionAuthorityGrantedBeforeReadBack: false,
  });
}

export type DurableInitialOwnershipReadBackStatus =
  | "OWNERSHIP_COMMIT_READ_BACK_VERIFIED"
  | "OWNERSHIP_COMMIT_ACKNOWLEDGED_UNVERIFIED"
  | "OWNERSHIP_COMMIT_CONFLICT_OBSERVED"
  | "OWNERSHIP_READ_BACK_UNAVAILABLE_OR_UNKNOWN";

export type DurableInitialOwnershipReadBackDecision =
  | {
    readonly status: "OWNERSHIP_COMMIT_READ_BACK_VERIFIED";
    readonly verifiedOwnership: DurableSessionOwnershipRecord;
    readonly executionAuthorityEligible: true;
    readonly verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY";
  }
  | {
    readonly status: Exclude<
      DurableInitialOwnershipReadBackStatus,
      "OWNERSHIP_COMMIT_READ_BACK_VERIFIED"
    >;
    readonly verifiedOwnership: null;
    readonly executionAuthorityEligible: false;
    readonly detail: string;
    readonly verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY";
  };

export function verifyInitialSessionOwnershipReadBack(input: {
  readonly expectedPendingRecord: DurableSessionOwnershipRecord;
  readonly transportOutcome: DurableDriverCommitTransportOutcome;
  readonly uniqueConstraintConflictOnInsert?: boolean;
  readonly postCommitReadBack: DurableReadResult<DurableSessionOwnershipRecord | null> | null;
}): DurableInitialOwnershipReadBackDecision {
  const parsedExpected = durableSessionOwnershipRecordSchema.safeParse(
    input.expectedPendingRecord
  );
  if (
    !parsedExpected.success ||
    parsedExpected.data.commitVerification !== "COMMIT_UNVERIFIED" ||
    parsedExpected.data.immutableOwnership !== true ||
    parsedExpected.data.implicitTransferPermitted !== false
  ) {
    return Object.freeze({
      status: "OWNERSHIP_READ_BACK_UNAVAILABLE_OR_UNKNOWN",
      verifiedOwnership: null,
      executionAuthorityEligible: false,
      detail:
        "Expected pending ownership record failed strict schema validation or does not represent an unverified pending registration",
      verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
    });
  }

  if (input.uniqueConstraintConflictOnInsert === true) {
    return Object.freeze({
      status: "OWNERSHIP_COMMIT_CONFLICT_OBSERVED",
      verifiedOwnership: null,
      executionAuthorityEligible: false,
      detail:
        "Concurrent initial ownership registration won the unique session constraint; this process did not acquire ownership",
      verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
    });
  }

  if (input.transportOutcome === "DRIVER_CONFIRMED_ROLLBACK") {
    return Object.freeze({
      status: "OWNERSHIP_READ_BACK_UNAVAILABLE_OR_UNKNOWN",
      verifiedOwnership: null,
      executionAuthorityEligible: false,
      detail: "Database driver confirmed rollback of initial ownership registration",
      verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
    });
  }

  if (input.postCommitReadBack === null) {
    return Object.freeze({
      status:
        input.transportOutcome === "DRIVER_COMMIT_ACKNOWLEDGED"
          ? "OWNERSHIP_COMMIT_ACKNOWLEDGED_UNVERIFIED"
          : "OWNERSHIP_READ_BACK_UNAVAILABLE_OR_UNKNOWN",
      verifiedOwnership: null,
      executionAuthorityEligible: false,
      detail:
        "Initial ownership registration has not been verified by post-commit read-back; execution authority is withheld",
      verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
    });
  }

  if (
    input.postCommitReadBack.kind !== "READ_OK" ||
    input.postCommitReadBack.value === null
  ) {
    return Object.freeze({
      status: "OWNERSHIP_READ_BACK_UNAVAILABLE_OR_UNKNOWN",
      verifiedOwnership: null,
      executionAuthorityEligible: false,
      detail: "Post-commit read-back of session ownership row was unavailable or returned null",
      verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
    });
  }

  const parsedObserved = durableSessionOwnershipRecordSchema.safeParse(
    input.postCommitReadBack.value
  );
  if (!parsedObserved.success) {
    return Object.freeze({
      status: "OWNERSHIP_READ_BACK_UNAVAILABLE_OR_UNKNOWN",
      verifiedOwnership: null,
      executionAuthorityEligible: false,
      detail: "Observed session ownership row failed strict schema validation",
      verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
    });
  }
  const observed = parsedObserved.data;
  const exp = parsedExpected.data;

  if (
    observed.sessionId !== exp.sessionId ||
    observed.daemonServerId !== exp.daemonServerId ||
    observed.ownerBootId !== exp.ownerBootId ||
    observed.workerId !== exp.workerId ||
    observed.registeredAt !== exp.registeredAt ||
    observed.immutableOwnership !== true ||
    observed.implicitTransferPermitted !== false
  ) {
    return Object.freeze({
      status: "OWNERSHIP_COMMIT_CONFLICT_OBSERVED",
      verifiedOwnership: null,
      executionAuthorityEligible: false,
      detail:
        "Post-commit read-back observed an ownership row belonging to a different ownerBootId, workerId, daemonServerId, or registration timestamp",
      verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
    });
  }

  if (observed.commitVerification !== "COMMITTED_AND_VERIFIED") {
    return Object.freeze({
      status:
        input.transportOutcome === "DRIVER_COMMIT_ACKNOWLEDGED"
          ? "OWNERSHIP_COMMIT_ACKNOWLEDGED_UNVERIFIED"
          : "OWNERSHIP_READ_BACK_UNAVAILABLE_OR_UNKNOWN",
      verifiedOwnership: null,
      executionAuthorityEligible: false,
      detail:
        "Post-commit read-back observed an ownership row that remains COMMIT_UNVERIFIED; unverified observations are never promoted in memory",
      verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
    });
  }

  return Object.freeze({
    status: "OWNERSHIP_COMMIT_READ_BACK_VERIFIED",
    verifiedOwnership: Object.freeze({ ...observed }),
    executionAuthorityEligible: true,
    verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
  });
}

export type DurableSessionOwnershipIntent =
  | "CLAIM_ADMISSION"
  | "BOUNDARY_ENTRY"
  | "EXTERNAL_EXECUTION"
  | "RECOVERY_ONLY_INSPECTION";

export type DurableSessionOwnershipEvaluation =
  | {
    readonly authorized: true;
    readonly mode: "ACTIVE_EXECUTION_OWNER" | "RECOVERY_AND_AUDIT_ONLY";
    readonly executionAuthorityGranted: boolean;
    readonly ownership: DurableSessionOwnershipRecord;
    readonly historicalOwnership: DurableHistoricalSessionOwnership | null;
  }
  | {
    readonly authorized: false;
    readonly code: DurableSessionOwnershipRejectionCode;
    readonly detail: string;
    readonly executionAuthorityGranted: false;
    readonly historicalOwnership: DurableHistoricalSessionOwnership | null;
  };

export interface EvaluateSessionOwnershipInput {
  readonly ownership: DurableSessionOwnershipRecord | null;
  readonly expectedSessionId: string;
  readonly expectedDaemonServerId: string;
  readonly currentProcessBootId: string;
  readonly sessionLatch: DurableSessionSafetyLatch | null;
  readonly intent: DurableSessionOwnershipIntent;
}

export function evaluateSessionExecutionOwnership(
  input: EvaluateSessionOwnershipInput
): DurableSessionOwnershipEvaluation {
  if (
    !uuidSchema.safeParse(input.expectedSessionId).success ||
    !daemonServerIdSchema.safeParse(input.expectedDaemonServerId).success ||
    !uuidSchema.safeParse(input.currentProcessBootId).success
  ) {
    return Object.freeze({
      authorized: false,
      code: "MALFORMED_OWNERSHIP_RECORD",
      detail: "Expected sessionId, daemonServerId, or currentProcessBootId is malformed",
      executionAuthorityGranted: false,
      historicalOwnership: null,
    });
  }

  if (input.ownership === null) {
    return Object.freeze({
      authorized: false,
      code: "UNKNOWN_SESSION_OWNER",
      detail: "No persisted session ownership record exists for this session",
      executionAuthorityGranted: false,
      historicalOwnership: null,
    });
  }

  const parsedOwnership = durableSessionOwnershipRecordSchema.safeParse(input.ownership);
  if (!parsedOwnership.success) {
    return Object.freeze({
      authorized: false,
      code: "MALFORMED_OWNERSHIP_RECORD",
      detail: "Persisted session ownership record failed strict schema validation",
      executionAuthorityGranted: false,
      historicalOwnership: null,
    });
  }
  const ownership = parsedOwnership.data;

  if (ownership.sessionId !== input.expectedSessionId) {
    return Object.freeze({
      authorized: false,
      code: "SESSION_ID_MISMATCH",
      detail: "Ownership record sessionId does not match expectedSessionId",
      executionAuthorityGranted: false,
      historicalOwnership: null,
    });
  }

  if (ownership.daemonServerId !== input.expectedDaemonServerId) {
    return Object.freeze({
      authorized: false,
      code: "DAEMON_IDENTITY_MISMATCH",
      detail: "Ownership record daemonServerId does not match expectedDaemonServerId",
      executionAuthorityGranted: false,
      historicalOwnership: null,
    });
  }

  if (ownership.commitVerification !== "COMMITTED_AND_VERIFIED") {
    return Object.freeze({
      authorized: false,
      code: "OWNERSHIP_COMMIT_UNVERIFIED",
      detail: "Unverified ownership registration never permits claim admission or execution",
      executionAuthorityGranted: false,
      historicalOwnership: null,
    });
  }

  if (ownership.ownerBootId !== input.currentProcessBootId) {
    const historical: DurableHistoricalSessionOwnership = Object.freeze({
      sessionId: ownership.sessionId,
      daemonServerId: ownership.daemonServerId,
      historicalOwnerBootId: ownership.ownerBootId,
      currentProcessBootId: input.currentProcessBootId,
      registeredAt: ownership.registeredAt,
      authorityMode: "RECOVERY_AND_AUDIT_ONLY",
      executionAuthorityPermitted: false,
      automaticReacquisitionPermitted: false,
    });

    if (input.intent === "RECOVERY_ONLY_INSPECTION") {
      return Object.freeze({
        authorized: true,
        mode: "RECOVERY_AND_AUDIT_ONLY",
        executionAuthorityGranted: false,
        ownership,
        historicalOwnership: historical,
      });
    }

    return Object.freeze({
      authorized: false,
      code: "OWNER_BOOT_ID_MISMATCH",
      detail:
        "Session belongs to a previous process boot and can never regain execution authority automatically",
      executionAuthorityGranted: false,
      historicalOwnership: historical,
    });
  }

  if (input.sessionLatch !== null && input.intent !== "RECOVERY_ONLY_INSPECTION") {
    return Object.freeze({
      authorized: false,
      code: "SESSION_LATCHED",
      detail: "Session is permanently latched; execution and claim admission authority are blocked",
      executionAuthorityGranted: false,
      historicalOwnership: null,
    });
  }

  return Object.freeze({
    authorized: true,
    mode:
      input.intent === "RECOVERY_ONLY_INSPECTION"
        ? "RECOVERY_AND_AUDIT_ONLY"
        : "ACTIVE_EXECUTION_OWNER",
    executionAuthorityGranted: input.intent !== "RECOVERY_ONLY_INSPECTION",
    ownership,
    historicalOwnership: null,
  });
}

// =========================================================================
// SECTION III: DAEMON RESERVATION CONTRACT (V)
// =========================================================================

export type DurableDaemonReservationState = "ACTIVE_RESERVED" | "RELEASED";

export type DurableDaemonReservationReleaseReason =
  | "POST_STATE_VERIFIED_TERMINAL_SETTLED"
  | "OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED";

export interface DurableDaemonReservationRecord {
  readonly reservationId: string;
  readonly daemonServerId: string;
  readonly sessionId: string;
  readonly claimId: string;
  readonly dispatchAttemptId: string;
  readonly ownerBootId: string;
  /** Event ID of the committed DISPATCH_BOUNDARY_ENTERED event. */
  readonly boundaryEventId: string;
  /** Lock version resulting from the committed DISPATCH_BOUNDARY_ENTERED transition. */
  readonly boundaryLockVersion: number;
  readonly reservedAt: string;
  readonly state: DurableDaemonReservationState;
  readonly releasedAt: string | null;
  readonly releaseReason: DurableDaemonReservationReleaseReason | null;
  /** Reservations never expire based on wall-clock or lease TTL. */
  readonly expiresAt: null;
  /** A daemon reservation is an exclusion record, NEVER an execution capability. */
  readonly isExecutionCapability: false;
}

export const durableDaemonReservationRecordSchema: z.ZodType<DurableDaemonReservationRecord> =
  z
    .object({
      reservationId: uuidSchema,
      daemonServerId: daemonServerIdSchema,
      sessionId: uuidSchema,
      claimId: uuidSchema,
      dispatchAttemptId: uuidSchema,
      ownerBootId: uuidSchema,
      boundaryEventId: uuidSchema,
      boundaryLockVersion: z.number().int().min(2),
      reservedAt: isoTimestampSchema,
      state: z.enum(["ACTIVE_RESERVED", "RELEASED"]),
      releasedAt: isoTimestampSchema.nullable(),
      releaseReason: z
        .enum([
          "POST_STATE_VERIFIED_TERMINAL_SETTLED",
          "OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED",
        ])
        .nullable(),
      expiresAt: z.null(),
      isExecutionCapability: z.literal(false),
    })
    .strict()
    .refine((val) => val.dispatchAttemptId !== val.claimId, {
      message: "dispatchAttemptId must be distinct from claimId",
    })
    .refine(
      (val) =>
        val.state === "ACTIVE_RESERVED"
          ? val.releasedAt === null && val.releaseReason === null
          : val.releasedAt !== null &&
          val.releaseReason !== null &&
          Date.parse(val.releasedAt) >= Date.parse(val.reservedAt),
      {
        message:
          "ACTIVE_RESERVED must have null release fields; RELEASED must have valid releasedAt >= reservedAt and releaseReason",
      }
    );

export type DurableDaemonReservationRejectionCode =
  | "MALFORMED_RESERVATION_REQUEST"
  | "DAEMON_RESERVATION_CONFLICT"
  | "OWNERSHIP_NOT_VERIFIED"
  | "SESSION_LATCHED"
  | "CLAIM_BOUNDARY_BINDING_MISMATCH"
  | "RESERVATION_NOT_ACTIVE"
  | "RESERVATION_BINDING_MISMATCH"
  | "EXPIRY_OR_HEARTBEAT_RELEASE_PROHIBITED"
  | "RESTART_RELEASE_PROHIBITED"
  | "UNCERTAIN_OUTCOME_RELEASE_PROHIBITED"
  | "TERMINAL_COMMIT_NOT_VERIFIED"
  | "RELEASE_CHRONOLOGY_INVALID";

export type DurableDaemonReservationAcquisitionDecision =
  | {
    readonly accepted: true;
    readonly reservation: DurableDaemonReservationRecord;
  }
  | {
    readonly accepted: false;
    readonly code: DurableDaemonReservationRejectionCode;
    readonly detail: string;
  };

export interface DecideDaemonReservationAcquisitionInput {
  readonly candidateReservation: DurableDaemonReservationRecord;
  readonly existingActiveReservationOnDaemon: DurableDaemonReservationRecord | null;
  readonly ownership: DurableSessionOwnershipRecord | null;
  readonly currentProcessBootId: string;
  readonly sessionLatch: DurableSessionSafetyLatch | null;
  readonly boundaryDecision: DurableAcceptedTransitionDecision;
}

export function decideDaemonReservationAcquisition(
  input: DecideDaemonReservationAcquisitionInput
): DurableDaemonReservationAcquisitionDecision {
  const parsedCandidate = durableDaemonReservationRecordSchema.safeParse(
    input.candidateReservation
  );
  if (!parsedCandidate.success || input.candidateReservation.state !== "ACTIVE_RESERVED") {
    return Object.freeze({
      accepted: false,
      code: "MALFORMED_RESERVATION_REQUEST",
      detail: "Candidate daemon reservation failed strict validation or is not ACTIVE_RESERVED",
    });
  }
  const candidate = parsedCandidate.data;

  const ownershipEval = evaluateSessionExecutionOwnership({
    ownership: input.ownership,
    expectedSessionId: candidate.sessionId,
    expectedDaemonServerId: candidate.daemonServerId,
    currentProcessBootId: input.currentProcessBootId,
    sessionLatch: input.sessionLatch,
    intent: "BOUNDARY_ENTRY",
  });
  if (!ownershipEval.authorized) {
    return Object.freeze({
      accepted: false,
      code:
        ownershipEval.code === "SESSION_LATCHED"
          ? "SESSION_LATCHED"
          : "OWNERSHIP_NOT_VERIFIED",
      detail: ownershipEval.detail,
    });
  }

  if (input.existingActiveReservationOnDaemon !== null) {
    const parsedExisting = durableDaemonReservationRecordSchema.safeParse(
      input.existingActiveReservationOnDaemon
    );
    if (!parsedExisting.success || parsedExisting.data.state === "ACTIVE_RESERVED") {
      return Object.freeze({
        accepted: false,
        code: "DAEMON_RESERVATION_CONFLICT",
        detail:
          "Exactly one unresolved post-boundary attempt may reserve a daemon; an active reservation already exists",
      });
    }
  }

  const { nextRecord, event, attemptToPersist } = input.boundaryDecision;
  if (
    nextRecord.status !== "DISPATCH_BOUNDARY_ENTERED" ||
    event.toStatus !== "DISPATCH_BOUNDARY_ENTERED" ||
    attemptToPersist === null ||
    candidate.claimId !== nextRecord.claimId ||
    candidate.sessionId !== nextRecord.sessionId ||
    candidate.daemonServerId !== nextRecord.expectedDaemonServerId ||
    candidate.dispatchAttemptId !== attemptToPersist.dispatchAttemptId ||
    candidate.dispatchAttemptId !== nextRecord.boundaryAttemptId ||
    candidate.ownerBootId !== input.currentProcessBootId ||
    candidate.boundaryEventId !== event.eventId ||
    candidate.boundaryLockVersion !== nextRecord.lockVersion ||
    candidate.reservedAt !== event.occurredAt
  ) {
    return Object.freeze({
      accepted: false,
      code: "CLAIM_BOUNDARY_BINDING_MISMATCH",
      detail:
        "Daemon reservation must bind to the exact daemon, session, claim, dispatchAttemptId, ownerBootId, and committed DISPATCH_BOUNDARY_ENTERED event",
    });
  }

  return Object.freeze({
    accepted: true,
    reservation: Object.freeze({ ...candidate }),
  });
}

export interface DecideDaemonReservationReleaseInput {
  readonly currentReservation: DurableDaemonReservationRecord;
  readonly claim: DurableDispatchClaimRecord;
  readonly events: readonly DurableDispatchTransitionEvent[];
  readonly outcomeEvidence: DurableDispatchOutcomeEvidence | null;
  readonly terminalCommitVerified: boolean;
  readonly proposedReleaseReason: DurableDaemonReservationReleaseReason;
  readonly proposedReleasedAt: string;
  /** True if caller is attempting release due to elapsed time / TTL / timeout. */
  readonly releaseTriggeredByElapsedTime?: boolean;
  /** True if caller is attempting release due to lost worker heartbeat. */
  readonly releaseTriggeredByLostHeartbeat?: boolean;
  /** True if caller is attempting automatic release due to process restart. */
  readonly releaseTriggeredByProcessRestart?: boolean;
  /** True if any post-boundary or storage uncertainty remains unresolved. */
  readonly outcomeUncertaintyPersists?: boolean;
}

export type DurableDaemonReservationReleaseDecision =
  | {
    readonly accepted: true;
    readonly releasedReservation: DurableDaemonReservationRecord;
  }
  | {
    readonly accepted: false;
    readonly code: DurableDaemonReservationRejectionCode;
    readonly detail: string;
  };

export function decideDaemonReservationRelease(
  input: DecideDaemonReservationReleaseInput
): DurableDaemonReservationReleaseDecision {
  const parsedReservation = durableDaemonReservationRecordSchema.safeParse(
    input.currentReservation
  );
  const parsedClaim = durableDispatchClaimRecordSchema.safeParse(input.claim);
  if (
    !parsedReservation.success ||
    !parsedClaim.success ||
    !isoTimestampSchema.safeParse(input.proposedReleasedAt).success
  ) {
    return Object.freeze({
      accepted: false,
      code: "MALFORMED_RESERVATION_REQUEST",
      detail: "Reservation, claim, or release timestamp failed strict schema validation",
    });
  }
  const reservation = parsedReservation.data;
  const claim = parsedClaim.data;

  if (reservation.state !== "ACTIVE_RESERVED") {
    return Object.freeze({
      accepted: false,
      code: "RESERVATION_NOT_ACTIVE",
      detail: "Daemon reservation is already released",
    });
  }

  if (
    input.releaseTriggeredByElapsedTime === true ||
    input.releaseTriggeredByLostHeartbeat === true
  ) {
    return Object.freeze({
      accepted: false,
      code: "EXPIRY_OR_HEARTBEAT_RELEASE_PROHIBITED",
      detail:
        "Daemon reservation must never expire, be stolen, or be released because of elapsed time or lost heartbeat",
    });
  }

  if (input.releaseTriggeredByProcessRestart === true) {
    return Object.freeze({
      accepted: false,
      code: "RESTART_RELEASE_PROHIBITED",
      detail:
        "Daemon reservation must survive process restarts and cannot be released solely because of a restart",
    });
  }

  if (
    reservation.claimId !== claim.claimId ||
    reservation.sessionId !== claim.sessionId ||
    reservation.daemonServerId !== claim.expectedDaemonServerId ||
    reservation.dispatchAttemptId !== claim.boundaryAttemptId
  ) {
    return Object.freeze({
      accepted: false,
      code: "RESERVATION_BINDING_MISMATCH",
      detail: "Reservation does not match the claim's identity, session, daemon, or boundaryAttemptId",
    });
  }

  const chain = validateDurableEventChain(claim, input.events);
  if (!chain.valid || chain.boundaryEventCount !== 1) {
    return Object.freeze({
      accepted: false,
      code: "RESERVATION_BINDING_MISMATCH",
      detail: "Claim event chain is invalid or lacks the committed boundary event",
    });
  }

  const boundaryEvent = input.events.find(
    (ev) => ev.toStatus === "DISPATCH_BOUNDARY_ENTERED"
  );
  if (
    boundaryEvent === undefined ||
    boundaryEvent.eventId !== reservation.boundaryEventId ||
    boundaryEvent.resultingLockVersion !== reservation.boundaryLockVersion
  ) {
    return Object.freeze({
      accepted: false,
      code: "RESERVATION_BINDING_MISMATCH",
      detail: "Reservation boundaryEventId or boundaryLockVersion does not match the claim's boundary event",
    });
  }

  if (!input.terminalCommitVerified) {
    return Object.freeze({
      accepted: false,
      code: "TERMINAL_COMMIT_NOT_VERIFIED",
      detail: "Daemon reservation cannot be released before the terminal claim transition commit is read-back verified",
    });
  }

  if (
    input.outcomeUncertaintyPersists === true ||
    !isTerminalClaimStatus(claim.status)
  ) {
    return Object.freeze({
      accepted: false,
      code: "UNCERTAIN_OUTCOME_RELEASE_PROHIBITED",
      detail:
        "Daemon reservation cannot be released while the claim is non-terminal or while outcome uncertainty persists",
    });
  }

  if (claim.status === "SUCCEEDED") {
    if (
      input.proposedReleaseReason !== "POST_STATE_VERIFIED_TERMINAL_SETTLED" ||
      input.outcomeEvidence === null ||
      !durableDispatchOutcomeEvidenceSchema.safeParse(input.outcomeEvidence).success ||
      input.outcomeEvidence.category !== "POST_STATE_VERIFIED_SUCCESS" ||
      input.outcomeEvidence.claimId !== claim.claimId ||
      input.outcomeEvidence.dispatchAttemptId !== reservation.dispatchAttemptId
    ) {
      return Object.freeze({
        accepted: false,
        code: "UNCERTAIN_OUTCOME_RELEASE_PROHIBITED",
        detail:
          "Releasing a reservation on SUCCEEDED requires attempt-bound POST_STATE_VERIFIED_SUCCESS evidence and POST_STATE_VERIFIED_TERMINAL_SETTLED reason",
      });
    }
  } else {
    // BLOCKED or FAILED_CONFIRMED post-boundary requires explicit verified operator settlement
    if (
      input.proposedReleaseReason !== "OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED" ||
      input.outcomeEvidence === null ||
      !durableDispatchOutcomeEvidenceSchema.safeParse(input.outcomeEvidence).success ||
      input.outcomeEvidence.category !== "OPERATOR_SETTLED" ||
      input.outcomeEvidence.claimId !== claim.claimId ||
      input.outcomeEvidence.dispatchAttemptId !== reservation.dispatchAttemptId
    ) {
      return Object.freeze({
        accepted: false,
        code: "UNCERTAIN_OUTCOME_RELEASE_PROHIBITED",
        detail:
          "Releasing a post-boundary reservation on BLOCKED or FAILED_CONFIRMED requires attempt-bound OPERATOR_SETTLED evidence and OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED reason",
      });
    }
  }

  if (
    claim.terminalizedAt === null ||
    Date.parse(input.proposedReleasedAt) < Date.parse(reservation.reservedAt) ||
    Date.parse(input.proposedReleasedAt) < Date.parse(claim.terminalizedAt)
  ) {
    return Object.freeze({
      accepted: false,
      code: "RELEASE_CHRONOLOGY_INVALID",
      detail: "proposedReleasedAt cannot precede reservedAt or claim.terminalizedAt",
    });
  }

  const releasedReservation: DurableDaemonReservationRecord = Object.freeze({
    ...reservation,
    state: "RELEASED",
    releasedAt: input.proposedReleasedAt,
    releaseReason: input.proposedReleaseReason,
  });

  return Object.freeze({
    accepted: true,
    releasedReservation,
  });
}

// =========================================================================
// SECTION IV: AUTHORIZATION FRESHNESS — TWO SEPARATE GATES (VI)
// =========================================================================

/** Maximum age of a live authorizer evaluation relative to the gate evaluation time. */
export const AUTHORIZATION_GATE_MAX_VERIFICATION_AGE_MS = 5_000;
/** Maximum wait duration after which any pre-wait verification must be refreshed. */
export const AUTHORIZATION_GATE_MAX_WAIT_DURATION_MS = 5_000;
/** Maximum age of an accepted P3-I1 transition decision before persistence. */
export const TRANSITION_DECISION_MAX_AGE_MS = 5_000;

const PROVISIONING_OPERATIONS: readonly AuthorizedOperationType[] = Object.freeze([
  "CREATE_VOLUME",
  "RUN_CONTAINER",
]);

export type DurableAuthorizationGateStage =
  | "BOUNDARY_PERSISTENCE_GATE"
  | "EXTERNAL_EXECUTION_GATE";

export type DurableLiveAuthoritySource =
  | "TRUSTED_OPERATOR_AUTHORIZER_LIVE_EVALUATION"
  | "CALLER_ASSERTED_BOOLEANS"
  | "HISTORICAL_LEDGER_REFERENCE"
  | "PERSISTED_OUTCOME_EVIDENCE"
  | "VERIFIER_UNAVAILABLE"
  | "VERIFIER_TIMED_OUT";

/**
 * Structured output of a live evaluation by the trusted `OperatorAuthorizer`
 * (or its deterministic test double) performed OUTSIDE any database lock.
 * Distinct from caller-supplied booleans (`DurableAuthorizationRevalidation`)
 * and from historical ledger evidence (`DurableAuthorizationReference`).
 */
export interface DurableLiveAuthorityVerification {
  readonly source: DurableLiveAuthoritySource;
  readonly gateStage: DurableAuthorizationGateStage;
  readonly verificationId: string;
  readonly verifiedAt: string;
  readonly signedGrantDigest: string;
  readonly keyId: string;
  readonly sessionId: string;
  readonly ticketId: string;
  readonly claimId: string;
  readonly dispatchAttemptId: string;
  readonly operationType: AuthorizedOperationType;
  readonly permittedOperations: readonly AuthorizedOperationType[];
  readonly provisioningExpiresAt: string;
  readonly cleanupGracePeriodExpiresAt: string;
  readonly expectedDaemonServerId: string;
  readonly observedDaemonServerId: string;
  readonly observedDockerContext: string;
  readonly observedDockerEndpoint: string;
  readonly targetImmutableImageDigest: string;
  readonly cryptographicSignatureVerified: boolean;
  readonly signerKeyTrusted: boolean;
  readonly revoked: boolean;
  readonly revocationCheckedAt: string;
  readonly verificationPerformedUnderDatabaseLock: boolean;
}

export const durableLiveAuthorityVerificationSchema: z.ZodType<DurableLiveAuthorityVerification> =
  z
    .object({
      source: z.enum([
        "TRUSTED_OPERATOR_AUTHORIZER_LIVE_EVALUATION",
        "CALLER_ASSERTED_BOOLEANS",
        "HISTORICAL_LEDGER_REFERENCE",
        "PERSISTED_OUTCOME_EVIDENCE",
        "VERIFIER_UNAVAILABLE",
        "VERIFIER_TIMED_OUT",
      ]),
      gateStage: z.enum(["BOUNDARY_PERSISTENCE_GATE", "EXTERNAL_EXECUTION_GATE"]),
      verificationId: uuidSchema,
      verifiedAt: isoTimestampSchema,
      signedGrantDigest: sha256HexSchema,
      keyId: z.string().min(8).max(128).regex(/^[a-zA-Z0-9_-]+$/),
      sessionId: uuidSchema,
      ticketId: uuidSchema,
      claimId: uuidSchema,
      dispatchAttemptId: uuidSchema,
      operationType: authorizedOperationTypeSchema,
      permittedOperations: z.array(authorizedOperationTypeSchema).min(1),
      provisioningExpiresAt: isoTimestampSchema,
      cleanupGracePeriodExpiresAt: isoTimestampSchema,
      expectedDaemonServerId: daemonServerIdSchema,
      observedDaemonServerId: daemonServerIdSchema,
      observedDockerContext: z.string().min(1).max(64),
      observedDockerEndpoint: z.string().min(1).max(256),
      targetImmutableImageDigest: z.string().regex(/^sha256:[a-fA-F0-9]{64}$/),
      cryptographicSignatureVerified: z.boolean(),
      signerKeyTrusted: z.boolean(),
      revoked: z.boolean(),
      revocationCheckedAt: isoTimestampSchema,
      verificationPerformedUnderDatabaseLock: z.boolean(),
    })
    .strict();

export type DurableAuthorizationGateFailureCode =
  | "GATE_INPUT_MALFORMED"
  | "EXTERNAL_VERIFICATION_UNDER_DB_LOCK_PROHIBITED"
  | "HISTORICAL_EVIDENCE_MISUSED_AS_AUTHORITY"
  | "UNVERIFIED_CALLER_ATTESTATION_REJECTED"
  | "VERIFIER_UNAVAILABLE_OR_TIMED_OUT"
  | "GATE_STAGE_MISMATCH"
  | "OWNERSHIP_INVALID"
  | "SESSION_LATCHED"
  | "STALE_TRANSITION_DECISION"
  | "WAIT_EXCEEDED_REVERIFICATION_REQUIRED"
  | "VERIFICATION_STALE_OR_FUTURE_DATED"
  | "AUTHORIZATION_REVOKED"
  | "PROVISIONING_WINDOW_EXPIRED"
  | "CLEANUP_WINDOW_EXPIRED"
  | "SIGNATURE_OR_KEY_UNTRUSTED"
  | "IDENTITY_OR_TARGET_BINDING_MISMATCH"
  | "DAEMON_IDENTITY_MISMATCH"
  | "BOUNDARY_COMMIT_NOT_VERIFIED"
  | "DAEMON_RESERVATION_MISSING_OR_MISMATCHED";

export interface DurableAuthorizationGateDecision {
  readonly gateStage: DurableAuthorizationGateStage;
  readonly permitted: boolean;
  readonly failureCodes: readonly DurableAuthorizationGateFailureCode[];
  readonly evaluatedAt: string;
  /**
   * Explicitly distinguishes structural contract verification in pure logic
   * from actual PostgreSQL transaction durability or physical execution.
   */
  readonly proofDistinction: "STRUCTURAL_VERIFICATION_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY";
}

export interface EvaluateBoundaryPersistenceAuthorizationGateInput {
  readonly claim: DurableDispatchClaimRecord;
  readonly ownership: DurableSessionOwnershipRecord | null;
  readonly currentProcessBootId: string;
  readonly sessionLatch: DurableSessionSafetyLatch | null;
  readonly acceptedBoundaryTransitionDecision: DurableAcceptedTransitionDecision;
  readonly decisionProducedAt: string;
  /** Wait start timestamp if the coordinator waited for locks/queues before persisting. */
  readonly waitStartedAt: string | null;
  readonly evaluatedAt: string;
  readonly liveVerification: DurableLiveAuthorityVerification | null;
  /** Optional caller attestation; never sufficient without liveVerification. */
  readonly callerSuppliedAttestation?: DurableAuthorizationRevalidation | null;
  /** Explicit flag if caller tries to rely on historical reference or outcome evidence as authority. */
  readonly historicalArtifactPresentedAsAuthority?:
  | DurableAuthorizationReference
  | DurableDispatchOutcomeEvidence
  | null;
}

function validateCommonGateAuthority(params: {
  readonly expectedStage: DurableAuthorizationGateStage;
  readonly claim: DurableDispatchClaimRecord;
  readonly dispatchAttemptId: string;
  readonly ownership: DurableSessionOwnershipRecord | null;
  readonly currentProcessBootId: string;
  readonly sessionLatch: DurableSessionSafetyLatch | null;
  readonly waitStartedAt: string | null;
  readonly evaluatedAt: string;
  readonly liveVerification: DurableLiveAuthorityVerification | null;
  readonly callerSuppliedAttestation: DurableAuthorizationRevalidation | null | undefined;
  readonly historicalArtifactPresentedAsAuthority:
  | DurableAuthorizationReference
  | DurableDispatchOutcomeEvidence
  | null
  | undefined;
}): DurableAuthorizationGateFailureCode[] {
  const failures: DurableAuthorizationGateFailureCode[] = [];

  if (
    !durableDispatchClaimRecordSchema.safeParse(params.claim).success ||
    !uuidSchema.safeParse(params.dispatchAttemptId).success ||
    !isoTimestampSchema.safeParse(params.evaluatedAt).success ||
    (params.waitStartedAt !== null && !isoTimestampSchema.safeParse(params.waitStartedAt).success)
  ) {
    failures.push("GATE_INPUT_MALFORMED");
    return failures;
  }

  if (
    params.historicalArtifactPresentedAsAuthority !== undefined &&
    params.historicalArtifactPresentedAsAuthority !== null
  ) {
    failures.push("HISTORICAL_EVIDENCE_MISUSED_AS_AUTHORITY");
  }

  if (params.sessionLatch !== null) {
    failures.push("SESSION_LATCHED");
  }

  const ownershipEval = evaluateSessionExecutionOwnership({
    ownership: params.ownership,
    expectedSessionId: params.claim.sessionId,
    expectedDaemonServerId: params.claim.expectedDaemonServerId,
    currentProcessBootId: params.currentProcessBootId,
    sessionLatch: params.sessionLatch,
    intent:
      params.expectedStage === "BOUNDARY_PERSISTENCE_GATE"
        ? "BOUNDARY_ENTRY"
        : "EXTERNAL_EXECUTION",
  });
  if (!ownershipEval.authorized) {
    failures.push(
      ownershipEval.code === "SESSION_LATCHED" ? "SESSION_LATCHED" : "OWNERSHIP_INVALID"
    );
  }

  if (params.liveVerification === null) {
    if (params.callerSuppliedAttestation !== undefined && params.callerSuppliedAttestation !== null) {
      failures.push("UNVERIFIED_CALLER_ATTESTATION_REJECTED");
    } else {
      failures.push("VERIFIER_UNAVAILABLE_OR_TIMED_OUT");
    }
    return failures;
  }

  const parsedVerification = durableLiveAuthorityVerificationSchema.safeParse(
    params.liveVerification
  );
  if (!parsedVerification.success) {
    failures.push("GATE_INPUT_MALFORMED");
    return failures;
  }
  const v = parsedVerification.data;

  if (v.verificationPerformedUnderDatabaseLock) {
    failures.push("EXTERNAL_VERIFICATION_UNDER_DB_LOCK_PROHIBITED");
  }

  if (v.source === "CALLER_ASSERTED_BOOLEANS") {
    failures.push("UNVERIFIED_CALLER_ATTESTATION_REJECTED");
  } else if (
    v.source === "HISTORICAL_LEDGER_REFERENCE" ||
    v.source === "PERSISTED_OUTCOME_EVIDENCE"
  ) {
    failures.push("HISTORICAL_EVIDENCE_MISUSED_AS_AUTHORITY");
  } else if (v.source === "VERIFIER_UNAVAILABLE" || v.source === "VERIFIER_TIMED_OUT") {
    failures.push("VERIFIER_UNAVAILABLE_OR_TIMED_OUT");
  }

  if (v.gateStage !== params.expectedStage) {
    failures.push("GATE_STAGE_MISMATCH");
  }

  const evaluatedAtMs = Date.parse(params.evaluatedAt);
  const verifiedAtMs = Date.parse(v.verifiedAt);
  const revocationCheckedAtMs = Date.parse(v.revocationCheckedAt);

  if (
    verifiedAtMs > evaluatedAtMs ||
    revocationCheckedAtMs > evaluatedAtMs ||
    evaluatedAtMs - verifiedAtMs > AUTHORIZATION_GATE_MAX_VERIFICATION_AGE_MS ||
    evaluatedAtMs - revocationCheckedAtMs > AUTHORIZATION_GATE_MAX_VERIFICATION_AGE_MS
  ) {
    failures.push("VERIFICATION_STALE_OR_FUTURE_DATED");
  }

  if (params.waitStartedAt !== null) {
    const waitStartedMs = Date.parse(params.waitStartedAt);
    if (waitStartedMs > evaluatedAtMs) {
      failures.push("VERIFICATION_STALE_OR_FUTURE_DATED");
    } else if (
      evaluatedAtMs - waitStartedMs > AUTHORIZATION_GATE_MAX_WAIT_DURATION_MS &&
      verifiedAtMs < evaluatedAtMs - AUTHORIZATION_GATE_MAX_VERIFICATION_AGE_MS
    ) {
      failures.push("WAIT_EXCEEDED_REVERIFICATION_REQUIRED");
    } else if (verifiedAtMs < waitStartedMs) {
      failures.push("WAIT_EXCEEDED_REVERIFICATION_REQUIRED");
    }
  }

  if (!v.cryptographicSignatureVerified || !v.signerKeyTrusted) {
    failures.push("SIGNATURE_OR_KEY_UNTRUSTED");
  }

  if (v.revoked) {
    failures.push("AUTHORIZATION_REVOKED");
  }

  const ref = params.claim.authorization;
  if (
    v.signedGrantDigest !== ref.signedGrantDigest ||
    v.keyId !== ref.keyId ||
    v.sessionId !== params.claim.sessionId ||
    v.ticketId !== params.claim.ticketId ||
    v.claimId !== params.claim.claimId ||
    v.dispatchAttemptId !== params.dispatchAttemptId ||
    v.dispatchAttemptId === params.claim.claimId ||
    v.operationType !== params.claim.operationType ||
    !v.permittedOperations.includes(params.claim.operationType) ||
    v.provisioningExpiresAt !== ref.provisioningExpiresAt ||
    v.cleanupGracePeriodExpiresAt !== ref.cleanupGracePeriodExpiresAt ||
    v.targetImmutableImageDigest !== ref.targetImmutableImageDigest
  ) {
    failures.push("IDENTITY_OR_TARGET_BINDING_MISMATCH");
  }

  if (
    v.expectedDaemonServerId !== params.claim.expectedDaemonServerId ||
    v.observedDaemonServerId !== params.claim.expectedDaemonServerId ||
    v.observedDockerContext !== params.claim.expectedDockerContext ||
    v.observedDockerContext !== EXPECTED_DOCKER_CONTEXT ||
    v.observedDockerEndpoint !== params.claim.expectedDockerEndpoint ||
    v.observedDockerEndpoint !== EXPECTED_DOCKER_ENDPOINT
  ) {
    failures.push("DAEMON_IDENTITY_MISMATCH");
  }

  if (
    PROVISIONING_OPERATIONS.includes(params.claim.operationType) &&
    evaluatedAtMs > Date.parse(v.provisioningExpiresAt)
  ) {
    failures.push("PROVISIONING_WINDOW_EXPIRED");
  }

  if (evaluatedAtMs > Date.parse(v.cleanupGracePeriodExpiresAt)) {
    failures.push("CLEANUP_WINDOW_EXPIRED");
  }

  return failures;
}

export function evaluateBoundaryPersistenceAuthorizationGate(
  input: EvaluateBoundaryPersistenceAuthorizationGateInput
): DurableAuthorizationGateDecision {
  const decisionAttemptId =
    input.acceptedBoundaryTransitionDecision.attemptToPersist?.dispatchAttemptId ?? "";
  const failures = validateCommonGateAuthority({
    expectedStage: "BOUNDARY_PERSISTENCE_GATE",
    claim: input.claim,
    dispatchAttemptId: decisionAttemptId,
    ownership: input.ownership,
    currentProcessBootId: input.currentProcessBootId,
    sessionLatch: input.sessionLatch,
    waitStartedAt: input.waitStartedAt,
    evaluatedAt: input.evaluatedAt,
    liveVerification: input.liveVerification,
    callerSuppliedAttestation: input.callerSuppliedAttestation,
    historicalArtifactPresentedAsAuthority: input.historicalArtifactPresentedAsAuthority,
  });

  if (!isoTimestampSchema.safeParse(input.decisionProducedAt).success) {
    failures.push("GATE_INPUT_MALFORMED");
  } else {
    const decisionAgeMs =
      Date.parse(input.evaluatedAt) - Date.parse(input.decisionProducedAt);
    const d = input.acceptedBoundaryTransitionDecision;
    if (
      decisionAgeMs < 0 ||
      decisionAgeMs > TRANSITION_DECISION_MAX_AGE_MS ||
      d.nextRecord.claimId !== input.claim.claimId ||
      d.nextRecord.status !== "DISPATCH_BOUNDARY_ENTERED" ||
      d.nextRecord.lockVersion !== input.claim.lockVersion + 1 ||
      d.event.fromStatus !== input.claim.status ||
      d.attemptToPersist === null
    ) {
      failures.push("STALE_TRANSITION_DECISION");
    }
  }

  const deduped = Array.from(new Set(failures));
  return Object.freeze({
    gateStage: "BOUNDARY_PERSISTENCE_GATE",
    permitted: deduped.length === 0,
    failureCodes: Object.freeze(deduped),
    evaluatedAt: input.evaluatedAt,
    proofDistinction: "STRUCTURAL_VERIFICATION_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
  });
}

export interface EvaluateExternalExecutionAuthorizationGateInput {
  readonly claimAfterBoundaryCommit: DurableDispatchClaimRecord;
  readonly ownership: DurableSessionOwnershipRecord | null;
  readonly currentProcessBootId: string;
  readonly sessionLatch: DurableSessionSafetyLatch | null;
  readonly activeDaemonReservation: DurableDaemonReservationRecord | null;
  readonly boundaryCommitVerification: DurableCommitReadBackEvaluation;
  readonly boundaryCommittedAt: string;
  /** Optional explicit expected boundary event ID to verify against both proof and reservation. */
  readonly expectedBoundaryEventId?: string;
  readonly waitStartedAt: string | null;
  readonly evaluatedAt: string;
  readonly liveVerification: DurableLiveAuthorityVerification | null;
  readonly callerSuppliedAttestation?: DurableAuthorizationRevalidation | null;
  readonly historicalArtifactPresentedAsAuthority?:
  | DurableAuthorizationReference
  | DurableDispatchOutcomeEvidence
  | null;
  /** True if caller attempts to authorize execution using only the earlier boundary decision. */
  readonly relySolelyOnPriorTransitionDecision?: boolean;
}

export function evaluateExternalExecutionAuthorizationGate(
  input: EvaluateExternalExecutionAuthorizationGateInput
): DurableAuthorizationGateDecision {
  const attemptId = input.claimAfterBoundaryCommit.boundaryAttemptId ?? "";
  const failures = validateCommonGateAuthority({
    expectedStage: "EXTERNAL_EXECUTION_GATE",
    claim: input.claimAfterBoundaryCommit,
    dispatchAttemptId: attemptId,
    ownership: input.ownership,
    currentProcessBootId: input.currentProcessBootId,
    sessionLatch: input.sessionLatch,
    waitStartedAt: input.waitStartedAt,
    evaluatedAt: input.evaluatedAt,
    liveVerification: input.liveVerification,
    callerSuppliedAttestation: input.callerSuppliedAttestation,
    historicalArtifactPresentedAsAuthority: input.historicalArtifactPresentedAsAuthority,
  });

  if (input.relySolelyOnPriorTransitionDecision === true) {
    failures.push("STALE_TRANSITION_DECISION");
  }

  const parsedReservation =
    input.activeDaemonReservation !== null
      ? durableDaemonReservationRecordSchema.safeParse(input.activeDaemonReservation)
      : null;

  const validReservation =
    parsedReservation !== null && parsedReservation.success ? parsedReservation.data : null;

  if (
    validReservation === null ||
    validReservation.state !== "ACTIVE_RESERVED" ||
    validReservation.daemonServerId !== input.claimAfterBoundaryCommit.expectedDaemonServerId ||
    validReservation.sessionId !== input.claimAfterBoundaryCommit.sessionId ||
    validReservation.claimId !== input.claimAfterBoundaryCommit.claimId ||
    validReservation.dispatchAttemptId !== input.claimAfterBoundaryCommit.boundaryAttemptId ||
    validReservation.ownerBootId !== input.currentProcessBootId ||
    validReservation.boundaryLockVersion !== input.claimAfterBoundaryCommit.lockVersion ||
    validReservation.reservedAt !== input.claimAfterBoundaryCommit.boundaryEnteredAt ||
    (input.expectedBoundaryEventId !== undefined &&
      validReservation.boundaryEventId !== input.expectedBoundaryEventId)
  ) {
    failures.push("DAEMON_RESERVATION_MISSING_OR_MISMATCHED");
  }

  if (
    input.claimAfterBoundaryCommit.status !== "DISPATCH_BOUNDARY_ENTERED" ||
    input.claimAfterBoundaryCommit.boundaryAttemptId === null ||
    input.claimAfterBoundaryCommit.boundaryEnteredAt === null ||
    !isoTimestampSchema.safeParse(input.boundaryCommittedAt).success
  ) {
    failures.push("BOUNDARY_COMMIT_NOT_VERIFIED");
  } else {
    const v = input.boundaryCommitVerification;
    const parsedBinding =
      v.verifiedTransition !== null
        ? durableVerifiedTransitionBindingSchema.safeParse(v.verifiedTransition)
        : null;
    const vt = parsedBinding !== null && parsedBinding.success ? parsedBinding.data : null;

    // Gate B MUST require a verified transition binding specifically for
    // CLAIMED -> DISPATCH_BOUNDARY_ENTERED that matches the claim, attempt,
    // daemon reservation, and boundaryEventId. Admission proofs (UNCLAIMED -> CLAIMED)
    // or proofs for any other claim/attempt/event/reservation are rejected.
    if (
      v.status !== "POST_COMMIT_READ_BACK_VERIFIED" ||
      !v.earlierCommitProven ||
      v.provesPhysicalDurabilityInMockTests !== false ||
      v.claimId !== input.claimAfterBoundaryCommit.claimId ||
      vt === null ||
      vt.claimId !== input.claimAfterBoundaryCommit.claimId ||
      vt.sessionId !== input.claimAfterBoundaryCommit.sessionId ||
      vt.daemonServerId !== input.claimAfterBoundaryCommit.expectedDaemonServerId ||
      vt.fromStatus !== "CLAIMED" ||
      vt.toStatus !== "DISPATCH_BOUNDARY_ENTERED" ||
      vt.eventSequence < 2 ||
      vt.resultingLockVersion !== input.claimAfterBoundaryCommit.lockVersion ||
      vt.occurredAt !== input.claimAfterBoundaryCommit.boundaryEnteredAt ||
      vt.occurredAt !== input.boundaryCommittedAt ||
      vt.dispatchAttemptId === null ||
      vt.dispatchAttemptId !== input.claimAfterBoundaryCommit.boundaryAttemptId ||
      vt.boundaryEventId === null ||
      vt.boundaryEventId !== vt.eventId ||
      vt.daemonReservationId === null ||
      (input.expectedBoundaryEventId !== undefined &&
        (vt.eventId !== input.expectedBoundaryEventId ||
          vt.boundaryEventId !== input.expectedBoundaryEventId)) ||
      validReservation === null ||
      vt.daemonReservationId !== validReservation.reservationId ||
      vt.boundaryEventId !== validReservation.boundaryEventId ||
      vt.eventId !== validReservation.boundaryEventId ||
      vt.dispatchAttemptId !== validReservation.dispatchAttemptId ||
      vt.resultingLockVersion !== validReservation.boundaryLockVersion
    ) {
      failures.push("BOUNDARY_COMMIT_NOT_VERIFIED");
    }

    const postBoundaryAgeMs =
      Date.parse(input.evaluatedAt) - Date.parse(input.boundaryCommittedAt);
    if (postBoundaryAgeMs < 0 || postBoundaryAgeMs > AUTHORIZATION_GATE_MAX_WAIT_DURATION_MS) {
      failures.push("WAIT_EXCEEDED_REVERIFICATION_REQUIRED");
    }

    if (
      input.liveVerification !== null &&
      isoTimestampSchema.safeParse(input.liveVerification.verifiedAt).success &&
      Date.parse(input.liveVerification.verifiedAt) < Date.parse(input.boundaryCommittedAt)
    ) {
      failures.push("STALE_TRANSITION_DECISION");
    }
  }

  const deduped = Array.from(new Set(failures));
  return Object.freeze({
    gateStage: "EXTERNAL_EXECUTION_GATE",
    permitted: deduped.length === 0,
    failureCodes: Object.freeze(deduped),
    evaluatedAt: input.evaluatedAt,
    proofDistinction: "STRUCTURAL_VERIFICATION_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
  });
}

// =========================================================================
// SECTION V: TRANSACTIONAL COORDINATION & LOCK ORDER (VII)
// =========================================================================

export const DURABLE_COORDINATION_LOCK_ORDER = Object.freeze([
  "DAEMON",
  "SESSION",
  "CLAIM",
  "RELATED_RECORDS",
] as const);

export type DurableCoordinationLockLevel =
  (typeof DURABLE_COORDINATION_LOCK_ORDER)[number];

export type DurableSessionLockAnchorKind =
  | "COMMITTED_SESSION_OWNERSHIP_ROW"
  | "INITIAL_SESSION_OWNERSHIP_UNIQUE_INSERT_UNDER_DAEMON_ANCHOR"
  | "MISSING_LATCH_ROW_NON_ANCHOR"
  | "UNCOMMITTED_IN_MEMORY_STATE";

export interface DurableLockAcquisitionStep {
  readonly level: DurableCoordinationLockLevel;
  readonly targetIdentity: string;
  readonly sessionAnchorKind?: DurableSessionLockAnchorKind;
}

export type DurableLockOrderValidation =
  | {
    readonly valid: true;
    readonly acquiredOrder: readonly DurableCoordinationLockLevel[];
  }
  | {
    readonly valid: false;
    readonly code:
    | "EMPTY_LOCK_SEQUENCE"
    | "OUT_OF_ORDER_LOCK_ACQUISITION"
    | "DUPLICATE_LOCK_LEVEL"
    | "MISSING_PREREQUISITE_LOCK_LEVEL"
    | "MISSING_LATCH_ROW_NOT_ADEQUATE_ANCHOR"
    | "COMMITTED_OWNERSHIP_ROW_REQUIRED_FOR_SUBSEQUENT_OPERATION";
    readonly detail: string;
  };

/**
 * Validates lock ordering for subsequent session operations (claim admission,
 * boundary entry, post-boundary transitions), which MUST anchor on an already
 * committed session ownership row (`COMMITTED_SESSION_OWNERSHIP_ROW`).
 */
export function validateCoordinationLockOrder(
  steps: readonly DurableLockAcquisitionStep[]
): DurableLockOrderValidation {
  if (steps.length === 0) {
    return Object.freeze({
      valid: false,
      code: "EMPTY_LOCK_SEQUENCE",
      detail: "At least one canonical lock acquisition step is required",
    });
  }

  const seenLevels = new Set<DurableCoordinationLockLevel>();
  let lastIndex = -1;

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step === undefined || step.targetIdentity.trim().length === 0) {
      return Object.freeze({
        valid: false,
        code: "EMPTY_LOCK_SEQUENCE",
        detail: "Lock acquisition step has blank targetIdentity",
      });
    }

    if (step.level === "SESSION") {
      if (
        step.sessionAnchorKind === "MISSING_LATCH_ROW_NON_ANCHOR" ||
        step.sessionAnchorKind === "UNCOMMITTED_IN_MEMORY_STATE"
      ) {
        return Object.freeze({
          valid: false,
          code: "MISSING_LATCH_ROW_NOT_ADEQUATE_ANCHOR",
          detail:
            "A missing session latch row or uncommitted in-memory state is never an adequate session locking anchor; lock the committed session ownership row",
        });
      }
      if (step.sessionAnchorKind !== "COMMITTED_SESSION_OWNERSHIP_ROW") {
        return Object.freeze({
          valid: false,
          code: "COMMITTED_OWNERSHIP_ROW_REQUIRED_FOR_SUBSEQUENT_OPERATION",
          detail:
            "Subsequent session operations must explicitly specify COMMITTED_SESSION_OWNERSHIP_ROW on the SESSION lock step",
        });
      }
    }

    const currentIndex = DURABLE_COORDINATION_LOCK_ORDER.indexOf(step.level);
    if (seenLevels.has(step.level)) {
      return Object.freeze({
        valid: false,
        code: "DUPLICATE_LOCK_LEVEL",
        detail: `Duplicate lock acquisition at level ${step.level}`,
      });
    }
    if (currentIndex < lastIndex) {
      return Object.freeze({
        valid: false,
        code: "OUT_OF_ORDER_LOCK_ACQUISITION",
        detail: `Lock level ${step.level} acquired out of canonical order (must follow DAEMON -> SESSION -> CLAIM -> RELATED_RECORDS)`,
      });
    }
    if (currentIndex > lastIndex + 1) {
      return Object.freeze({
        valid: false,
        code: "MISSING_PREREQUISITE_LOCK_LEVEL",
        detail: `Lock level ${step.level} acquired without first locking prerequisite outer level ${DURABLE_COORDINATION_LOCK_ORDER[lastIndex + 1]}`,
      });
    }
    seenLevels.add(step.level);
    lastIndex = currentIndex;
  }

  return Object.freeze({
    valid: true,
    acquiredOrder: Object.freeze(steps.map((s) => s.level)),
  });
}

/**
 * Validates lock ordering for the FIRST session ownership registration, before
 * a committed session ownership row exists. Coordinates on the stable `DAEMON`
 * anchor followed by `SESSION` with explicit
 * `INITIAL_SESSION_OWNERSHIP_UNIQUE_INSERT_UNDER_DAEMON_ANCHOR`.
 */
export function validateInitialOwnershipRegistrationLockOrder(
  steps: readonly DurableLockAcquisitionStep[]
): DurableLockOrderValidation {
  if (steps.length !== 2) {
    return Object.freeze({
      valid: false,
      code: "EMPTY_LOCK_SEQUENCE",
      detail:
        "Initial ownership registration requires locking DAEMON followed by SESSION with INITIAL_SESSION_OWNERSHIP_UNIQUE_INSERT_UNDER_DAEMON_ANCHOR",
    });
  }

  const first = steps[0];
  if (first === undefined || first.level !== "DAEMON" || first.targetIdentity.trim().length === 0) {
    return Object.freeze({
      valid: false,
      code: "MISSING_PREREQUISITE_LOCK_LEVEL",
      detail: "Initial ownership registration must coordinate using the stable DAEMON anchor first",
    });
  }

  const second = steps[1];
  if (second === undefined || second.targetIdentity.trim().length === 0) {
    return Object.freeze({
      valid: false,
      code: "EMPTY_LOCK_SEQUENCE",
      detail: "Second lock step has blank targetIdentity",
    });
  }
  if (second.level === "DAEMON") {
    return Object.freeze({
      valid: false,
      code: "DUPLICATE_LOCK_LEVEL",
      detail: "Duplicate DAEMON lock level",
    });
  }
  if (second.level !== "SESSION") {
    return Object.freeze({
      valid: false,
      code: "MISSING_PREREQUISITE_LOCK_LEVEL",
      detail: "Initial ownership registration may only acquire DAEMON -> SESSION",
    });
  }
  if (
    second.sessionAnchorKind !==
    "INITIAL_SESSION_OWNERSHIP_UNIQUE_INSERT_UNDER_DAEMON_ANCHOR"
  ) {
    return Object.freeze({
      valid: false,
      code: "MISSING_LATCH_ROW_NOT_ADEQUATE_ANCHOR",
      detail:
        "Initial ownership registration SESSION step must explicitly use INITIAL_SESSION_OWNERSHIP_UNIQUE_INSERT_UNDER_DAEMON_ANCHOR",
    });
  }

  return Object.freeze({
    valid: true,
    acquiredOrder: Object.freeze(steps.map((s) => s.level)),
  });
}

export type DurableCoordinatedAtomicWrite =
  | DurableAtomicWrite
  | "SESSION_OWNERSHIP_INSERT_UNIQUE"
  | "DAEMON_RESERVATION_ACQUIRE"
  | "DAEMON_RESERVATION_RELEASE";

export type DurableWorkflowLockAnchorRequirement =
  | "STABLE_DAEMON_ANCHOR_AND_SESSION_UNIQUE_CONSTRAINT"
  | "COMMITTED_SESSION_OWNERSHIP_ROW";

export interface DurableTransactionalCoordinationRequirement {
  readonly workflow:
  | "SESSION_OWNERSHIP_REGISTRATION"
  | "CLAIM_ADMISSION"
  | "BOUNDARY_ENTRY"
  | "POST_BOUNDARY_UNCERTAINTY_OR_TERMINAL";
  readonly requiredLockOrder: readonly DurableCoordinationLockLevel[];
  readonly requiredAtomicWrites: readonly DurableCoordinatedAtomicWrite[];
  readonly sessionAnchorRequirement: DurableWorkflowLockAnchorRequirement;
  readonly requiresPostCommitReadBackVerification: true;
  readonly grantsExecutionAuthorityBeforeVerification: false;
  readonly automaticRetryAfterUncertainBoundaryPermitted: false;
}

export const DURABLE_TRANSACTIONAL_COORDINATION_REQUIREMENTS: readonly DurableTransactionalCoordinationRequirement[] =
  Object.freeze([
    {
      workflow: "SESSION_OWNERSHIP_REGISTRATION",
      requiredLockOrder: Object.freeze(["DAEMON", "SESSION"] as const),
      requiredAtomicWrites: Object.freeze(["SESSION_OWNERSHIP_INSERT_UNIQUE"] as const),
      sessionAnchorRequirement: "STABLE_DAEMON_ANCHOR_AND_SESSION_UNIQUE_CONSTRAINT",
      requiresPostCommitReadBackVerification: true,
      grantsExecutionAuthorityBeforeVerification: false,
      automaticRetryAfterUncertainBoundaryPermitted: false,
    },
    {
      workflow: "CLAIM_ADMISSION",
      requiredLockOrder: Object.freeze(["DAEMON", "SESSION", "CLAIM", "RELATED_RECORDS"] as const),
      requiredAtomicWrites: Object.freeze([
        "CLAIM_ROW_INSERT_UNIQUE",
        "TRANSITION_EVENT_APPEND",
      ] as const),
      sessionAnchorRequirement: "COMMITTED_SESSION_OWNERSHIP_ROW",
      requiresPostCommitReadBackVerification: true,
      grantsExecutionAuthorityBeforeVerification: false,
      automaticRetryAfterUncertainBoundaryPermitted: false,
    },
    {
      workflow: "BOUNDARY_ENTRY",
      requiredLockOrder: Object.freeze(["DAEMON", "SESSION", "CLAIM", "RELATED_RECORDS"] as const),
      requiredAtomicWrites: Object.freeze([
        "CLAIM_ROW_CAS",
        "TRANSITION_EVENT_APPEND",
        "DISPATCH_ATTEMPT_IDENTITY",
        "DAEMON_RESERVATION_ACQUIRE",
      ] as const),
      sessionAnchorRequirement: "COMMITTED_SESSION_OWNERSHIP_ROW",
      requiresPostCommitReadBackVerification: true,
      grantsExecutionAuthorityBeforeVerification: false,
      automaticRetryAfterUncertainBoundaryPermitted: false,
    },
    {
      workflow: "POST_BOUNDARY_UNCERTAINTY_OR_TERMINAL",
      requiredLockOrder: Object.freeze(["DAEMON", "SESSION", "CLAIM", "RELATED_RECORDS"] as const),
      requiredAtomicWrites: Object.freeze([
        "CLAIM_ROW_CAS",
        "TRANSITION_EVENT_APPEND",
      ] as const),
      sessionAnchorRequirement: "COMMITTED_SESSION_OWNERSHIP_ROW",
      requiresPostCommitReadBackVerification: true,
      grantsExecutionAuthorityBeforeVerification: false,
      automaticRetryAfterUncertainBoundaryPermitted: false,
    },
  ]);

export interface EvaluateCoordinatedClaimAdmissionInput {
  readonly candidate: DurableDispatchClaimRecord;
  readonly initialEventId: string;
  readonly ownership: DurableSessionOwnershipRecord | null;
  readonly currentProcessBootId: string;
  readonly activeDaemonReservation: DurableDaemonReservationRecord | null;
  readonly admissionSnapshot: DurableClaimAdmissionSnapshot;
  readonly lockSteps: readonly DurableLockAcquisitionStep[];
}

export type DurableCoordinatedClaimAdmissionDecision =
  | {
    readonly accepted: true;
    readonly record: DurableDispatchClaimRecord;
    readonly initialEvent: DurableDispatchTransitionEvent;
    readonly requiredAtomicWrites: readonly DurableCoordinatedAtomicWrite[];
  }
  | {
    readonly accepted: false;
    readonly code:
    | "LOCK_ORDER_INVALID"
    | "OWNERSHIP_REJECTED"
    | "SESSION_LATCHED"
    | "DAEMON_RESERVATION_CONFLICT"
    | "P3_I1_ADMISSION_REJECTED";
    readonly detail: string;
  };

export function evaluateCoordinatedClaimAdmission(
  input: EvaluateCoordinatedClaimAdmissionInput
): DurableCoordinatedClaimAdmissionDecision {
  const lockCheck = validateCoordinationLockOrder(input.lockSteps);
  if (
    !lockCheck.valid ||
    lockCheck.acquiredOrder.length !== DURABLE_COORDINATION_LOCK_ORDER.length
  ) {
    return Object.freeze({
      accepted: false,
      code: "LOCK_ORDER_INVALID",
      detail: lockCheck.valid
        ? "Claim admission requires full DAEMON -> SESSION -> CLAIM -> RELATED_RECORDS lock order"
        : lockCheck.detail,
    });
  }

  const daemonLockStep = input.lockSteps.find((s) => s.level === "DAEMON");
  const sessionLockStep = input.lockSteps.find((s) => s.level === "SESSION");
  if (
    daemonLockStep === undefined ||
    daemonLockStep.targetIdentity !== input.candidate.expectedDaemonServerId ||
    sessionLockStep === undefined ||
    sessionLockStep.targetIdentity !== input.candidate.sessionId
  ) {
    return Object.freeze({
      accepted: false,
      code: "LOCK_ORDER_INVALID",
      detail:
        "Claim admission lock steps must bind DAEMON targetIdentity to candidate.expectedDaemonServerId and SESSION targetIdentity to candidate.sessionId",
    });
  }

  if (input.admissionSnapshot.sessionLatch !== null) {
    return Object.freeze({
      accepted: false,
      code: "SESSION_LATCHED",
      detail: "Session latch active under session lock; claim admission prohibited",
    });
  }

  const ownershipEval = evaluateSessionExecutionOwnership({
    ownership: input.ownership,
    expectedSessionId: input.candidate.sessionId,
    expectedDaemonServerId: input.candidate.expectedDaemonServerId,
    currentProcessBootId: input.currentProcessBootId,
    sessionLatch: input.admissionSnapshot.sessionLatch,
    intent: "CLAIM_ADMISSION",
  });
  if (!ownershipEval.authorized) {
    return Object.freeze({
      accepted: false,
      code:
        ownershipEval.code === "SESSION_LATCHED"
          ? "SESSION_LATCHED"
          : "OWNERSHIP_REJECTED",
      detail: ownershipEval.detail,
    });
  }

  if (
    input.activeDaemonReservation !== null &&
    input.activeDaemonReservation.state === "ACTIVE_RESERVED" &&
    input.activeDaemonReservation.daemonServerId === input.candidate.expectedDaemonServerId
  ) {
    return Object.freeze({
      accepted: false,
      code: "DAEMON_RESERVATION_CONFLICT",
      detail:
        "Target daemon already has an active unresolved post-boundary reservation",
    });
  }

  const p3i1Decision = decideDurableClaimAdmission({
    candidate: input.candidate,
    initialEventId: input.initialEventId,
    snapshot: input.admissionSnapshot,
  });
  if (!p3i1Decision.accepted) {
    return Object.freeze({
      accepted: false,
      code:
        p3i1Decision.code === "SESSION_LATCHED"
          ? "SESSION_LATCHED"
          : "P3_I1_ADMISSION_REJECTED",
      detail: `${p3i1Decision.code}: ${p3i1Decision.detail}`,
    });
  }

  return Object.freeze({
    accepted: true,
    record: p3i1Decision.record,
    initialEvent: p3i1Decision.initialEvent,
    requiredAtomicWrites: Object.freeze([
      "CLAIM_ROW_INSERT_UNIQUE",
      "TRANSITION_EVENT_APPEND",
    ] as const),
  });
}

// =========================================================================
// SECTION VI: COMMIT AND READ-BACK VERIFICATION (VIII)
// =========================================================================

export type DurableCommitReadBackStatus =
  | "COMMIT_ACKNOWLEDGED_UNVERIFIED"
  | "POST_COMMIT_READ_BACK_VERIFIED"
  | "COMMIT_OUTCOME_UNKNOWN"
  | "CONFIRMED_ROLLBACK"
  | "READ_UNAVAILABLE"
  | "INCONSISTENT_RELATED_RECORDS"
  | "CONCURRENT_LATER_VALID_TRANSITION_OBSERVED";

/**
 * Explicit typed binding between a read-back commit verification and the exact
 * transition + companion records verified. Prevents an admission proof
 * (`UNCLAIMED -> CLAIMED`) or a proof for another claim/attempt/event from
 * ever being accepted as a boundary proof (`CLAIMED -> DISPATCH_BOUNDARY_ENTERED`).
 */
export interface DurableVerifiedTransitionBinding {
  readonly claimId: string;
  readonly sessionId: string;
  readonly daemonServerId: string;
  readonly eventId: string;
  readonly eventSequence: number;
  readonly resultingLockVersion: number;
  readonly fromStatus: DispatchClaimStatus;
  readonly toStatus: DispatchClaimStatus;
  readonly occurredAt: string;
  readonly dispatchAttemptId: string | null;
  readonly daemonReservationId: string | null;
  readonly boundaryEventId: string | null;
  readonly verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY";
}

export const durableVerifiedTransitionBindingSchema: z.ZodType<DurableVerifiedTransitionBinding> =
  z
    .object({
      claimId: uuidSchema,
      sessionId: uuidSchema,
      daemonServerId: daemonServerIdSchema,
      eventId: uuidSchema,
      eventSequence: z.number().int().min(1),
      resultingLockVersion: z.number().int().min(1),
      fromStatus: dispatchClaimStatusSchema,
      toStatus: dispatchClaimStatusSchema,
      occurredAt: isoTimestampSchema,
      dispatchAttemptId: uuidSchema.nullable(),
      daemonReservationId: uuidSchema.nullable(),
      boundaryEventId: uuidSchema.nullable(),
      verificationScope: z.literal(
        "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY"
      ),
    })
    .strict();

export interface DurableExpectedCommitBundle {
  readonly claimId: string;
  readonly expectedEventId: string;
  readonly expectedSequence: number;
  readonly expectedFromStatus: DispatchClaimStatus;
  readonly expectedToStatus: DispatchClaimStatus;
  readonly expectedLockVersion: number;
  readonly expectedAttempt: DurableDispatchAttemptIdentity | null;
  readonly expectedDaemonReservation: DurableDaemonReservationRecord | null;
  readonly expectedOutcomeEvidence: DurableDispatchOutcomeEvidence | null;
  readonly expectedSessionLatchRequired: boolean;
  /** Optional explicit ownerBootId to cross-check against reservation. */
  readonly expectedOwnerBootId?: string;
}

export type DurableDriverCommitTransportOutcome =
  | "DRIVER_COMMIT_ACKNOWLEDGED"
  | "DRIVER_COMMIT_OUTCOME_UNKNOWN"
  | "DRIVER_CONFIRMED_ROLLBACK";

export interface EvaluateCommitReadBackInput {
  readonly expected: DurableExpectedCommitBundle;
  readonly transportOutcome: DurableDriverCommitTransportOutcome;
  /** Null when post-commit read-back has not yet been executed. */
  readonly postCommitReadBack:
  | {
    readonly readResult: DurableReadResult<DurableClaimReadModel | null>;
    readonly observedDaemonReservation: DurableDaemonReservationRecord | null;
  }
  | null;
}

export interface DurableCommitReadBackEvaluation {
  readonly claimId: string;
  readonly status: DurableCommitReadBackStatus;
  /**
   * True when the expected transition event and all of its mandatory atomic
   * companion records are proven committed — including when a concurrent later
   * valid P1 transition advanced the claim row further.
   */
  readonly earlierCommitProven: boolean;
  /**
   * Non-null only when `earlierCommitProven === true`. Binds the exact verified
   * transition identity, attempt, daemon reservation, and boundary event.
   */
  readonly verifiedTransition: DurableVerifiedTransitionBinding | null;
  readonly sessionLatchRequired: boolean;
  readonly operatorReviewRequired: boolean;
  readonly detail: string;
  readonly provesPhysicalDurabilityInMockTests: false;
}

/**
 * Complete field-by-field structural equality check for `DurableDispatchOutcomeEvidence`.
 * Rejects any altered exit code, digest, diagnostic, category, failureKind,
 * verifiedResourceId, timestamp, or provenance boolean.
 */
function outcomeEvidenceRecordsMatchCompletely(
  observed: DurableDispatchOutcomeEvidence,
  expected: DurableDispatchOutcomeEvidence
): boolean {
  return (
    observed.claimId === expected.claimId &&
    observed.dispatchAttemptId === expected.dispatchAttemptId &&
    observed.category === expected.category &&
    observed.failureKind === expected.failureKind &&
    observed.rawExitCode === expected.rawExitCode &&
    observed.rawStdoutDigest === expected.rawStdoutDigest &&
    observed.sanitizedDiagnostic === expected.sanitizedDiagnostic &&
    observed.postInspectionDigest === expected.postInspectionDigest &&
    observed.verifiedResourceId === expected.verifiedResourceId &&
    observed.recordedAt === expected.recordedAt &&
    observed.mockDerived === expected.mockDerived &&
    observed.physicalOutcomeAssertedByProducer === expected.physicalOutcomeAssertedByProducer
  );
}

export function evaluateCommitReadBackVerification(
  input: EvaluateCommitReadBackInput
): DurableCommitReadBackEvaluation {
  const { expected, transportOutcome, postCommitReadBack } = input;
  const postBoundary =
    expected.expectedToStatus === "DISPATCH_BOUNDARY_ENTERED" ||
    expected.expectedToStatus === "OUTCOME_UNKNOWN" ||
    expected.expectedFromStatus === "DISPATCH_BOUNDARY_ENTERED" ||
    expected.expectedFromStatus === "OUTCOME_UNKNOWN";

  const makeResult = (
    status: DurableCommitReadBackStatus,
    earlierCommitProven: boolean,
    verifiedTransition: DurableVerifiedTransitionBinding | null,
    sessionLatchRequired: boolean,
    operatorReviewRequired: boolean,
    detail: string
  ): DurableCommitReadBackEvaluation =>
    Object.freeze({
      claimId: expected.claimId,
      status,
      earlierCommitProven,
      verifiedTransition,
      sessionLatchRequired,
      operatorReviewRequired,
      detail,
      provesPhysicalDurabilityInMockTests: false,
    });

  if (
    !uuidSchema.safeParse(expected.claimId).success ||
    !uuidSchema.safeParse(expected.expectedEventId).success ||
    !Number.isInteger(expected.expectedSequence) ||
    expected.expectedSequence < 1 ||
    !Number.isInteger(expected.expectedLockVersion) ||
    expected.expectedLockVersion < 1 ||
    (expected.expectedOwnerBootId !== undefined &&
      !uuidSchema.safeParse(expected.expectedOwnerBootId).success)
  ) {
    return makeResult(
      "INCONSISTENT_RELATED_RECORDS",
      false,
      null,
      true,
      true,
      "Expected commit bundle header fields are malformed"
    );
  }

  if (transportOutcome === "DRIVER_CONFIRMED_ROLLBACK") {
    return makeResult(
      "CONFIRMED_ROLLBACK",
      false,
      null,
      postBoundary,
      postBoundary,
      "Database driver confirmed transaction rollback before commit"
    );
  }

  if (transportOutcome === "DRIVER_COMMIT_OUTCOME_UNKNOWN") {
    if (postCommitReadBack === null) {
      return makeResult(
        "COMMIT_OUTCOME_UNKNOWN",
        false,
        null,
        true,
        true,
        "Commit transport outcome is unknown and no read-back was completed"
      );
    }
  }

  if (postCommitReadBack === null) {
    return makeResult(
      "COMMIT_ACKNOWLEDGED_UNVERIFIED",
      false,
      null,
      postBoundary,
      postBoundary,
      "Driver acknowledged commit, but post-commit read-back verification has not been performed"
    );
  }

  const { readResult, observedDaemonReservation } = postCommitReadBack;
  if (readResult.kind === "READ_UNAVAILABLE") {
    return makeResult(
      "READ_UNAVAILABLE",
      false,
      null,
      true,
      true,
      "Post-commit read-back failed because storage read was unavailable"
    );
  }

  if (readResult.kind === "INCONSISTENT_STATE" || readResult.value === null) {
    return makeResult(
      "INCONSISTENT_RELATED_RECORDS",
      false,
      null,
      true,
      true,
      readResult.kind === "INCONSISTENT_STATE"
        ? readResult.detail
        : "Post-commit read-back found no claim row after commit"
    );
  }

  const readModel = readResult.value;
  if (
    !durableDispatchClaimRecordSchema.safeParse(readModel.claim).success ||
    readModel.claim.claimId !== expected.claimId
  ) {
    return makeResult(
      "INCONSISTENT_RELATED_RECORDS",
      false,
      null,
      true,
      true,
      "Read-back claim record failed strict schema validation or claimId mismatched"
    );
  }

  const chainValidation = validateDurableEventChain(readModel.claim, readModel.events);
  if (!chainValidation.valid) {
    return makeResult(
      "INCONSISTENT_RELATED_RECORDS",
      false,
      null,
      true,
      true,
      `Read-back event chain invalid: ${chainValidation.code} (${chainValidation.detail})`
    );
  }

  // Locate the expected event at expectedSequence
  const matchingEvent = readModel.events.find(
    (ev) => ev.sequence === expected.expectedSequence
  );
  if (
    matchingEvent === undefined ||
    matchingEvent.eventId !== expected.expectedEventId ||
    matchingEvent.claimId !== expected.claimId ||
    matchingEvent.fromStatus !== expected.expectedFromStatus ||
    matchingEvent.toStatus !== expected.expectedToStatus ||
    matchingEvent.resultingLockVersion !== expected.expectedLockVersion
  ) {
    return makeResult(
      "INCONSISTENT_RELATED_RECORDS",
      false,
      null,
      true,
      true,
      "Expected transition event is missing or mismatched at its sequence position in read-back"
    );
  }

  // =========================================================================
  // A. EXPECTED TRANSITION COMMIT EXPECTATIONS
  // =========================================================================
  const isBoundaryEntryTransition =
    expected.expectedToStatus === "DISPATCH_BOUNDARY_ENTERED";
  const isSucceededTransition = expected.expectedToStatus === "SUCCEEDED";
  const eventsUpToExpected = readModel.events.filter(
    (ev) => ev.sequence <= expected.expectedSequence
  );
  const boundaryEventInExpectedPrefix = eventsUpToExpected.find(
    (ev) => ev.toStatus === "DISPATCH_BOUNDARY_ENTERED"
  );
  const expectedCrossedBoundary =
    isBoundaryEntryTransition || boundaryEventInExpectedPrefix !== undefined;

  if (!expectedCrossedBoundary) {
    if (
      expected.expectedAttempt !== null ||
      expected.expectedDaemonReservation !== null ||
      expected.expectedOutcomeEvidence !== null
    ) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "Pre-boundary expected transition cannot specify expectedAttempt, expectedDaemonReservation, or expectedOutcomeEvidence"
      );
    }
  }

  if (isBoundaryEntryTransition) {
    if (expected.expectedAttempt === null) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "DISPATCH_BOUNDARY_ENTERED requires an expectedAttempt in the commit verification bundle; omitting expectedAttempt cannot bypass verification"
      );
    }
    if (expected.expectedDaemonReservation === null) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "DISPATCH_BOUNDARY_ENTERED requires an expectedDaemonReservation in the commit verification bundle; omitting expectedDaemonReservation cannot bypass verification"
      );
    }
  }

  if (isSucceededTransition && expected.expectedOutcomeEvidence === null) {
    return makeResult(
      "INCONSISTENT_RELATED_RECORDS",
      false,
      null,
      true,
      true,
      "SUCCEEDED transition requires expectedOutcomeEvidence in the commit verification bundle"
    );
  }

  // =========================================================================
  // B & C. COMPLETE OBSERVED HISTORY AND CURRENT-STATE COMPANION VALIDATION
  // =========================================================================
  const observedBoundaryEvent = readModel.events.find(
    (ev) => ev.toStatus === "DISPATCH_BOUNDARY_ENTERED"
  );
  const observedHistoryCrossedBoundary =
    observedBoundaryEvent !== undefined ||
    readModel.claim.boundaryEnteredAt !== null ||
    readModel.claim.boundaryAttemptId !== null;

  const recoverySnapshot = buildRecoverySnapshotFromReadModel(
    readModel,
    !observedHistoryCrossedBoundary &&
    readModel.commitCertainty === "COMMIT_VERIFIED" &&
    readModel.attempt === null,
    false
  );
  const recoveryCheck = classifyDurableCrashRecovery(recoverySnapshot);
  if (
    recoveryCheck.code === "RECOVERY_SNAPSHOT_INCONSISTENT" ||
    recoveryCheck.code === "CORRUPT_OR_UNKNOWN_CLAIM_STATE" ||
    recoveryCheck.code === "EVENT_CHAIN_INCONSISTENT" ||
    recoveryCheck.code === "SUCCEEDED_WITHOUT_VERIFIED_EVIDENCE"
  ) {
    return makeResult(
      "INCONSISTENT_RELATED_RECORDS",
      false,
      null,
      true,
      true,
      `Observed read-back state failed P3-I1 consistency checks: ${recoveryCheck.code} (${recoveryCheck.knownFacts.join("; ")})`
    );
  }

  // 1. Observed attempt validation across the full observed history
  if (observedHistoryCrossedBoundary) {
    if (
      observedBoundaryEvent === undefined ||
      readModel.attempt === null ||
      !durableDispatchAttemptIdentitySchema.safeParse(readModel.attempt).success ||
      readModel.attempt.claimId !== expected.claimId ||
      readModel.attempt.claimId !== readModel.claim.claimId ||
      readModel.attempt.dispatchAttemptId === readModel.claim.claimId ||
      readModel.claim.boundaryAttemptId === null ||
      readModel.attempt.dispatchAttemptId !== readModel.claim.boundaryAttemptId ||
      observedBoundaryEvent.attemptId !== readModel.attempt.dispatchAttemptId
    ) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "Persisted dispatch attempt record is mandatory whenever observed history crossed the boundary and is missing or mismatched in read-back"
      );
    }
    if (expected.expectedAttempt !== null) {
      if (
        !durableDispatchAttemptIdentitySchema.safeParse(expected.expectedAttempt).success ||
        readModel.attempt.dispatchAttemptId !== expected.expectedAttempt.dispatchAttemptId ||
        readModel.attempt.claimId !== expected.expectedAttempt.claimId ||
        readModel.attempt.attemptOrdinal !== expected.expectedAttempt.attemptOrdinal ||
        readModel.attempt.workerId !== expected.expectedAttempt.workerId ||
        readModel.attempt.createdAt !== expected.expectedAttempt.createdAt
      ) {
        return makeResult(
          "INCONSISTENT_RELATED_RECORDS",
          false,
          null,
          true,
          true,
          "Observed dispatch attempt record does not match expectedAttempt"
        );
      }
    }
  } else if (readModel.attempt !== null) {
    return makeResult(
      "INCONSISTENT_RELATED_RECORDS",
      false,
      null,
      true,
      true,
      "Pre-boundary claim has an unexpected persisted dispatch attempt record"
    );
  }

  // 2. Observed daemon reservation validation (mandatory whenever observed history crossed boundary,
  // and validated whenever present including terminal states)
  const claimCurrentlyUnresolvedPostBoundary =
    readModel.claim.status === "DISPATCH_BOUNDARY_ENTERED" ||
    readModel.claim.status === "OUTCOME_UNKNOWN";

  if (!observedHistoryCrossedBoundary) {
    if (observedDaemonReservation !== null) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "Pre-boundary claim cannot have a persisted daemon reservation record"
      );
    }
  } else {
    if (
      observedDaemonReservation === null ||
      !durableDaemonReservationRecordSchema.safeParse(observedDaemonReservation).success ||
      observedBoundaryEvent === undefined
    ) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "Mandatory daemon reservation record is missing or malformed in post-boundary read-back"
      );
    }

    if (expected.expectedDaemonReservation !== null) {
      if (
        !durableDaemonReservationRecordSchema.safeParse(
          expected.expectedDaemonReservation
        ).success
      ) {
        return makeResult(
          "INCONSISTENT_RELATED_RECORDS",
          false,
          null,
          true,
          true,
          "Expected daemon reservation record failed strict schema validation"
        );
      }
      if (
        expected.expectedOwnerBootId !== undefined &&
        expected.expectedOwnerBootId !==
          expected.expectedDaemonReservation.ownerBootId
      ) {
        return makeResult(
          "INCONSISTENT_RELATED_RECORDS",
          false,
          null,
          true,
          true,
          "Explicit expectedOwnerBootId conflicts with expectedDaemonReservation.ownerBootId"
        );
      }
    }

    const independentExpectedOwnerBootId =
      expected.expectedOwnerBootId ??
      expected.expectedDaemonReservation?.ownerBootId;

    if (independentExpectedOwnerBootId === undefined) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "Post-boundary read-back requires an independent owner expectation via expectedOwnerBootId or expectedDaemonReservation; observed reservation ownerBootId is never self-validating"
      );
    }

    if (
      observedDaemonReservation.claimId !== expected.claimId ||
      observedDaemonReservation.claimId !== readModel.claim.claimId ||
      observedDaemonReservation.sessionId !== readModel.claim.sessionId ||
      observedDaemonReservation.daemonServerId !== readModel.claim.expectedDaemonServerId ||
      observedDaemonReservation.dispatchAttemptId !== readModel.claim.boundaryAttemptId ||
      observedDaemonReservation.boundaryEventId !== observedBoundaryEvent.eventId ||
      observedDaemonReservation.boundaryLockVersion !==
      observedBoundaryEvent.resultingLockVersion ||
      observedDaemonReservation.reservedAt !== observedBoundaryEvent.occurredAt ||
      observedDaemonReservation.ownerBootId !== independentExpectedOwnerBootId
    ) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "Observed daemon reservation fails exact immutable binding check (claimId, sessionId, daemonServerId, ownerBootId, dispatchAttemptId, boundaryEventId, or boundaryLockVersion)"
      );
    }

    if (expected.expectedDaemonReservation !== null) {
      const expRes = expected.expectedDaemonReservation;
      if (
        observedDaemonReservation.reservationId !== expRes.reservationId ||
        observedDaemonReservation.claimId !== expRes.claimId ||
        observedDaemonReservation.sessionId !== expRes.sessionId ||
        observedDaemonReservation.daemonServerId !== expRes.daemonServerId ||
        observedDaemonReservation.ownerBootId !== expRes.ownerBootId ||
        observedDaemonReservation.dispatchAttemptId !== expRes.dispatchAttemptId ||
        observedDaemonReservation.boundaryEventId !== expRes.boundaryEventId ||
        observedDaemonReservation.boundaryLockVersion !== expRes.boundaryLockVersion ||
        observedDaemonReservation.reservedAt !== expRes.reservedAt
      ) {
        return makeResult(
          "INCONSISTENT_RELATED_RECORDS",
          false,
          null,
          true,
          true,
          "Observed daemon reservation does not match expectedDaemonReservation immutable fields"
        );
      }
    }

    if (
      claimCurrentlyUnresolvedPostBoundary &&
      observedDaemonReservation.state !== "ACTIVE_RESERVED"
    ) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "Daemon reservation cannot be RELEASED while the claim remains in an unresolved post-boundary status"
      );
    }

    if (
      readModel.claim.lockVersion === expected.expectedLockVersion &&
      isBoundaryEntryTransition &&
      observedDaemonReservation.state !== "ACTIVE_RESERVED"
    ) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "Daemon reservation must be ACTIVE_RESERVED at DISPATCH_BOUNDARY_ENTERED lockVersion"
      );
    }

    if (observedDaemonReservation.state === "RELEASED") {
      if (
        !isTerminalClaimStatus(readModel.claim.status) ||
        readModel.claim.terminalizedAt === null ||
        observedDaemonReservation.releasedAt === null ||
        observedDaemonReservation.releaseReason === null
      ) {
        return makeResult(
          "INCONSISTENT_RELATED_RECORDS",
          false,
          null,
          true,
          true,
          "Observed RELEASED daemon reservation is missing terminal claim state or release metadata"
        );
      }
      if (
        Date.parse(observedDaemonReservation.releasedAt) <
        Date.parse(observedDaemonReservation.reservedAt) ||
        Date.parse(observedDaemonReservation.releasedAt) <
        Date.parse(readModel.claim.terminalizedAt)
      ) {
        return makeResult(
          "INCONSISTENT_RELATED_RECORDS",
          false,
          null,
          true,
          true,
          "Observed RELEASED daemon reservation has invalid release chronology (releasedAt precedes reservedAt or terminalizedAt)"
        );
      }
      if (readModel.claim.status === "SUCCEEDED") {
        if (
          observedDaemonReservation.releaseReason !==
          "POST_STATE_VERIFIED_TERMINAL_SETTLED" ||
          readModel.outcomeEvidence === null ||
          !durableDispatchOutcomeEvidenceSchema.safeParse(readModel.outcomeEvidence).success ||
          readModel.outcomeEvidence.category !== "POST_STATE_VERIFIED_SUCCESS" ||
          readModel.outcomeEvidence.claimId !== readModel.claim.claimId ||
          readModel.outcomeEvidence.dispatchAttemptId !==
          observedDaemonReservation.dispatchAttemptId
        ) {
          return makeResult(
            "INCONSISTENT_RELATED_RECORDS",
            false,
            null,
            true,
            true,
            "Observed RELEASED daemon reservation on SUCCEEDED claim lacks valid POST_STATE_VERIFIED_SUCCESS evidence or POST_STATE_VERIFIED_TERMINAL_SETTLED release reason"
          );
        }
      } else {
        if (
          observedDaemonReservation.releaseReason !==
          "OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED" ||
          readModel.outcomeEvidence === null ||
          !durableDispatchOutcomeEvidenceSchema.safeParse(readModel.outcomeEvidence).success ||
          readModel.outcomeEvidence.category !== "OPERATOR_SETTLED" ||
          readModel.outcomeEvidence.claimId !== readModel.claim.claimId ||
          readModel.outcomeEvidence.dispatchAttemptId !==
          observedDaemonReservation.dispatchAttemptId
        ) {
          return makeResult(
            "INCONSISTENT_RELATED_RECORDS",
            false,
            null,
            true,
            true,
            "Observed RELEASED daemon reservation on post-boundary BLOCKED or FAILED_CONFIRMED claim lacks OPERATOR_SETTLED evidence or OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED release reason"
          );
        }
      }
    }
  }

  // 3. Mandatory outcome evidence verification for SUCCEEDED (whether expected or observed in later state)
  // and whenever expectedOutcomeEvidence or readModel.outcomeEvidence is present
  const observedIsSucceeded =
    readModel.claim.status === "SUCCEEDED" ||
    readModel.events.some((ev) => ev.toStatus === "SUCCEEDED");

  if (
    isSucceededTransition ||
    observedIsSucceeded ||
    expected.expectedOutcomeEvidence !== null ||
    readModel.outcomeEvidence !== null
  ) {
    if (!observedHistoryCrossedBoundary && readModel.outcomeEvidence !== null) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "Pre-boundary claim cannot have outcomeEvidence"
      );
    }
    if ((isSucceededTransition || observedIsSucceeded) && readModel.outcomeEvidence === null) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "SUCCEEDED state in read-back is missing mandatory outcomeEvidence"
      );
    }
    if (readModel.outcomeEvidence !== null) {
      if (
        !durableDispatchOutcomeEvidenceSchema.safeParse(readModel.outcomeEvidence).success ||
        readModel.outcomeEvidence.claimId !== expected.claimId ||
        readModel.outcomeEvidence.claimId !== readModel.claim.claimId ||
        readModel.outcomeEvidence.dispatchAttemptId !== readModel.claim.boundaryAttemptId ||
        (observedIsSucceeded &&
          readModel.outcomeEvidence.category !== "POST_STATE_VERIFIED_SUCCESS") ||
        (!observedIsSucceeded &&
          readModel.outcomeEvidence.category === "POST_STATE_VERIFIED_SUCCESS")
      ) {
        return makeResult(
          "INCONSISTENT_RELATED_RECORDS",
          false,
          null,
          true,
          true,
          "Observed outcomeEvidence is malformed, mismatched on claimId/dispatchAttemptId, or has an incompatible category for the observed claim status"
        );
      }
    }
    if (expected.expectedOutcomeEvidence !== null) {
      const expEv = expected.expectedOutcomeEvidence;
      if (
        readModel.outcomeEvidence === null ||
        !durableDispatchOutcomeEvidenceSchema.safeParse(expEv).success ||
        !outcomeEvidenceRecordsMatchCompletely(readModel.outcomeEvidence, expEv)
      ) {
        return makeResult(
          "INCONSISTENT_RELATED_RECORDS",
          false,
          null,
          true,
          true,
          "Outcome evidence does not completely match the expected immutable evidence record"
        );
      }
    }
  }

  // 4. Mandatory session latch verification when either the expected transition
  // or the observed history ever entered OUTCOME_UNKNOWN or post-boundary BLOCKED
  const transitionInherentlyRequiresLatch =
    expected.expectedToStatus === "OUTCOME_UNKNOWN" ||
    (expected.expectedToStatus === "BLOCKED" &&
      (expected.expectedFromStatus === "DISPATCH_BOUNDARY_ENTERED" ||
        expected.expectedFromStatus === "OUTCOME_UNKNOWN"));

  const observedHistoryRequiresLatch =
    readModel.claim.status === "OUTCOME_UNKNOWN" ||
    readModel.events.some(
      (ev) =>
        ev.toStatus === "OUTCOME_UNKNOWN" ||
        ev.fromStatus === "OUTCOME_UNKNOWN" ||
        (ev.toStatus === "BLOCKED" && ev.fromStatus === "DISPATCH_BOUNDARY_ENTERED")
    );

  const latchRequiredForTransition =
    expected.expectedSessionLatchRequired ||
    transitionInherentlyRequiresLatch ||
    observedHistoryRequiresLatch;

  if (latchRequiredForTransition || readModel.latch !== null) {
    if (
      readModel.latch === null ||
      !durableSessionSafetyLatchSchema.safeParse(readModel.latch).success ||
      readModel.latch.sessionId !== readModel.claim.sessionId ||
      readModel.latch.permanent !== true
    ) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "Permanent session safety latch is mandatory when expected or observed history enters uncertainty, and is missing or invalid in read-back"
      );
    }
  }

  const verifiedBinding: DurableVerifiedTransitionBinding = Object.freeze({
    claimId: readModel.claim.claimId,
    sessionId: readModel.claim.sessionId,
    daemonServerId: readModel.claim.expectedDaemonServerId,
    eventId: matchingEvent.eventId,
    eventSequence: matchingEvent.sequence,
    resultingLockVersion: matchingEvent.resultingLockVersion,
    fromStatus: matchingEvent.fromStatus,
    toStatus: matchingEvent.toStatus,
    occurredAt: matchingEvent.occurredAt,
    dispatchAttemptId: expectedCrossedBoundary ? readModel.claim.boundaryAttemptId : null,
    daemonReservationId:
      expectedCrossedBoundary && observedDaemonReservation !== null
        ? observedDaemonReservation.reservationId
        : null,
    boundaryEventId:
      boundaryEventInExpectedPrefix !== undefined
        ? boundaryEventInExpectedPrefix.eventId
        : null,
    verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
  });

  // Exact version match: no later transition intervened
  if (readModel.claim.lockVersion === expected.expectedLockVersion) {
    if (readModel.claim.status !== expected.expectedToStatus) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "Claim lockVersion matches expectedLockVersion, but status does not match expectedToStatus"
      );
    }
    return makeResult(
      "POST_COMMIT_READ_BACK_VERIFIED",
      true,
      verifiedBinding,
      latchRequiredForTransition,
      latchRequiredForTransition,
      "Post-commit read-back verified exact claim version, immutable event, and all mandatory companion records"
    );
  }

  // If lockVersion > expectedLockVersion, verify that every subsequent event in the
  // verified chain is a legitimate contiguous P1 transition from expectedToStatus.
  if (readModel.claim.lockVersion > expected.expectedLockVersion) {
    const laterEvents = readModel.events.filter(
      (ev) => ev.sequence > expected.expectedSequence
    );
    if (laterEvents.length === 0) {
      return makeResult(
        "INCONSISTENT_RELATED_RECORDS",
        false,
        null,
        true,
        true,
        "Claim lockVersion advanced past expectedLockVersion without corresponding transition events"
      );
    }
    for (const ev of laterEvents) {
      if (!canTransitionClaimStatus(ev.fromStatus, ev.toStatus)) {
        return makeResult(
          "INCONSISTENT_RELATED_RECORDS",
          false,
          null,
          true,
          true,
          `Subsequent transition ${ev.fromStatus} -> ${ev.toStatus} is illegal`
        );
      }
    }

    return makeResult(
      "CONCURRENT_LATER_VALID_TRANSITION_OBSERVED",
      true,
      verifiedBinding,
      readModel.latch !== null || latchRequiredForTransition,
      readModel.latch !== null || latchRequiredForTransition,
      "Read-back verified the committed event and all mandatory companion records alongside a valid later transition"
    );
  }

  return makeResult(
    "INCONSISTENT_RELATED_RECORDS",
    false,
    null,
    true,
    true,
    "Read-back observed a lockVersion lower than expectedLockVersion despite event presence"
  );
}

// =========================================================================
// SECTION VII: SESSION-WIDE RECOVERY MODEL (IX)
// =========================================================================

export type DurableStorageReadStatus =
  | "STORAGE_READ_OK"
  | "STORAGE_READ_UNAVAILABLE";

export type DurableLatchPersistenceCertainty =
  | "LATCH_STATE_VERIFIED"
  | "LATCH_PERSISTENCE_UNCERTAIN";

export type DurableClaimHistoryCompleteness =
  | "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES"
  | "TERMINAL_CLAIM_HISTORIES_OMITTED"
  | "CLAIM_HISTORIES_INCOMPLETE";

export interface DurableSessionRecoveryModel {
  readonly sessionId: string;
  readonly expectedDaemonServerId: string;
  readonly currentProcessBootId: string;
  readonly storageReadStatus: DurableStorageReadStatus;
  readonly ownership: DurableSessionOwnershipRecord | null;
  readonly latch: DurableSessionSafetyLatch | null;
  readonly latchPersistenceCertainty: DurableLatchPersistenceCertainty;
  readonly daemonReservation: DurableDaemonReservationRecord | null;
  readonly claimHistoryCompleteness: DurableClaimHistoryCompleteness;
  /** Total count of all active + terminal claims ever admitted in this session. */
  readonly expectedTotalSessionClaimCount: number;
  /**
   * Optional claimId inventory supplied by the storage reader for this session.
   * When provided, this pure contract validates that the inventory contains
   * unique valid UUIDs, equals `expectedTotalSessionClaimCount`, and matches
   * `claims` (distinguishing internal inventory inconsistency from genuinely
   * omitted claims). Caller-supplied inventory in mock tests is structural only;
   * the future PostgreSQL reader must supply all inventory elements from a
   * single coherent transactional snapshot.
   */
  readonly authoritativeClaimIdInventory?: readonly string[];
  readonly claims: readonly DurableClaimReadModel[];
}

export type DurableSessionRecoveryCode =
  | "STORAGE_READ_UNAVAILABLE_FAIL_CLOSED"
  | "LATCH_PERSISTENCE_UNCERTAIN_FAIL_CLOSED"
  | "TERMINAL_CLAIM_OMITTED_FROM_RECOVERY_MODEL"
  | "SESSION_RECOVERY_INCONSISTENT"
  | "SESSION_OWNED_BY_PRIOR_BOOT_RECOVERY_ONLY"
  | "SESSION_LATCHED_RECOVERY_ONLY"
  | "DAEMON_RESERVATION_SURVIVED_RESTART_HOLD"
  | "SESSION_CLEAN_AND_OWNED_BY_CURRENT_BOOT";

export interface DurableSessionRecoveryDecision {
  readonly sessionId: string;
  readonly code: DurableSessionRecoveryCode;
  readonly newCapabilitiesPermitted: boolean;
  readonly newDispatchPermitted: boolean;
  readonly ownershipTakeoverPermitted: false;
  readonly recoveryRequired: boolean;
  readonly operatorReviewRequired: boolean;
  readonly sessionLatchRequired: boolean;
  readonly reservationSurvivesRestart: boolean;
  readonly missingDataInterpretedAsAbsence: false;
  readonly executionCapabilitiesReconstructedFromRecords: false;
  readonly historicalOwnership: DurableHistoricalSessionOwnership | null;
  readonly claimClassifications: readonly DurableCrashRecoveryClassification[];
  readonly reasons: readonly string[];
}

export function evaluateSessionWideRecovery(
  model: DurableSessionRecoveryModel
): DurableSessionRecoveryDecision {
  const reasons: string[] = [];

  const failClosedSession = (
    code: DurableSessionRecoveryCode,
    detail: string,
    claimClassifications: readonly DurableCrashRecoveryClassification[] = [],
    historicalOwnership: DurableHistoricalSessionOwnership | null = null,
    reservationSurvivesRestart = model.daemonReservation !== null &&
      model.daemonReservation.state === "ACTIVE_RESERVED"
  ): DurableSessionRecoveryDecision =>
    Object.freeze({
      sessionId: model.sessionId,
      code,
      newCapabilitiesPermitted: false,
      newDispatchPermitted: false,
      ownershipTakeoverPermitted: false,
      recoveryRequired: true,
      operatorReviewRequired: true,
      sessionLatchRequired: true,
      reservationSurvivesRestart,
      missingDataInterpretedAsAbsence: false,
      executionCapabilitiesReconstructedFromRecords: false,
      historicalOwnership,
      claimClassifications: Object.freeze([...claimClassifications]),
      reasons: Object.freeze([...reasons, detail]),
    });

  if (
    !uuidSchema.safeParse(model.sessionId).success ||
    !daemonServerIdSchema.safeParse(model.expectedDaemonServerId).success ||
    !uuidSchema.safeParse(model.currentProcessBootId).success ||
    !Number.isInteger(model.expectedTotalSessionClaimCount) ||
    model.expectedTotalSessionClaimCount < 0
  ) {
    return failClosedSession(
      "SESSION_RECOVERY_INCONSISTENT",
      "Session recovery model header fields failed validation"
    );
  }

  if (model.storageReadStatus !== "STORAGE_READ_OK") {
    return failClosedSession(
      "STORAGE_READ_UNAVAILABLE_FAIL_CLOSED",
      "Durable storage is unavailable; missing data is never interpreted as proof of absence"
    );
  }

  if (model.latchPersistenceCertainty !== "LATCH_STATE_VERIFIED") {
    return failClosedSession(
      "LATCH_PERSISTENCE_UNCERTAIN_FAIL_CLOSED",
      "Session safety latch persistence is uncertain; new capabilities, dispatch, and ownership takeover are prohibited"
    );
  }

  // Validate authoritativeClaimIdInventory internal consistency first (when provided):
  // - malformed or duplicate IDs -> SESSION_RECOVERY_INCONSISTENT
  // - inventory count contradicting expectedTotalSessionClaimCount -> SESSION_RECOVERY_INCONSISTENT
  let inventorySet: Set<string> | null = null;
  if (model.authoritativeClaimIdInventory !== undefined) {
    inventorySet = new Set<string>();
    for (const invId of model.authoritativeClaimIdInventory) {
      if (!uuidSchema.safeParse(invId).success || inventorySet.has(invId)) {
        return failClosedSession(
          "SESSION_RECOVERY_INCONSISTENT",
          "Authoritative claim inventory contains a malformed or duplicate claimId"
        );
      }
      inventorySet.add(invId);
    }
    if (inventorySet.size !== model.expectedTotalSessionClaimCount) {
      return failClosedSession(
        "SESSION_RECOVERY_INCONSISTENT",
        `Authoritative claim inventory size (${inventorySet.size}) contradicts expectedTotalSessionClaimCount (${model.expectedTotalSessionClaimCount})`
      );
    }
  }

  // Group claims by the exact P3-I1 generation scope:
  // (sessionId, operationType, targetResourceIdentity)
  const claimsByGenerationScope = new Map<
    string,
    Array<{ readonly claimedAtMs: number; readonly resourceGeneration: number }>
  >();
  const seenClaimIds = new Set<string>();
  const claimClassifications: DurableCrashRecoveryClassification[] = [];

  for (const readModel of model.claims) {
    const parsedClaim = durableDispatchClaimRecordSchema.safeParse(readModel.claim);
    if (!parsedClaim.success) {
      return failClosedSession(
        "SESSION_RECOVERY_INCONSISTENT",
        "A claim in the session recovery model failed strict schema validation",
        claimClassifications
      );
    }
    const claim = parsedClaim.data;
    if (
      claim.sessionId !== model.sessionId ||
      claim.expectedDaemonServerId !== model.expectedDaemonServerId ||
      seenClaimIds.has(claim.claimId)
    ) {
      return failClosedSession(
        "SESSION_RECOVERY_INCONSISTENT",
        "A claim in the session recovery model has mismatched sessionId/daemonServerId or duplicate claimId",
        claimClassifications
      );
    }
    if (inventorySet !== null && !inventorySet.has(claim.claimId)) {
      return failClosedSession(
        "SESSION_RECOVERY_INCONSISTENT",
        `Session recovery model contains claim ${claim.claimId} which is not present in authoritativeClaimIdInventory`,
        claimClassifications
      );
    }
    seenClaimIds.add(claim.claimId);

    const scopeKey = `${claim.sessionId}\0${claim.operationType}\0${claim.targetResourceIdentity}`;
    const scopedEntries = claimsByGenerationScope.get(scopeKey) ?? [];
    scopedEntries.push({
      claimedAtMs: Date.parse(claim.claimedAt),
      resourceGeneration: claim.resourceGeneration,
    });
    claimsByGenerationScope.set(scopeKey, scopedEntries);

    const chain = validateDurableEventChain(claim, readModel.events);
    const boundaryAbsenceProven =
      readModel.commitCertainty === "COMMIT_VERIFIED" &&
      chain.valid &&
      chain.boundaryEventCount === 0 &&
      claim.boundaryEnteredAt === null &&
      claim.boundaryAttemptId === null &&
      readModel.attempt === null;

    const snapshot = buildRecoverySnapshotFromReadModel(
      {
        ...readModel,
        latch: model.latch ?? readModel.latch,
      },
      boundaryAbsenceProven,
      readModel.commitCertainty !== "COMMIT_VERIFIED" && isTerminalClaimStatus(claim.status)
    );
    const classification = classifyDurableCrashRecovery(snapshot);
    claimClassifications.push(classification);
  }

  if (model.claimHistoryCompleteness !== "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES") {
    return failClosedSession(
      "TERMINAL_CLAIM_OMITTED_FROM_RECOVERY_MODEL",
      "Session recovery model omitted one or more terminal or historical claims according to completeness metadata",
      claimClassifications
    );
  }

  if (inventorySet !== null) {
    for (const invId of inventorySet) {
      if (!seenClaimIds.has(invId)) {
        return failClosedSession(
          "TERMINAL_CLAIM_OMITTED_FROM_RECOVERY_MODEL",
          `Authoritative storage inventory claim ${invId} is missing from the session recovery model`,
          claimClassifications
        );
      }
    }
    if (inventorySet.size !== seenClaimIds.size) {
      return failClosedSession(
        "SESSION_RECOVERY_INCONSISTENT",
        "Session recovery model contains claims not present in authoritativeClaimIdInventory",
        claimClassifications
      );
    }
  }

  if (model.claims.length < model.expectedTotalSessionClaimCount) {
    return failClosedSession(
      "TERMINAL_CLAIM_OMITTED_FROM_RECOVERY_MODEL",
      "Session recovery model contains fewer claims than expectedTotalSessionClaimCount",
      claimClassifications
    );
  }

  if (model.claims.length > model.expectedTotalSessionClaimCount) {
    return failClosedSession(
      "SESSION_RECOVERY_INCONSISTENT",
      "Session recovery model contains more claims than expectedTotalSessionClaimCount",
      claimClassifications
    );
  }

  // Verify P3-I1 generation monotonicity within each (sessionId, operationType, targetResourceIdentity)
  // scope. Generations do NOT need to start at 1 or be consecutive (gaps like 2, 5, 9 are valid),
  // but within the same scope they must be unique and strictly increasing with claim chronology.
  for (const [, entries] of claimsByGenerationScope.entries()) {
    const sortedByTime = [...entries].sort(
      (a, b) => a.claimedAtMs - b.claimedAtMs || a.resourceGeneration - b.resourceGeneration
    );
    const seenGenerations = new Set<number>();
    let previousGen = 0;
    for (const item of sortedByTime) {
      if (
        seenGenerations.has(item.resourceGeneration) ||
        item.resourceGeneration <= previousGen
      ) {
        return failClosedSession(
          "SESSION_RECOVERY_INCONSISTENT",
          "Claims within the same (sessionId, operationType, targetResourceIdentity) scope violate P3-I1 strict generation monotonicity",
          claimClassifications
        );
      }
      seenGenerations.add(item.resourceGeneration);
      previousGen = item.resourceGeneration;
    }
  }

  // Verify session latch triggeringClaimId is not omitted when present
  if (model.latch !== null) {
    if (
      !durableSessionSafetyLatchSchema.safeParse(model.latch).success ||
      model.latch.sessionId !== model.sessionId
    ) {
      return failClosedSession(
        "SESSION_RECOVERY_INCONSISTENT",
        "Session safety latch is malformed or belongs to a different session",
        claimClassifications
      );
    }
    if (
      model.latch.triggeringClaimId !== null &&
      !seenClaimIds.has(model.latch.triggeringClaimId)
    ) {
      return failClosedSession(
        "TERMINAL_CLAIM_OMITTED_FROM_RECOVERY_MODEL",
        "Session latch references a triggeringClaimId that was omitted from the session recovery model",
        claimClassifications
      );
    }
  }

  // Validate daemon reservation consistency against session claims
  let activeReservationSurvives = false;
  if (model.daemonReservation !== null) {
    const parsedRes = durableDaemonReservationRecordSchema.safeParse(
      model.daemonReservation
    );
    if (!parsedRes.success) {
      return failClosedSession(
        "SESSION_RECOVERY_INCONSISTENT",
        "Persisted daemon reservation failed strict schema validation",
        claimClassifications
      );
    }
    const res = parsedRes.data;
    if (
      res.daemonServerId !== model.expectedDaemonServerId ||
      res.sessionId !== model.sessionId
    ) {
      return failClosedSession(
        "SESSION_RECOVERY_INCONSISTENT",
        "Daemon reservation belongs to a different session or daemon",
        claimClassifications
      );
    }
    const boundClaimModel = model.claims.find((c) => c.claim.claimId === res.claimId);
    if (boundClaimModel === undefined) {
      return failClosedSession(
        "TERMINAL_CLAIM_OMITTED_FROM_RECOVERY_MODEL",
        "Daemon reservation references a claim that is missing from the session recovery model",
        claimClassifications
      );
    }
    if (
      boundClaimModel.claim.boundaryAttemptId !== res.dispatchAttemptId ||
      boundClaimModel.attempt === null ||
      boundClaimModel.attempt.dispatchAttemptId !== res.dispatchAttemptId
    ) {
      return failClosedSession(
        "SESSION_RECOVERY_INCONSISTENT",
        "Daemon reservation dispatchAttemptId contradicts the bound claim or missing attempt record",
        claimClassifications
      );
    }
    if (res.state === "ACTIVE_RESERVED") {
      activeReservationSurvives = true;
    }
  }

  // Any post-boundary unresolved claim must have an active daemon reservation
  for (const readModel of model.claims) {
    if (
      readModel.claim.status === "DISPATCH_BOUNDARY_ENTERED" ||
      readModel.claim.status === "OUTCOME_UNKNOWN"
    ) {
      if (
        model.daemonReservation === null ||
        model.daemonReservation.state !== "ACTIVE_RESERVED" ||
        model.daemonReservation.claimId !== readModel.claim.claimId ||
        model.daemonReservation.dispatchAttemptId !== readModel.claim.boundaryAttemptId
      ) {
        return failClosedSession(
          "SESSION_RECOVERY_INCONSISTENT",
          "Unresolved post-boundary claim is missing its active persistent daemon reservation",
          claimClassifications
        );
      }
    }
  }

  // Check if any claim classification requires fail-closed inconsistent state
  if (
    claimClassifications.some(
      (c) =>
        c.code === "RECOVERY_SNAPSHOT_INCONSISTENT" ||
        c.code === "CORRUPT_OR_UNKNOWN_CLAIM_STATE" ||
        c.code === "EVENT_CHAIN_INCONSISTENT" ||
        c.code === "SUCCEEDED_WITHOUT_VERIFIED_EVIDENCE"
    )
  ) {
    return failClosedSession(
      "SESSION_RECOVERY_INCONSISTENT",
      "One or more claims in the session failed recovery consistency verification",
      claimClassifications,
      null,
      activeReservationSurvives
    );
  }

  const ownershipEval = evaluateSessionExecutionOwnership({
    ownership: model.ownership,
    expectedSessionId: model.sessionId,
    expectedDaemonServerId: model.expectedDaemonServerId,
    currentProcessBootId: model.currentProcessBootId,
    sessionLatch: model.latch,
    intent: "RECOVERY_ONLY_INSPECTION",
  });

  if (!ownershipEval.authorized) {
    return failClosedSession(
      "SESSION_RECOVERY_INCONSISTENT",
      `Session ownership invalid: ${ownershipEval.detail}`,
      claimClassifications,
      ownershipEval.historicalOwnership,
      activeReservationSurvives
    );
  }

  const anyClaimRequiresLatch = claimClassifications.some((c) => c.sessionLatchRequired);
  const anyClaimRequiresReview = claimClassifications.some((c) => c.operatorReviewRequired);
  const anyNonTerminalClaim = model.claims.some((c) => !isTerminalClaimStatus(c.claim.status));

  if (activeReservationSurvives) {
    return Object.freeze({
      sessionId: model.sessionId,
      code: "DAEMON_RESERVATION_SURVIVED_RESTART_HOLD",
      newCapabilitiesPermitted: false,
      newDispatchPermitted: false,
      ownershipTakeoverPermitted: false,
      recoveryRequired: true,
      operatorReviewRequired: true,
      sessionLatchRequired: true,
      reservationSurvivesRestart: true,
      missingDataInterpretedAsAbsence: false,
      executionCapabilitiesReconstructedFromRecords: false,
      historicalOwnership: ownershipEval.historicalOwnership,
      claimClassifications: Object.freeze([...claimClassifications]),
      reasons: Object.freeze([
        "Active daemon reservation survives restart and holds the daemon until conservative post-boundary settlement",
      ]),
    });
  }

  if (model.latch !== null || anyClaimRequiresLatch) {
    return Object.freeze({
      sessionId: model.sessionId,
      code: "SESSION_LATCHED_RECOVERY_ONLY",
      newCapabilitiesPermitted: false,
      newDispatchPermitted: false,
      ownershipTakeoverPermitted: false,
      recoveryRequired: anyNonTerminalClaim || anyClaimRequiresReview,
      operatorReviewRequired: true,
      sessionLatchRequired: true,
      reservationSurvivesRestart: false,
      missingDataInterpretedAsAbsence: false,
      executionCapabilitiesReconstructedFromRecords: false,
      historicalOwnership: ownershipEval.historicalOwnership,
      claimClassifications: Object.freeze([...claimClassifications]),
      reasons: Object.freeze([
        "Session is permanently latched or has a claim requiring latch; only read-only audit and uncertainty settlement are permitted",
      ]),
    });
  }

  if (ownershipEval.historicalOwnership !== null) {
    return Object.freeze({
      sessionId: model.sessionId,
      code: "SESSION_OWNED_BY_PRIOR_BOOT_RECOVERY_ONLY",
      newCapabilitiesPermitted: false,
      newDispatchPermitted: false,
      ownershipTakeoverPermitted: false,
      recoveryRequired: anyNonTerminalClaim,
      operatorReviewRequired: anyClaimRequiresReview,
      sessionLatchRequired: false,
      reservationSurvivesRestart: false,
      missingDataInterpretedAsAbsence: false,
      executionCapabilitiesReconstructedFromRecords: false,
      historicalOwnership: ownershipEval.historicalOwnership,
      claimClassifications: Object.freeze([...claimClassifications]),
      reasons: Object.freeze([
        "Session belongs to a previous ownerBootId; recovery and audit are permitted, but execution authority is never regained automatically",
      ]),
    });
  }

  return Object.freeze({
    sessionId: model.sessionId,
    code: "SESSION_CLEAN_AND_OWNED_BY_CURRENT_BOOT",
    newCapabilitiesPermitted: !anyNonTerminalClaim,
    newDispatchPermitted: !anyNonTerminalClaim,
    ownershipTakeoverPermitted: false,
    recoveryRequired: anyNonTerminalClaim,
    operatorReviewRequired: anyClaimRequiresReview,
    sessionLatchRequired: false,
    reservationSurvivesRestart: false,
    missingDataInterpretedAsAbsence: false,
    executionCapabilitiesReconstructedFromRecords: false,
    historicalOwnership: null,
    claimClassifications: Object.freeze([...claimClassifications]),
    reasons: Object.freeze([
      "Session ownership is verified for the current process boot with complete claim history and no active latch or reservation conflict",
    ]),
  });
}

// =========================================================================
// SECTION VIII: VERSIONED CONTRACT BOUNDARY (X)
// =========================================================================

/**
 * Exact seven committed operations on the P3-I1 `DurableDispatchLedgerPort`.
 * Preserved unchanged in P3-I2-A.
 */
export const DURABLE_LEDGER_PORT_V1_COMMITTED_OPERATIONS = Object.freeze([
  "admitClaim",
  "applyTransition",
  "persistSessionLatch",
  "readClaim",
  "readClaimByIdempotencyKey",
  "readSessionLatch",
  "scanUnterminalizedClaims",
] as const);

export type DurableLedgerPortV1OperationName =
  (typeof DURABLE_LEDGER_PORT_V1_COMMITTED_OPERATIONS)[number];

/**
 * Compile-time proof that `DurableDispatchLedgerPort` from P3-I1 still has
 * exactly the seven committed operation keys plus `kind`.
 */
export type AssertDurableDispatchLedgerPortV1Unchanged =
  Exclude<keyof DurableDispatchLedgerPort, "kind" | DurableLedgerPortV1OperationName> extends never
  ? Exclude<DurableLedgerPortV1OperationName, keyof DurableDispatchLedgerPort> extends never
  ? true
  : never
  : never;

export const P3_I1_PORT_PRESERVED_UNCHANGED: AssertDurableDispatchLedgerPortV1Unchanged = true;

/**
 * Proposed V2 coordination port contract. Defined separately and explicitly
 * without altering `DurableDispatchLedgerPort` (V1).
 */
export interface ProposedDurableCoordinationLedgerPortV2 {
  readonly kind: "proposed_durable_coordination_ledger_port_v2";
  readonly baseContractVersion: typeof DURABLE_LEDGER_CONTRACT_VERSION;
  readonly coordinationContractVersion: typeof DURABLE_COORDINATION_CONTRACT_VERSION;

  registerSessionOwnership(input: {
    readonly candidate: DurableSessionOwnershipRecord;
  }): Promise<DurableWriteResult>;

  readSessionOwnership(
    sessionId: string
  ): Promise<DurableReadResult<DurableSessionOwnershipRecord | null>>;

  admitClaimUnderSessionOwnership(input: {
    readonly ownership: DurableSessionOwnershipRecord;
    readonly candidate: DurableDispatchClaimRecord;
    readonly initialEventId: string;
  }): Promise<DurableWriteResult>;

  proposeAndCommitBoundaryEntry(input: {
    readonly ownership: DurableSessionOwnershipRecord;
    readonly proposal: DurableClaimTransitionProposal;
    readonly boundaryGateDecision: DurableAuthorizationGateDecision;
    readonly reservationCandidate: DurableDaemonReservationRecord;
  }): Promise<DurableWriteResult>;

  proposeAndCommitClaimTransition(input: {
    readonly ownership: DurableSessionOwnershipRecord;
    readonly proposal: DurableClaimTransitionProposal;
  }): Promise<DurableWriteResult>;

  releaseDaemonReservation(input: {
    readonly reservationId: string;
    readonly claimId: string;
    readonly dispatchAttemptId: string;
    readonly releaseReason: DurableDaemonReservationReleaseReason;
    readonly releasedAt: string;
  }): Promise<DurableWriteResult>;

  persistSessionLatch(latch: DurableSessionSafetyLatch): Promise<DurableWriteResult>;

  verifyCommittedWriteReadBack(
    expected: DurableExpectedCommitBundle
  ): Promise<DurableCommitReadBackEvaluation>;

  readSessionRecoveryModel(
    sessionId: string
  ): Promise<DurableReadResult<DurableSessionRecoveryModel>>;
}

export interface DurableAdapterVersionedChangeRequirement {
  readonly changeId: string;
  readonly affectedSurface: string;
  readonly description: string;
  readonly requiresVersionedAdapterContract: true;
  readonly requiresExplicitOperatorGovernanceApproval: true;
  readonly authorizedInP3I2A: false;
}

export const DURABLE_ADAPTER_VERSIONED_CHANGE_MANIFEST: readonly DurableAdapterVersionedChangeRequirement[] =
  Object.freeze([
    {
      changeId: "V2-PORT-PROPOSAL-WORKFLOW",
      affectedSurface: "DurableDispatchLedgerPort.applyTransition",
      description:
        "Replacing pre-computed DurableAcceptedTransitionDecision input with inside-lock state read + pure decideDurableClaimTransition evaluation under DAEMON -> SESSION -> CLAIM -> RELATED_RECORDS lock order.",
      requiresVersionedAdapterContract: true,
      requiresExplicitOperatorGovernanceApproval: true,
      authorizedInP3I2A: false,
    },
    {
      changeId: "V2-PORT-SESSION-OWNERSHIP-TABLES",
      affectedSurface: "registerSessionOwnership / readSessionOwnership",
      description:
        "Adding persistent session ownership table and immutable ownerBootId constraint: initial registration coordinates under DAEMON anchor + unique session constraint, while subsequent operations lock the committed session ownership row.",
      requiresVersionedAdapterContract: true,
      requiresExplicitOperatorGovernanceApproval: true,
      authorizedInP3I2A: false,
    },
    {
      changeId: "V2-PORT-DAEMON-RESERVATION-TABLE",
      affectedSurface: "proposeAndCommitBoundaryEntry / releaseDaemonReservation",
      description:
        "Adding persistent daemon reservation table with unique active constraint per daemonServerId bound to boundary entry.",
      requiresVersionedAdapterContract: true,
      requiresExplicitOperatorGovernanceApproval: true,
      authorizedInP3I2A: false,
    },
    {
      changeId: "V2-PORT-SESSION-WIDE-RECOVERY-READ",
      affectedSurface: "readSessionRecoveryModel",
      description:
        "Adding atomic session-wide read of ownership, latch, active daemon reservation, authoritative claim inventory, and complete active + terminal claim histories.",
      requiresVersionedAdapterContract: true,
      requiresExplicitOperatorGovernanceApproval: true,
      authorizedInP3I2A: false,
    },
  ]);

/**
 * Helper to evaluate a fresh transition proposal inside the simulated locked
 * coordination boundary, ensuring stale pre-computed decisions cannot bypass
 * concurrent state changes.
 */
export function evaluateLockedCoordinationTransition(input: {
  readonly currentClaimUnderLock: DurableDispatchClaimRecord;
  readonly currentEventsUnderLock: readonly DurableDispatchTransitionEvent[];
  readonly currentLatchUnderLock: DurableSessionSafetyLatch | null;
  readonly proposal: DurableClaimTransitionProposal;
  readonly precomputedDecision: DurableAcceptedTransitionDecision | null;
  readonly precomputedDecisionProducedAt: string | null;
  readonly evaluatedAt: string;
}):
  | {
    readonly accepted: true;
    readonly freshDecision: DurableAcceptedTransitionDecision;
  }
  | {
    readonly accepted: false;
    readonly code:
    | "STALE_TRANSITION_DECISION"
    | "INVALID_PROPOSAL"
    | "TRANSITION_REJECTED";
    readonly detail: string;
  } {
  if (!durableClaimTransitionProposalSchema.safeParse(input.proposal).success) {
    return Object.freeze({
      accepted: false,
      code: "INVALID_PROPOSAL",
      detail: "Transition proposal failed strict schema validation",
    });
  }

  if (input.precomputedDecision !== null) {
    if (
      input.precomputedDecisionProducedAt === null ||
      !isoTimestampSchema.safeParse(input.precomputedDecisionProducedAt).success ||
      !isoTimestampSchema.safeParse(input.evaluatedAt).success
    ) {
      return Object.freeze({
        accepted: false,
        code: "STALE_TRANSITION_DECISION",
        detail: "Precomputed transition decision is missing valid timestamps",
      });
    }
    const ageMs =
      Date.parse(input.evaluatedAt) - Date.parse(input.precomputedDecisionProducedAt);
    if (
      ageMs < 0 ||
      ageMs > TRANSITION_DECISION_MAX_AGE_MS ||
      input.precomputedDecision.nextRecord.lockVersion !==
      input.currentClaimUnderLock.lockVersion + 1 ||
      input.precomputedDecision.event.fromStatus !== input.currentClaimUnderLock.status ||
      input.precomputedDecision.event.sequence !== input.currentEventsUnderLock.length + 1
    ) {
      return Object.freeze({
        accepted: false,
        code: "STALE_TRANSITION_DECISION",
        detail:
          "A previously accepted P3-I1 transition decision is stale relative to current locked state or freshness window and cannot authorize a write",
      });
    }
  }

  const decision = decideDurableClaimTransition(
    {
      current: input.currentClaimUnderLock,
      events: input.currentEventsUnderLock,
      sessionLatch: input.currentLatchUnderLock,
    },
    input.proposal
  );

  if (!decision.accepted) {
    return Object.freeze({
      accepted: false,
      code:
        decision.code === "STALE_STATUS" || decision.code === "VERSION_CONFLICT"
          ? "STALE_TRANSITION_DECISION"
          : "TRANSITION_REJECTED",
      detail: `${decision.code}: ${decision.detail}`,
    });
  }

  return Object.freeze({
    accepted: true,
    freshDecision: decision,
  });
}
