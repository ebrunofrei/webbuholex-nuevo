/**
 * PURE DURABLE DISPATCH LEDGER CONTRACT AND CONSERVATIVE CRASH-RECOVERY RULES
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-E3-I2-P2-I2-P3-I1
 *
 * Database-neutral, strictly pure contract describing what a FUTURE durable
 * dispatch ledger must persist, which transitions it may atomically apply,
 * and how an interrupted operation must be classified after a crash/restart.
 *
 * SAFETY INVARIANTS:
 * 1. PURE: No PostgreSQL, SQL, filesystem, network, subprocess, Docker or
 *    clock access. Timestamps and identifiers are always caller-supplied.
 * 2. P1 STATE MACHINE PRESERVED EXACTLY: Only the committed P1
 *    `DispatchClaimStatus` values and `canTransitionClaimStatus` are used.
 *    Recovery classifications are ANALYTICAL labels, never statuses.
 * 3. INTENT IS NOT EXECUTION: A committed CLAIMED row proves only admission.
 *    A committed DISPATCH_BOUNDARY_ENTERED row proves only that a local
 *    dispatcher was authorized to attempt external execution. Neither proves
 *    that the external operation ran, succeeded, or failed.
 * 4. NO REDISPATCH AFTER UNCERTAINTY: Unknown/inconsistent => no redispatch,
 *    no capability reconstruction from claim fields, no automatic retry.
 * 5. HISTORICAL AUTHORIZATION IS NOT CURRENT AUTHORITY: Persisted references
 *    carry `executionAuthority: "NONE_HISTORICAL_EVIDENCE_ONLY"`. A boundary
 *    entry requires a fresh, explicit revalidation record.
 * 6. STORAGE UNCERTAINTY IS NOT VALIDATION FAILURE: Write outcomes are a
 *    closed discriminated union. A resolved Promise is not proof of commit;
 *    only `COMMITTED_AND_VERIFIED` with read-back verification is.
 * 7. A TYPESCRIPT INTERFACE DOES NOT IMPLEMENT TRANSACTIONALITY: The port
 *    below only SPECIFIES required atomicity; it implements no storage.
 * 8. NO SECRETS: Strict schemas reject any unknown field, so private keys,
 *    credentials, passwords or secret contents cannot be smuggled in.
 * 9. STRICT TYPE DISCIPLINE: No unsafe assertions or lint suppressions.
 */

import crypto from "node:crypto";
import { z } from "zod";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
} from "./jurisprudence-evidence-docker-controller";
import {
  AUTHORIZED_OPERATION_TYPES,
  DISPATCH_CLAIM_STATUSES,
  canTransitionClaimStatus,
  computeIdempotencyKey,
  type AuthorizedOperationType,
  type DispatchClaimStatus,
  type SignedAuthorizationSessionGrant,
  type VerifiedAuthorizationSession,
} from "./jurisprudence-evidence-operator-authorizer";

export const DURABLE_LEDGER_CONTRACT_VERSION = "P2-I2-P3-I1" as const;

// =========================================================================
// SECTION I: SHARED PRIMITIVES
// =========================================================================

const uuidSchema = z.string().uuid();
const sha256HexSchema = z.string().regex(/^[a-f0-9]{64}$/);
const isoTimestampSchema = z.string().datetime({ offset: true });
const boundedTextSchema = z.string().min(1).max(512);

const dispatchClaimStatusSchema = z.enum(DISPATCH_CLAIM_STATUSES);
const authorizedOperationTypeSchema = z.enum(AUTHORIZED_OPERATION_TYPES);

/** P1 statuses that can never transition further. */
const TERMINAL_STATUSES: readonly DispatchClaimStatus[] = Object.freeze([
  "SUCCEEDED",
  "FAILED_CONFIRMED",
  "BLOCKED",
]);

/** Statuses after which external execution may have begun. */
const POST_BOUNDARY_STATUSES: readonly DispatchClaimStatus[] = Object.freeze([
  "DISPATCH_BOUNDARY_ENTERED",
  "OUTCOME_UNKNOWN",
]);

function isTerminalStatus(status: DispatchClaimStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

function isUnresolvedPostBoundaryStatus(status: DispatchClaimStatus): boolean {
  return POST_BOUNDARY_STATUSES.includes(status);
}

// =========================================================================
// SECTION II: AUTHORIZATION EVIDENCE (HISTORICAL ONLY)
// =========================================================================

export interface DurableAuthorizationReference {
  readonly signedGrantDigest: string;
  readonly keyId: string;
  readonly ticketId: string;
  readonly sessionId: string;
  readonly operatorIdentity: string;
  readonly authorizedRunId: string;
  readonly permittedOperations: readonly AuthorizedOperationType[];
  readonly provisioningExpiresAt: string;
  readonly cleanupGracePeriodExpiresAt: string;
  readonly targetDaemonServerId: string;
  readonly targetDockerContext: string;
  readonly targetDockerEndpoint: string;
  readonly targetImmutableImageDigest: string;
  readonly recordedAt: string;
  readonly executionAuthority: "NONE_HISTORICAL_EVIDENCE_ONLY";
}

export const durableAuthorizationReferenceSchema: z.ZodType<DurableAuthorizationReference> =
  z
    .object({
      signedGrantDigest: sha256HexSchema,
      keyId: z.string().min(8).max(128).regex(/^[a-zA-Z0-9_-]+$/),
      ticketId: uuidSchema,
      sessionId: uuidSchema,
      operatorIdentity: z.string().min(3).max(128),
      authorizedRunId: z.string().min(8).max(64),
      permittedOperations: z.array(authorizedOperationTypeSchema).min(1),
      provisioningExpiresAt: isoTimestampSchema,
      cleanupGracePeriodExpiresAt: isoTimestampSchema,
      targetDaemonServerId: z.string().min(8).max(128),
      targetDockerContext: z.string().min(1).max(64),
      targetDockerEndpoint: z.string().min(1).max(256),
      targetImmutableImageDigest: z.string().regex(/^sha256:[a-fA-F0-9]{64}$/),
      recordedAt: isoTimestampSchema,
      executionAuthority: z.literal("NONE_HISTORICAL_EVIDENCE_ONLY"),
    })
    .strict();

/**
 * Digest over the signed grant envelope. Identifies exactly which signed
 * grant was relied upon without persisting any key material.
 */
export function computeSignedGrantDigest(
  signedGrant: SignedAuthorizationSessionGrant
): string {
  return crypto
    .createHash("sha256")
    .update(
      `${signedGrant.keyId}\n${signedGrant.payloadJson}\n${signedGrant.signatureHex}`,
      "utf8"
    )
    .digest("hex");
}

export interface BuildDurableAuthorizationReferenceInput {
  readonly session: VerifiedAuthorizationSession;
  readonly signedGrant: SignedAuthorizationSessionGrant;
  readonly recordedAt: string;
}

export function buildDurableAuthorizationReference(
  input: BuildDurableAuthorizationReferenceInput
): DurableAuthorizationReference {
  const { session, signedGrant, recordedAt } = input;
  return Object.freeze({
    signedGrantDigest: computeSignedGrantDigest(signedGrant),
    keyId: session.keyId,
    ticketId: session.grant.ticketId,
    sessionId: session.grant.sessionId,
    operatorIdentity: session.grant.operatorIdentity,
    authorizedRunId: session.grant.runId,
    permittedOperations: Object.freeze([...session.grant.permittedOperations]),
    provisioningExpiresAt: session.grant.provisioningExpiresAt,
    cleanupGracePeriodExpiresAt: session.grant.cleanupGracePeriodExpiresAt,
    targetDaemonServerId: session.grant.targetDaemonServerId,
    targetDockerContext: session.grant.targetDockerContext,
    targetDockerEndpoint: session.grant.targetDockerEndpoint,
    targetImmutableImageDigest: session.grant.targetImmutableImageDigest,
    recordedAt,
    executionAuthority: "NONE_HISTORICAL_EVIDENCE_ONLY",
  });
}

/**
 * Conservative freshness window for a revalidation attestation: it must have
 * been produced no more than this long before the proposed boundary entry.
 * Deliberately smaller than the P1 clock-skew tolerance (30 s).
 */
export const DURABLE_REVALIDATION_MAX_AGE_MS = 15_000;

/**
 * TRUST BOUNDARY
 *
 * This object is an ATTESTATION that a future trusted authorizer (the P1
 * `OperatorAuthorizer`, which remains the only live verification authority)
 * claims to have produced immediately before boundary entry. THIS PURE MODULE
 * DOES NOT VERIFY ANY SIGNATURE, KEY, REVOCATION OR DAEMON IDENTITY ITSELF.
 * It only checks that the attestation is well-formed, is bound to exactly this
 * grant, session, ticket, operation, claim, attempt and daemon, and is
 * chronologically consistent. Favorable booleans without those bindings are
 * never accepted. It is never read back from the durable ledger.
 */
export interface DurableAuthorizationRevalidation {
  readonly attestationKind: "TRUSTED_AUTHORIZER_ATTESTATION_NOT_VERIFIED_BY_THIS_MODULE";
  /** When the trusted authorizer produced this attestation. */
  readonly revalidatedAt: string;
  readonly signedGrantDigest: string;
  readonly sessionId: string;
  readonly ticketId: string;
  readonly claimId: string;
  readonly dispatchAttemptId: string;
  readonly operationType: AuthorizedOperationType;
  readonly expectedDaemonServerId: string;
  readonly signatureVerified: boolean;
  readonly keyTrusted: boolean;
  readonly revoked: boolean;
  readonly provisioningWindowValid: boolean;
  readonly cleanupWindowValid: boolean;
  readonly daemonServerIdMatches: boolean;
  readonly sessionLatched: boolean;
}

export const durableAuthorizationRevalidationSchema: z.ZodType<DurableAuthorizationRevalidation> =
  z
    .object({
      attestationKind: z.literal("TRUSTED_AUTHORIZER_ATTESTATION_NOT_VERIFIED_BY_THIS_MODULE"),
      revalidatedAt: isoTimestampSchema,
      signedGrantDigest: sha256HexSchema,
      sessionId: uuidSchema,
      ticketId: uuidSchema,
      claimId: uuidSchema,
      dispatchAttemptId: uuidSchema,
      operationType: authorizedOperationTypeSchema,
      expectedDaemonServerId: z.string().min(8).max(128),
      signatureVerified: z.boolean(),
      keyTrusted: z.boolean(),
      revoked: z.boolean(),
      provisioningWindowValid: z.boolean(),
      cleanupWindowValid: z.boolean(),
      daemonServerIdMatches: z.boolean(),
      sessionLatched: z.boolean(),
    })
    .strict();

export type DurableAuthorizationFailureCode =
  | "REVALIDATION_MISSING"
  | "REVALIDATION_MALFORMED"
  | "REVALIDATION_FUTURE_DATED"
  | "REVALIDATION_STALE"
  | "GRANT_DIGEST_MISMATCH"
  | "SESSION_BINDING_MISMATCH"
  | "TICKET_BINDING_MISMATCH"
  | "CLAIM_BINDING_MISMATCH"
  | "OPERATION_BINDING_MISMATCH"
  | "ATTEMPT_BINDING_MISMATCH"
  | "DAEMON_BINDING_MISMATCH"
  | "SIGNATURE_NOT_VERIFIED"
  | "KEY_NOT_TRUSTED"
  | "AUTHORIZATION_REVOKED"
  | "OPERATION_NOT_PERMITTED"
  | "PROVISIONING_WINDOW_EXPIRED"
  | "CLEANUP_WINDOW_EXPIRED"
  | "DAEMON_IDENTITY_MISMATCH"
  | "SESSION_LATCHED";

export interface DurableAuthorizationEvaluation {
  /**
   * True only when the ATTESTATION is well-formed, bound, fresh and favorable.
   * It is not proof that this module verified any cryptographic signature.
   */
  readonly attestationAcceptableForBoundaryEntry: boolean;
  readonly failures: readonly DurableAuthorizationFailureCode[];
  readonly historicalReferenceAlone: "NEVER_SUFFICIENT";
  readonly liveVerificationPerformedByThisModule: false;
}

export interface DurableBoundaryAuthorizationEvaluationInput {
  /** Historical evidence persisted with the claim. Never a live grant. */
  readonly reference: DurableAuthorizationReference;
  readonly claim: Pick<
    DurableDispatchClaimRecord,
    "claimId" | "sessionId" | "ticketId" | "operationType" | "expectedDaemonServerId"
  >;
  readonly dispatchAttemptId: string;
  /** Caller-supplied evaluation time (the proposed boundary entry time). Never Date.now. */
  readonly evaluatedAt: string;
  readonly revalidation: DurableAuthorizationRevalidation | null;
}

const PROVISIONING_OPERATIONS: readonly AuthorizedOperationType[] = Object.freeze([
  "CREATE_VOLUME",
  "RUN_CONTAINER",
]);

export function evaluateDurableAuthorizationForBoundary(
  input: DurableBoundaryAuthorizationEvaluationInput
): DurableAuthorizationEvaluation {
  const { reference, claim, dispatchAttemptId, evaluatedAt } = input;
  const failures: DurableAuthorizationFailureCode[] = [];

  const finish = (): DurableAuthorizationEvaluation =>
    Object.freeze({
      attestationAcceptableForBoundaryEntry: failures.length === 0,
      failures: Object.freeze([...failures]),
      historicalReferenceAlone: "NEVER_SUFFICIENT",
      liveVerificationPerformedByThisModule: false,
    });

  if (input.revalidation === null) {
    failures.push("REVALIDATION_MISSING");
    return finish();
  }

  const parsed = durableAuthorizationRevalidationSchema.safeParse(input.revalidation);
  const evaluatedAtMs = Date.parse(evaluatedAt);
  if (!parsed.success || !isoTimestampSchema.safeParse(evaluatedAt).success) {
    failures.push("REVALIDATION_MALFORMED");
    return finish();
  }
  const revalidation = parsed.data;

  // Chronology: never after the proposed boundary entry, never stale.
  const revalidatedAtMs = Date.parse(revalidation.revalidatedAt);
  if (revalidatedAtMs > evaluatedAtMs) {
    failures.push("REVALIDATION_FUTURE_DATED");
  } else if (evaluatedAtMs - revalidatedAtMs > DURABLE_REVALIDATION_MAX_AGE_MS) {
    failures.push("REVALIDATION_STALE");
  }

  // Exact bindings to the grant, session, ticket, claim, attempt, operation and daemon.
  if (revalidation.signedGrantDigest !== reference.signedGrantDigest) {
    failures.push("GRANT_DIGEST_MISMATCH");
  }
  if (revalidation.sessionId !== claim.sessionId || reference.sessionId !== claim.sessionId) {
    failures.push("SESSION_BINDING_MISMATCH");
  }
  if (revalidation.ticketId !== claim.ticketId || reference.ticketId !== claim.ticketId) {
    failures.push("TICKET_BINDING_MISMATCH");
  }
  if (revalidation.claimId !== claim.claimId) {
    failures.push("CLAIM_BINDING_MISMATCH");
  }
  if (revalidation.operationType !== claim.operationType) {
    failures.push("OPERATION_BINDING_MISMATCH");
  }
  if (revalidation.dispatchAttemptId !== dispatchAttemptId) {
    failures.push("ATTEMPT_BINDING_MISMATCH");
  }
  if (
    revalidation.expectedDaemonServerId !== claim.expectedDaemonServerId ||
    revalidation.expectedDaemonServerId !== reference.targetDaemonServerId
  ) {
    failures.push("DAEMON_BINDING_MISMATCH");
  }

  // Attested checks.
  if (!revalidation.signatureVerified) failures.push("SIGNATURE_NOT_VERIFIED");
  if (!revalidation.keyTrusted) failures.push("KEY_NOT_TRUSTED");
  if (revalidation.revoked) failures.push("AUTHORIZATION_REVOKED");
  if (!reference.permittedOperations.includes(claim.operationType)) {
    failures.push("OPERATION_NOT_PERMITTED");
  }

  // The pure module can independently check expiry against the persisted
  // reference using only the caller-supplied evaluation time.
  const isProvisioning = PROVISIONING_OPERATIONS.includes(claim.operationType);
  if (isProvisioning) {
    if (
      !revalidation.provisioningWindowValid ||
      evaluatedAtMs > Date.parse(reference.provisioningExpiresAt)
    ) {
      failures.push("PROVISIONING_WINDOW_EXPIRED");
    }
  } else if (
    !revalidation.cleanupWindowValid ||
    evaluatedAtMs > Date.parse(reference.cleanupGracePeriodExpiresAt)
  ) {
    failures.push("CLEANUP_WINDOW_EXPIRED");
  }

  if (!revalidation.daemonServerIdMatches) failures.push("DAEMON_IDENTITY_MISMATCH");
  if (revalidation.sessionLatched) failures.push("SESSION_LATCHED");

  return finish();
}

// =========================================================================
// SECTION III: IDENTITIES, CLAIM RECORD, EVENTS, ATTEMPTS
// =========================================================================

export interface DurableDispatchClaimRecord {
  /** Claim identity. NOT the dispatch attempt identity. */
  readonly claimId: string;
  readonly sessionId: string;
  readonly ticketId: string;
  readonly signedRunId: string;
  readonly operationType: AuthorizedOperationType;
  readonly resourceGeneration: number;
  /** Canonical target resource identity (P1 `deriveCanonicalTargetIdentity`). */
  readonly targetResourceIdentity: string;
  /** P1 `computeIdempotencyKey` value. */
  readonly idempotencyKey: string;
  /** I1 command specification digest (64-hex). */
  readonly commandSpecDigest: string;
  readonly expectedDaemonServerId: string;
  readonly expectedDockerContext: string;
  readonly expectedDockerEndpoint: string;
  readonly status: DispatchClaimStatus;
  /** Optimistic concurrency counter. Starts at 1 and strictly increments. */
  readonly lockVersion: number;
  readonly claimedAt: string;
  readonly boundaryEnteredAt: string | null;
  /** Dispatch attempt identity recorded at boundary entry. Distinct from claimId. */
  readonly boundaryAttemptId: string | null;
  readonly terminalizedAt: string | null;
  readonly authorization: DurableAuthorizationReference;
}

export const durableDispatchClaimRecordSchema: z.ZodType<DurableDispatchClaimRecord> =
  z
    .object({
      claimId: uuidSchema,
      sessionId: uuidSchema,
      ticketId: uuidSchema,
      signedRunId: z.string().min(8).max(64),
      operationType: authorizedOperationTypeSchema,
      resourceGeneration: z.number().int().min(1),
      targetResourceIdentity: boundedTextSchema,
      idempotencyKey: sha256HexSchema,
      commandSpecDigest: sha256HexSchema,
      expectedDaemonServerId: z.string().min(8).max(128),
      expectedDockerContext: z.string().min(1).max(64),
      expectedDockerEndpoint: z.string().min(1).max(256),
      status: dispatchClaimStatusSchema,
      lockVersion: z.number().int().min(1),
      claimedAt: isoTimestampSchema,
      boundaryEnteredAt: isoTimestampSchema.nullable(),
      boundaryAttemptId: uuidSchema.nullable(),
      terminalizedAt: isoTimestampSchema.nullable(),
      authorization: durableAuthorizationReferenceSchema,
    })
    .strict();

export interface DurableDispatchTransitionEvent {
  readonly eventId: string;
  readonly claimId: string;
  /** 1-based, contiguous, unique per claim. */
  readonly sequence: number;
  readonly fromStatus: DispatchClaimStatus;
  readonly toStatus: DispatchClaimStatus;
  readonly occurredAt: string;
  readonly resultingLockVersion: number;
  readonly attemptId: string | null;
  readonly actor: DurableTransitionActor;
  readonly details: string | null;
}

export type DurableTransitionActor =
  | "DISPATCHER"
  | "RECOVERY_RECONCILER"
  | "OPERATOR";

const durableTransitionActorSchema = z.enum([
  "DISPATCHER",
  "RECOVERY_RECONCILER",
  "OPERATOR",
]);

export const durableDispatchTransitionEventSchema: z.ZodType<DurableDispatchTransitionEvent> =
  z
    .object({
      eventId: uuidSchema,
      claimId: uuidSchema,
      sequence: z.number().int().min(1),
      fromStatus: dispatchClaimStatusSchema,
      toStatus: dispatchClaimStatusSchema,
      occurredAt: isoTimestampSchema,
      resultingLockVersion: z.number().int().min(1),
      attemptId: uuidSchema.nullable(),
      actor: durableTransitionActorSchema,
      details: z.string().max(512).nullable(),
    })
    .strict();

/**
 * Identity of the single locally authorized dispatch attempt. Uniqueness
 * (per claim and globally) is a storage-level requirement; this value never
 * proves an external action occurred.
 */
export interface DurableDispatchAttemptIdentity {
  readonly dispatchAttemptId: string;
  readonly claimId: string;
  /** Exactly one attempt is ever permitted per claim. */
  readonly attemptOrdinal: 1;
  readonly workerId: string;
  readonly createdAt: string;
}

export const durableDispatchAttemptIdentitySchema: z.ZodType<DurableDispatchAttemptIdentity> =
  z
    .object({
      dispatchAttemptId: uuidSchema,
      claimId: uuidSchema,
      attemptOrdinal: z.literal(1),
      workerId: z.string().min(1).max(128).regex(/\S/),
      createdAt: isoTimestampSchema,
    })
    .strict();

export interface DurableDispatchBoundaryEvidence {
  readonly claimId: string;
  readonly dispatchAttemptId: string;
  readonly enteredAt: string;
  readonly resultingLockVersion: number;
  readonly commitVerification: "READ_BACK_MATCHES_PROPOSED";
  /** A committed boundary entry never proves external execution. */
  readonly provesExternalExecution: false;
  /** A committed boundary entry never proves successful mutation. */
  readonly provesSuccessfulMutation: false;
}

export const durableDispatchBoundaryEvidenceSchema: z.ZodType<DurableDispatchBoundaryEvidence> =
  z
    .object({
      claimId: uuidSchema,
      dispatchAttemptId: uuidSchema,
      enteredAt: isoTimestampSchema,
      resultingLockVersion: z.number().int().min(2),
      commitVerification: z.literal("READ_BACK_MATCHES_PROPOSED"),
      provesExternalExecution: z.literal(false),
      provesSuccessfulMutation: z.literal(false),
    })
    .strict();

/**
 * Category labels are the evidence PRODUCER's assertion. "VERIFIED" in a label
 * names the producer's own post-state check; this pure module has no
 * independent physical verifier and never upgrades a label into proof.
 */
export type DurableOutcomeCategory =
  | "POST_STATE_VERIFIED_SUCCESS"
  | "POST_STATE_VERIFIED_FAILURE"
  | "OUTCOME_UNKNOWN"
  | "OPERATOR_SETTLED";

/**
 * Distinct failure meanings. None of them is, by itself, proof of external
 * nonexecution or of the absence of physical side effects.
 */
export type DurableFailureKind =
  | "CONFIRMED_STATE_MISMATCH"
  | "CONFIRMED_COMMAND_FAILURE"
  | "CONFIRMED_NONEXECUTION";

/**
 * EVIDENCE PROVENANCE
 *
 * Three levels are kept apart:
 *  1. A producer's assertion (this record's content, including the
 *     `category`, `failureKind` and `physicalOutcomeAssertedByProducer` fields).
 *  2. A structurally valid record (what the schema below checks).
 *  3. An independently established physical outcome. THIS MODULE HAS NO
 *     INDEPENDENT PHYSICAL VERIFIER and therefore never establishes level 3.
 */
export interface DurableDispatchOutcomeEvidence {
  readonly claimId: string;
  readonly dispatchAttemptId: string;
  readonly category: DurableOutcomeCategory;
  /** Required for POST_STATE_VERIFIED_FAILURE, otherwise null. */
  readonly failureKind: DurableFailureKind | null;
  readonly rawExitCode: number | null;
  readonly rawStdoutDigest: string | null;
  readonly sanitizedDiagnostic: string | null;
  readonly postInspectionDigest: string | null;
  readonly verifiedResourceId: string | null;
  readonly recordedAt: string;
  /** True when produced by the declarative mock engine. */
  readonly mockDerived: boolean;
  /**
   * ATTESTED FIELD: the producer's self-assertion that a physical outcome was
   * established. Its truth is NOT established by this module and it never
   * produces a "physical success" claim here. Mock-derived evidence may not
   * set it.
   */
  readonly physicalOutcomeAssertedByProducer: boolean;
}

export const durableDispatchOutcomeEvidenceSchema: z.ZodType<DurableDispatchOutcomeEvidence> =
  z
    .object({
      claimId: uuidSchema,
      dispatchAttemptId: uuidSchema,
      category: z.enum([
        "POST_STATE_VERIFIED_SUCCESS",
        "POST_STATE_VERIFIED_FAILURE",
        "OUTCOME_UNKNOWN",
        "OPERATOR_SETTLED",
      ]),
      failureKind: z
        .enum([
          "CONFIRMED_STATE_MISMATCH",
          "CONFIRMED_COMMAND_FAILURE",
          "CONFIRMED_NONEXECUTION",
        ])
        .nullable(),
      rawExitCode: z.number().int().nullable(),
      rawStdoutDigest: sha256HexSchema.nullable(),
      sanitizedDiagnostic: z.string().max(512).nullable(),
      postInspectionDigest: sha256HexSchema.nullable(),
      verifiedResourceId: z.string().max(128).nullable(),
      recordedAt: isoTimestampSchema,
      mockDerived: z.boolean(),
      physicalOutcomeAssertedByProducer: z.boolean(),
    })
    .strict()
    .refine(
      (value) => !(value.mockDerived && value.physicalOutcomeAssertedByProducer),
      { message: "mock-derived evidence cannot assert a physical outcome" }
    )
    .refine(
      (value) =>
        (value.category === "POST_STATE_VERIFIED_FAILURE") === (value.failureKind !== null),
      { message: "failureKind is required for, and only for, failure evidence" }
    );

export type DurableSessionLatchReason =
  | "OUTCOME_UNKNOWN"
  | "BOUNDARY_PERSISTENCE_UNCERTAIN"
  | "STORAGE_WRITE_UNCERTAIN"
  | "TERMINAL_PERSISTENCE_UNCERTAIN"
  | "INCONSISTENT_LEDGER_STATE"
  | "OPERATOR_BLOCKED_AFTER_UNCERTAINTY";

export interface DurableSessionSafetyLatch {
  readonly sessionId: string;
  readonly triggeringClaimId: string | null;
  readonly reason: DurableSessionLatchReason;
  readonly latchedAt: string;
  /** Latches are never cleared by this contract. */
  readonly permanent: true;
}

export const durableSessionSafetyLatchSchema: z.ZodType<DurableSessionSafetyLatch> =
  z
    .object({
      sessionId: uuidSchema,
      triggeringClaimId: uuidSchema.nullable(),
      reason: z.enum([
        "OUTCOME_UNKNOWN",
        "BOUNDARY_PERSISTENCE_UNCERTAIN",
        "STORAGE_WRITE_UNCERTAIN",
        "TERMINAL_PERSISTENCE_UNCERTAIN",
        "INCONSISTENT_LEDGER_STATE",
        "OPERATOR_BLOCKED_AFTER_UNCERTAINTY",
      ]),
      latchedAt: isoTimestampSchema,
      permanent: z.literal(true),
    })
    .strict();

// =========================================================================
// SECTION IV: LATCH PERMISSION RULES
// =========================================================================

export type DurableLatchGatedAction =
  | "NEW_CLAIM"
  | "NEW_DISPATCH_CAPABILITY"
  | "NEW_BOUNDARY_ENTRY"
  | "PHYSICAL_REDISPATCH"
  | "RECOVERY_READ"
  | "APPEND_AUDIT_EVIDENCE"
  | "UNCERTAINTY_TERMINALIZATION"
  | "ADMINISTRATIVE_REVIEW"
  | "ADMINISTRATIVE_SETTLEMENT"
  | "SESSION_LATCH_CLEAR";

export const DURABLE_LATCH_PERMISSION_TABLE: Readonly<
  Record<DurableLatchGatedAction, boolean>
> = Object.freeze({
  NEW_CLAIM: false,
  NEW_DISPATCH_CAPABILITY: false,
  NEW_BOUNDARY_ENTRY: false,
  PHYSICAL_REDISPATCH: false,
  RECOVERY_READ: true,
  APPEND_AUDIT_EVIDENCE: true,
  UNCERTAINTY_TERMINALIZATION: true,
  ADMINISTRATIVE_REVIEW: true,
  ADMINISTRATIVE_SETTLEMENT: true,
  SESSION_LATCH_CLEAR: false,
});

export interface DurableLatchPermission {
  readonly action: DurableLatchGatedAction;
  readonly allowed: boolean;
  readonly sessionLatched: boolean;
}

export function evaluateLatchedSessionPermission(
  latch: DurableSessionSafetyLatch | null,
  action: DurableLatchGatedAction
): DurableLatchPermission {
  if (latch === null) {
    // Unlatched sessions may do anything except clear a non-existent latch.
    return Object.freeze({
      action,
      allowed: action !== "SESSION_LATCH_CLEAR",
      sessionLatched: false,
    });
  }
  return Object.freeze({
    action,
    allowed: DURABLE_LATCH_PERMISSION_TABLE[action],
    sessionLatched: true,
  });
}

// =========================================================================
// SECTION V: STORAGE FAILURE SEMANTICS
// =========================================================================

export type DurableUniqueConstraint =
  | "CLAIM_ID"
  | "IDEMPOTENCY_KEY"
  | "BOUNDARY_ATTEMPT_ID"
  | "EVENT_SEQUENCE";

export type DurableWriteResult =
  | {
      readonly kind: "COMMITTED_AND_VERIFIED";
      /** A resolved Promise alone is not proof; read-back verification is. */
      readonly verification: "READ_BACK_MATCHES_PROPOSED";
    }
  | { readonly kind: "CONFIRMED_NOT_WRITTEN" }
  | { readonly kind: "WRITE_OUTCOME_UNKNOWN" }
  | { readonly kind: "READ_UNAVAILABLE" }
  | { readonly kind: "INCONSISTENT_STATE"; readonly detail: string }
  | {
      readonly kind: "VERSION_CONFLICT";
      readonly expectedLockVersion: number;
      readonly actualLockVersion: number;
    }
  | {
      readonly kind: "UNIQUE_CONSTRAINT_CONFLICT";
      readonly constraint: DurableUniqueConstraint;
    }
  | { readonly kind: "AUTHORIZATION_EXPIRED_OR_REVOKED" };

export type DurableReadResult<T> =
  | { readonly kind: "READ_OK"; readonly value: T }
  | { readonly kind: "READ_UNAVAILABLE" }
  | { readonly kind: "INCONSISTENT_STATE"; readonly detail: string };

export interface DurableWriteContext {
  /** True when the claim has already entered or passed the dispatch boundary. */
  readonly postBoundary: boolean;
}

export interface DurableWriteClassification {
  readonly kind: DurableWriteResult["kind"];
  /** True only for read-back-verified commits. */
  readonly durablyCommitted: boolean;
  /** True only when the adapter positively confirms nothing was written. */
  readonly safeToTreatAsNotWritten: boolean;
  /** True when the session must be permanently latched. */
  readonly latchRequired: boolean;
  /** Storage uncertainty is NEVER an ordinary validation failure. */
  readonly isOrdinaryValidationFailure: false;
  /** Blind retry of the same write is never permitted by this contract. */
  readonly blindRetryPermitted: false;
  readonly requiresFreshReadBeforeAnyFurtherAction: boolean;
}

export function classifyDurableWriteResult(
  result: DurableWriteResult,
  context: DurableWriteContext
): DurableWriteClassification {
  const base = {
    kind: result.kind,
    isOrdinaryValidationFailure: false,
    blindRetryPermitted: false,
  } as const;

  switch (result.kind) {
    case "COMMITTED_AND_VERIFIED":
      return Object.freeze({
        ...base,
        durablyCommitted: true,
        safeToTreatAsNotWritten: false,
        latchRequired: false,
        requiresFreshReadBeforeAnyFurtherAction: false,
      });
    case "CONFIRMED_NOT_WRITTEN":
      return Object.freeze({
        ...base,
        durablyCommitted: false,
        safeToTreatAsNotWritten: true,
        // After the boundary a failed uncertainty write still leaves an
        // unresolved dispatch, so the session stays latched.
        latchRequired: context.postBoundary,
        requiresFreshReadBeforeAnyFurtherAction: true,
      });
    case "WRITE_OUTCOME_UNKNOWN":
      return Object.freeze({
        ...base,
        durablyCommitted: false,
        safeToTreatAsNotWritten: false,
        latchRequired: true,
        requiresFreshReadBeforeAnyFurtherAction: true,
      });
    case "READ_UNAVAILABLE":
      return Object.freeze({
        ...base,
        durablyCommitted: false,
        safeToTreatAsNotWritten: false,
        latchRequired: context.postBoundary,
        requiresFreshReadBeforeAnyFurtherAction: true,
      });
    case "INCONSISTENT_STATE":
      return Object.freeze({
        ...base,
        durablyCommitted: false,
        safeToTreatAsNotWritten: false,
        latchRequired: true,
        requiresFreshReadBeforeAnyFurtherAction: true,
      });
    case "VERSION_CONFLICT":
    case "UNIQUE_CONSTRAINT_CONFLICT":
    case "AUTHORIZATION_EXPIRED_OR_REVOKED":
      return Object.freeze({
        ...base,
        durablyCommitted: false,
        // The conflicting write was rejected by the store; nothing of ours landed.
        safeToTreatAsNotWritten: true,
        latchRequired: false,
        requiresFreshReadBeforeAnyFurtherAction: true,
      });
  }
}

export function isDurablyCommitted(result: DurableWriteResult): boolean {
  return (
    result.kind === "COMMITTED_AND_VERIFIED" &&
    result.verification === "READ_BACK_MATCHES_PROPOSED"
  );
}

// =========================================================================
// SECTION VI: EVENT CHAIN INTEGRITY
// =========================================================================

export type DurableEventChainFailureCode =
  | "EMPTY_CHAIN"
  | "MALFORMED_EVENT"
  | "DUPLICATE_EVENT_ID"
  | "SEQUENCE_GAP_OR_DUPLICATE"
  | "CLAIM_ID_MISMATCH"
  | "INVALID_INITIAL_EVENT"
  | "ADMISSION_TIMESTAMP_MISMATCH"
  | "BROKEN_STATUS_LINK"
  | "ILLEGAL_P1_TRANSITION"
  | "LOCK_VERSION_NOT_MONOTONIC"
  | "TIMESTAMP_REGRESSION"
  | "FINAL_STATUS_MISMATCH"
  | "FINAL_LOCK_VERSION_MISMATCH"
  | "MULTIPLE_BOUNDARY_EVENTS"
  | "BOUNDARY_RECORD_MISMATCH"
  | "ATTEMPT_REFERENCE_MISMATCH"
  | "TERMINALIZATION_RECORD_MISMATCH";

export type DurableEventChainValidation =
  | { readonly valid: true; readonly boundaryEventCount: 0 | 1 }
  | {
      readonly valid: false;
      readonly code: DurableEventChainFailureCode;
      readonly detail: string;
    };

function chainFailure(
  code: DurableEventChainFailureCode,
  detail: string
): DurableEventChainValidation {
  return Object.freeze({ valid: false, code, detail });
}

/**
 * Validates persisted history WITHOUT normalizing or repairing it. Events come
 * from storage and are therefore untrusted: each is parsed against the strict
 * event schema before any other rule is applied.
 */
export function validateDurableEventChain(
  claim: DurableDispatchClaimRecord,
  rawEvents: readonly unknown[]
): DurableEventChainValidation {
  if (rawEvents.length === 0) {
    return chainFailure("EMPTY_CHAIN", "Durable claim has no transition events");
  }

  const events: DurableDispatchTransitionEvent[] = [];
  const seenEventIds = new Set<string>();
  for (let index = 0; index < rawEvents.length; index += 1) {
    const parsedEvent = durableDispatchTransitionEventSchema.safeParse(rawEvents[index]);
    if (!parsedEvent.success) {
      return chainFailure("MALFORMED_EVENT", `Event at position ${index + 1} failed strict validation`);
    }
    if (seenEventIds.has(parsedEvent.data.eventId)) {
      return chainFailure("DUPLICATE_EVENT_ID", `Event identity repeated at position ${index + 1}`);
    }
    seenEventIds.add(parsedEvent.data.eventId);
    events.push(parsedEvent.data);
  }

  let boundaryEvents = 0;
  let previous: DurableDispatchTransitionEvent | undefined;

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event === undefined) {
      return chainFailure("SEQUENCE_GAP_OR_DUPLICATE", "Sparse event chain");
    }
    if (event.claimId !== claim.claimId) {
      return chainFailure("CLAIM_ID_MISMATCH", `Event ${event.sequence} belongs to another claim`);
    }
    if (event.sequence !== index + 1) {
      return chainFailure(
        "SEQUENCE_GAP_OR_DUPLICATE",
        `Expected sequence ${index + 1} but found ${event.sequence}`
      );
    }
    if (index === 0) {
      if (
        event.fromStatus !== "UNCLAIMED" ||
        event.toStatus !== "CLAIMED" ||
        event.resultingLockVersion !== 1 ||
        event.attemptId !== null
      ) {
        return chainFailure(
          "INVALID_INITIAL_EVENT",
          "First event must be UNCLAIMED -> CLAIMED at lock version 1 with no attempt reference"
        );
      }
      if (event.occurredAt !== claim.claimedAt) {
        return chainFailure(
          "ADMISSION_TIMESTAMP_MISMATCH",
          "First event timestamp must equal the persisted claim admission timestamp"
        );
      }
    }
    if (previous !== undefined) {
      if (event.fromStatus !== previous.toStatus) {
        return chainFailure(
          "BROKEN_STATUS_LINK",
          `Event ${event.sequence} does not continue from ${previous.toStatus}`
        );
      }
      if (event.resultingLockVersion !== previous.resultingLockVersion + 1) {
        return chainFailure(
          "LOCK_VERSION_NOT_MONOTONIC",
          `Event ${event.sequence} lock version is not previous + 1`
        );
      }
      if (Date.parse(event.occurredAt) < Date.parse(previous.occurredAt)) {
        return chainFailure("TIMESTAMP_REGRESSION", `Event ${event.sequence} precedes its predecessor`);
      }
    }
    if (!canTransitionClaimStatus(event.fromStatus, event.toStatus)) {
      return chainFailure(
        "ILLEGAL_P1_TRANSITION",
        `${event.fromStatus} -> ${event.toStatus} is not a legal P1 transition`
      );
    }
    if (event.toStatus === "DISPATCH_BOUNDARY_ENTERED") {
      boundaryEvents += 1;
      if (boundaryEvents > 1) {
        return chainFailure("MULTIPLE_BOUNDARY_EVENTS", "More than one boundary entry event");
      }
      if (
        event.attemptId === null ||
        event.attemptId !== claim.boundaryAttemptId ||
        claim.boundaryEnteredAt === null ||
        event.occurredAt !== claim.boundaryEnteredAt
      ) {
        return chainFailure(
          "BOUNDARY_RECORD_MISMATCH",
          "Boundary event does not match claim boundary attempt identity or timestamp"
        );
      }
    } else if (index > 0) {
      // Before the boundary no attempt may be referenced; afterwards an event
      // may reference only the committed boundary attempt (or none).
      const mayReferenceAttempt = boundaryEvents === 1;
      if (
        event.attemptId !== null &&
        (!mayReferenceAttempt || event.attemptId !== claim.boundaryAttemptId)
      ) {
        return chainFailure(
          "ATTEMPT_REFERENCE_MISMATCH",
          `Event ${event.sequence} references an attempt that contradicts the committed boundary attempt`
        );
      }
    }
    if (isTerminalStatus(event.toStatus)) {
      if (claim.terminalizedAt === null || event.occurredAt !== claim.terminalizedAt) {
        return chainFailure(
          "TERMINALIZATION_RECORD_MISMATCH",
          "Terminal event timestamp must equal the persisted terminalization timestamp"
        );
      }
    }
    previous = event;
  }

  if (previous === undefined || previous.toStatus !== claim.status) {
    return chainFailure("FINAL_STATUS_MISMATCH", "Last event does not match claim status");
  }
  if (previous.resultingLockVersion !== claim.lockVersion) {
    return chainFailure("FINAL_LOCK_VERSION_MISMATCH", "Last event lock version does not match claim");
  }
  if (boundaryEvents === 0 && (claim.boundaryEnteredAt !== null || claim.boundaryAttemptId !== null)) {
    return chainFailure(
      "BOUNDARY_RECORD_MISMATCH",
      "Claim records a boundary entry that no event supports"
    );
  }
  if (
    boundaryEvents === 1 &&
    (claim.boundaryEnteredAt === null || claim.boundaryAttemptId === null)
  ) {
    return chainFailure(
      "BOUNDARY_RECORD_MISMATCH",
      "Boundary event exists but claim has no boundary record"
    );
  }
  if (isTerminalStatus(claim.status) !== (claim.terminalizedAt !== null)) {
    return chainFailure(
      "TERMINALIZATION_RECORD_MISMATCH",
      "terminalizedAt must be set exactly for terminal statuses"
    );
  }

  return Object.freeze({
    valid: true,
    boundaryEventCount: boundaryEvents === 1 ? 1 : 0,
  });
}

// =========================================================================
// SECTION VII: CLAIM ADMISSION (IDEMPOTENCY, MONOTONICITY, CONTENTION)
// =========================================================================

export interface DurableClaimAdmissionSnapshot {
  readonly existingClaimById: DurableDispatchClaimRecord | null;
  readonly existingClaimByIdempotencyKey: DurableDispatchClaimRecord | null;
  readonly sessionClaims: readonly DurableDispatchClaimRecord[];
  /** Claims from ANY session sharing the candidate's canonical target identity. */
  readonly sameTargetClaims: readonly DurableDispatchClaimRecord[];
  /** Claims from ANY session expecting the same daemon Server.ID. */
  readonly sameDaemonClaims: readonly DurableDispatchClaimRecord[];
  readonly sessionLatch: DurableSessionSafetyLatch | null;
}

export type DurableClaimAdmissionRejectionCode =
  | "INVALID_CANDIDATE_RECORD"
  | "INVALID_INITIAL_STATE"
  | "SESSION_LATCHED"
  | "SESSION_HAS_UNRESOLVED_CLAIM"
  | "DUPLICATE_CLAIM_ID"
  | "DUPLICATE_IDEMPOTENCY_KEY"
  | "IDEMPOTENCY_KEY_MISMATCH"
  | "GENERATION_NOT_MONOTONIC"
  | "UNRESOLVED_CLAIM_ON_SAME_RESOURCE";

export interface DurableResourceContention {
  /** Other CLAIMED claims on the same target. Idempotency does not prevent this. */
  readonly sameTargetClaimedClaimIds: readonly string[];
  /** Unresolved post-boundary claims on the same daemon (informational). */
  readonly sameDaemonUnresolvedClaimIds: readonly string[];
  readonly idempotencyDoesNotPreventResourceConflicts: true;
}

export type DurableClaimAdmissionDecision =
  | {
      readonly accepted: true;
      readonly record: DurableDispatchClaimRecord;
      readonly initialEvent: DurableDispatchTransitionEvent;
      readonly resourceContention: DurableResourceContention;
      readonly requiredAtomicWrites: readonly DurableAtomicWrite[];
    }
  | {
      readonly accepted: false;
      readonly code: DurableClaimAdmissionRejectionCode;
      readonly detail: string;
    };

export type DurableAtomicWrite =
  | "CLAIM_ROW_CAS"
  | "CLAIM_ROW_INSERT_UNIQUE"
  | "TRANSITION_EVENT_APPEND"
  | "DISPATCH_ATTEMPT_IDENTITY"
  | "OUTCOME_EVIDENCE_APPEND"
  | "SESSION_LATCH_PERSIST";

function admissionRejection(
  code: DurableClaimAdmissionRejectionCode,
  detail: string
): DurableClaimAdmissionDecision {
  return Object.freeze({ accepted: false, code, detail });
}

export interface DecideDurableClaimAdmissionInput {
  readonly candidate: DurableDispatchClaimRecord;
  readonly initialEventId: string;
  readonly snapshot: DurableClaimAdmissionSnapshot;
}

export function decideDurableClaimAdmission(
  input: DecideDurableClaimAdmissionInput
): DurableClaimAdmissionDecision {
  const { candidate, initialEventId, snapshot } = input;

  const parsed = durableDispatchClaimRecordSchema.safeParse(candidate);
  if (!parsed.success || !uuidSchema.safeParse(initialEventId).success) {
    return admissionRejection("INVALID_CANDIDATE_RECORD", "Candidate failed strict schema validation");
  }

  if (
    candidate.status !== "CLAIMED" ||
    candidate.lockVersion !== 1 ||
    candidate.boundaryEnteredAt !== null ||
    candidate.boundaryAttemptId !== null ||
    candidate.terminalizedAt !== null
  ) {
    return admissionRejection(
      "INVALID_INITIAL_STATE",
      "New durable claims must be CLAIMED at lock version 1 with no boundary or terminal data"
    );
  }

  if (
    candidate.authorization.sessionId !== candidate.sessionId ||
    candidate.authorization.ticketId !== candidate.ticketId ||
    candidate.authorization.authorizedRunId !== candidate.signedRunId ||
    candidate.authorization.targetDaemonServerId !== candidate.expectedDaemonServerId ||
    candidate.authorization.targetDockerContext !== candidate.expectedDockerContext ||
    candidate.authorization.targetDockerEndpoint !== candidate.expectedDockerEndpoint ||
    !candidate.authorization.permittedOperations.includes(candidate.operationType)
  ) {
    return admissionRejection(
      "INVALID_CANDIDATE_RECORD",
      "Authorization reference does not match claim identity or permits a different operation"
    );
  }

  if (snapshot.sessionLatch !== null) {
    return admissionRejection("SESSION_LATCHED", "Session is permanently latched");
  }

  if (
    snapshot.sessionClaims.some(
      (claim) =>
        claim.sessionId === candidate.sessionId &&
        isUnresolvedPostBoundaryStatus(claim.status)
    )
  ) {
    return admissionRejection(
      "SESSION_HAS_UNRESOLVED_CLAIM",
      "Session has an unresolved post-boundary claim and no latch is recorded"
    );
  }

  if (snapshot.existingClaimById !== null) {
    return admissionRejection("DUPLICATE_CLAIM_ID", "claimId already exists");
  }

  const expectedKey = computeIdempotencyKey(
    candidate.sessionId,
    candidate.operationType,
    candidate.resourceGeneration,
    candidate.targetResourceIdentity
  );
  if (candidate.idempotencyKey !== expectedKey) {
    return admissionRejection(
      "IDEMPOTENCY_KEY_MISMATCH",
      "idempotencyKey does not equal the canonical P1 derivation"
    );
  }

  if (snapshot.existingClaimByIdempotencyKey !== null) {
    return admissionRejection(
      "DUPLICATE_IDEMPOTENCY_KEY",
      "A claim with the same idempotency identity already exists"
    );
  }

  const priorGenerations = snapshot.sessionClaims
    .filter(
      (claim) =>
        claim.sessionId === candidate.sessionId &&
        claim.operationType === candidate.operationType &&
        claim.targetResourceIdentity === candidate.targetResourceIdentity
    )
    .map((claim) => claim.resourceGeneration);
  if (
    priorGenerations.length > 0 &&
    candidate.resourceGeneration <= Math.max(...priorGenerations)
  ) {
    return admissionRejection(
      "GENERATION_NOT_MONOTONIC",
      "resourceGeneration must strictly exceed all prior generations for this session, operation and target"
    );
  }

  const otherSameTarget = snapshot.sameTargetClaims.filter(
    (claim) => claim.claimId !== candidate.claimId
  );
  if (otherSameTarget.some((claim) => isUnresolvedPostBoundaryStatus(claim.status))) {
    return admissionRejection(
      "UNRESOLVED_CLAIM_ON_SAME_RESOURCE",
      "Another claim on the same target is unresolved after its dispatch boundary"
    );
  }

  const initialEvent: DurableDispatchTransitionEvent = Object.freeze({
    eventId: initialEventId,
    claimId: candidate.claimId,
    sequence: 1,
    fromStatus: "UNCLAIMED",
    toStatus: "CLAIMED",
    occurredAt: candidate.claimedAt,
    resultingLockVersion: 1,
    attemptId: null,
    actor: "DISPATCHER",
    details: "Durable dispatch claim admitted",
  });

  return Object.freeze({
    accepted: true,
    record: Object.freeze({ ...candidate }),
    initialEvent,
    resourceContention: Object.freeze({
      sameTargetClaimedClaimIds: Object.freeze(
        otherSameTarget
          .filter((claim) => claim.status === "CLAIMED")
          .map((claim) => claim.claimId)
      ),
      sameDaemonUnresolvedClaimIds: Object.freeze(
        snapshot.sameDaemonClaims
          .filter(
            (claim) =>
              claim.claimId !== candidate.claimId &&
              isUnresolvedPostBoundaryStatus(claim.status)
          )
          .map((claim) => claim.claimId)
      ),
      idempotencyDoesNotPreventResourceConflicts: true,
    }),
    requiredAtomicWrites: Object.freeze([
      "CLAIM_ROW_INSERT_UNIQUE",
      "TRANSITION_EVENT_APPEND",
    ] as const),
  });
}

// =========================================================================
// SECTION VIII: ATOMIC TRANSITION DECISIONS
// =========================================================================

export type DurablePreBoundaryAbsenceBasis =
  | "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE"
  | "DURABLE_READ_VERIFIED_NO_BOUNDARY";

export type DurablePreBoundaryAbsenceSource =
  | "LIVE_DISPATCHER_PRE_BOUNDARY_ABORT"
  | "DURABLE_STORAGE_ADAPTER_READ_BACK";

export type DurablePreBoundaryAbsenceVerification =
  | "NOT_APPLICABLE_SAME_PROCESS_PRE_WRITE"
  | "ADAPTER_CONFIRMED_NO_BOUNDARY_EVENT_OR_ATTEMPT"
  | "UNVERIFIED_DECLARATION";

/**
 * PRE-BOUNDARY ABSENCE PROVENANCE
 *
 * A caller-supplied boolean alone is never durable proof. This record
 * identifies the affected claim, the observed claim lockVersion, the relevant
 * event-chain sequence position, the source and trust boundary, and the
 * boundary-absence finding.
 *
 * Two distinct provenance paths exist:
 * 1. `SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE`: the live dispatcher
 *    aborted in the same process before any boundary write was attempted.
 * 2. `DURABLE_READ_VERIFIED_NO_BOUNDARY`: a recovery reconciler or operator
 *    relies on a durable storage adapter read-back confirming that no boundary
 *    event or attempt identity was committed.
 *
 * TRUST BOUNDARY: This pure module never fabricates a storage proof and cannot
 * inspect persistence itself. A source declaration is not independent
 * persistence verification; the durable adapter must supply the decisive proof
 * at commit time via conditional CAS on `(claimId, status = CLAIMED, lockVersion)`
 * while confirming no boundary event or attempt row exists. Any
 * `"UNVERIFIED_DECLARATION"` is rejected.
 */
export interface DurablePreBoundaryAbsenceEstablishment {
  readonly claimId: string;
  readonly observedLockVersion: number;
  readonly observedLastEventSequence: number;
  readonly observedAt: string;
  readonly basis: DurablePreBoundaryAbsenceBasis;
  readonly source: DurablePreBoundaryAbsenceSource;
  readonly trustBoundary: "CALLER_ATTESTED_NOT_INDEPENDENTLY_VERIFIED_BY_THIS_MODULE";
  readonly durableReadVerification: DurablePreBoundaryAbsenceVerification;
  readonly boundaryEntryAbsent: boolean;
}

export const durablePreBoundaryAbsenceEstablishmentSchema: z.ZodType<DurablePreBoundaryAbsenceEstablishment> =
  z
    .object({
      claimId: uuidSchema,
      observedLockVersion: z.number().int().min(1),
      observedLastEventSequence: z.number().int().min(1),
      observedAt: isoTimestampSchema,
      basis: z.enum([
        "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE",
        "DURABLE_READ_VERIFIED_NO_BOUNDARY",
      ]),
      source: z.enum([
        "LIVE_DISPATCHER_PRE_BOUNDARY_ABORT",
        "DURABLE_STORAGE_ADAPTER_READ_BACK",
      ]),
      trustBoundary: z.literal(
        "CALLER_ATTESTED_NOT_INDEPENDENTLY_VERIFIED_BY_THIS_MODULE"
      ),
      durableReadVerification: z.enum([
        "NOT_APPLICABLE_SAME_PROCESS_PRE_WRITE",
        "ADAPTER_CONFIRMED_NO_BOUNDARY_EVENT_OR_ATTEMPT",
        "UNVERIFIED_DECLARATION",
      ]),
      boundaryEntryAbsent: z.boolean(),
    })
    .strict();

export interface DurableClaimTransitionProposal {
  readonly claimId: string;
  readonly expectedPreviousStatus: DispatchClaimStatus;
  readonly expectedLockVersion: number;
  readonly targetStatus: DispatchClaimStatus;
  readonly actor: DurableTransitionActor;
  readonly proposedAt: string;
  readonly proposedEventId: string;
  readonly details: string | null;
  readonly attempt: DurableDispatchAttemptIdentity | null;
  readonly authorizationRevalidation: DurableAuthorizationRevalidation | null;
  readonly outcomeEvidence: DurableDispatchOutcomeEvidence | null;
  readonly preBoundaryAbsence: DurablePreBoundaryAbsenceEstablishment | null;
}

const durableClaimTransitionProposalEnvelopeSchema = z
  .object({
    claimId: uuidSchema,
    expectedPreviousStatus: dispatchClaimStatusSchema,
    expectedLockVersion: z.number().int().min(1),
    targetStatus: dispatchClaimStatusSchema,
    actor: durableTransitionActorSchema,
    proposedAt: isoTimestampSchema,
    proposedEventId: uuidSchema,
    details: z.string().max(512).nullable(),
    attempt: z.unknown().nullable(),
    authorizationRevalidation: z.unknown().nullable(),
    outcomeEvidence: z.unknown().nullable(),
    preBoundaryAbsence: z.unknown().nullable(),
  })
  .strict();

export const durableClaimTransitionProposalSchema: z.ZodType<DurableClaimTransitionProposal> =
  z
    .object({
      claimId: uuidSchema,
      expectedPreviousStatus: dispatchClaimStatusSchema,
      expectedLockVersion: z.number().int().min(1),
      targetStatus: dispatchClaimStatusSchema,
      actor: durableTransitionActorSchema,
      proposedAt: isoTimestampSchema,
      proposedEventId: uuidSchema,
      details: z.string().max(512).nullable(),
      attempt: durableDispatchAttemptIdentitySchema.nullable(),
      authorizationRevalidation: durableAuthorizationRevalidationSchema.nullable(),
      outcomeEvidence: durableDispatchOutcomeEvidenceSchema.nullable(),
      preBoundaryAbsence: durablePreBoundaryAbsenceEstablishmentSchema.nullable(),
    })
    .strict();

export interface DurableTransitionContext {
  readonly current: DurableDispatchClaimRecord;
  readonly events: readonly DurableDispatchTransitionEvent[];
  readonly sessionLatch: DurableSessionSafetyLatch | null;
}

export type DurableTransitionRejectionCode =
  | "CLAIM_ID_MISMATCH"
  | "CORRUPT_CLAIM_RECORD"
  | "INCONSISTENT_EVENT_CHAIN"
  | "DUPLICATE_BOUNDARY_CLAIM"
  | "STALE_STATUS"
  | "VERSION_CONFLICT"
  | "ILLEGAL_TRANSITION"
  | "SESSION_LATCHED"
  | "INVALID_PROPOSAL"
  | "TIMESTAMP_REGRESSION"
  | "ATTEMPT_IDENTITY_REQUIRED"
  | "ATTEMPT_IDENTITY_INVALID"
  | "ATTEMPT_ID_EQUALS_CLAIM_ID"
  | "ACTOR_NOT_PERMITTED"
  | "AUTHORIZATION_NOT_REVALIDATED"
  | "PRE_BOUNDARY_ABSENCE_NOT_ESTABLISHED"
  | "SUCCESS_EVIDENCE_REQUIRED"
  | "POST_BOUNDARY_FAILED_CONFIRMED_NOT_ESTABLISHABLE";

export interface DurableCompareAndSwap {
  readonly claimId: string;
  readonly expectedStatus: DispatchClaimStatus;
  readonly expectedLockVersion: number;
  readonly newStatus: DispatchClaimStatus;
  readonly newLockVersion: number;
}

export type DurableClaimTransitionDecision =
  | {
      readonly accepted: true;
      readonly compareAndSwap: DurableCompareAndSwap;
      readonly nextRecord: DurableDispatchClaimRecord;
      readonly event: DurableDispatchTransitionEvent;
      readonly latchToPersist: DurableSessionSafetyLatch | null;
      readonly sessionLatchedAfterTransition: boolean;
      readonly requiredAtomicWrites: readonly DurableAtomicWrite[];
      readonly attemptToPersist: DurableDispatchAttemptIdentity | null;
      readonly outcomeEvidenceToAppend: DurableDispatchOutcomeEvidence | null;
      /** A committed transition never by itself proves external execution. */
      readonly provesExternalExecution: false;
      /**
       * This pure module has no independent physical verifier, so it never
       * establishes a physical outcome. Appended evidence is, at most, a
       * structurally valid producer assertion.
       */
      readonly physicalOutcomeIndependentlyEstablished: false;
      readonly evidenceTrust: "NONE" | "STRUCTURALLY_VALID_PRODUCER_ASSERTION";
      /** True when the appended evidence is mock-derived and says nothing about Docker. */
      readonly mockEvidenceOnly: boolean;
    }
  | {
      readonly accepted: false;
      readonly code: DurableTransitionRejectionCode;
      readonly detail: string;
    };

export type DurableAcceptedTransitionDecision = Extract<
  DurableClaimTransitionDecision,
  { readonly accepted: true }
>;

function transitionRejection(
  code: DurableTransitionRejectionCode,
  detail: string
): DurableClaimTransitionDecision {
  return Object.freeze({ accepted: false, code, detail });
}

/**
 * Structural and chronological binding of an evidence record to a claim's
 * committed boundary attempt. This establishes that the record is well-formed
 * and consistent, NOT that its content is true.
 */
function evidenceMatchesClaim(
  evidence: DurableDispatchOutcomeEvidence,
  claim: DurableDispatchClaimRecord,
  proposedAt: string
): boolean {
  if (
    !durableDispatchOutcomeEvidenceSchema.safeParse(evidence).success ||
    evidence.claimId !== claim.claimId ||
    claim.boundaryAttemptId === null ||
    evidence.dispatchAttemptId !== claim.boundaryAttemptId ||
    claim.boundaryEnteredAt === null
  ) {
    return false;
  }
  const recordedMs = Date.parse(evidence.recordedAt);
  return (
    recordedMs >= Date.parse(claim.boundaryEnteredAt) &&
    recordedMs <= Date.parse(proposedAt)
  );
}

export function decideDurableClaimTransition(
  context: DurableTransitionContext,
  proposal: DurableClaimTransitionProposal
): DurableClaimTransitionDecision {
  const { current, events, sessionLatch } = context;

  if (!durableDispatchClaimRecordSchema.safeParse(current).success) {
    return transitionRejection("CORRUPT_CLAIM_RECORD", "Current claim record failed strict validation");
  }

  const chain = validateDurableEventChain(current, events);
  if (!chain.valid) {
    return transitionRejection("INCONSISTENT_EVENT_CHAIN", `${chain.code}: ${chain.detail}`);
  }

  if (!durableClaimTransitionProposalEnvelopeSchema.safeParse(proposal).success) {
    return transitionRejection(
      "INVALID_PROPOSAL",
      "Proposal failed strict envelope validation (malformed field, invalid actor/details, or unknown field)"
    );
  }

  if (proposal.claimId !== current.claimId) {
    return transitionRejection("CLAIM_ID_MISMATCH", "Proposal targets a different claim");
  }

  const targetsBoundary = proposal.targetStatus === "DISPATCH_BOUNDARY_ENTERED";

  if (
    proposal.attempt !== null &&
    !durableDispatchAttemptIdentitySchema.safeParse(proposal.attempt).success
  ) {
    return transitionRejection(
      targetsBoundary ? "ATTEMPT_IDENTITY_INVALID" : "INVALID_PROPOSAL",
      "Attempt identity failed strict schema validation"
    );
  }

  if (
    proposal.preBoundaryAbsence !== null &&
    !durablePreBoundaryAbsenceEstablishmentSchema.safeParse(proposal.preBoundaryAbsence).success
  ) {
    return transitionRejection(
      "INVALID_PROPOSAL",
      "preBoundaryAbsence failed strict schema validation"
    );
  }

  if (
    proposal.outcomeEvidence !== null &&
    !durableDispatchOutcomeEvidenceSchema.safeParse(proposal.outcomeEvidence).success
  ) {
    return transitionRejection(
      proposal.targetStatus === "SUCCEEDED" ? "SUCCESS_EVIDENCE_REQUIRED" : "INVALID_PROPOSAL",
      "outcomeEvidence failed strict schema validation"
    );
  }

  if (
    proposal.authorizationRevalidation !== null &&
    !durableAuthorizationRevalidationSchema.safeParse(proposal.authorizationRevalidation).success
  ) {
    return transitionRejection(
      targetsBoundary ? "AUTHORIZATION_NOT_REVALIDATED" : "INVALID_PROPOSAL",
      "Current authorization attestation not acceptable: REVALIDATION_MALFORMED"
    );
  }

  if (
    !targetsBoundary &&
    (proposal.attempt !== null || proposal.authorizationRevalidation !== null)
  ) {
    return transitionRejection(
      "INVALID_PROPOSAL",
      "attempt and authorizationRevalidation are only permitted on DISPATCH_BOUNDARY_ENTERED proposals"
    );
  }

  if (proposal.targetStatus !== "FAILED_CONFIRMED" && proposal.preBoundaryAbsence !== null) {
    return transitionRejection(
      "INVALID_PROPOSAL",
      "preBoundaryAbsence is only permitted on FAILED_CONFIRMED proposals"
    );
  }

  if (targetsBoundary && proposal.outcomeEvidence !== null) {
    return transitionRejection(
      "INVALID_PROPOSAL",
      "outcomeEvidence is not permitted on DISPATCH_BOUNDARY_ENTERED proposals"
    );
  }

  if (!durableClaimTransitionProposalSchema.safeParse(proposal).success) {
    return transitionRejection("INVALID_PROPOSAL", "Proposal failed strict schema validation");
  }

  if (targetsBoundary && chain.boundaryEventCount > 0) {
    return transitionRejection(
      "DUPLICATE_BOUNDARY_CLAIM",
      "This claim has already entered its dispatch boundary; a second boundary claim is rejected"
    );
  }

  if (proposal.expectedPreviousStatus !== current.status) {
    return transitionRejection(
      "STALE_STATUS",
      `Expected ${proposal.expectedPreviousStatus} but current status is ${current.status}`
    );
  }
  if (proposal.expectedLockVersion !== current.lockVersion) {
    return transitionRejection(
      "VERSION_CONFLICT",
      `Expected lock version ${proposal.expectedLockVersion} but current is ${current.lockVersion}`
    );
  }

  if (!canTransitionClaimStatus(current.status, proposal.targetStatus)) {
    return transitionRejection(
      "ILLEGAL_TRANSITION",
      `${current.status} -> ${proposal.targetStatus} is not a legal P1 transition`
    );
  }

  const lastEvent = events[events.length - 1];
  if (
    lastEvent !== undefined &&
    Date.parse(proposal.proposedAt) < Date.parse(lastEvent.occurredAt)
  ) {
    return transitionRejection("TIMESTAMP_REGRESSION", "Proposal predates the latest durable event");
  }

  // Latched sessions only permit uncertainty terminalization (mirrors P1).
  if (sessionLatch !== null) {
    const uncertaintyTerminalization =
      proposal.targetStatus === "OUTCOME_UNKNOWN" ||
      (proposal.targetStatus === "BLOCKED" &&
        isUnresolvedPostBoundaryStatus(current.status));
    if (!uncertaintyTerminalization) {
      return transitionRejection(
        "SESSION_LATCHED",
        "Latched sessions permit only uncertainty terminalization"
      );
    }
  }

  let attemptToPersist: DurableDispatchAttemptIdentity | null = null;
  let outcomeEvidenceToAppend: DurableDispatchOutcomeEvidence | null = null;
  let eventAttemptId: string | null = null;

  switch (proposal.targetStatus) {
    case "DISPATCH_BOUNDARY_ENTERED": {
      if (proposal.actor !== "DISPATCHER") {
        return transitionRejection("ACTOR_NOT_PERMITTED", "Only a live dispatcher may enter the boundary");
      }
      if (proposal.attempt === null) {
        return transitionRejection("ATTEMPT_IDENTITY_REQUIRED", "Boundary entry requires a dispatch attempt identity");
      }
      if (proposal.attempt.claimId !== current.claimId) {
        return transitionRejection("ATTEMPT_IDENTITY_INVALID", "Attempt identity is bound to another claim");
      }
      if (proposal.attempt.dispatchAttemptId === current.claimId) {
        return transitionRejection(
          "ATTEMPT_ID_EQUALS_CLAIM_ID",
          "dispatchAttemptId must be distinct from claimId"
        );
      }
      const attemptCreatedMs = Date.parse(proposal.attempt.createdAt);
      const claimedAtMs = Date.parse(current.claimedAt);
      const precedingEventMs =
        lastEvent !== undefined ? Date.parse(lastEvent.occurredAt) : claimedAtMs;
      const proposedAtMs = Date.parse(proposal.proposedAt);
      if (attemptCreatedMs < claimedAtMs || attemptCreatedMs < precedingEventMs) {
        return transitionRejection(
          "ATTEMPT_IDENTITY_INVALID",
          "Attempt createdAt predates claim admission or the preceding event"
        );
      }
      if (attemptCreatedMs > proposedAtMs) {
        return transitionRejection(
          "ATTEMPT_IDENTITY_INVALID",
          "Attempt createdAt is after the proposed boundary-entry timestamp"
        );
      }
      const evaluation = evaluateDurableAuthorizationForBoundary({
        reference: current.authorization,
        claim: current,
        dispatchAttemptId: proposal.attempt.dispatchAttemptId,
        evaluatedAt: proposal.proposedAt,
        revalidation: proposal.authorizationRevalidation,
      });
      if (!evaluation.attestationAcceptableForBoundaryEntry) {
        return transitionRejection(
          "AUTHORIZATION_NOT_REVALIDATED",
          `Current authorization attestation not acceptable: ${evaluation.failures.join(",")}`
        );
      }
      attemptToPersist = proposal.attempt;
      eventAttemptId = proposal.attempt.dispatchAttemptId;
      break;
    }

    case "FAILED_CONFIRMED": {
      if (current.status === "CLAIMED") {
        const absence = proposal.preBoundaryAbsence;
        if (
          absence === null ||
          !absence.boundaryEntryAbsent ||
          absence.durableReadVerification === "UNVERIFIED_DECLARATION" ||
          absence.claimId !== current.claimId ||
          absence.observedLockVersion !== current.lockVersion ||
          absence.observedLastEventSequence !== events.length ||
          current.boundaryEnteredAt !== null ||
          current.boundaryAttemptId !== null ||
          chain.boundaryEventCount !== 0
        ) {
          return transitionRejection(
            "PRE_BOUNDARY_ABSENCE_NOT_ESTABLISHED",
            "FAILED_CONFIRMED from CLAIMED requires verified, non-stale, claim-bound pre-boundary absence provenance"
          );
        }
        const observedMs = Date.parse(absence.observedAt);
        const claimedAtMs = Date.parse(current.claimedAt);
        const precedingEventMs =
          lastEvent !== undefined ? Date.parse(lastEvent.occurredAt) : claimedAtMs;
        if (
          observedMs < claimedAtMs ||
          observedMs < precedingEventMs ||
          observedMs > Date.parse(proposal.proposedAt)
        ) {
          return transitionRejection(
            "PRE_BOUNDARY_ABSENCE_NOT_ESTABLISHED",
            "Pre-boundary absence observation timestamp is outside the valid claim-to-proposal window"
          );
        }
        if (absence.basis === "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE") {
          if (
            absence.source !== "LIVE_DISPATCHER_PRE_BOUNDARY_ABORT" ||
            absence.durableReadVerification !== "NOT_APPLICABLE_SAME_PROCESS_PRE_WRITE"
          ) {
            return transitionRejection(
              "PRE_BOUNDARY_ABSENCE_NOT_ESTABLISHED",
              "Same-process pre-boundary abort provenance has inconsistent source or verification kind"
            );
          }
          if (proposal.actor !== "DISPATCHER") {
            return transitionRejection(
              "ACTOR_NOT_PERMITTED",
              "Same-process pre-boundary rejection may only be asserted by the live dispatcher"
            );
          }
        } else {
          if (
            absence.source !== "DURABLE_STORAGE_ADAPTER_READ_BACK" ||
            absence.durableReadVerification !== "ADAPTER_CONFIRMED_NO_BOUNDARY_EVENT_OR_ATTEMPT"
          ) {
            return transitionRejection(
              "PRE_BOUNDARY_ABSENCE_NOT_ESTABLISHED",
              "Durable read pre-boundary absence requires adapter read-back confirmation of no boundary event or attempt"
            );
          }
          if (proposal.actor === "DISPATCHER") {
            return transitionRejection(
              "ACTOR_NOT_PERMITTED",
              "Durable read recovery absence may only be asserted by RECOVERY_RECONCILER or OPERATOR"
            );
          }
        }
      } else {
        // DISPATCH_BOUNDARY_ENTERED -> FAILED_CONFIRMED is legal in P1, but this
        // pure contract cannot establish external nonexecution or the absence of
        // physical side effects: it has no independent verifier, and an actor
        // string plus a producer-asserted category prove neither. It therefore
        // refuses the transition. The conservative P1 route is
        // OUTCOME_UNKNOWN -> BLOCKED with failure evidence attached.
        return transitionRejection(
          "POST_BOUNDARY_FAILED_CONFIRMED_NOT_ESTABLISHABLE",
          "Post-boundary FAILED_CONFIRMED cannot be established by this contract; use OUTCOME_UNKNOWN then BLOCKED with operator review"
        );
      }
      break;
    }

    case "SUCCEEDED": {
      const evidence = proposal.outcomeEvidence;
      if (
        evidence === null ||
        evidence.category !== "POST_STATE_VERIFIED_SUCCESS" ||
        !evidenceMatchesClaim(evidence, current, proposal.proposedAt)
      ) {
        return transitionRejection(
          "SUCCESS_EVIDENCE_REQUIRED",
          "SUCCEEDED requires structurally valid success evidence bound to the recorded attempt and chronologically consistent with the boundary entry"
        );
      }
      outcomeEvidenceToAppend = evidence;
      eventAttemptId = current.boundaryAttemptId;
      break;
    }

    case "OUTCOME_UNKNOWN":
    case "BLOCKED": {
      eventAttemptId = current.boundaryAttemptId;
      if (proposal.outcomeEvidence !== null) {
        if (!evidenceMatchesClaim(proposal.outcomeEvidence, current, proposal.proposedAt)) {
          return transitionRejection("INVALID_PROPOSAL", "Outcome evidence does not match the claim attempt or chronology");
        }
        outcomeEvidenceToAppend = proposal.outcomeEvidence;
      }
      break;
    }

    default:
      break;
  }

  const newLockVersion = current.lockVersion + 1;
  const becomesTerminal = isTerminalStatus(proposal.targetStatus);

  const nextRecord: DurableDispatchClaimRecord = Object.freeze({
    ...current,
    status: proposal.targetStatus,
    lockVersion: newLockVersion,
    boundaryEnteredAt: targetsBoundary ? proposal.proposedAt : current.boundaryEnteredAt,
    boundaryAttemptId:
      attemptToPersist !== null ? attemptToPersist.dispatchAttemptId : current.boundaryAttemptId,
    terminalizedAt: becomesTerminal ? proposal.proposedAt : current.terminalizedAt,
  });

  const event: DurableDispatchTransitionEvent = Object.freeze({
    eventId: proposal.proposedEventId,
    claimId: current.claimId,
    sequence: events.length + 1,
    fromStatus: current.status,
    toStatus: proposal.targetStatus,
    occurredAt: proposal.proposedAt,
    resultingLockVersion: newLockVersion,
    attemptId: eventAttemptId,
    actor: proposal.actor,
    details: proposal.details,
  });

  const latchRequired =
    proposal.targetStatus === "OUTCOME_UNKNOWN" ||
    (proposal.targetStatus === "BLOCKED" && isUnresolvedPostBoundaryStatus(current.status));

  const latchToPersist: DurableSessionSafetyLatch | null =
    latchRequired && sessionLatch === null
      ? Object.freeze({
          sessionId: current.sessionId,
          triggeringClaimId: current.claimId,
          reason:
            proposal.targetStatus === "OUTCOME_UNKNOWN"
              ? "OUTCOME_UNKNOWN"
              : "OPERATOR_BLOCKED_AFTER_UNCERTAINTY",
          latchedAt: proposal.proposedAt,
          permanent: true,
        } as const)
      : null;

  if (
    !durableDispatchClaimRecordSchema.safeParse(nextRecord).success ||
    !durableDispatchTransitionEventSchema.safeParse(event).success ||
    (latchToPersist !== null &&
      !durableSessionSafetyLatchSchema.safeParse(latchToPersist).success)
  ) {
    return transitionRejection(
      "INVALID_PROPOSAL",
      "Resulting durable claim record, transition event, or session latch failed strict validation"
    );
  }

  const writes: DurableAtomicWrite[] = ["CLAIM_ROW_CAS", "TRANSITION_EVENT_APPEND"];
  if (attemptToPersist !== null) writes.push("DISPATCH_ATTEMPT_IDENTITY");
  if (outcomeEvidenceToAppend !== null) writes.push("OUTCOME_EVIDENCE_APPEND");
  if (latchToPersist !== null) writes.push("SESSION_LATCH_PERSIST");

  return Object.freeze({
    accepted: true,
    compareAndSwap: Object.freeze({
      claimId: current.claimId,
      expectedStatus: current.status,
      expectedLockVersion: current.lockVersion,
      newStatus: proposal.targetStatus,
      newLockVersion,
    }),
    nextRecord,
    event,
    latchToPersist,
    sessionLatchedAfterTransition: sessionLatch !== null || latchRequired,
    requiredAtomicWrites: Object.freeze(writes),
    attemptToPersist,
    outcomeEvidenceToAppend,
    provesExternalExecution: false,
    physicalOutcomeIndependentlyEstablished: false,
    evidenceTrust:
      outcomeEvidenceToAppend === null ? "NONE" : "STRUCTURALLY_VALID_PRODUCER_ASSERTION",
    mockEvidenceOnly: outcomeEvidenceToAppend !== null && outcomeEvidenceToAppend.mockDerived,
  });
}

/**
 * Storage-level uniqueness helper: a dispatch attempt identity may be used by
 * at most one claim and may never equal any claim identity.
 */
export function checkDispatchAttemptUniqueness(
  attempt: DurableDispatchAttemptIdentity,
  knownAttemptIds: readonly string[],
  knownClaimIds: readonly string[]
): { readonly unique: boolean; readonly conflict: DurableUniqueConstraint | null } {
  if (
    knownAttemptIds.includes(attempt.dispatchAttemptId) ||
    knownClaimIds.includes(attempt.dispatchAttemptId)
  ) {
    return Object.freeze({ unique: false, conflict: "BOUNDARY_ATTEMPT_ID" });
  }
  return Object.freeze({ unique: true, conflict: null });
}

// =========================================================================
// SECTION IX: CRASH RECOVERY CLASSIFICATION
// =========================================================================

export type DurableCrashRecoveryCode =
  | "STORAGE_READ_UNAVAILABLE"
  | "NO_CLAIM_COMMITTED"
  | "CLAIM_PERSISTENCE_UNCERTAIN"
  | "CLAIMED_VERIFIED_NO_BOUNDARY"
  | "CLAIMED_STORAGE_CERTAINTY_INSUFFICIENT"
  | "BOUNDARY_ENTERED_OUTCOME_UNKNOWN"
  | "OUTCOME_UNKNOWN_UNRESOLVED"
  | "SUCCEEDED_EVIDENCE_STRUCTURALLY_VALID"
  | "SUCCEEDED_WITHOUT_VERIFIED_EVIDENCE"
  | "FAILED_CONFIRMED_PRE_BOUNDARY_VERIFIED"
  | "FAILED_CONFIRMED_POST_BOUNDARY_REVIEW_REQUIRED"
  | "BLOCKED_AFTER_UNCERTAINTY"
  | "BLOCKED_PRE_BOUNDARY"
  | "TERMINAL_PERSISTENCE_UNCERTAIN"
  | "EVENT_CHAIN_INCONSISTENT"
  | "RECOVERY_SNAPSHOT_INCONSISTENT"
  | "CORRUPT_OR_UNKNOWN_CLAIM_STATE";

export type DurableRecoveryPermittedAction =
  | "RETRY_READ_LATER"
  | "READ_ONLY_AUDIT"
  | "APPEND_AUDIT_EVIDENCE"
  | "SUBMIT_FRESH_CLAIM_WITH_NEW_IDENTITY_AND_GENERATION"
  | "TERMINALIZE_AS_FAILED_CONFIRMED"
  | "TRANSITION_TO_OUTCOME_UNKNOWN"
  | "TERMINALIZE_AS_BLOCKED"
  | "PERSIST_SESSION_LATCH"
  | "OPERATOR_REVIEW";

export type DurableRecoveryProhibitedAction =
  | "PHYSICAL_REDISPATCH"
  | "REUSE_CONSUMED_CAPABILITY"
  | "RECONSTRUCT_CAPABILITY_FROM_CLAIM_FIELDS"
  | "REENTER_BOUNDARY"
  | "ASSUME_SUCCESS"
  | "ASSUME_NONEXECUTION"
  | "AUTOMATIC_RETRY";

export interface DurableRecoverySnapshot {
  readonly lookup:
    | "CLAIM_ABSENT_VERIFIED"
    | "CLAIM_ABSENCE_UNCERTAIN"
    | "CLAIM_PRESENT"
    | "READ_UNAVAILABLE";
  readonly claim: DurableDispatchClaimRecord | null;
  /** Untrusted storage output; validated by validateDurableEventChain. */
  readonly events: readonly unknown[];
  readonly latch: DurableSessionSafetyLatch | null;
  /**
   * Observed persisted dispatch attempt identity from durable storage, or
   * null when no attempt row is present.
   */
  readonly attempt: DurableDispatchAttemptIdentity | null;
  readonly outcomeEvidence: DurableDispatchOutcomeEvidence | null;
  readonly commitCertainty: "COMMIT_VERIFIED" | "COMMIT_UNVERIFIED";
  /**
   * Storage positively established that neither a boundary transition event
   * nor a persisted dispatch attempt record was ever committed.
   */
  readonly boundaryAbsenceProvenByStorage: boolean;
  readonly terminalWriteUncertain: boolean;
}

export interface DurableRecommendedTransition {
  readonly targetStatus: DispatchClaimStatus;
  readonly actor: DurableTransitionActor;
}

export interface DurableCrashRecoveryClassification {
  readonly code: DurableCrashRecoveryCode;
  /** The P1 status this classification maps onto, or null if none is legal. */
  readonly p1StatusMapping: DispatchClaimStatus | null;
  readonly knownFacts: readonly string[];
  readonly uncertainFacts: readonly string[];
  readonly permittedActions: readonly DurableRecoveryPermittedAction[];
  readonly prohibitedActions: readonly DurableRecoveryProhibitedAction[];
  readonly sessionLatchRequired: boolean;
  readonly operatorReviewRequired: boolean;
  readonly physicalRedispatchProhibited: boolean;
  readonly recommendedTransition: DurableRecommendedTransition | null;
  /** Analytical label only; never a persisted P1 status. */
  readonly isAnalyticalLabelOnly: true;
}

const ALWAYS_PROHIBITED: readonly DurableRecoveryProhibitedAction[] = Object.freeze([
  "REUSE_CONSUMED_CAPABILITY",
  "RECONSTRUCT_CAPABILITY_FROM_CLAIM_FIELDS",
  "AUTOMATIC_RETRY",
]);

interface ClassificationSeed {
  readonly code: DurableCrashRecoveryCode;
  readonly p1StatusMapping: DispatchClaimStatus | null;
  readonly knownFacts: readonly string[];
  readonly uncertainFacts: readonly string[];
  readonly permittedActions: readonly DurableRecoveryPermittedAction[];
  readonly extraProhibited: readonly DurableRecoveryProhibitedAction[];
  readonly sessionLatchRequired: boolean;
  readonly operatorReviewRequired: boolean;
  readonly physicalRedispatchProhibited: boolean;
  readonly recommendedTransition: DurableRecommendedTransition | null;
}

function classification(seed: ClassificationSeed): DurableCrashRecoveryClassification {
  return Object.freeze({
    code: seed.code,
    p1StatusMapping: seed.p1StatusMapping,
    knownFacts: Object.freeze([...seed.knownFacts]),
    uncertainFacts: Object.freeze([...seed.uncertainFacts]),
    permittedActions: Object.freeze([...seed.permittedActions]),
    prohibitedActions: Object.freeze([
      ...(seed.physicalRedispatchProhibited ? (["PHYSICAL_REDISPATCH"] as const) : []),
      ...ALWAYS_PROHIBITED,
      ...seed.extraProhibited,
    ]),
    sessionLatchRequired: seed.sessionLatchRequired,
    operatorReviewRequired: seed.operatorReviewRequired,
    physicalRedispatchProhibited: seed.physicalRedispatchProhibited,
    recommendedTransition: seed.recommendedTransition,
    isAnalyticalLabelOnly: true,
  });
}

/** Conservative default for anything unknown, corrupt or inconsistent. */
function failClosed(
  code: DurableCrashRecoveryCode,
  knownFacts: readonly string[],
  uncertainFacts: readonly string[]
): DurableCrashRecoveryClassification {
  return classification({
    code,
    p1StatusMapping: null,
    knownFacts,
    uncertainFacts,
    permittedActions: [
      "READ_ONLY_AUDIT",
      "APPEND_AUDIT_EVIDENCE",
      "PERSIST_SESSION_LATCH",
      "OPERATOR_REVIEW",
    ],
    extraProhibited: ["REENTER_BOUNDARY", "ASSUME_SUCCESS", "ASSUME_NONEXECUTION"],
    sessionLatchRequired: true,
    operatorReviewRequired: true,
    physicalRedispatchProhibited: true,
    recommendedTransition: null,
  });
}

/**
 * A lookup state is only accepted when the rest of the snapshot does not
 * contradict it. Evidence is never silently discarded: any contradiction
 * fails closed.
 */
function findRecoverySnapshotContradictions(snapshot: DurableRecoverySnapshot): string[] {
  const contradictions: string[] = [];
  const noClaimEvidence = (label: string): void => {
    if (snapshot.claim !== null) {
      contradictions.push(`${label} but a claim record is present`);
      if (snapshot.claim.boundaryEnteredAt !== null || snapshot.claim.boundaryAttemptId !== null) {
        contradictions.push(`${label} but a dispatch boundary is recorded on the claim`);
      }
    }
    if (snapshot.events.length > 0) contradictions.push(`${label} but transition events exist`);
    if (snapshot.attempt !== null) {
      contradictions.push(`${label} but a persisted dispatch attempt record exists`);
    }
    if (snapshot.outcomeEvidence !== null) contradictions.push(`${label} but outcome evidence exists`);
    if (snapshot.terminalWriteUncertain) {
      contradictions.push(`${label} but a terminal write is flagged uncertain`);
    }
  };
  if (snapshot.latch !== null && !durableSessionSafetyLatchSchema.safeParse(snapshot.latch).success) {
    contradictions.push("Session latch failed strict validation");
  }

  switch (snapshot.lookup) {
    case "CLAIM_ABSENT_VERIFIED":
      noClaimEvidence("Claim absence was reported as verified");
      if (snapshot.commitCertainty !== "COMMIT_VERIFIED") {
        contradictions.push("Claim absence was reported as verified without commit certainty");
      }
      if (snapshot.latch !== null) {
        contradictions.push("Claim absence was reported as verified but a permanent session latch exists");
      }
      break;
    case "CLAIM_ABSENCE_UNCERTAIN":
      noClaimEvidence("Claim absence was reported as uncertain");
      break;
    case "READ_UNAVAILABLE":
      noClaimEvidence("Storage was reported as unreadable");
      break;
    case "CLAIM_PRESENT": {
      const claim = snapshot.claim;
      if (claim !== null) {
        if (snapshot.latch !== null && snapshot.latch.sessionId !== claim.sessionId) {
          contradictions.push("Session latch belongs to a different session than the claim");
        }
        if (snapshot.attempt !== null) {
          const parsedAttempt = durableDispatchAttemptIdentitySchema.safeParse(snapshot.attempt);
          if (!parsedAttempt.success) {
            contradictions.push("Persisted dispatch attempt failed strict schema validation");
          } else {
            const attempt = parsedAttempt.data;
            if (attempt.claimId !== claim.claimId) {
              contradictions.push("Persisted dispatch attempt belongs to a different claim");
            }
            if (attempt.dispatchAttemptId === claim.claimId) {
              contradictions.push("Persisted dispatch attempt ID cannot equal claimId");
            }
            if (claim.status === "CLAIMED") {
              contradictions.push(
                "Claim status is CLAIMED but a persisted dispatch attempt record exists"
              );
            }
            if (claim.boundaryEnteredAt === null || claim.boundaryAttemptId === null) {
              contradictions.push(
                "Persisted dispatch attempt exists but the claim records no committed boundary entry"
              );
            } else {
              if (attempt.dispatchAttemptId !== claim.boundaryAttemptId) {
                contradictions.push(
                  "Persisted dispatch attempt ID does not match the claim's recorded boundaryAttemptId"
                );
              }
              const attemptCreatedMs = Date.parse(attempt.createdAt);
              if (
                isoTimestampSchema.safeParse(claim.claimedAt).success &&
                attemptCreatedMs < Date.parse(claim.claimedAt)
              ) {
                contradictions.push(
                  "Persisted dispatch attempt createdAt precedes the claim's claimedAt timestamp"
                );
              }
              if (
                isoTimestampSchema.safeParse(claim.boundaryEnteredAt).success &&
                attemptCreatedMs > Date.parse(claim.boundaryEnteredAt)
              ) {
                contradictions.push(
                  "Persisted dispatch attempt createdAt exceeds the claim's boundaryEnteredAt timestamp"
                );
              }
            }
            const parsedEvents = snapshot.events
              .map((raw) => durableDispatchTransitionEventSchema.safeParse(raw))
              .filter(
                (
                  res
                ): res is z.ZodSafeParseSuccess<DurableDispatchTransitionEvent> => res.success
              )
              .map((res) => res.data);
            const boundaryEvents = parsedEvents.filter(
              (ev) => ev.toStatus === "DISPATCH_BOUNDARY_ENTERED"
            );
            if (boundaryEvents.length === 0) {
              contradictions.push(
                "Persisted dispatch attempt exists but no DISPATCH_BOUNDARY_ENTERED event is present"
              );
            } else {
              for (const boundaryEv of boundaryEvents) {
                if (boundaryEv.attemptId !== attempt.dispatchAttemptId) {
                  contradictions.push(
                    "Persisted dispatch attempt ID does not match the DISPATCH_BOUNDARY_ENTERED event attemptId"
                  );
                }
                if (Date.parse(attempt.createdAt) > Date.parse(boundaryEv.occurredAt)) {
                  contradictions.push(
                    "Persisted dispatch attempt createdAt exceeds the DISPATCH_BOUNDARY_ENTERED event occurredAt timestamp"
                  );
                }
              }
            }
            const admissionEvent = parsedEvents.find(
              (ev) => ev.sequence === 1 && ev.toStatus === "CLAIMED"
            );
            if (
              admissionEvent !== undefined &&
              Date.parse(attempt.createdAt) < Date.parse(admissionEvent.occurredAt)
            ) {
              contradictions.push(
                "Persisted dispatch attempt createdAt precedes the admission event occurredAt timestamp"
              );
            }
          }
        } else if (
          durableDispatchClaimRecordSchema.safeParse(claim).success &&
          claim.status !== "UNCLAIMED"
        ) {
          const verifiedChain = validateDurableEventChain(claim, snapshot.events);
          if (
            verifiedChain.valid &&
            (verifiedChain.boundaryEventCount > 0 ||
              claim.boundaryEnteredAt !== null ||
              claim.boundaryAttemptId !== null)
          ) {
            contradictions.push(
              "Verified event chain contains a committed DISPATCH_BOUNDARY_ENTERED event but persisted dispatch attempt record is missing"
            );
          }
        }
        if (snapshot.outcomeEvidence !== null) {
          const parsedEvidence = durableDispatchOutcomeEvidenceSchema.safeParse(
            snapshot.outcomeEvidence
          );
          if (!parsedEvidence.success) {
            contradictions.push("Outcome evidence failed strict schema validation");
          } else {
            const evidence = parsedEvidence.data;
            if (evidence.claimId !== claim.claimId) {
              contradictions.push("Outcome evidence belongs to a different claim");
            }
            if (claim.boundaryEnteredAt === null || claim.boundaryAttemptId === null) {
              contradictions.push("Outcome evidence exists but the claim records no boundary entry");
            } else {
              if (evidence.dispatchAttemptId !== claim.boundaryAttemptId) {
                contradictions.push(
                  "Outcome evidence belongs to a different dispatch attempt than the recorded boundary attempt"
                );
              }
              const recordedMs = Date.parse(evidence.recordedAt);
              if (
                isoTimestampSchema.safeParse(claim.boundaryEnteredAt).success &&
                recordedMs < Date.parse(claim.boundaryEnteredAt)
              ) {
                contradictions.push(
                  "Outcome evidence timestamp precedes the claim's recorded boundary entry"
                );
              }
              if (
                claim.terminalizedAt !== null &&
                isoTimestampSchema.safeParse(claim.terminalizedAt).success &&
                recordedMs > Date.parse(claim.terminalizedAt)
              ) {
                contradictions.push(
                  "Outcome evidence timestamp exceeds the claim's persisted terminalization timestamp"
                );
              } else if (
                claim.terminalizedAt === null &&
                claim.status !== "DISPATCH_BOUNDARY_ENTERED" &&
                snapshot.events.length > 0
              ) {
                const parsedLastEvent = durableDispatchTransitionEventSchema.safeParse(
                  snapshot.events[snapshot.events.length - 1]
                );
                if (
                  parsedLastEvent.success &&
                  recordedMs > Date.parse(parsedLastEvent.data.occurredAt)
                ) {
                  contradictions.push(
                    "Outcome evidence timestamp exceeds the corresponding persisted transition timestamp"
                  );
                }
              }
            }
          }
        }
        if (
          snapshot.boundaryAbsenceProvenByStorage &&
          (claim.boundaryEnteredAt !== null ||
            claim.boundaryAttemptId !== null ||
            snapshot.attempt !== null)
        ) {
          contradictions.push(
            "Boundary absence was proven by storage but the claim or snapshot records a boundary entry or attempt"
          );
        }
      }
      break;
    }
  }
  return contradictions;
}

export function classifyDurableCrashRecovery(
  snapshot: DurableRecoverySnapshot
): DurableCrashRecoveryClassification {
  const contradictions = findRecoverySnapshotContradictions(snapshot);
  if (contradictions.length > 0) {
    return failClosed(
      "RECOVERY_SNAPSHOT_INCONSISTENT",
      ["Recovery snapshot contradicts its own lookup state", ...contradictions],
      ["Whether a claim exists", "Whether a boundary was entered", "Whether execution occurred"]
    );
  }

  switch (snapshot.lookup) {
    case "READ_UNAVAILABLE":
      return classification({
        code: "STORAGE_READ_UNAVAILABLE",
        p1StatusMapping: null,
        knownFacts: ["Durable storage could not be read"],
        uncertainFacts: ["Whether any claim exists", "Whether a boundary was entered"],
        permittedActions: ["RETRY_READ_LATER", "READ_ONLY_AUDIT"],
        extraProhibited: ["REENTER_BOUNDARY", "ASSUME_SUCCESS", "ASSUME_NONEXECUTION"],
        sessionLatchRequired: false,
        operatorReviewRequired: false,
        physicalRedispatchProhibited: true,
        recommendedTransition: null,
      });
    case "CLAIM_ABSENT_VERIFIED":
      return classification({
        code: "NO_CLAIM_COMMITTED",
        p1StatusMapping: null,
        knownFacts: ["Durable storage verified that no claim was committed"],
        uncertainFacts: [],
        permittedActions:
          snapshot.latch === null
            ? ["READ_ONLY_AUDIT", "SUBMIT_FRESH_CLAIM_WITH_NEW_IDENTITY_AND_GENERATION"]
            : ["READ_ONLY_AUDIT", "OPERATOR_REVIEW"],
        extraProhibited: ["ASSUME_SUCCESS"],
        sessionLatchRequired: snapshot.latch !== null,
        operatorReviewRequired: snapshot.latch !== null,
        physicalRedispatchProhibited: snapshot.latch !== null,
        recommendedTransition: null,
      });
    case "CLAIM_ABSENCE_UNCERTAIN":
      return classification({
        code: "CLAIM_PERSISTENCE_UNCERTAIN",
        p1StatusMapping: null,
        knownFacts: ["A claim write was attempted"],
        uncertainFacts: ["Whether the claim committed"],
        permittedActions: [
          "RETRY_READ_LATER",
          "READ_ONLY_AUDIT",
          "PERSIST_SESSION_LATCH",
          "OPERATOR_REVIEW",
        ],
        extraProhibited: ["REENTER_BOUNDARY", "ASSUME_NONEXECUTION"],
        sessionLatchRequired: true,
        operatorReviewRequired: true,
        physicalRedispatchProhibited: true,
        recommendedTransition: null,
      });
    case "CLAIM_PRESENT":
      break;
  }

  const claim = snapshot.claim;
  if (claim === null) {
    return failClosed(
      "CORRUPT_OR_UNKNOWN_CLAIM_STATE",
      ["Storage reported a present claim but returned no record"],
      ["Entire claim state"]
    );
  }
  if (!durableDispatchClaimRecordSchema.safeParse(claim).success) {
    return failClosed(
      "CORRUPT_OR_UNKNOWN_CLAIM_STATE",
      ["Claim record failed strict validation (unknown status, malformed field or extra field)"],
      ["Entire claim state"]
    );
  }
  if (claim.status === "UNCLAIMED") {
    return failClosed(
      "CORRUPT_OR_UNKNOWN_CLAIM_STATE",
      ["A durable claim can never be UNCLAIMED"],
      ["Entire claim state"]
    );
  }

  const chain = validateDurableEventChain(claim, snapshot.events);
  if (!chain.valid) {
    return failClosed(
      "EVENT_CHAIN_INCONSISTENT",
      [`Event chain failed validation: ${chain.code}`],
      ["True claim history", "Whether a boundary was entered"]
    );
  }

  if (
    (chain.boundaryEventCount > 0 ||
      claim.boundaryEnteredAt !== null ||
      claim.boundaryAttemptId !== null) &&
    snapshot.attempt === null
  ) {
    return failClosed(
      "RECOVERY_SNAPSHOT_INCONSISTENT",
      [
        "Verified event chain contains a committed DISPATCH_BOUNDARY_ENTERED event but persisted dispatch attempt record is missing",
      ],
      ["Whether external execution occurred", "Why atomic attempt persistence is missing"]
    );
  }

  const status = claim.status;
  const terminal = isTerminalStatus(status);
  const sessionLatched = snapshot.latch !== null;

  if (snapshot.terminalWriteUncertain) {
    return classification({
      code: "TERMINAL_PERSISTENCE_UNCERTAIN",
      p1StatusMapping: isUnresolvedPostBoundaryStatus(status) ? "OUTCOME_UNKNOWN" : null,
      knownFacts: [`Last verified status is ${status}`],
      uncertainFacts: ["Whether a terminal write committed", "External outcome"],
      permittedActions: [
        "RETRY_READ_LATER",
        "READ_ONLY_AUDIT",
        "APPEND_AUDIT_EVIDENCE",
        "PERSIST_SESSION_LATCH",
        "OPERATOR_REVIEW",
        ...(status === "DISPATCH_BOUNDARY_ENTERED"
          ? (["TRANSITION_TO_OUTCOME_UNKNOWN"] as const)
          : []),
      ],
      extraProhibited: ["REENTER_BOUNDARY", "ASSUME_SUCCESS", "ASSUME_NONEXECUTION"],
      sessionLatchRequired: true,
      operatorReviewRequired: true,
      physicalRedispatchProhibited: true,
      recommendedTransition:
        status === "DISPATCH_BOUNDARY_ENTERED"
          ? { targetStatus: "OUTCOME_UNKNOWN", actor: "RECOVERY_RECONCILER" }
          : null,
    });
  }

  if (terminal && snapshot.commitCertainty !== "COMMIT_VERIFIED") {
    return classification({
      code: "TERMINAL_PERSISTENCE_UNCERTAIN",
      p1StatusMapping: null,
      knownFacts: [`Read model reports ${status} but commit is unverified`],
      uncertainFacts: ["Whether the terminal state is durable"],
      permittedActions: ["RETRY_READ_LATER", "READ_ONLY_AUDIT", "PERSIST_SESSION_LATCH", "OPERATOR_REVIEW"],
      extraProhibited: ["REENTER_BOUNDARY", "ASSUME_SUCCESS", "ASSUME_NONEXECUTION"],
      sessionLatchRequired: true,
      operatorReviewRequired: true,
      physicalRedispatchProhibited: true,
      recommendedTransition: null,
    });
  }

  switch (status) {
    case "CLAIMED": {
      const absenceProven =
        snapshot.commitCertainty === "COMMIT_VERIFIED" &&
        snapshot.boundaryAbsenceProvenByStorage &&
        snapshot.attempt === null &&
        chain.boundaryEventCount === 0 &&
        claim.boundaryEnteredAt === null &&
        claim.boundaryAttemptId === null;
      if (absenceProven) {
        return classification({
          code: "CLAIMED_VERIFIED_NO_BOUNDARY",
          p1StatusMapping: "FAILED_CONFIRMED",
          knownFacts: [
            "Claim is CLAIMED and storage verified neither a boundary entry nor a dispatch attempt was ever committed",
            "The old in-memory capability is gone and cannot be reconstructed",
            ...(sessionLatched
              ? ["Session is permanently latched; new claims and non-uncertainty transitions are blocked"]
              : []),
          ],
          uncertainFacts: [],
          permittedActions: sessionLatched
            ? [
                "READ_ONLY_AUDIT",
                "APPEND_AUDIT_EVIDENCE",
                "OPERATOR_REVIEW",
              ]
            : [
                "READ_ONLY_AUDIT",
                "APPEND_AUDIT_EVIDENCE",
                "TERMINALIZE_AS_FAILED_CONFIRMED",
                "SUBMIT_FRESH_CLAIM_WITH_NEW_IDENTITY_AND_GENERATION",
              ],
          extraProhibited: ["REENTER_BOUNDARY"],
          sessionLatchRequired: sessionLatched,
          operatorReviewRequired: sessionLatched,
          // The consumed/abandoned claim itself is never redispatched.
          physicalRedispatchProhibited: true,
          recommendedTransition: sessionLatched
            ? null
            : {
                targetStatus: "FAILED_CONFIRMED",
                actor: "RECOVERY_RECONCILER",
              },
        });
      }
      return classification({
        code: "CLAIMED_STORAGE_CERTAINTY_INSUFFICIENT",
        p1StatusMapping: null,
        knownFacts: ["Read model shows CLAIMED"],
        uncertainFacts: [
          "Whether a boundary entry commit was lost or is pending",
          "Whether external execution began",
        ],
        permittedActions: [
          "RETRY_READ_LATER",
          "READ_ONLY_AUDIT",
          "APPEND_AUDIT_EVIDENCE",
          "PERSIST_SESSION_LATCH",
          "OPERATOR_REVIEW",
        ],
        extraProhibited: ["REENTER_BOUNDARY", "ASSUME_NONEXECUTION"],
        sessionLatchRequired: true,
        operatorReviewRequired: true,
        physicalRedispatchProhibited: true,
        recommendedTransition: null,
      });
    }

    case "DISPATCH_BOUNDARY_ENTERED":
      return classification({
        code: "BOUNDARY_ENTERED_OUTCOME_UNKNOWN",
        p1StatusMapping: "OUTCOME_UNKNOWN",
        knownFacts: [
          "A boundary entry was committed",
          "A local dispatcher was authorized to attempt external execution",
          ...(snapshot.attempt !== null
            ? [
                "Persisted dispatch attempt identity matches the committed boundary attempt, which still does not prove physical execution",
              ]
            : []),
        ],
        uncertainFacts: [
          "Whether the external command was ever started",
          "Whether it completed, partially completed, or failed",
          "Whether post-state verification ran",
        ],
        permittedActions: [
          "READ_ONLY_AUDIT",
          "APPEND_AUDIT_EVIDENCE",
          "TRANSITION_TO_OUTCOME_UNKNOWN",
          "PERSIST_SESSION_LATCH",
          "OPERATOR_REVIEW",
        ],
        extraProhibited: ["REENTER_BOUNDARY", "ASSUME_SUCCESS", "ASSUME_NONEXECUTION"],
        sessionLatchRequired: true,
        operatorReviewRequired: true,
        physicalRedispatchProhibited: true,
        recommendedTransition: {
          targetStatus: "OUTCOME_UNKNOWN",
          actor: "RECOVERY_RECONCILER",
        },
      });

    case "OUTCOME_UNKNOWN":
      return classification({
        code: "OUTCOME_UNKNOWN_UNRESOLVED",
        p1StatusMapping: "OUTCOME_UNKNOWN",
        knownFacts: ["Claim is OUTCOME_UNKNOWN; P1 permits only OUTCOME_UNKNOWN -> BLOCKED"],
        uncertainFacts: ["Whether the external operation ran or what it produced"],
        permittedActions: [
          "READ_ONLY_AUDIT",
          "APPEND_AUDIT_EVIDENCE",
          "PERSIST_SESSION_LATCH",
          "TERMINALIZE_AS_BLOCKED",
          "OPERATOR_REVIEW",
        ],
        extraProhibited: ["REENTER_BOUNDARY", "ASSUME_SUCCESS", "ASSUME_NONEXECUTION"],
        sessionLatchRequired: true,
        operatorReviewRequired: true,
        physicalRedispatchProhibited: true,
        recommendedTransition: null,
      });

    case "SUCCEEDED": {
      const evidence = snapshot.outcomeEvidence;
      const evidenceOk =
        evidence !== null &&
        evidence.category === "POST_STATE_VERIFIED_SUCCESS" &&
        claim.terminalizedAt !== null &&
        evidenceMatchesClaim(evidence, claim, claim.terminalizedAt) &&
        chain.boundaryEventCount === 1;
      if (evidenceOk) {
        return classification({
          code: "SUCCEEDED_EVIDENCE_STRUCTURALLY_VALID",
          p1StatusMapping: "SUCCEEDED",
          knownFacts: [
            "Terminal SUCCEEDED committed with structurally valid, attempt-bound success evidence",
            "The evidence is a producer assertion; this contract has no independent physical verifier",
            evidence.mockDerived
              ? "Evidence is mock-derived and says nothing about Docker or physical execution"
              : "Evidence is not mock-derived but is not independently verified here",
          ],
          uncertainFacts: ["Physical outcome is not independently established by this contract"],
          permittedActions: sessionLatched
            ? ["READ_ONLY_AUDIT", "APPEND_AUDIT_EVIDENCE", "OPERATOR_REVIEW"]
            : ["READ_ONLY_AUDIT", "APPEND_AUDIT_EVIDENCE"],
          extraProhibited: ["REENTER_BOUNDARY"],
          sessionLatchRequired: sessionLatched,
          operatorReviewRequired: sessionLatched,
          physicalRedispatchProhibited: true,
          recommendedTransition: null,
        });
      }
      return failClosed(
        "SUCCEEDED_WITHOUT_VERIFIED_EVIDENCE",
        ["Claim is SUCCEEDED but attempt-bound success evidence is missing or inconsistent"],
        ["Whether the external operation actually succeeded"]
      );
    }

    case "FAILED_CONFIRMED": {
      if (chain.boundaryEventCount === 0) {
        return classification({
          code: "FAILED_CONFIRMED_PRE_BOUNDARY_VERIFIED",
          p1StatusMapping: "FAILED_CONFIRMED",
          knownFacts: [
            "Terminal FAILED_CONFIRMED committed",
            "Event chain proves no boundary entry ever occurred",
            ...(sessionLatched
              ? ["Session is permanently latched; new claims are blocked"]
              : []),
          ],
          uncertainFacts: [],
          permittedActions: sessionLatched
            ? ["READ_ONLY_AUDIT", "APPEND_AUDIT_EVIDENCE", "OPERATOR_REVIEW"]
            : [
                "READ_ONLY_AUDIT",
                "APPEND_AUDIT_EVIDENCE",
                "SUBMIT_FRESH_CLAIM_WITH_NEW_IDENTITY_AND_GENERATION",
              ],
          extraProhibited: ["REENTER_BOUNDARY"],
          sessionLatchRequired: sessionLatched,
          operatorReviewRequired: sessionLatched,
          physicalRedispatchProhibited: true,
          recommendedTransition: null,
        });
      }
      return classification({
        code: "FAILED_CONFIRMED_POST_BOUNDARY_REVIEW_REQUIRED",
        p1StatusMapping: "FAILED_CONFIRMED",
        knownFacts: ["FAILED_CONFIRMED follows a committed boundary entry"],
        uncertainFacts: ["Whether the failure evidence reflects the true external state"],
        permittedActions: ["READ_ONLY_AUDIT", "APPEND_AUDIT_EVIDENCE", "PERSIST_SESSION_LATCH", "OPERATOR_REVIEW"],
        extraProhibited: ["REENTER_BOUNDARY", "ASSUME_NONEXECUTION"],
        sessionLatchRequired: true,
        operatorReviewRequired: true,
        physicalRedispatchProhibited: true,
        recommendedTransition: null,
      });
    }

    case "BLOCKED": {
      const afterUncertainty =
        chain.boundaryEventCount === 1 ||
        snapshot.events.some((rawEvent) => {
          const parsed = durableDispatchTransitionEventSchema.safeParse(rawEvent);
          return parsed.success && parsed.data.toStatus === "OUTCOME_UNKNOWN";
        });
      if (afterUncertainty) {
        return classification({
          code: "BLOCKED_AFTER_UNCERTAINTY",
          p1StatusMapping: "BLOCKED",
          knownFacts: ["Terminal BLOCKED committed after the dispatch boundary or an unknown outcome"],
          uncertainFacts: ["External outcome remains unknown"],
          permittedActions: ["READ_ONLY_AUDIT", "APPEND_AUDIT_EVIDENCE", "PERSIST_SESSION_LATCH", "OPERATOR_REVIEW"],
          extraProhibited: ["REENTER_BOUNDARY", "ASSUME_SUCCESS", "ASSUME_NONEXECUTION"],
          sessionLatchRequired: true,
          operatorReviewRequired: true,
          physicalRedispatchProhibited: true,
          recommendedTransition: null,
        });
      }
      return classification({
        code: "BLOCKED_PRE_BOUNDARY",
        p1StatusMapping: "BLOCKED",
        knownFacts: ["Terminal BLOCKED committed before any boundary entry"],
        uncertainFacts: [],
        permittedActions: sessionLatched
          ? ["READ_ONLY_AUDIT", "APPEND_AUDIT_EVIDENCE", "OPERATOR_REVIEW"]
          : ["READ_ONLY_AUDIT", "APPEND_AUDIT_EVIDENCE"],
        extraProhibited: ["REENTER_BOUNDARY"],
        sessionLatchRequired: sessionLatched,
        operatorReviewRequired: sessionLatched,
        physicalRedispatchProhibited: true,
        recommendedTransition: null,
      });
    }

    default:
      return failClosed(
        "CORRUPT_OR_UNKNOWN_CLAIM_STATE",
        ["Claim status is not handled by the recovery rules"],
        ["Entire claim state"]
      );
  }
}

// =========================================================================
// SECTION X: DATABASE-NEUTRAL PORT SPECIFICATION
// =========================================================================

export interface DurableClaimReadModel {
  readonly claim: DurableDispatchClaimRecord;
  readonly events: readonly DurableDispatchTransitionEvent[];
  readonly latch: DurableSessionSafetyLatch | null;
  readonly attempt: DurableDispatchAttemptIdentity | null;
  readonly outcomeEvidence: DurableDispatchOutcomeEvidence | null;
  readonly commitCertainty: "COMMIT_VERIFIED" | "COMMIT_UNVERIFIED";
}

export interface DurableLedgerAtomicityRequirement {
  readonly operation: string;
  readonly requirement: string;
}

/**
 * Normative atomicity and failure semantics every adapter must satisfy.
 * This is SPECIFICATION TEXT. Declaring the port below provides no
 * transactionality; only a real adapter and its tests can.
 */
export const DURABLE_LEDGER_ATOMICITY_REQUIREMENTS: readonly DurableLedgerAtomicityRequirement[] =
  Object.freeze([
    {
      operation: "admitClaim",
      requirement:
        "Claim row and initial event commit in ONE atomic unit with unique constraints on claimId and idempotencyKey. Duplicates return UNIQUE_CONSTRAINT_CONFLICT. Unique idempotency never prevents conflicting claims on the same resource, port, volume or container.",
    },
    {
      operation: "applyTransition",
      requirement:
        "Conditional update on (claimId, expectedStatus, expectedLockVersion), the next event, any attempt identity, outcome evidence and any session latch commit atomically or not at all. A stale version returns VERSION_CONFLICT. Exactly one concurrent boundary claimant may succeed; the attempt identity is unique.",
    },
    {
      operation: "persistSessionLatch",
      requirement:
        "Latch persistence is idempotent, permanent and committed atomically with the transition that requires it whenever possible. No operation of this port clears a latch.",
    },
    {
      operation: "all writes",
      requirement:
        "COMMITTED_AND_VERIFIED may be returned only after read-back confirms the proposed state. A resolved Promise without verification must map to WRITE_OUTCOME_UNKNOWN. A lost connection during commit is WRITE_OUTCOME_UNKNOWN, never CONFIRMED_NOT_WRITTEN.",
    },
    {
      operation: "reads and recovery scans",
      requirement:
        "Reads are side-effect free and remain permitted for latched sessions. Unreadable or internally inconsistent state is reported explicitly and never defaults to 'absent'.",
    },
    {
      operation: "external execution",
      requirement:
        "No port operation can make an external Docker action atomic with a database commit. A committed boundary entry is never proof of execution, success or nonexecution.",
    },
  ]);

export interface DurableDispatchLedgerPort {
  readonly kind: "durable_dispatch_ledger_port_contract";

  /** Atomic claim + initial event insert with unique idempotency enforcement. */
  admitClaim(input: {
    readonly record: DurableDispatchClaimRecord;
    readonly initialEvent: DurableDispatchTransitionEvent;
  }): Promise<DurableWriteResult>;

  /** Atomic conditional transition per an ACCEPTED pure decision. */
  applyTransition(decision: DurableAcceptedTransitionDecision): Promise<DurableWriteResult>;

  /** Idempotent, permanent session latch persistence. */
  persistSessionLatch(latch: DurableSessionSafetyLatch): Promise<DurableWriteResult>;

  readClaim(claimId: string): Promise<DurableReadResult<DurableClaimReadModel | null>>;

  readClaimByIdempotencyKey(
    idempotencyKey: string
  ): Promise<DurableReadResult<DurableClaimReadModel | null>>;

  readSessionLatch(
    sessionId: string
  ): Promise<DurableReadResult<DurableSessionSafetyLatch | null>>;

  /** Read-only recovery scan of every non-terminal claim. */
  scanUnterminalizedClaims(): Promise<DurableReadResult<readonly DurableClaimReadModel[]>>;
}

/** Builds the recovery snapshot a reconciler derives from a read model. */
export function buildRecoverySnapshotFromReadModel(
  readModel: DurableClaimReadModel,
  boundaryAbsenceProvenByStorage: boolean,
  terminalWriteUncertain: boolean
): DurableRecoverySnapshot {
  return Object.freeze({
    lookup: "CLAIM_PRESENT",
    claim: readModel.claim,
    events: readModel.events,
    latch: readModel.latch,
    attempt: readModel.attempt,
    outcomeEvidence: readModel.outcomeEvidence,
    commitCertainty: readModel.commitCertainty,
    boundaryAbsenceProvenByStorage,
    terminalWriteUncertain,
  });
}

/** Expected Docker pinning constants re-exported for adapter authors. */
export const DURABLE_EXPECTED_DOCKER_PINNING = Object.freeze({
  context: EXPECTED_DOCKER_CONTEXT,
  endpoint: EXPECTED_DOCKER_ENDPOINT,
});
