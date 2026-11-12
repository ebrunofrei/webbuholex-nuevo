/**
 * PURE DURABLE DISPATCH LEDGER CONTRACT TESTS
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-E3-I2-P2-I2-P3-I1
 *
 * Verifies, with deterministic pure logic only:
 * - P1 claim state machine preserved (no new statuses, illegal transitions rejected)
 * - Optimistic lock version / stale status rejection and duplicate boundary claims
 * - Idempotency, same-resource contention, monotonic generations
 * - Attempt identity uniqueness and distinctness from claim identity
 * - Conservative crash-recovery classification (unknown => no redispatch)
 * - Permanent session latch permissions
 * - Historical authorization evidence never authorizes execution
 * - Storage write outcome semantics
 *
 * RUNS ENTIRELY IN-MEMORY: NO DATABASE, DOCKER, SUBPROCESS, NETWORK OR DISK WRITES.
 * ZERO UNSAFE TYPE CASTS. ZERO ESLINT SUPPRESSIONS.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
} from "./helpers/jurisprudence-evidence-docker-controller";
import {
  EVIDENCE_TEST_ALLOWED_DATABASE,
  EVIDENCE_TEST_ALLOWED_HOST,
  EVIDENCE_TEST_ALLOWED_PORT_NUM,
  EVIDENCE_TEST_DOCKER_VOLUME_PREFIX,
} from "./helpers/jurisprudence-evidence-test-harness";
import {
  AUTHORIZATION_SCHEMA_VERSION,
  AUTHORIZED_OPERATION_TYPES,
  DISPATCH_CLAIM_STATUSES,
  canTransitionClaimStatus,
  computeIdempotencyKey,
  deriveCanonicalTargetIdentity,
  type AuthorizationSessionGrantPayload,
  type AuthorizedOperationType,
  type DispatchClaimStatus,
  type SignedAuthorizationSessionGrant,
  type VerifiedAuthorizationSession,
} from "./helpers/jurisprudence-evidence-operator-authorizer";
import {
  DURABLE_LATCH_PERMISSION_TABLE,
  DURABLE_LEDGER_ATOMICITY_REQUIREMENTS,
  DURABLE_REVALIDATION_MAX_AGE_MS,
  buildDurableAuthorizationReference,
  buildRecoverySnapshotFromReadModel,
  checkDispatchAttemptUniqueness,
  classifyDurableCrashRecovery,
  classifyDurableWriteResult,
  computeSignedGrantDigest,
  decideDurableClaimAdmission,
  decideDurableClaimTransition,
  durableClaimTransitionProposalSchema,
  durableDispatchClaimRecordSchema,
  durableDispatchOutcomeEvidenceSchema,
  durablePreBoundaryAbsenceEstablishmentSchema,
  evaluateDurableAuthorizationForBoundary,
  evaluateLatchedSessionPermission,
  isDurablyCommitted,
  validateDurableEventChain,
  type DurableAcceptedTransitionDecision,
  type DurableAuthorizationRevalidation,
  type DurableBoundaryAuthorizationEvaluationInput,
  type DurableClaimAdmissionSnapshot,
  type DurableClaimTransitionProposal,
  type DurableCrashRecoveryClassification,
  type DurableDispatchAttemptIdentity,
  type DurableDispatchClaimRecord,
  type DurableDispatchLedgerPort,
  type DurableDispatchOutcomeEvidence,
  type DurableDispatchTransitionEvent,
  type DurableFailureKind,
  type DurableLatchGatedAction,
  type DurablePreBoundaryAbsenceBasis,
  type DurablePreBoundaryAbsenceEstablishment,
  type DurableRecoverySnapshot,
  type DurableSessionSafetyLatch,
  type DurableTransitionContext,
  type DurableWriteResult,
} from "./helpers/jurisprudence-evidence-durable-ledger-contract";

// =========================================================================
// FIXTURES
// =========================================================================

const BASE_TIME_MS = Date.parse("2026-11-11T05:00:00.000Z");
const RUN_ID = "run_20261111_durable01";
const DAEMON_SERVER_ID = "DOCKER-ENGINE-LOCAL-WIN-0001";
const IMAGE_DIGEST =
  "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const VOLUME_NAME = `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${RUN_ID}`;
const TARGET_IDENTITY = deriveCanonicalTargetIdentity({
  operationType: "CREATE_VOLUME",
  volumeName: VOLUME_NAME,
});

function at(seconds: number): string {
  return new Date(BASE_TIME_MS + seconds * 1000).toISOString();
}

function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function makeSession(sessionId: string): VerifiedAuthorizationSession {
  const grant: AuthorizationSessionGrantPayload = {
    schemaVersion: AUTHORIZATION_SCHEMA_VERSION,
    ticketId: crypto.randomUUID(),
    sessionId,
    runId: RUN_ID,
    operatorIdentity: "operator@buholex.local",
    targetDaemonServerId: DAEMON_SERVER_ID,
    targetDockerContext: EXPECTED_DOCKER_CONTEXT,
    targetDockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
    targetImmutableImageDigest: IMAGE_DIGEST,
    targetHostIp: EVIDENCE_TEST_ALLOWED_HOST,
    targetHostPort: EVIDENCE_TEST_ALLOWED_PORT_NUM,
    targetDatabaseName: EVIDENCE_TEST_ALLOWED_DATABASE,
    permittedOperations: [...AUTHORIZED_OPERATION_TYPES],
    issuedAt: at(0),
    provisioningExpiresAt: at(540),
    cleanupGracePeriodExpiresAt: at(1440),
    sessionNonce: "0123456789abcdef0123456789abcdef0123456789abcdef",
  };
  return {
    grant,
    keyId: "operator_ed25519_key_01",
    verifiedAt: at(0),
    isProvisioningValid: true,
    isCleanupValid: true,
    isRevoked: false,
  };
}

function makeSignedGrant(seed: string): SignedAuthorizationSessionGrant {
  return {
    payloadJson: JSON.stringify({ seed }),
    keyId: "operator_ed25519_key_01",
    signatureHex: "ab".repeat(64),
  };
}

interface CandidateOptions {
  readonly claimId?: string;
  readonly sessionId?: string;
  readonly operationType?: AuthorizedOperationType;
  readonly resourceGeneration?: number;
  readonly targetResourceIdentity?: string;
  readonly daemonServerId?: string;
}

function makeCandidate(options: CandidateOptions = {}): DurableDispatchClaimRecord {
  const sessionId = options.sessionId ?? crypto.randomUUID();
  const operationType = options.operationType ?? "CREATE_VOLUME";
  const resourceGeneration = options.resourceGeneration ?? 1;
  const targetResourceIdentity = options.targetResourceIdentity ?? TARGET_IDENTITY;
  const session = makeSession(sessionId);
  const authorization = buildDurableAuthorizationReference({
    session,
    signedGrant: makeSignedGrant(sessionId),
    recordedAt: at(0),
  });
  return {
    claimId: options.claimId ?? crypto.randomUUID(),
    sessionId,
    ticketId: session.grant.ticketId,
    signedRunId: RUN_ID,
    operationType,
    resourceGeneration,
    targetResourceIdentity,
    idempotencyKey: computeIdempotencyKey(
      sessionId,
      operationType,
      resourceGeneration,
      targetResourceIdentity
    ),
    commandSpecDigest: sha256Hex(`command:${operationType}:${targetResourceIdentity}`),
    expectedDaemonServerId: options.daemonServerId ?? DAEMON_SERVER_ID,
    expectedDockerContext: EXPECTED_DOCKER_CONTEXT,
    expectedDockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
    status: "CLAIMED",
    lockVersion: 1,
    claimedAt: at(0),
    boundaryEnteredAt: null,
    boundaryAttemptId: null,
    terminalizedAt: null,
    authorization,
  };
}

function emptySnapshot(
  overrides: Partial<DurableClaimAdmissionSnapshot> = {}
): DurableClaimAdmissionSnapshot {
  return {
    existingClaimById: null,
    existingClaimByIdempotencyKey: null,
    sessionClaims: [],
    sameTargetClaims: [],
    sameDaemonClaims: [],
    sessionLatch: null,
    ...overrides,
  };
}

function admitContext(candidate: DurableDispatchClaimRecord): DurableTransitionContext {
  const decision = decideDurableClaimAdmission({
    candidate,
    initialEventId: crypto.randomUUID(),
    snapshot: emptySnapshot(),
  });
  if (!decision.accepted) {
    throw new Error(`Admission unexpectedly rejected: ${decision.code}`);
  }
  return { current: decision.record, events: [decision.initialEvent], sessionLatch: null };
}

function validRevalidation(
  claim: DurableDispatchClaimRecord,
  dispatchAttemptId: string,
  overrides: Partial<DurableAuthorizationRevalidation> = {}
): DurableAuthorizationRevalidation {
  return {
    attestationKind: "TRUSTED_AUTHORIZER_ATTESTATION_NOT_VERIFIED_BY_THIS_MODULE",
    revalidatedAt: at(1),
    signedGrantDigest: claim.authorization.signedGrantDigest,
    sessionId: claim.sessionId,
    ticketId: claim.ticketId,
    claimId: claim.claimId,
    dispatchAttemptId,
    operationType: claim.operationType,
    expectedDaemonServerId: claim.expectedDaemonServerId,
    signatureVerified: true,
    keyTrusted: true,
    revoked: false,
    provisioningWindowValid: true,
    cleanupWindowValid: true,
    daemonServerIdMatches: true,
    sessionLatched: false,
    ...overrides,
  };
}

function boundaryAuthInput(
  claim: DurableDispatchClaimRecord,
  dispatchAttemptId: string,
  overrides: Partial<DurableBoundaryAuthorizationEvaluationInput> = {}
): DurableBoundaryAuthorizationEvaluationInput {
  return {
    reference: claim.authorization,
    claim,
    dispatchAttemptId,
    evaluatedAt: at(1),
    revalidation: validRevalidation(claim, dispatchAttemptId),
    ...overrides,
  };
}

function makeAttempt(
  claimId: string,
  overrides: Partial<DurableDispatchAttemptIdentity> = {}
): DurableDispatchAttemptIdentity {
  return {
    dispatchAttemptId: crypto.randomUUID(),
    claimId,
    attemptOrdinal: 1,
    workerId: "single-dispatcher-worker-01",
    createdAt: at(1),
    ...overrides,
  };
}

function propose(
  context: DurableTransitionContext,
  targetStatus: DispatchClaimStatus,
  overrides: Partial<DurableClaimTransitionProposal> = {}
): DurableClaimTransitionProposal {
  return {
    claimId: context.current.claimId,
    expectedPreviousStatus: context.current.status,
    expectedLockVersion: context.current.lockVersion,
    targetStatus,
    actor: "DISPATCHER",
    proposedAt: at(context.events.length),
    proposedEventId: crypto.randomUUID(),
    details: null,
    attempt: null,
    authorizationRevalidation: null,
    outcomeEvidence: null,
    preBoundaryAbsence: null,
    ...overrides,
  };
}

function boundaryProposal(
  context: DurableTransitionContext,
  overrides: Partial<DurableClaimTransitionProposal> = {}
): DurableClaimTransitionProposal {
  const attempt = overrides.attempt ?? makeAttempt(context.current.claimId);
  return propose(context, "DISPATCH_BOUNDARY_ENTERED", {
    attempt,
    authorizationRevalidation: validRevalidation(
      context.current,
      attempt.dispatchAttemptId
    ),
    ...overrides,
  });
}

function acceptedOrThrow(
  context: DurableTransitionContext,
  proposal: DurableClaimTransitionProposal
): DurableAcceptedTransitionDecision {
  const decision = decideDurableClaimTransition(context, proposal);
  if (!decision.accepted) {
    throw new Error(`Transition unexpectedly rejected: ${decision.code}: ${decision.detail}`);
  }
  return decision;
}

function applyDecision(
  context: DurableTransitionContext,
  decision: DurableAcceptedTransitionDecision
): DurableTransitionContext {
  return {
    current: decision.nextRecord,
    events: [...context.events, decision.event],
    sessionLatch: decision.latchToPersist ?? context.sessionLatch,
  };
}

function advance(
  context: DurableTransitionContext,
  proposal: DurableClaimTransitionProposal
): DurableTransitionContext {
  return applyDecision(context, acceptedOrThrow(context, proposal));
}

function makeEvidence(
  context: DurableTransitionContext,
  category: DurableDispatchOutcomeEvidence["category"],
  overrides: Partial<DurableDispatchOutcomeEvidence> = {}
): DurableDispatchOutcomeEvidence {
  return {
    claimId: context.current.claimId,
    dispatchAttemptId: context.current.boundaryAttemptId ?? crypto.randomUUID(),
    category,
    failureKind:
      category === "POST_STATE_VERIFIED_FAILURE" ? "CONFIRMED_COMMAND_FAILURE" : null,
    rawExitCode: 0,
    rawStdoutDigest: sha256Hex("stdout"),
    sanitizedDiagnostic: null,
    postInspectionDigest: sha256Hex("post-inspection"),
    verifiedResourceId: null,
    recordedAt: at(context.events.length),
    mockDerived: true,
    physicalOutcomeAssertedByProducer: false,
    ...overrides,
  };
}

function makePreBoundaryAbsence(
  context: DurableTransitionContext,
  basis: DurablePreBoundaryAbsenceBasis = "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE",
  overrides: Partial<DurablePreBoundaryAbsenceEstablishment> = {}
): DurablePreBoundaryAbsenceEstablishment {
  const isSameProcess = basis === "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE";
  return {
    claimId: context.current.claimId,
    observedLockVersion: context.current.lockVersion,
    observedLastEventSequence: context.events.length,
    observedAt: at(context.events.length),
    basis,
    source: isSameProcess
      ? "LIVE_DISPATCHER_PRE_BOUNDARY_ABORT"
      : "DURABLE_STORAGE_ADAPTER_READ_BACK",
    trustBoundary: "CALLER_ATTESTED_NOT_INDEPENDENTLY_VERIFIED_BY_THIS_MODULE",
    durableReadVerification: isSameProcess
      ? "NOT_APPLICABLE_SAME_PROCESS_PRE_WRITE"
      : "ADAPTER_CONFIRMED_NO_BOUNDARY_EVENT_OR_ATTEMPT",
    boundaryEntryAbsent: true,
    ...overrides,
  };
}

function atBoundary(candidate = makeCandidate()): DurableTransitionContext {
  const claimed = admitContext(candidate);
  return advance(claimed, boundaryProposal(claimed));
}

function atOutcomeUnknown(): DurableTransitionContext {
  const boundary = atBoundary();
  return advance(boundary, propose(boundary, "OUTCOME_UNKNOWN", { details: "uncertain" }));
}

function atSucceeded(): { context: DurableTransitionContext; evidence: DurableDispatchOutcomeEvidence } {
  const boundary = atBoundary();
  const evidence = makeEvidence(boundary, "POST_STATE_VERIFIED_SUCCESS");
  return {
    context: advance(boundary, propose(boundary, "SUCCEEDED", { outcomeEvidence: evidence })),
    evidence,
  };
}

function snapshotFor(
  context: DurableTransitionContext,
  overrides: Partial<DurableRecoverySnapshot> = {}
): DurableRecoverySnapshot {
  return {
    lookup: "CLAIM_PRESENT",
    claim: context.current,
    events: context.events,
    latch: context.sessionLatch,
    attempt:
      context.current.boundaryAttemptId !== null &&
      context.current.boundaryEnteredAt !== null
        ? {
            dispatchAttemptId: context.current.boundaryAttemptId,
            claimId: context.current.claimId,
            attemptOrdinal: 1,
            workerId: "single-dispatcher-worker-01",
            createdAt: context.current.boundaryEnteredAt,
          }
        : null,
    outcomeEvidence: null,
    commitCertainty: "COMMIT_VERIFIED",
    boundaryAbsenceProvenByStorage: false,
    terminalWriteUncertain: false,
    ...overrides,
  };
}

// =========================================================================
// TESTS
// =========================================================================

describe("EVII-04 P2-I2-P3-I1 — Pure Durable Dispatch Ledger Contract", () => {
  describe("1. P1 state machine preservation and legal transitions", () => {
    it("preserves the exact seven P1 statuses and introduces no recovery-only status", () => {
      expect([...DISPATCH_CLAIM_STATUSES]).toEqual([
        "UNCLAIMED",
        "CLAIMED",
        "DISPATCH_BOUNDARY_ENTERED",
        "OUTCOME_UNKNOWN",
        "SUCCEEDED",
        "FAILED_CONFIRMED",
        "BLOCKED",
      ]);
      const statusSet = new Set<string>(DISPATCH_CLAIM_STATUSES);
      const classifications = [
        classifyDurableCrashRecovery(snapshotFor(atBoundary())),
        classifyDurableCrashRecovery(snapshotFor(atOutcomeUnknown())),
      ];
      for (const result of classifications) {
        expect(statusSet.has(result.code)).toBe(false);
        expect(result.isAnalyticalLabelOnly).toBe(true);
      }
    });

    it("accepts CLAIMED -> BOUNDARY -> SUCCEEDED with CAS, events, attempt identity and no execution proof", () => {
      const claimed = admitContext(makeCandidate());
      expect(claimed.current.lockVersion).toBe(1);

      const boundaryDecision = acceptedOrThrow(claimed, boundaryProposal(claimed));
      expect(boundaryDecision.compareAndSwap).toEqual({
        claimId: claimed.current.claimId,
        expectedStatus: "CLAIMED",
        expectedLockVersion: 1,
        newStatus: "DISPATCH_BOUNDARY_ENTERED",
        newLockVersion: 2,
      });
      expect(boundaryDecision.nextRecord.status).toBe("DISPATCH_BOUNDARY_ENTERED");
      expect(boundaryDecision.nextRecord.boundaryEnteredAt).not.toBeNull();
      expect(boundaryDecision.nextRecord.boundaryAttemptId).toBe(
        boundaryDecision.attemptToPersist?.dispatchAttemptId
      );
      expect(boundaryDecision.nextRecord.boundaryAttemptId).not.toBe(claimed.current.claimId);
      expect(boundaryDecision.event.sequence).toBe(2);
      expect(boundaryDecision.event.resultingLockVersion).toBe(2);
      expect(boundaryDecision.requiredAtomicWrites).toEqual([
        "CLAIM_ROW_CAS",
        "TRANSITION_EVENT_APPEND",
        "DISPATCH_ATTEMPT_IDENTITY",
      ]);
      // Boundary entry never proves execution or success.
      expect(boundaryDecision.provesExternalExecution).toBe(false);
      expect(boundaryDecision.physicalOutcomeIndependentlyEstablished).toBe(false);
      expect(boundaryDecision.evidenceTrust).toBe("NONE");
      expect(boundaryDecision.mockEvidenceOnly).toBe(false);
      expect(boundaryDecision.latchToPersist).toBeNull();
      expect(Object.isFrozen(boundaryDecision)).toBe(true);

      const boundary = applyDecision(claimed, boundaryDecision);
      const evidence = makeEvidence(boundary, "POST_STATE_VERIFIED_SUCCESS");
      const successDecision = acceptedOrThrow(
        boundary,
        propose(boundary, "SUCCEEDED", { outcomeEvidence: evidence })
      );
      expect(successDecision.nextRecord.status).toBe("SUCCEEDED");
      expect(successDecision.nextRecord.lockVersion).toBe(3);
      expect(successDecision.nextRecord.terminalizedAt).not.toBeNull();
      expect(successDecision.requiredAtomicWrites).toContain("OUTCOME_EVIDENCE_APPEND");
      // Mock-derived success evidence never proves a physical outcome.
      expect(successDecision.physicalOutcomeIndependentlyEstablished).toBe(false);
      expect(successDecision.evidenceTrust).toBe("STRUCTURALLY_VALID_PRODUCER_ASSERTION");
      expect(successDecision.mockEvidenceOnly).toBe(true);
      expect(successDecision.provesExternalExecution).toBe(false);

      const finalChain = validateDurableEventChain(
        successDecision.nextRecord,
        [...boundary.events, successDecision.event]
      );
      expect(finalChain).toEqual({ valid: true, boundaryEventCount: 1 });
    });

    it("rejects every transition that P1 canTransitionClaimStatus forbids", () => {
      const contexts: DurableTransitionContext[] = [
        admitContext(makeCandidate()),
        atBoundary(),
        atOutcomeUnknown(),
        atSucceeded().context,
      ];
      const failedClaimed = admitContext(makeCandidate());
      contexts.push(
        advance(
          failedClaimed,
          propose(failedClaimed, "FAILED_CONFIRMED", {
            preBoundaryAbsence: makePreBoundaryAbsence(
              failedClaimed,
              "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE"
            ),
          })
        )
      );
      const blockedClaimed = admitContext(makeCandidate());
      contexts.push(advance(blockedClaimed, propose(blockedClaimed, "BLOCKED")));

      let checked = 0;
      for (const context of contexts) {
        for (const target of DISPATCH_CLAIM_STATUSES) {
          if (canTransitionClaimStatus(context.current.status, target)) continue;
          // A second boundary claim is reported with its own, more specific code.
          const expectedCode =
            target === "DISPATCH_BOUNDARY_ENTERED" &&
              context.current.boundaryEnteredAt !== null
              ? "DUPLICATE_BOUNDARY_CLAIM"
              : "ILLEGAL_TRANSITION";
          const decision = decideDurableClaimTransition(context, propose(context, target));
          expect(decision.accepted).toBe(false);
          if (!decision.accepted) {
            expect(decision.code).toBe(expectedCode);
          }
          checked += 1;
        }
      }
      expect(checked).toBeGreaterThan(20);
    });
  });

  describe("2. Optimistic versions, stale state and duplicate boundary claims", () => {
    it("rejects a stale lock version and a stale expected status", () => {
      const boundary = atBoundary();
      const staleVersion = decideDurableClaimTransition(
        boundary,
        propose(boundary, "OUTCOME_UNKNOWN", { expectedLockVersion: 1 })
      );
      expect(staleVersion.accepted).toBe(false);
      if (!staleVersion.accepted) expect(staleVersion.code).toBe("VERSION_CONFLICT");

      const staleStatus = decideDurableClaimTransition(
        boundary,
        propose(boundary, "OUTCOME_UNKNOWN", { expectedPreviousStatus: "CLAIMED" })
      );
      expect(staleStatus.accepted).toBe(false);
      if (!staleStatus.accepted) expect(staleStatus.code).toBe("STALE_STATUS");
    });

    it("lets exactly one of two racing boundary claimants win and rejects the second as a duplicate boundary", () => {
      const claimed = admitContext(makeCandidate());
      const proposalA = boundaryProposal(claimed);
      const proposalB = boundaryProposal(claimed);

      const decisionA = acceptedOrThrow(claimed, proposalA);
      const afterA = applyDecision(claimed, decisionA);

      // Racer B was built from the pre-A snapshot; evaluated against committed state it loses.
      const decisionB = decideDurableClaimTransition(afterA, proposalB);
      expect(decisionB.accepted).toBe(false);
      if (!decisionB.accepted) expect(decisionB.code).toBe("DUPLICATE_BOUNDARY_CLAIM");

      // Even a freshly-versioned second boundary proposal is a duplicate.
      const freshB = decideDurableClaimTransition(afterA, boundaryProposal(afterA));
      expect(freshB.accepted).toBe(false);
      if (!freshB.accepted) expect(freshB.code).toBe("DUPLICATE_BOUNDARY_CLAIM");
    });

    it("rejects proposals for another claim, regressed timestamps and malformed fields", () => {
      const claimed = admitContext(makeCandidate());
      const wrongClaim = decideDurableClaimTransition(
        claimed,
        propose(claimed, "BLOCKED", { claimId: crypto.randomUUID() })
      );
      expect(wrongClaim.accepted).toBe(false);
      if (!wrongClaim.accepted) expect(wrongClaim.code).toBe("CLAIM_ID_MISMATCH");

      const regressed = decideDurableClaimTransition(
        claimed,
        propose(claimed, "BLOCKED", { proposedAt: "2026-11-10T00:00:00.000Z" })
      );
      expect(regressed.accepted).toBe(false);
      if (!regressed.accepted) expect(regressed.code).toBe("TIMESTAMP_REGRESSION");

      const malformed = decideDurableClaimTransition(
        claimed,
        propose(claimed, "BLOCKED", { proposedEventId: "not-a-uuid" })
      );
      expect(malformed.accepted).toBe(false);
      if (!malformed.accepted) expect(malformed.code).toBe("INVALID_PROPOSAL");

      // R2: Invalid transition actor on a transition without target-specific actor rules
      const invalidActorProposal = { ...propose(claimed, "BLOCKED") };
      Reflect.set(invalidActorProposal, "actor", "ATTACKER");
      const invalidActorDecision = decideDurableClaimTransition(claimed, invalidActorProposal);
      expect(invalidActorDecision.accepted).toBe(false);
      if (!invalidActorDecision.accepted) {
        expect(invalidActorDecision.code).toBe("INVALID_PROPOSAL");
      }

      // R2: Malformed proposal details (> 512 chars and non-string)
      const overlyLongDetails = decideDurableClaimTransition(
        claimed,
        propose(claimed, "BLOCKED", { details: "x".repeat(513) })
      );
      expect(overlyLongDetails.accepted).toBe(false);
      if (!overlyLongDetails.accepted) {
        expect(overlyLongDetails.code).toBe("INVALID_PROPOSAL");
      }
      const nonStringDetailsProposal = { ...propose(claimed, "BLOCKED") };
      Reflect.set(nonStringDetailsProposal, "details", 12345);
      const nonStringDetails = decideDurableClaimTransition(claimed, nonStringDetailsProposal);
      expect(nonStringDetails.accepted).toBe(false);
      if (!nonStringDetails.accepted) {
        expect(nonStringDetails.code).toBe("INVALID_PROPOSAL");
      }

      // R2: Unknown extra fields on proposal rejected by strict schema
      const proposalWithUnknownField = {
        ...propose(claimed, "BLOCKED"),
        unexpectedExtraField: "smuggled",
      };
      expect(
        durableClaimTransitionProposalSchema.safeParse(proposalWithUnknownField).success
      ).toBe(false);
      const unknownFieldDecision = decideDurableClaimTransition(
        claimed,
        proposalWithUnknownField
      );
      expect(unknownFieldDecision.accepted).toBe(false);
      if (!unknownFieldDecision.accepted) {
        expect(unknownFieldDecision.code).toBe("INVALID_PROPOSAL");
      }
    });
  });

  describe("3. Boundary attempt identity and authorization revalidation", () => {
    it("requires a distinct, valid, claim-bound dispatcher attempt identity", () => {
      const claimed = admitContext(makeCandidate());
      const sampleAttemptId = crypto.randomUUID();

      const missing = decideDurableClaimTransition(
        claimed,
        propose(claimed, "DISPATCH_BOUNDARY_ENTERED", {
          authorizationRevalidation: validRevalidation(claimed.current, sampleAttemptId),
        })
      );
      expect(missing.accepted).toBe(false);
      if (!missing.accepted) expect(missing.code).toBe("ATTEMPT_IDENTITY_REQUIRED");

      const sameAsClaim = decideDurableClaimTransition(
        claimed,
        boundaryProposal(claimed, {
          attempt: makeAttempt(claimed.current.claimId, {
            dispatchAttemptId: claimed.current.claimId,
          }),
        })
      );
      expect(sameAsClaim.accepted).toBe(false);
      if (!sameAsClaim.accepted) expect(sameAsClaim.code).toBe("ATTEMPT_ID_EQUALS_CLAIM_ID");

      const otherClaim = decideDurableClaimTransition(
        claimed,
        boundaryProposal(claimed, { attempt: makeAttempt(crypto.randomUUID()) })
      );
      expect(otherClaim.accepted).toBe(false);
      if (!otherClaim.accepted) expect(otherClaim.code).toBe("ATTEMPT_IDENTITY_INVALID");

      const wrongActor = decideDurableClaimTransition(
        claimed,
        boundaryProposal(claimed, { actor: "RECOVERY_RECONCILER" })
      );
      expect(wrongActor.accepted).toBe(false);
      if (!wrongActor.accepted) expect(wrongActor.code).toBe("ACTOR_NOT_PERMITTED");

      // R2: Attempt created before claim admission (predating claim.claimedAt)
      const attemptBeforeAdmission = makeAttempt(claimed.current.claimId, {
        createdAt: at(-1),
      });
      const beforeAdmissionDecision = decideDurableClaimTransition(
        claimed,
        boundaryProposal(claimed, {
          proposedAt: at(1),
          attempt: attemptBeforeAdmission,
          authorizationRevalidation: validRevalidation(
            claimed.current,
            attemptBeforeAdmission.dispatchAttemptId
          ),
        })
      );
      expect(beforeAdmissionDecision.accepted).toBe(false);
      if (!beforeAdmissionDecision.accepted) {
        expect(beforeAdmissionDecision.code).toBe("ATTEMPT_IDENTITY_INVALID");
        expect(beforeAdmissionDecision.detail).toContain("predates");
      }

      // R2: Attempt created after proposed boundary-entry time (future-created attempt)
      const attemptAfterBoundary = makeAttempt(claimed.current.claimId, {
        createdAt: at(5),
      });
      const afterBoundaryDecision = decideDurableClaimTransition(
        claimed,
        boundaryProposal(claimed, {
          proposedAt: at(1),
          attempt: attemptAfterBoundary,
          authorizationRevalidation: validRevalidation(
            claimed.current,
            attemptAfterBoundary.dispatchAttemptId
          ),
        })
      );
      expect(afterBoundaryDecision.accepted).toBe(false);
      if (!afterBoundaryDecision.accepted) {
        expect(afterBoundaryDecision.code).toBe("ATTEMPT_IDENTITY_INVALID");
        expect(afterBoundaryDecision.detail).toContain("after");
      }
    });

    it("enforces storage-level uniqueness of boundary attempt identity", () => {
      const attempt = makeAttempt(crypto.randomUUID());
      expect(checkDispatchAttemptUniqueness(attempt, [], [])).toEqual({
        unique: true,
        conflict: null,
      });
      expect(
        checkDispatchAttemptUniqueness(attempt, [attempt.dispatchAttemptId], [])
      ).toEqual({ unique: false, conflict: "BOUNDARY_ATTEMPT_ID" });
      expect(
        checkDispatchAttemptUniqueness(attempt, [], [attempt.dispatchAttemptId])
      ).toEqual({ unique: false, conflict: "BOUNDARY_ATTEMPT_ID" });
    });

    it("never treats persisted authorization evidence as a valid execution grant", () => {
      const claimed = admitContext(makeCandidate());
      const reference = claimed.current.authorization;
      const attempt = makeAttempt(claimed.current.claimId);
      expect(reference.executionAuthority).toBe("NONE_HISTORICAL_EVIDENCE_ONLY");

      const withoutRevalidation = evaluateDurableAuthorizationForBoundary(
        boundaryAuthInput(claimed.current, attempt.dispatchAttemptId, {
          revalidation: null,
        })
      );
      expect(withoutRevalidation.attestationAcceptableForBoundaryEntry).toBe(false);
      expect(withoutRevalidation.failures).toEqual(["REVALIDATION_MISSING"]);
      expect(withoutRevalidation.historicalReferenceAlone).toBe("NEVER_SUFFICIENT");
      expect(withoutRevalidation.liveVerificationPerformedByThisModule).toBe(false);

      const noRevalidationProposal = decideDurableClaimTransition(
        claimed,
        propose(claimed, "DISPATCH_BOUNDARY_ENTERED", {
          attempt,
        })
      );
      expect(noRevalidationProposal.accepted).toBe(false);
      if (!noRevalidationProposal.accepted) {
        expect(noRevalidationProposal.code).toBe("AUTHORIZATION_NOT_REVALIDATED");
        expect(noRevalidationProposal.detail).toContain("REVALIDATION_MISSING");
      }

      const cases: ReadonlyArray<
        readonly [Partial<DurableAuthorizationRevalidation>, string]
      > = [
          [{ revoked: true }, "AUTHORIZATION_REVOKED"],
          [{ provisioningWindowValid: false }, "PROVISIONING_WINDOW_EXPIRED"],
          [{ signatureVerified: false }, "SIGNATURE_NOT_VERIFIED"],
          [{ keyTrusted: false }, "KEY_NOT_TRUSTED"],
          [{ daemonServerIdMatches: false }, "DAEMON_IDENTITY_MISMATCH"],
          [{ sessionLatched: true }, "SESSION_LATCHED"],
        ];
      for (const [override, failure] of cases) {
        const decision = decideDurableClaimTransition(
          claimed,
          boundaryProposal(claimed, {
            attempt,
            authorizationRevalidation: validRevalidation(
              claimed.current,
              attempt.dispatchAttemptId,
              override
            ),
          })
        );
        expect(decision.accepted).toBe(false);
        if (!decision.accepted) {
          expect(decision.code).toBe("AUTHORIZATION_NOT_REVALIDATED");
          expect(decision.detail).toContain(failure);
        }
      }

      const teardownClaim = makeCandidate({ operationType: "REMOVE_VOLUME" });
      const teardownExpired = evaluateDurableAuthorizationForBoundary(
        boundaryAuthInput(teardownClaim, attempt.dispatchAttemptId, {
          revalidation: validRevalidation(teardownClaim, attempt.dispatchAttemptId, {
            cleanupWindowValid: false,
          }),
        })
      );
      expect(teardownExpired.failures).toEqual(["CLEANUP_WINDOW_EXPIRED"]);

      const unpermitted = evaluateDurableAuthorizationForBoundary(
        boundaryAuthInput(teardownClaim, attempt.dispatchAttemptId, {
          reference: { ...teardownClaim.authorization, permittedOperations: ["CREATE_VOLUME"] },
          revalidation: validRevalidation(teardownClaim, attempt.dispatchAttemptId, {
            signedGrantDigest: teardownClaim.authorization.signedGrantDigest,
          }),
        })
      );
      expect(unpermitted.failures).toEqual(["OPERATION_NOT_PERMITTED"]);

      const fresh = evaluateDurableAuthorizationForBoundary(
        boundaryAuthInput(claimed.current, attempt.dispatchAttemptId)
      );
      expect(fresh.attestationAcceptableForBoundaryEntry).toBe(true);
      expect(fresh.liveVerificationPerformedByThisModule).toBe(false);
    });

    it("enforces exact revalidation bindings, freshness window and independent expiry checks (R1)", () => {
      const claimed = admitContext(makeCandidate());
      const claim = claimed.current;
      const attempt = makeAttempt(claim.claimId);

      // 1. Stale revalidation (> DURABLE_REVALIDATION_MAX_AGE_MS = 15_000ms)
      const staleEvaluatedAt = new Date(
        Date.parse(at(1)) + DURABLE_REVALIDATION_MAX_AGE_MS + 1
      ).toISOString();
      const stale = evaluateDurableAuthorizationForBoundary(
        boundaryAuthInput(claim, attempt.dispatchAttemptId, {
          evaluatedAt: staleEvaluatedAt,
        })
      );
      expect(stale.attestationAcceptableForBoundaryEntry).toBe(false);
      expect(stale.failures).toContain("REVALIDATION_STALE");

      // 2. Future-dated revalidation (revalidatedAt > evaluatedAt)
      const future = evaluateDurableAuthorizationForBoundary(
        boundaryAuthInput(claim, attempt.dispatchAttemptId, {
          evaluatedAt: at(1),
          revalidation: validRevalidation(claim, attempt.dispatchAttemptId, {
            revalidatedAt: at(2),
          }),
        })
      );
      expect(future.attestationAcceptableForBoundaryEntry).toBe(false);
      expect(future.failures).toContain("REVALIDATION_FUTURE_DATED");

      // 3. Binding mismatches: signedGrantDigest, sessionId, ticketId, claimId, operationType, dispatchAttemptId, expectedDaemonServerId
      const bindingCases: ReadonlyArray<
        readonly [Partial<DurableAuthorizationRevalidation>, string]
      > = [
          [{ signedGrantDigest: sha256Hex("wrong-grant") }, "GRANT_DIGEST_MISMATCH"],
          [{ sessionId: crypto.randomUUID() }, "SESSION_BINDING_MISMATCH"],
          [{ ticketId: crypto.randomUUID() }, "TICKET_BINDING_MISMATCH"],
          [{ claimId: crypto.randomUUID() }, "CLAIM_BINDING_MISMATCH"],
          [{ operationType: "REMOVE_VOLUME" }, "OPERATION_BINDING_MISMATCH"],
          [{ dispatchAttemptId: crypto.randomUUID() }, "ATTEMPT_BINDING_MISMATCH"],
          [{ expectedDaemonServerId: "DOCKER-ENGINE-OTHER-9999" }, "DAEMON_BINDING_MISMATCH"],
        ];
      for (const [override, expectedFailure] of bindingCases) {
        const evalResult = evaluateDurableAuthorizationForBoundary(
          boundaryAuthInput(claim, attempt.dispatchAttemptId, {
            revalidation: validRevalidation(claim, attempt.dispatchAttemptId, override),
          })
        );
        expect(evalResult.attestationAcceptableForBoundaryEntry).toBe(false);
        expect(evalResult.failures).toContain(expectedFailure);

        const transition = decideDurableClaimTransition(
          claimed,
          boundaryProposal(claimed, {
            attempt,
            authorizationRevalidation: validRevalidation(
              claim,
              attempt.dispatchAttemptId,
              override
            ),
          })
        );
        expect(transition.accepted).toBe(false);
        if (!transition.accepted) {
          expect(transition.code).toBe("AUTHORIZATION_NOT_REVALIDATED");
          expect(transition.detail).toContain(expectedFailure);
        }
      }

      // 4. Independent expiry verification against persisted reference even if boolean says valid
      const afterProvisioningExpiry = at(541);
      const expiredProvisioning = evaluateDurableAuthorizationForBoundary(
        boundaryAuthInput(claim, attempt.dispatchAttemptId, {
          evaluatedAt: afterProvisioningExpiry,
          revalidation: validRevalidation(claim, attempt.dispatchAttemptId, {
            revalidatedAt: afterProvisioningExpiry,
            provisioningWindowValid: true,
          }),
        })
      );
      expect(expiredProvisioning.attestationAcceptableForBoundaryEntry).toBe(false);
      expect(expiredProvisioning.failures).toContain("PROVISIONING_WINDOW_EXPIRED");

      const teardownClaim = makeCandidate({ operationType: "REMOVE_VOLUME" });
      const afterCleanupExpiry = at(1441);
      const expiredCleanup = evaluateDurableAuthorizationForBoundary(
        boundaryAuthInput(teardownClaim, attempt.dispatchAttemptId, {
          evaluatedAt: afterCleanupExpiry,
          revalidation: validRevalidation(teardownClaim, attempt.dispatchAttemptId, {
            revalidatedAt: afterCleanupExpiry,
            cleanupWindowValid: true,
          }),
        })
      );
      expect(expiredCleanup.attestationAcceptableForBoundaryEntry).toBe(false);
      expect(expiredCleanup.failures).toContain("CLEANUP_WINDOW_EXPIRED");

      // 5. Malformed evaluation time
      const malformedEvalTime = evaluateDurableAuthorizationForBoundary(
        boundaryAuthInput(claim, attempt.dispatchAttemptId, {
          evaluatedAt: "not-a-timestamp",
        })
      );
      expect(malformedEvalTime.attestationAcceptableForBoundaryEntry).toBe(false);
      expect(malformedEvalTime.failures).toEqual(["REVALIDATION_MALFORMED"]);
    });

    it("stores only non-secret authorization identifiers and rejects smuggled secret fields", () => {
      const candidate = makeCandidate();
      const reference = candidate.authorization;
      expect(Object.keys(reference).sort()).toEqual(
        [
          "authorizedRunId",
          "cleanupGracePeriodExpiresAt",
          "executionAuthority",
          "keyId",
          "operatorIdentity",
          "permittedOperations",
          "provisioningExpiresAt",
          "recordedAt",
          "sessionId",
          "signedGrantDigest",
          "targetDaemonServerId",
          "targetDockerContext",
          "targetDockerEndpoint",
          "targetImmutableImageDigest",
          "ticketId",
        ].sort()
      );
      const serialized = JSON.stringify(reference).toLowerCase();
      for (const forbidden of ["privatekey", "password", "credential", "secretcontent", "signaturehex", "payloadjson"]) {
        expect(serialized).not.toContain(forbidden);
      }
      expect(reference.signedGrantDigest).toBe(
        computeSignedGrantDigest(makeSignedGrant(candidate.sessionId))
      );

      const withSecret = { ...candidate, privateKeyPem: "-----BEGIN PRIVATE KEY-----" };
      expect(durableDispatchClaimRecordSchema.safeParse(withSecret).success).toBe(false);
      const authWithSecret = {
        ...candidate,
        authorization: { ...reference, databasePassword: "hunter2" },
      };
      expect(durableDispatchClaimRecordSchema.safeParse(authWithSecret).success).toBe(false);

      const decision = decideDurableClaimAdmission({
        candidate: withSecret,
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot(),
      });
      expect(decision.accepted).toBe(false);
      if (!decision.accepted) expect(decision.code).toBe("INVALID_CANDIDATE_RECORD");
    });
  });

  describe("4. Claim admission: idempotency, same-resource contention, monotonic generations", () => {
    it("admits a valid claim as CLAIMED at lock version 1 with a sequence-1 event", () => {
      const candidate = makeCandidate();
      const decision = decideDurableClaimAdmission({
        candidate,
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot(),
      });
      expect(decision.accepted).toBe(true);
      if (decision.accepted) {
        expect(decision.record.status).toBe("CLAIMED");
        expect(decision.record.lockVersion).toBe(1);
        expect(decision.initialEvent).toMatchObject({
          sequence: 1,
          fromStatus: "UNCLAIMED",
          toStatus: "CLAIMED",
          resultingLockVersion: 1,
        });
        expect(decision.requiredAtomicWrites).toEqual([
          "CLAIM_ROW_INSERT_UNIQUE",
          "TRANSITION_EVENT_APPEND",
        ]);
        expect(decision.resourceContention.idempotencyDoesNotPreventResourceConflicts).toBe(true);
      }
    });

    it("rejects a duplicate idempotency identity even with a different claim ID", () => {
      const first = makeCandidate();
      const duplicate = makeCandidate({
        sessionId: first.sessionId,
        resourceGeneration: first.resourceGeneration,
      });
      expect(duplicate.claimId).not.toBe(first.claimId);
      expect(duplicate.idempotencyKey).toBe(first.idempotencyKey);

      const decision = decideDurableClaimAdmission({
        candidate: duplicate,
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot({
          existingClaimByIdempotencyKey: first,
          sessionClaims: [first],
        }),
      });
      expect(decision.accepted).toBe(false);
      if (!decision.accepted) expect(decision.code).toBe("DUPLICATE_IDEMPOTENCY_KEY");
    });

    it("rejects a duplicate claim ID and a non-canonical idempotency key", () => {
      const first = makeCandidate();
      const sameId = decideDurableClaimAdmission({
        candidate: makeCandidate({ claimId: first.claimId }),
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot({ existingClaimById: first }),
      });
      expect(sameId.accepted).toBe(false);
      if (!sameId.accepted) expect(sameId.code).toBe("DUPLICATE_CLAIM_ID");

      const badKey = decideDurableClaimAdmission({
        candidate: { ...makeCandidate(), idempotencyKey: sha256Hex("forged") },
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot(),
      });
      expect(badKey.accepted).toBe(false);
      if (!badKey.accepted) expect(badKey.code).toBe("IDEMPOTENCY_KEY_MISMATCH");
    });

    it("admits distinct claims for the same resource and reports contention instead of claiming idempotency prevents it", () => {
      const existing = makeCandidate();
      const second = makeCandidate();
      expect(second.idempotencyKey).not.toBe(existing.idempotencyKey);
      expect(second.targetResourceIdentity).toBe(existing.targetResourceIdentity);

      const decision = decideDurableClaimAdmission({
        candidate: second,
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot({
          sameTargetClaims: [existing],
          sameDaemonClaims: [existing],
        }),
      });
      expect(decision.accepted).toBe(true);
      if (decision.accepted) {
        expect(decision.resourceContention.sameTargetClaimedClaimIds).toEqual([existing.claimId]);
        expect(decision.resourceContention.idempotencyDoesNotPreventResourceConflicts).toBe(true);
      }
    });

    it("rejects admission while another claim on the same resource is unresolved after its boundary", () => {
      const unresolved = atBoundary().current;
      const candidate = makeCandidate();
      const decision = decideDurableClaimAdmission({
        candidate,
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot({ sameTargetClaims: [unresolved] }),
      });
      expect(decision.accepted).toBe(false);
      if (!decision.accepted) expect(decision.code).toBe("UNRESOLVED_CLAIM_ON_SAME_RESOURCE");
    });

    it("reports other-operation daemon contention informationally without rejecting", () => {
      const runningElsewhere = atBoundary(
        makeCandidate({
          operationType: "RUN_CONTAINER",
          targetResourceIdentity: "container:other:vol:sha256:abc",
        })
      ).current;
      const decision = decideDurableClaimAdmission({
        candidate: makeCandidate(),
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot({ sameDaemonClaims: [runningElsewhere] }),
      });
      expect(decision.accepted).toBe(true);
      if (decision.accepted) {
        expect(decision.resourceContention.sameDaemonUnresolvedClaimIds).toEqual([
          runningElsewhere.claimId,
        ]);
      }
    });

    it("enforces strictly monotonic resource generations per session, operation and target", () => {
      const sessionId = crypto.randomUUID();
      const generationTwo = makeCandidate({ sessionId, resourceGeneration: 2 });

      const lower = decideDurableClaimAdmission({
        candidate: makeCandidate({ sessionId, resourceGeneration: 1 }),
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot({ sessionClaims: [generationTwo] }),
      });
      expect(lower.accepted).toBe(false);
      if (!lower.accepted) expect(lower.code).toBe("GENERATION_NOT_MONOTONIC");

      const higher = decideDurableClaimAdmission({
        candidate: makeCandidate({ sessionId, resourceGeneration: 3 }),
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot({ sessionClaims: [generationTwo] }),
      });
      expect(higher.accepted).toBe(true);

      const invalidZero = decideDurableClaimAdmission({
        candidate: { ...makeCandidate(), resourceGeneration: 0 },
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot(),
      });
      expect(invalidZero.accepted).toBe(false);
      if (!invalidZero.accepted) expect(invalidZero.code).toBe("INVALID_CANDIDATE_RECORD");
    });

    it("rejects latched sessions, unresolved session claims, non-initial state and mismatched authorization", () => {
      const latch: DurableSessionSafetyLatch = {
        sessionId: crypto.randomUUID(),
        triggeringClaimId: null,
        reason: "STORAGE_WRITE_UNCERTAIN",
        latchedAt: at(0),
        permanent: true,
      };
      const latched = decideDurableClaimAdmission({
        candidate: makeCandidate({ sessionId: latch.sessionId }),
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot({ sessionLatch: latch }),
      });
      expect(latched.accepted).toBe(false);
      if (!latched.accepted) expect(latched.code).toBe("SESSION_LATCHED");

      const unresolvedClaim = atBoundary();
      const unresolved = decideDurableClaimAdmission({
        candidate: makeCandidate({
          sessionId: unresolvedClaim.current.sessionId,
          resourceGeneration: 5,
        }),
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot({ sessionClaims: [unresolvedClaim.current] }),
      });
      expect(unresolved.accepted).toBe(false);
      if (!unresolved.accepted) expect(unresolved.code).toBe("SESSION_HAS_UNRESOLVED_CLAIM");

      const notInitial = decideDurableClaimAdmission({
        candidate: { ...makeCandidate(), status: "DISPATCH_BOUNDARY_ENTERED" },
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot(),
      });
      expect(notInitial.accepted).toBe(false);
      if (!notInitial.accepted) expect(notInitial.code).toBe("INVALID_INITIAL_STATE");

      const base = makeCandidate();
      const mismatched = decideDurableClaimAdmission({
        candidate: {
          ...base,
          authorization: { ...base.authorization, permittedOperations: ["REMOVE_VOLUME"] },
        },
        initialEventId: crypto.randomUUID(),
        snapshot: emptySnapshot(),
      });
      expect(mismatched.accepted).toBe(false);
      if (!mismatched.accepted) expect(mismatched.code).toBe("INVALID_CANDIDATE_RECORD");
    });
  });

  describe("5. Terminal transitions and evidence requirements", () => {
    it("requires verified, attempt-bound success evidence for SUCCEEDED", () => {
      const boundary = atBoundary();

      const missing = decideDurableClaimTransition(boundary, propose(boundary, "SUCCEEDED"));
      expect(missing.accepted).toBe(false);
      if (!missing.accepted) expect(missing.code).toBe("SUCCESS_EVIDENCE_REQUIRED");

      const wrongCategory = decideDurableClaimTransition(
        boundary,
        propose(boundary, "SUCCEEDED", {
          outcomeEvidence: makeEvidence(boundary, "OUTCOME_UNKNOWN"),
        })
      );
      expect(wrongCategory.accepted).toBe(false);

      const wrongAttempt = decideDurableClaimTransition(
        boundary,
        propose(boundary, "SUCCEEDED", {
          outcomeEvidence: makeEvidence(boundary, "POST_STATE_VERIFIED_SUCCESS", {
            dispatchAttemptId: crypto.randomUUID(),
          }),
        })
      );
      expect(wrongAttempt.accepted).toBe(false);
      if (!wrongAttempt.accepted) expect(wrongAttempt.code).toBe("SUCCESS_EVIDENCE_REQUIRED");

      const inconsistentMock = makeEvidence(boundary, "POST_STATE_VERIFIED_SUCCESS", {
        mockDerived: true,
        physicalOutcomeAssertedByProducer: true,
      });
      expect(durableDispatchOutcomeEvidenceSchema.safeParse(inconsistentMock).success).toBe(false);
      const rejectedMock = decideDurableClaimTransition(
        boundary,
        propose(boundary, "SUCCEEDED", { outcomeEvidence: inconsistentMock })
      );
      expect(rejectedMock.accepted).toBe(false);

      // Even when a non-mock producer asserts physicalOutcomeAssertedByProducer: true,
      // this pure module has no independent physical verifier and never claims
      // physical outcome is independently established.
      const producerAsserted = acceptedOrThrow(
        boundary,
        propose(boundary, "SUCCEEDED", {
          outcomeEvidence: makeEvidence(boundary, "POST_STATE_VERIFIED_SUCCESS", {
            mockDerived: false,
            physicalOutcomeAssertedByProducer: true,
          }),
        })
      );
      expect(producerAsserted.physicalOutcomeIndependentlyEstablished).toBe(false);
      expect(producerAsserted.evidenceTrust).toBe("STRUCTURALLY_VALID_PRODUCER_ASSERTION");
      expect(producerAsserted.mockEvidenceOnly).toBe(false);
    });

    it("permits FAILED_CONFIRMED from CLAIMED only with positively established pre-boundary absence", () => {
      const claimed = admitContext(makeCandidate());

      const none = decideDurableClaimTransition(claimed, propose(claimed, "FAILED_CONFIRMED"));
      expect(none.accepted).toBe(false);
      if (!none.accepted) expect(none.code).toBe("PRE_BOUNDARY_ABSENCE_NOT_ESTABLISHED");

      // R2: Unverified absence declaration (boundaryEntryAbsent: false or UNVERIFIED_DECLARATION)
      const notEstablished = decideDurableClaimTransition(
        claimed,
        propose(claimed, "FAILED_CONFIRMED", {
          actor: "RECOVERY_RECONCILER",
          preBoundaryAbsence: makePreBoundaryAbsence(
            claimed,
            "DURABLE_READ_VERIFIED_NO_BOUNDARY",
            { boundaryEntryAbsent: false }
          ),
        })
      );
      expect(notEstablished.accepted).toBe(false);
      if (!notEstablished.accepted) {
        expect(notEstablished.code).toBe("PRE_BOUNDARY_ABSENCE_NOT_ESTABLISHED");
      }

      const unverifiedDeclaration = decideDurableClaimTransition(
        claimed,
        propose(claimed, "FAILED_CONFIRMED", {
          actor: "RECOVERY_RECONCILER",
          preBoundaryAbsence: makePreBoundaryAbsence(
            claimed,
            "DURABLE_READ_VERIFIED_NO_BOUNDARY",
            { durableReadVerification: "UNVERIFIED_DECLARATION" }
          ),
        })
      );
      expect(unverifiedDeclaration.accepted).toBe(false);
      if (!unverifiedDeclaration.accepted) {
        expect(unverifiedDeclaration.code).toBe("PRE_BOUNDARY_ABSENCE_NOT_ESTABLISHED");
      }

      // R2: Malformed preBoundaryAbsence (invalid UUID, invalid lockVersion, or extra field)
      const malformedAbsence = makePreBoundaryAbsence(
        claimed,
        "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE",
        { claimId: "not-a-uuid", observedLockVersion: 0 }
      );
      expect(durablePreBoundaryAbsenceEstablishmentSchema.safeParse(malformedAbsence).success).toBe(
        false
      );
      const malformedAbsenceDecision = decideDurableClaimTransition(
        claimed,
        propose(claimed, "FAILED_CONFIRMED", {
          preBoundaryAbsence: malformedAbsence,
        })
      );
      expect(malformedAbsenceDecision.accepted).toBe(false);
      if (!malformedAbsenceDecision.accepted) {
        expect(malformedAbsenceDecision.code).toBe("INVALID_PROPOSAL");
      }

      const absenceWithExtraField = {
        ...makePreBoundaryAbsence(claimed, "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE"),
        extraProperty: true,
      };
      const extraFieldAbsenceDecision = decideDurableClaimTransition(
        claimed,
        propose(claimed, "FAILED_CONFIRMED", {
          preBoundaryAbsence: absenceWithExtraField,
        })
      );
      expect(extraFieldAbsenceDecision.accepted).toBe(false);
      if (!extraFieldAbsenceDecision.accepted) {
        expect(extraFieldAbsenceDecision.code).toBe("INVALID_PROPOSAL");
      }

      // R2: Absence evidence for another claim
      const otherClaimAbsence = decideDurableClaimTransition(
        claimed,
        propose(claimed, "FAILED_CONFIRMED", {
          preBoundaryAbsence: makePreBoundaryAbsence(
            claimed,
            "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE",
            { claimId: crypto.randomUUID() }
          ),
        })
      );
      expect(otherClaimAbsence.accepted).toBe(false);
      if (!otherClaimAbsence.accepted) {
        expect(otherClaimAbsence.code).toBe("PRE_BOUNDARY_ABSENCE_NOT_ESTABLISHED");
      }

      // R2: Stale absence proof (wrong observedLockVersion, wrong observedLastEventSequence, or out-of-window timestamp)
      const staleVersionAbsence = decideDurableClaimTransition(
        claimed,
        propose(claimed, "FAILED_CONFIRMED", {
          preBoundaryAbsence: makePreBoundaryAbsence(
            claimed,
            "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE",
            { observedLockVersion: 2 }
          ),
        })
      );
      expect(staleVersionAbsence.accepted).toBe(false);
      if (!staleVersionAbsence.accepted) {
        expect(staleVersionAbsence.code).toBe("PRE_BOUNDARY_ABSENCE_NOT_ESTABLISHED");
      }

      const staleSequenceAbsence = decideDurableClaimTransition(
        claimed,
        propose(claimed, "FAILED_CONFIRMED", {
          preBoundaryAbsence: makePreBoundaryAbsence(
            claimed,
            "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE",
            { observedLastEventSequence: 2 }
          ),
        })
      );
      expect(staleSequenceAbsence.accepted).toBe(false);
      if (!staleSequenceAbsence.accepted) {
        expect(staleSequenceAbsence.code).toBe("PRE_BOUNDARY_ABSENCE_NOT_ESTABLISHED");
      }

      const predatedAbsence = decideDurableClaimTransition(
        claimed,
        propose(claimed, "FAILED_CONFIRMED", {
          preBoundaryAbsence: makePreBoundaryAbsence(
            claimed,
            "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE",
            { observedAt: at(-1) }
          ),
        })
      );
      expect(predatedAbsence.accepted).toBe(false);
      if (!predatedAbsence.accepted) {
        expect(predatedAbsence.code).toBe("PRE_BOUNDARY_ABSENCE_NOT_ESTABLISHED");
      }

      // Wrong actor for same-process abort
      const wrongActor = decideDurableClaimTransition(
        claimed,
        propose(claimed, "FAILED_CONFIRMED", {
          actor: "RECOVERY_RECONCILER",
          preBoundaryAbsence: makePreBoundaryAbsence(
            claimed,
            "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE"
          ),
        })
      );
      expect(wrongActor.accepted).toBe(false);
      if (!wrongActor.accepted) expect(wrongActor.code).toBe("ACTOR_NOT_PERMITTED");

      // R2: Valid same-process abort by live DISPATCHER
      const validSameProcessAbort = acceptedOrThrow(
        claimed,
        propose(claimed, "FAILED_CONFIRMED", {
          actor: "DISPATCHER",
          preBoundaryAbsence: makePreBoundaryAbsence(
            claimed,
            "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE"
          ),
        })
      );
      expect(validSameProcessAbort.nextRecord.status).toBe("FAILED_CONFIRMED");
      expect(validSameProcessAbort.nextRecord.terminalizedAt).not.toBeNull();
      expect(validSameProcessAbort.latchToPersist).toBeNull();

      // Valid durable-read recovery absence by RECOVERY_RECONCILER
      const recovered = acceptedOrThrow(
        claimed,
        propose(claimed, "FAILED_CONFIRMED", {
          actor: "RECOVERY_RECONCILER",
          preBoundaryAbsence: makePreBoundaryAbsence(
            claimed,
            "DURABLE_READ_VERIFIED_NO_BOUNDARY"
          ),
        })
      );
      expect(recovered.nextRecord.status).toBe("FAILED_CONFIRMED");
      expect(recovered.nextRecord.terminalizedAt).not.toBeNull();
      expect(recovered.latchToPersist).toBeNull();
    });

    it("refuses post-boundary FAILED_CONFIRMED because an actor string and producer category cannot prove nonexecution (R1)", () => {
      const boundary = atBoundary();
      expect(canTransitionClaimStatus("DISPATCH_BOUNDARY_ENTERED", "FAILED_CONFIRMED")).toBe(true);

      const dispatcherAttempt = decideDurableClaimTransition(
        boundary,
        propose(boundary, "FAILED_CONFIRMED")
      );
      expect(dispatcherAttempt.accepted).toBe(false);
      if (!dispatcherAttempt.accepted) {
        expect(dispatcherAttempt.code).toBe("POST_BOUNDARY_FAILED_CONFIRMED_NOT_ESTABLISHABLE");
      }

      const operatorWithoutEvidence = decideDurableClaimTransition(
        boundary,
        propose(boundary, "FAILED_CONFIRMED", { actor: "OPERATOR" })
      );
      expect(operatorWithoutEvidence.accepted).toBe(false);
      if (!operatorWithoutEvidence.accepted) {
        expect(operatorWithoutEvidence.code).toBe("POST_BOUNDARY_FAILED_CONFIRMED_NOT_ESTABLISHABLE");
      }

      const failureKinds: readonly DurableFailureKind[] = [
        "CONFIRMED_STATE_MISMATCH",
        "CONFIRMED_COMMAND_FAILURE",
        "CONFIRMED_NONEXECUTION",
      ];
      for (const failureKind of failureKinds) {
        const operatorWithEvidence = decideDurableClaimTransition(
          boundary,
          propose(boundary, "FAILED_CONFIRMED", {
            actor: "OPERATOR",
            outcomeEvidence: makeEvidence(boundary, "POST_STATE_VERIFIED_FAILURE", {
              failureKind,
              mockDerived: false,
              physicalOutcomeAssertedByProducer: true,
            }),
          })
        );
        expect(operatorWithEvidence.accepted).toBe(false);
        if (!operatorWithEvidence.accepted) {
          expect(operatorWithEvidence.code).toBe("POST_BOUNDARY_FAILED_CONFIRMED_NOT_ESTABLISHABLE");
        }
      }

      // Conservative P1 route for post-boundary failures: OUTCOME_UNKNOWN -> BLOCKED with evidence.
      const failureEvidence = makeEvidence(boundary, "POST_STATE_VERIFIED_FAILURE", {
        failureKind: "CONFIRMED_COMMAND_FAILURE",
        mockDerived: false,
      });
      const toUnknown = acceptedOrThrow(
        boundary,
        propose(boundary, "OUTCOME_UNKNOWN", {
          outcomeEvidence: failureEvidence,
        })
      );
      expect(toUnknown.outcomeEvidenceToAppend).toEqual(failureEvidence);
      expect(toUnknown.physicalOutcomeIndependentlyEstablished).toBe(false);
      expect(toUnknown.evidenceTrust).toBe("STRUCTURALLY_VALID_PRODUCER_ASSERTION");
      expect(toUnknown.latchToPersist).not.toBeNull();
    });

    it("enforces failureKind schema invariants and evidence chronology bounds (R1)", () => {
      const boundary = atBoundary();

      // failureKind required iff category === "POST_STATE_VERIFIED_FAILURE"
      expect(
        durableDispatchOutcomeEvidenceSchema.safeParse(
          makeEvidence(boundary, "POST_STATE_VERIFIED_FAILURE", { failureKind: null })
        ).success
      ).toBe(false);
      expect(
        durableDispatchOutcomeEvidenceSchema.safeParse(
          makeEvidence(boundary, "POST_STATE_VERIFIED_SUCCESS", {
            failureKind: "CONFIRMED_COMMAND_FAILURE",
          })
        ).success
      ).toBe(false);

      // Evidence recorded before boundaryEnteredAt is rejected
      const beforeBoundary = decideDurableClaimTransition(
        boundary,
        propose(boundary, "SUCCEEDED", {
          proposedAt: at(5),
          outcomeEvidence: makeEvidence(boundary, "POST_STATE_VERIFIED_SUCCESS", {
            recordedAt: at(0),
          }),
        })
      );
      expect(beforeBoundary.accepted).toBe(false);
      if (!beforeBoundary.accepted) expect(beforeBoundary.code).toBe("SUCCESS_EVIDENCE_REQUIRED");

      // Evidence recorded after proposedAt is rejected
      const afterProposal = decideDurableClaimTransition(
        boundary,
        propose(boundary, "SUCCEEDED", {
          proposedAt: at(3),
          outcomeEvidence: makeEvidence(boundary, "POST_STATE_VERIFIED_SUCCESS", {
            recordedAt: at(4),
          }),
        })
      );
      expect(afterProposal.accepted).toBe(false);
      if (!afterProposal.accepted) expect(afterProposal.code).toBe("SUCCESS_EVIDENCE_REQUIRED");
    });
  });

  describe("6. Permanent session latch semantics", () => {
    it("atomically persists a permanent latch when entering OUTCOME_UNKNOWN", () => {
      const boundary = atBoundary();
      const decision = acceptedOrThrow(
        boundary,
        propose(boundary, "OUTCOME_UNKNOWN", { details: "timeout" })
      );
      expect(decision.latchToPersist).toEqual({
        sessionId: boundary.current.sessionId,
        triggeringClaimId: boundary.current.claimId,
        reason: "OUTCOME_UNKNOWN",
        latchedAt: decision.event.occurredAt,
        permanent: true,
      });
      expect(decision.requiredAtomicWrites).toEqual([
        "CLAIM_ROW_CAS",
        "TRANSITION_EVENT_APPEND",
        "SESSION_LATCH_PERSIST",
      ]);
      expect(decision.sessionLatchedAfterTransition).toBe(true);
      // Non-terminal: OUTCOME_UNKNOWN is not terminalized.
      expect(decision.nextRecord.terminalizedAt).toBeNull();
    });

    it("blocks new boundary entries and non-uncertainty transitions while latched", () => {
      const latchedSessionId = crypto.randomUUID();
      const claimed = admitContext(makeCandidate({ sessionId: latchedSessionId }));
      const latch: DurableSessionSafetyLatch = {
        sessionId: latchedSessionId,
        triggeringClaimId: crypto.randomUUID(),
        reason: "OUTCOME_UNKNOWN",
        latchedAt: at(0),
        permanent: true,
      };
      const latched: DurableTransitionContext = { ...claimed, sessionLatch: latch };

      const boundary = decideDurableClaimTransition(latched, boundaryProposal(latched));
      expect(boundary.accepted).toBe(false);
      if (!boundary.accepted) expect(boundary.code).toBe("SESSION_LATCHED");

      const failed = decideDurableClaimTransition(
        latched,
        propose(latched, "FAILED_CONFIRMED", {
          preBoundaryAbsence: makePreBoundaryAbsence(
            latched,
            "DURABLE_READ_VERIFIED_NO_BOUNDARY"
          ),
          actor: "RECOVERY_RECONCILER",
        })
      );
      expect(failed.accepted).toBe(false);
      if (!failed.accepted) expect(failed.code).toBe("SESSION_LATCHED");
    });

    it("permits authorized uncertainty terminalization while latched without duplicating the latch", () => {
      const unknown = atOutcomeUnknown();
      expect(unknown.sessionLatch).not.toBeNull();

      const blocked = acceptedOrThrow(
        unknown,
        propose(unknown, "BLOCKED", { actor: "OPERATOR", details: "operator review complete" })
      );
      expect(blocked.nextRecord.status).toBe("BLOCKED");
      expect(blocked.nextRecord.terminalizedAt).not.toBeNull();
      expect(blocked.latchToPersist).toBeNull();
      expect(blocked.sessionLatchedAfterTransition).toBe(true);

      const afterBlocked = applyDecision(unknown, blocked);
      expect(afterBlocked.sessionLatch).toEqual(unknown.sessionLatch);

      // Recovery reconciler may move an interrupted boundary claim to OUTCOME_UNKNOWN while latched.
      const boundary = atBoundary();
      const latchedBoundary: DurableTransitionContext = {
        ...boundary,
        sessionLatch: {
          sessionId: boundary.current.sessionId,
          triggeringClaimId: boundary.current.claimId,
          reason: "BOUNDARY_PERSISTENCE_UNCERTAIN",
          latchedAt: at(5),
          permanent: true,
        },
      };
      const recovered = acceptedOrThrow(
        latchedBoundary,
        propose(latchedBoundary, "OUTCOME_UNKNOWN", {
          actor: "RECOVERY_RECONCILER",
          proposedAt: at(10),
        })
      );
      expect(recovered.nextRecord.status).toBe("OUTCOME_UNKNOWN");
      expect(recovered.latchToPersist).toBeNull();
    });

    it("defines typed latch permissions that block dispatch but keep recovery, audit and review available", () => {
      const latch: DurableSessionSafetyLatch = {
        sessionId: crypto.randomUUID(),
        triggeringClaimId: null,
        reason: "OUTCOME_UNKNOWN",
        latchedAt: at(0),
        permanent: true,
      };
      const blocked: readonly DurableLatchGatedAction[] = [
        "NEW_CLAIM",
        "NEW_DISPATCH_CAPABILITY",
        "NEW_BOUNDARY_ENTRY",
        "PHYSICAL_REDISPATCH",
        "SESSION_LATCH_CLEAR",
      ];
      const allowed: readonly DurableLatchGatedAction[] = [
        "RECOVERY_READ",
        "APPEND_AUDIT_EVIDENCE",
        "UNCERTAINTY_TERMINALIZATION",
        "ADMINISTRATIVE_REVIEW",
        "ADMINISTRATIVE_SETTLEMENT",
      ];
      for (const action of blocked) {
        expect(evaluateLatchedSessionPermission(latch, action)).toEqual({
          action,
          allowed: false,
          sessionLatched: true,
        });
      }
      for (const action of allowed) {
        expect(evaluateLatchedSessionPermission(latch, action).allowed).toBe(true);
      }
      expect(Object.keys(DURABLE_LATCH_PERMISSION_TABLE).length).toBe(blocked.length + allowed.length);
      expect(evaluateLatchedSessionPermission(null, "NEW_CLAIM")).toEqual({
        action: "NEW_CLAIM",
        allowed: true,
        sessionLatched: false,
      });
      expect(evaluateLatchedSessionPermission(null, "SESSION_LATCH_CLEAR").allowed).toBe(false);
    });
  });

  describe("7. Event chain integrity", () => {
    it("detects gaps, broken links, version regressions, boundary mismatches and final-state mismatches", () => {
      const { context } = atSucceeded();
      const { current, events } = context;
      expect(validateDurableEventChain(current, events)).toEqual({
        valid: true,
        boundaryEventCount: 1,
      });

      const codeOf = (
        claim: DurableDispatchClaimRecord,
        chain: typeof events
      ): string => {
        const result = validateDurableEventChain(claim, chain);
        return result.valid ? "VALID" : result.code;
      };
      const [first, second, third] = events;
      if (first === undefined || second === undefined || third === undefined) {
        throw new Error("Expected a three-event chain");
      }

      expect(codeOf(current, [])).toBe("EMPTY_CHAIN");
      expect(codeOf(current, [first, third])).toBe("SEQUENCE_GAP_OR_DUPLICATE");
      expect(codeOf(current, [first, { ...second, claimId: crypto.randomUUID() }, third])).toBe(
        "CLAIM_ID_MISMATCH"
      );
      expect(codeOf(current, [{ ...first, toStatus: "BLOCKED" }, second, third])).toBe(
        "INVALID_INITIAL_EVENT"
      );
      expect(codeOf(current, [first, { ...second, fromStatus: "OUTCOME_UNKNOWN" }, third])).toBe(
        "BROKEN_STATUS_LINK"
      );
      expect(codeOf(current, [first, { ...second, resultingLockVersion: 5 }, third])).toBe(
        "LOCK_VERSION_NOT_MONOTONIC"
      );
      expect(
        codeOf(current, [first, { ...second, occurredAt: "2026-01-01T00:00:00.000Z" }, third])
      ).toBe("TIMESTAMP_REGRESSION");
      expect(codeOf({ ...current, status: "BLOCKED" }, events)).toBe("FINAL_STATUS_MISMATCH");
      expect(codeOf({ ...current, lockVersion: 9 }, events)).toBe("FINAL_LOCK_VERSION_MISMATCH");
      expect(codeOf({ ...current, boundaryAttemptId: crypto.randomUUID() }, events)).toBe(
        "BOUNDARY_RECORD_MISMATCH"
      );
      expect(codeOf({ ...current, terminalizedAt: null }, events)).toBe(
        "TERMINALIZATION_RECORD_MISMATCH"
      );

      const claimedOnly = admitContext(makeCandidate());
      expect(
        codeOf({ ...claimedOnly.current, boundaryAttemptId: crypto.randomUUID() }, claimedOnly.events)
      ).toBe("BOUNDARY_RECORD_MISMATCH");
    });

    it("rejects any transition proposal over an inconsistent chain or corrupt record", () => {
      const boundary = atBoundary();
      const brokenEvents = boundary.events.slice(1);
      const brokenChain = decideDurableClaimTransition(
        { ...boundary, events: brokenEvents },
        propose(boundary, "OUTCOME_UNKNOWN")
      );
      expect(brokenChain.accepted).toBe(false);
      if (!brokenChain.accepted) expect(brokenChain.code).toBe("INCONSISTENT_EVENT_CHAIN");

      const corrupt = decideDurableClaimTransition(
        { ...boundary, current: { ...boundary.current, lockVersion: 0 } },
        propose(boundary, "OUTCOME_UNKNOWN")
      );
      expect(corrupt.accepted).toBe(false);
      if (!corrupt.accepted) expect(corrupt.code).toBe("CORRUPT_CLAIM_RECORD");
    });

    it("rejects unknown status strings at the schema level", () => {
      const candidate = makeCandidate();
      expect(
        durableDispatchClaimRecordSchema.safeParse({ ...candidate, status: "RECOVERED" }).success
      ).toBe(false);
      expect(
        durableDispatchClaimRecordSchema.safeParse({ ...candidate, status: "CLAIMED" }).success
      ).toBe(true);
    });

    it("enforces strict event schema, unique eventIds, admission/terminal timestamps and attemptId consistency (R1)", () => {
      const { context } = atSucceeded();
      const { current, events } = context;
      const [first, second, third] = events;
      if (first === undefined || second === undefined || third === undefined) {
        throw new Error("Expected a three-event chain");
      }

      const codeOf = (
        claim: DurableDispatchClaimRecord,
        rawChain: readonly unknown[]
      ): string => {
        const result = validateDurableEventChain(claim, rawChain);
        return result.valid ? "VALID" : result.code;
      };

      // 1. Malformed event (invalid actor, extra field, invalid UUID)
      expect(codeOf(current, [{ ...first, actor: "ATTACKER" }, second, third])).toBe(
        "MALFORMED_EVENT"
      );
      expect(codeOf(current, [first, { ...second, unexpectedField: true }, third])).toBe(
        "MALFORMED_EVENT"
      );
      expect(codeOf(current, [first, { ...second, eventId: "not-a-uuid" }, third])).toBe(
        "MALFORMED_EVENT"
      );

      // Recovery also fails closed on malformed event
      const recoveryMalformed = classifyDurableCrashRecovery(
        snapshotFor(context, {
          events: [{ ...first, actor: "ATTACKER" }, second, third],
        })
      );
      expect(recoveryMalformed.code).toBe("EVENT_CHAIN_INCONSISTENT");
      expect(recoveryMalformed.physicalRedispatchProhibited).toBe(true);

      // 2. Duplicate eventId within chain
      expect(codeOf(current, [first, { ...second, eventId: first.eventId }, third])).toBe(
        "DUPLICATE_EVENT_ID"
      );

      // 3. First event timestamp != claim.claimedAt
      expect(codeOf({ ...current, claimedAt: at(1) }, events)).toBe(
        "ADMISSION_TIMESTAMP_MISMATCH"
      );

      // 4. First event with non-null attemptId
      expect(
        codeOf(current, [{ ...first, attemptId: crypto.randomUUID() }, second, third])
      ).toBe("INVALID_INITIAL_EVENT");

      // 5. Post-boundary event referencing a different attemptId than claim.boundaryAttemptId
      expect(
        codeOf(current, [first, second, { ...third, attemptId: crypto.randomUUID() }])
      ).toBe("ATTEMPT_REFERENCE_MISMATCH");

      // Pre-boundary event referencing an attemptId
      const claimed = admitContext(makeCandidate());
      const preBlocked = advance(claimed, propose(claimed, "BLOCKED"));
      const [admitEv, blockEv] = preBlocked.events;
      if (admitEv === undefined || blockEv === undefined) {
        throw new Error("Expected a two-event chain");
      }
      expect(
        codeOf(preBlocked.current, [
          admitEv,
          { ...blockEv, attemptId: crypto.randomUUID() },
        ])
      ).toBe("ATTEMPT_REFERENCE_MISMATCH");

      // 6. Terminal event timestamp != claim.terminalizedAt
      expect(codeOf({ ...current, terminalizedAt: at(99) }, events)).toBe(
        "TERMINALIZATION_RECORD_MISMATCH"
      );
    });
  });

  describe("8. Crash recovery classification", () => {
    it("classifies unreadable storage, verified absence and uncertain absence conservatively", () => {
      const base = snapshotFor(admitContext(makeCandidate()));

      const unreadable = classifyDurableCrashRecovery({
        ...base,
        lookup: "READ_UNAVAILABLE",
        claim: null,
        events: [],
      });
      expect(unreadable.code).toBe("STORAGE_READ_UNAVAILABLE");
      expect(unreadable.permittedActions).toContain("RETRY_READ_LATER");
      expect(unreadable.physicalRedispatchProhibited).toBe(true);
      expect(unreadable.prohibitedActions).toContain("ASSUME_NONEXECUTION");

      const absent = classifyDurableCrashRecovery({
        ...base,
        lookup: "CLAIM_ABSENT_VERIFIED",
        claim: null,
        events: [],
      });
      expect(absent.code).toBe("NO_CLAIM_COMMITTED");
      expect(absent.p1StatusMapping).toBeNull();
      expect(absent.sessionLatchRequired).toBe(false);
      expect(absent.physicalRedispatchProhibited).toBe(false);

      const uncertain = classifyDurableCrashRecovery({
        ...base,
        lookup: "CLAIM_ABSENCE_UNCERTAIN",
        claim: null,
        events: [],
      });
      expect(uncertain.code).toBe("CLAIM_PERSISTENCE_UNCERTAIN");
      expect(uncertain.sessionLatchRequired).toBe(true);
      expect(uncertain.operatorReviewRequired).toBe(true);
      expect(uncertain.physicalRedispatchProhibited).toBe(true);
      expect(uncertain.prohibitedActions).toContain("ASSUME_NONEXECUTION");
    });

    it("permits FAILED_CONFIRMED for CLAIMED only when storage positively proved no boundary entry", () => {
      const claimed = admitContext(makeCandidate());

      const proven = classifyDurableCrashRecovery(
        snapshotFor(claimed, { boundaryAbsenceProvenByStorage: true })
      );
      expect(proven.code).toBe("CLAIMED_VERIFIED_NO_BOUNDARY");
      expect(proven.p1StatusMapping).toBe("FAILED_CONFIRMED");
      expect(proven.recommendedTransition).toEqual({
        targetStatus: "FAILED_CONFIRMED",
        actor: "RECOVERY_RECONCILER",
      });
      expect(proven.permittedActions).toContain("TERMINALIZE_AS_FAILED_CONFIRMED");
      expect(proven.sessionLatchRequired).toBe(false);
      // The abandoned claim and its capability are never reused or reconstructed.
      expect(proven.physicalRedispatchProhibited).toBe(true);
      expect(proven.prohibitedActions).toEqual(
        expect.arrayContaining([
          "PHYSICAL_REDISPATCH",
          "REUSE_CONSUMED_CAPABILITY",
          "RECONSTRUCT_CAPABILITY_FROM_CLAIM_FIELDS",
          "AUTOMATIC_RETRY",
        ])
      );

      const noStorageProof = classifyDurableCrashRecovery(snapshotFor(claimed));
      expect(noStorageProof.code).toBe("CLAIMED_STORAGE_CERTAINTY_INSUFFICIENT");
      expect(noStorageProof.recommendedTransition).toBeNull();
      expect(noStorageProof.permittedActions).not.toContain("TERMINALIZE_AS_FAILED_CONFIRMED");
      expect(noStorageProof.prohibitedActions).toContain("ASSUME_NONEXECUTION");
      expect(noStorageProof.sessionLatchRequired).toBe(true);
      expect(noStorageProof.operatorReviewRequired).toBe(true);

      const unverifiedCommit = classifyDurableCrashRecovery(
        snapshotFor(claimed, {
          boundaryAbsenceProvenByStorage: true,
          commitCertainty: "COMMIT_UNVERIFIED",
        })
      );
      expect(unverifiedCommit.code).toBe("CLAIMED_STORAGE_CERTAINTY_INSUFFICIENT");
      expect(unverifiedCommit.recommendedTransition).toBeNull();
    });

    it("classifies a committed boundary entry as outcome-unknown with mandatory latch, review and no redispatch", () => {
      const boundary = atBoundary();
      const result = classifyDurableCrashRecovery(snapshotFor(boundary));
      expect(result.code).toBe("BOUNDARY_ENTERED_OUTCOME_UNKNOWN");
      expect(result.p1StatusMapping).toBe("OUTCOME_UNKNOWN");
      expect(result.sessionLatchRequired).toBe(true);
      expect(result.operatorReviewRequired).toBe(true);
      expect(result.physicalRedispatchProhibited).toBe(true);
      expect(result.recommendedTransition).toEqual({
        targetStatus: "OUTCOME_UNKNOWN",
        actor: "RECOVERY_RECONCILER",
      });
      expect(result.knownFacts.join(" ")).toContain("boundary entry was committed");
      expect(result.uncertainFacts.join(" ")).toContain("external command");
      expect(result.prohibitedActions).toEqual(
        expect.arrayContaining(["PHYSICAL_REDISPATCH", "REENTER_BOUNDARY", "ASSUME_SUCCESS", "ASSUME_NONEXECUTION"])
      );

      // Restart cannot re-enter the boundary from the persisted claim fields alone.
      const reenter = decideDurableClaimTransition(boundary, boundaryProposal(boundary));
      expect(reenter.accepted).toBe(false);
      if (!reenter.accepted) expect(reenter.code).toBe("DUPLICATE_BOUNDARY_CLAIM");
      const rewind = decideDurableClaimTransition(boundary, propose(boundary, "CLAIMED"));
      expect(rewind.accepted).toBe(false);
    });

    it("classifies OUTCOME_UNKNOWN and BLOCKED-after-uncertainty as unresolved/operator-review states", () => {
      const unknown = classifyDurableCrashRecovery(snapshotFor(atOutcomeUnknown()));
      expect(unknown.code).toBe("OUTCOME_UNKNOWN_UNRESOLVED");
      expect(unknown.p1StatusMapping).toBe("OUTCOME_UNKNOWN");
      expect(unknown.permittedActions).toContain("TERMINALIZE_AS_BLOCKED");
      expect(unknown.permittedActions).not.toContain("TERMINALIZE_AS_FAILED_CONFIRMED");
      expect(unknown.sessionLatchRequired).toBe(true);
      expect(unknown.operatorReviewRequired).toBe(true);
      expect(unknown.physicalRedispatchProhibited).toBe(true);

      const afterUnknown = atOutcomeUnknown();
      const blocked = advance(
        afterUnknown,
        propose(afterUnknown, "BLOCKED", { actor: "OPERATOR" })
      );
      const blockedResult = classifyDurableCrashRecovery(snapshotFor(blocked));
      expect(blockedResult.code).toBe("BLOCKED_AFTER_UNCERTAINTY");
      expect(blockedResult.p1StatusMapping).toBe("BLOCKED");
      expect(blockedResult.sessionLatchRequired).toBe(true);
      expect(blockedResult.operatorReviewRequired).toBe(true);
      expect(blockedResult.physicalRedispatchProhibited).toBe(true);

      const claimed = admitContext(makeCandidate());
      const preBlocked = advance(claimed, propose(claimed, "BLOCKED"));
      const preBlockedResult = classifyDurableCrashRecovery(snapshotFor(preBlocked));
      expect(preBlockedResult.code).toBe("BLOCKED_PRE_BOUNDARY");
      expect(preBlockedResult.sessionLatchRequired).toBe(false);
    });

    it("accepts SUCCEEDED only with verified evidence and never overstates mock or producer-asserted proof", () => {
      const { context, evidence } = atSucceeded();
      const verified = classifyDurableCrashRecovery(
        snapshotFor(context, { outcomeEvidence: evidence })
      );
      expect(verified.code).toBe("SUCCEEDED_EVIDENCE_STRUCTURALLY_VALID");
      expect(verified.p1StatusMapping).toBe("SUCCEEDED");
      expect(verified.sessionLatchRequired).toBe(false);
      expect(verified.knownFacts.join(" ")).toContain("mock-derived");
      expect(verified.uncertainFacts).toContain(
        "Physical outcome is not independently established by this contract"
      );
      expect(verified.physicalRedispatchProhibited).toBe(true);

      // Even non-mock evidence with physicalOutcomeAssertedByProducer: true is classified
      // as SUCCEEDED_EVIDENCE_STRUCTURALLY_VALID and keeps physical outcome in uncertainFacts.
      const producerAsserted = classifyDurableCrashRecovery(
        snapshotFor(context, {
          outcomeEvidence: {
            ...evidence,
            mockDerived: false,
            physicalOutcomeAssertedByProducer: true,
          },
        })
      );
      expect(producerAsserted.code).toBe("SUCCEEDED_EVIDENCE_STRUCTURALLY_VALID");
      expect(producerAsserted.uncertainFacts).toContain(
        "Physical outcome is not independently established by this contract"
      );

      const missingEvidence = classifyDurableCrashRecovery(snapshotFor(context));
      expect(missingEvidence.code).toBe("SUCCEEDED_WITHOUT_VERIFIED_EVIDENCE");
      expect(missingEvidence.sessionLatchRequired).toBe(true);
      expect(missingEvidence.operatorReviewRequired).toBe(true);
      expect(missingEvidence.prohibitedActions).toContain("ASSUME_SUCCESS");

      const wrongEvidence = classifyDurableCrashRecovery(
        snapshotFor(context, {
          outcomeEvidence: { ...evidence, dispatchAttemptId: crypto.randomUUID() },
        })
      );
      expect(wrongEvidence.code).toBe("RECOVERY_SNAPSHOT_INCONSISTENT");

      const wrongCategoryEvidence = classifyDurableCrashRecovery(
        snapshotFor(context, {
          outcomeEvidence: { ...evidence, category: "OUTCOME_UNKNOWN" },
        })
      );
      expect(wrongCategoryEvidence.code).toBe("SUCCEEDED_WITHOUT_VERIFIED_EVIDENCE");
    });

    it("distinguishes pre-boundary FAILED_CONFIRMED from post-boundary FAILED_CONFIRMED needing review", () => {
      const claimed = admitContext(makeCandidate());
      const pre = advance(
        claimed,
        propose(claimed, "FAILED_CONFIRMED", {
          preBoundaryAbsence: makePreBoundaryAbsence(
            claimed,
            "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE"
          ),
        })
      );
      const preResult = classifyDurableCrashRecovery(snapshotFor(pre));
      expect(preResult.code).toBe("FAILED_CONFIRMED_PRE_BOUNDARY_VERIFIED");
      expect(preResult.p1StatusMapping).toBe("FAILED_CONFIRMED");
      expect(preResult.operatorReviewRequired).toBe(false);

      // Even though decideDurableClaimTransition refuses DISPATCH_BOUNDARY_ENTERED -> FAILED_CONFIRMED,
      // if storage holds a persisted post-boundary FAILED_CONFIRMED claim, recovery requires latch & review.
      const boundary = atBoundary();
      const postFailedAt = at(boundary.events.length);
      const postFailedClaim: DurableDispatchClaimRecord = {
        ...boundary.current,
        status: "FAILED_CONFIRMED",
        lockVersion: boundary.current.lockVersion + 1,
        terminalizedAt: postFailedAt,
      };
      const postFailedEvent: DurableDispatchTransitionEvent = {
        eventId: crypto.randomUUID(),
        claimId: boundary.current.claimId,
        sequence: boundary.events.length + 1,
        fromStatus: "DISPATCH_BOUNDARY_ENTERED",
        toStatus: "FAILED_CONFIRMED",
        occurredAt: postFailedAt,
        resultingLockVersion: postFailedClaim.lockVersion,
        attemptId: boundary.current.boundaryAttemptId,
        actor: "OPERATOR",
        details: "Persisted post-boundary failure state",
      };
      const postResult = classifyDurableCrashRecovery({
        lookup: "CLAIM_PRESENT",
        claim: postFailedClaim,
        events: [...boundary.events, postFailedEvent],
        latch: null,
        attempt: makeAttempt(boundary.current.claimId, {
          dispatchAttemptId: boundary.current.boundaryAttemptId ?? crypto.randomUUID(),
          createdAt: boundary.current.boundaryEnteredAt ?? at(1),
        }),
        outcomeEvidence: null,
        commitCertainty: "COMMIT_VERIFIED",
        boundaryAbsenceProvenByStorage: false,
        terminalWriteUncertain: false,
      });
      expect(postResult.code).toBe("FAILED_CONFIRMED_POST_BOUNDARY_REVIEW_REQUIRED");
      expect(postResult.sessionLatchRequired).toBe(true);
      expect(postResult.operatorReviewRequired).toBe(true);
      expect(postResult.prohibitedActions).toContain("ASSUME_NONEXECUTION");
    });

    it("fails closed on contradictory recovery snapshots before trusting lookup (R1)", () => {
      const boundary = atBoundary();
      const claimed = admitContext(makeCandidate());
      const sampleLatch: DurableSessionSafetyLatch = {
        sessionId: boundary.current.sessionId,
        triggeringClaimId: boundary.current.claimId,
        reason: "OUTCOME_UNKNOWN",
        latchedAt: at(2),
        permanent: true,
      };
      const sampleAttempt = makeAttempt(claimed.current.claimId);
      const sampleEvidence = makeEvidence(boundary, "POST_STATE_VERIFIED_SUCCESS");

      const cleanAbsent: DurableRecoverySnapshot = {
        lookup: "CLAIM_ABSENT_VERIFIED",
        claim: null,
        events: [],
        latch: null,
        attempt: null,
        outcomeEvidence: null,
        commitCertainty: "COMMIT_VERIFIED",
        boundaryAbsenceProvenByStorage: false,
        terminalWriteUncertain: false,
      };
      expect(classifyDurableCrashRecovery(cleanAbsent).code).toBe("NO_CLAIM_COMMITTED");

      // Contradictory CLAIM_ABSENT_VERIFIED cases
      const contradictoryAbsentSnapshots: readonly DurableRecoverySnapshot[] = [
        { ...cleanAbsent, claim: claimed.current },
        { ...cleanAbsent, claim: boundary.current },
        { ...cleanAbsent, events: claimed.events },
        { ...cleanAbsent, attempt: sampleAttempt },
        { ...cleanAbsent, outcomeEvidence: sampleEvidence },
        { ...cleanAbsent, latch: sampleLatch },
        { ...cleanAbsent, terminalWriteUncertain: true },
        { ...cleanAbsent, commitCertainty: "COMMIT_UNVERIFIED" },
      ];
      for (const inconsistent of contradictoryAbsentSnapshots) {
        const result = classifyDurableCrashRecovery(inconsistent);
        expect(result.code).toBe("RECOVERY_SNAPSHOT_INCONSISTENT");
        expect(result.p1StatusMapping).toBeNull();
        expect(result.physicalRedispatchProhibited).toBe(true);
        expect(result.sessionLatchRequired).toBe(true);
        expect(result.operatorReviewRequired).toBe(true);
        expect(result.prohibitedActions).toEqual(
          expect.arrayContaining([
            "PHYSICAL_REDISPATCH",
            "REENTER_BOUNDARY",
            "ASSUME_SUCCESS",
            "ASSUME_NONEXECUTION",
          ])
        );
      }

      // Contradictory CLAIM_ABSENCE_UNCERTAIN and READ_UNAVAILABLE cases
      const contradictoryOtherLookups: readonly DurableRecoverySnapshot[] = [
        { ...cleanAbsent, lookup: "CLAIM_ABSENCE_UNCERTAIN", claim: claimed.current },
        { ...cleanAbsent, lookup: "CLAIM_ABSENCE_UNCERTAIN", events: claimed.events },
        { ...cleanAbsent, lookup: "CLAIM_ABSENCE_UNCERTAIN", attempt: sampleAttempt },
        { ...cleanAbsent, lookup: "CLAIM_ABSENCE_UNCERTAIN", outcomeEvidence: sampleEvidence },
        { ...cleanAbsent, lookup: "CLAIM_ABSENCE_UNCERTAIN", terminalWriteUncertain: true },
        { ...cleanAbsent, lookup: "READ_UNAVAILABLE", claim: claimed.current },
        { ...cleanAbsent, lookup: "READ_UNAVAILABLE", events: claimed.events },
        { ...cleanAbsent, lookup: "READ_UNAVAILABLE", attempt: sampleAttempt },
        { ...cleanAbsent, lookup: "READ_UNAVAILABLE", outcomeEvidence: sampleEvidence },
        { ...cleanAbsent, lookup: "READ_UNAVAILABLE", terminalWriteUncertain: true },
      ];
      for (const inconsistent of contradictoryOtherLookups) {
        const result = classifyDurableCrashRecovery(inconsistent);
        expect(result.code).toBe("RECOVERY_SNAPSHOT_INCONSISTENT");
        expect(result.physicalRedispatchProhibited).toBe(true);
        expect(result.sessionLatchRequired).toBe(true);
        expect(result.operatorReviewRequired).toBe(true);
      }

      // Contradictory CLAIM_PRESENT cases
      const contradictoryPresentSnapshots: readonly DurableRecoverySnapshot[] = [
        snapshotFor(boundary, {
          latch: { ...sampleLatch, sessionId: crypto.randomUUID() },
        }),
        snapshotFor(boundary, {
          outcomeEvidence: { ...sampleEvidence, claimId: crypto.randomUUID() },
        }),
        snapshotFor(claimed, {
          outcomeEvidence: { ...sampleEvidence, claimId: claimed.current.claimId },
        }),
        snapshotFor(boundary, {
          boundaryAbsenceProvenByStorage: true,
        }),
      ];
      for (const inconsistent of contradictoryPresentSnapshots) {
        const result = classifyDurableCrashRecovery(inconsistent);
        expect(result.code).toBe("RECOVERY_SNAPSHOT_INCONSISTENT");
        expect(result.physicalRedispatchProhibited).toBe(true);
        expect(result.sessionLatchRequired).toBe(true);
        expect(result.operatorReviewRequired).toBe(true);
      }
    });

    it("validates recovery outcomeEvidence schema, attempt binding and chronology across all claim statuses (R2)", () => {
      const boundary = atBoundary();
      const unknownCtx = atOutcomeUnknown();
      const blockedCtx = advance(
        unknownCtx,
        propose(unknownCtx, "BLOCKED", {
          actor: "OPERATOR",
          proposedAt: at(unknownCtx.events.length),
          details: "Administrative block",
        })
      );
      const { context: succeededCtx, evidence: succeededEvidence } = atSucceeded();

      const boundaryEvidence = makeEvidence(boundary, "OUTCOME_UNKNOWN", {
        recordedAt: at(boundary.events.length - 1),
      });
      const unknownEvidence = makeEvidence(unknownCtx, "OUTCOME_UNKNOWN", {
        recordedAt: at(unknownCtx.events.length - 1),
      });
      const blockedEvidence = makeEvidence(blockedCtx, "OUTCOME_UNKNOWN", {
        recordedAt: at(blockedCtx.events.length - 1),
      });

      // 1. Evidence for a different dispatchAttemptId across all post-boundary statuses
      for (const [ctx, ev] of [
        [boundary, boundaryEvidence],
        [unknownCtx, unknownEvidence],
        [succeededCtx, succeededEvidence],
        [blockedCtx, blockedEvidence],
      ] as const) {
        const mismatchedAttemptSnapshot = snapshotFor(ctx, {
          outcomeEvidence: { ...ev, dispatchAttemptId: crypto.randomUUID() },
        });
        const res = classifyDurableCrashRecovery(mismatchedAttemptSnapshot);
        expect(res.code).toBe("RECOVERY_SNAPSHOT_INCONSISTENT");
        expect(res.physicalRedispatchProhibited).toBe(true);
        expect(res.sessionLatchRequired).toBe(true);
        expect(res.operatorReviewRequired).toBe(true);
        expect(res.prohibitedActions).toEqual(
          expect.arrayContaining(["PHYSICAL_REDISPATCH", "ASSUME_SUCCESS", "ASSUME_NONEXECUTION"])
        );
      }

      // 2. Malformed outcome evidence on OUTCOME_UNKNOWN (both transition and recovery)
      const malformedUnknownEvidence: DurableDispatchOutcomeEvidence = {
        ...unknownEvidence,
        rawStdoutDigest: "not-a-sha256-digest",
      };
      const malformedUnknownTransition = decideDurableClaimTransition(
        boundary,
        propose(boundary, "OUTCOME_UNKNOWN", {
          outcomeEvidence: malformedUnknownEvidence,
        })
      );
      expect(malformedUnknownTransition).toEqual({
        accepted: false,
        code: "INVALID_PROPOSAL",
        detail: expect.stringContaining("outcomeEvidence"),
      });
      const malformedUnknownRecovery = classifyDurableCrashRecovery(
        snapshotFor(unknownCtx, { outcomeEvidence: malformedUnknownEvidence })
      );
      expect(malformedUnknownRecovery.code).toBe("RECOVERY_SNAPSHOT_INCONSISTENT");
      expect(malformedUnknownRecovery.sessionLatchRequired).toBe(true);
      expect(malformedUnknownRecovery.operatorReviewRequired).toBe(true);

      // 3. Malformed outcome evidence on BLOCKED (both transition and recovery)
      const malformedBlockedEvidence: DurableDispatchOutcomeEvidence = {
        ...blockedEvidence,
        postInspectionDigest: "not-a-sha256-digest",
      };
      const malformedBlockedTransition = decideDurableClaimTransition(
        unknownCtx,
        propose(unknownCtx, "BLOCKED", {
          actor: "OPERATOR",
          outcomeEvidence: malformedBlockedEvidence,
        })
      );
      expect(malformedBlockedTransition).toEqual({
        accepted: false,
        code: "INVALID_PROPOSAL",
        detail: expect.stringContaining("outcomeEvidence"),
      });
      const malformedBlockedRecovery = classifyDurableCrashRecovery(
        snapshotFor(blockedCtx, { outcomeEvidence: malformedBlockedEvidence })
      );
      expect(malformedBlockedRecovery.code).toBe("RECOVERY_SNAPSHOT_INCONSISTENT");
      expect(malformedBlockedRecovery.sessionLatchRequired).toBe(true);
      expect(malformedBlockedRecovery.operatorReviewRequired).toBe(true);

      // 4. Outcome evidence timestamp preceding the boundary (recordedAt < boundaryEnteredAt)
      const preBoundaryTimestampSnapshots: readonly DurableRecoverySnapshot[] = [
        snapshotFor(boundary, {
          outcomeEvidence: { ...boundaryEvidence, recordedAt: at(0) },
        }),
        snapshotFor(unknownCtx, {
          outcomeEvidence: { ...unknownEvidence, recordedAt: at(0) },
        }),
        snapshotFor(succeededCtx, {
          outcomeEvidence: { ...succeededEvidence, recordedAt: at(0) },
        }),
        snapshotFor(blockedCtx, {
          outcomeEvidence: { ...blockedEvidence, recordedAt: at(0) },
        }),
      ];
      for (const snap of preBoundaryTimestampSnapshots) {
        const res = classifyDurableCrashRecovery(snap);
        expect(res.code).toBe("RECOVERY_SNAPSHOT_INCONSISTENT");
        expect(res.sessionLatchRequired).toBe(true);
        expect(res.operatorReviewRequired).toBe(true);
      }

      // 5. Outcome evidence timestamp exceeding persisted transition / terminalization
      const postTerminalTimestampSnapshots: readonly DurableRecoverySnapshot[] = [
        snapshotFor(unknownCtx, {
          outcomeEvidence: { ...unknownEvidence, recordedAt: at(99) },
        }),
        snapshotFor(succeededCtx, {
          outcomeEvidence: { ...succeededEvidence, recordedAt: at(99) },
        }),
        snapshotFor(blockedCtx, {
          outcomeEvidence: { ...blockedEvidence, recordedAt: at(99) },
        }),
      ];
      for (const snap of postTerminalTimestampSnapshots) {
        const res = classifyDurableCrashRecovery(snap);
        expect(res.code).toBe("RECOVERY_SNAPSHOT_INCONSISTENT");
        expect(res.sessionLatchRequired).toBe(true);
        expect(res.operatorReviewRequired).toBe(true);
      }
    });

    it("rejects inconsistent, orphan, malformed or out-of-chronology persisted dispatch attempts in recovery (R3)", () => {
      const claimed = admitContext(makeCandidate());
      const boundary = atBoundary();
      const boundaryAttemptId = boundary.current.boundaryAttemptId ?? crypto.randomUUID();
      const boundaryEnteredAt = boundary.current.boundaryEnteredAt ?? at(1);

      const assertFailClosedInconsistent = (res: DurableCrashRecoveryClassification): void => {
        expect(res.code).toBe("RECOVERY_SNAPSHOT_INCONSISTENT");
        expect(res.p1StatusMapping).toBeNull();
        expect(res.physicalRedispatchProhibited).toBe(true);
        expect(res.sessionLatchRequired).toBe(true);
        expect(res.operatorReviewRequired).toBe(true);
        expect(res.recommendedTransition).toBeNull();
        expect(res.prohibitedActions).toEqual(
          expect.arrayContaining([
            "PHYSICAL_REDISPATCH",
            "REENTER_BOUNDARY",
            "ASSUME_SUCCESS",
            "ASSUME_NONEXECUTION",
          ])
        );
      };

      // 1. CLAIMED with an orphan persisted attempt (belonging to another / orphan claimId)
      const claimedWithOrphanAttempt = classifyDurableCrashRecovery(
        snapshotFor(claimed, {
          attempt: makeAttempt(crypto.randomUUID()),
        })
      );
      assertFailClosedInconsistent(claimedWithOrphanAttempt);

      // 2. CLAIMED with no boundary event but an attempt record present for the same claim
      //    Must never receive CLAIMED_VERIFIED_NO_BOUNDARY even if boundaryAbsenceProvenByStorage is true
      for (const boundaryAbsenceProvenByStorage of [false, true]) {
        const claimedWithAttemptNoBoundary = classifyDurableCrashRecovery(
          snapshotFor(claimed, {
            attempt: makeAttempt(claimed.current.claimId),
            boundaryAbsenceProvenByStorage,
          })
        );
        expect(claimedWithAttemptNoBoundary.code).not.toBe("CLAIMED_VERIFIED_NO_BOUNDARY");
        assertFailClosedInconsistent(claimedWithAttemptNoBoundary);
      }

      // 3. DISPATCH_BOUNDARY_ENTERED with an attempt for another claim
      const boundaryWithOtherClaimAttempt = classifyDurableCrashRecovery(
        snapshotFor(boundary, {
          attempt: makeAttempt(crypto.randomUUID(), {
            dispatchAttemptId: boundaryAttemptId,
            createdAt: boundaryEnteredAt,
          }),
        })
      );
      assertFailClosedInconsistent(boundaryWithOtherClaimAttempt);

      // 4. DISPATCH_BOUNDARY_ENTERED with a different dispatchAttemptId
      const boundaryWithMismatchedAttemptId = classifyDurableCrashRecovery(
        snapshotFor(boundary, {
          attempt: makeAttempt(boundary.current.claimId, {
            dispatchAttemptId: crypto.randomUUID(),
            createdAt: boundaryEnteredAt,
          }),
        })
      );
      assertFailClosedInconsistent(boundaryWithMismatchedAttemptId);

      // 5. Malformed persisted attempt (invalid ordinal, blank workerId, invalid UUID, or extra field)
      const malformedAttemptOrdinal = {
        ...makeAttempt(boundary.current.claimId, {
          dispatchAttemptId: boundaryAttemptId,
          createdAt: boundaryEnteredAt,
        }),
      };
      Reflect.set(malformedAttemptOrdinal, "attemptOrdinal", 2);
      const malformedAttemptInvalidUuid = makeAttempt(boundary.current.claimId, {
        dispatchAttemptId: "not-a-uuid",
        createdAt: boundaryEnteredAt,
      });
      const malformedAttemptBlankWorker = makeAttempt(boundary.current.claimId, {
        dispatchAttemptId: boundaryAttemptId,
        createdAt: boundaryEnteredAt,
        workerId: "   ",
      });
      const malformedAttemptExtraField = {
        ...makeAttempt(boundary.current.claimId, {
          dispatchAttemptId: boundaryAttemptId,
          createdAt: boundaryEnteredAt,
        }),
        smuggledExtraField: "invalid",
      };
      for (const badAttempt of [
        malformedAttemptOrdinal,
        malformedAttemptInvalidUuid,
        malformedAttemptBlankWorker,
        malformedAttemptExtraField,
      ]) {
        const res = classifyDurableCrashRecovery(
          snapshotFor(boundary, { attempt: badAttempt })
        );
        assertFailClosedInconsistent(res);
      }

      // 6. Attempt chronology inconsistent with claim and boundary (before claimedAt or after boundaryEnteredAt)
      const attemptBeforeClaimedAt = classifyDurableCrashRecovery(
        snapshotFor(boundary, {
          attempt: makeAttempt(boundary.current.claimId, {
            dispatchAttemptId: boundaryAttemptId,
            createdAt: at(-1),
          }),
        })
      );
      assertFailClosedInconsistent(attemptBeforeClaimedAt);

      const attemptAfterBoundaryEnteredAt = classifyDurableCrashRecovery(
        snapshotFor(boundary, {
          attempt: makeAttempt(boundary.current.claimId, {
            dispatchAttemptId: boundaryAttemptId,
            createdAt: at(10),
          }),
        })
      );
      assertFailClosedInconsistent(attemptAfterBoundaryEnteredAt);
    });

    it("preserves persisted dispatch attempt in buildRecoverySnapshotFromReadModel and verifies attempt absence for CLAIMED recovery (R3)", () => {
      // 1. Valid CLAIMED snapshot with verified absence of both boundary event and attempt
      const claimed = admitContext(makeCandidate());
      const claimedSnapshot = buildRecoverySnapshotFromReadModel(
        {
          claim: claimed.current,
          events: claimed.events,
          latch: null,
          attempt: null,
          outcomeEvidence: null,
          commitCertainty: "COMMIT_VERIFIED",
        },
        true,
        false
      );
      expect(claimedSnapshot.attempt).toBeNull();
      expect(claimedSnapshot.boundaryAbsenceProvenByStorage).toBe(true);
      const claimedRecovery = classifyDurableCrashRecovery(claimedSnapshot);
      expect(claimedRecovery.code).toBe("CLAIMED_VERIFIED_NO_BOUNDARY");
      expect(claimedRecovery.p1StatusMapping).toBe("FAILED_CONFIRMED");
      expect(claimedRecovery.physicalRedispatchProhibited).toBe(true);
      expect(claimedRecovery.sessionLatchRequired).toBe(false);
      expect(claimedRecovery.operatorReviewRequired).toBe(false);
      expect(claimedRecovery.recommendedTransition).toEqual({
        targetStatus: "FAILED_CONFIRMED",
        actor: "RECOVERY_RECONCILER",
      });

      // 2. Valid post-boundary snapshot with correctly bound attempt preserved by builder
      const boundary = atBoundary();
      const boundAttempt = makeAttempt(boundary.current.claimId, {
        dispatchAttemptId: boundary.current.boundaryAttemptId ?? crypto.randomUUID(),
        createdAt: boundary.current.boundaryEnteredAt ?? at(1),
      });
      const postBoundarySnapshot = buildRecoverySnapshotFromReadModel(
        {
          claim: boundary.current,
          events: boundary.events,
          latch: null,
          attempt: boundAttempt,
          outcomeEvidence: null,
          commitCertainty: "COMMIT_VERIFIED",
        },
        false,
        false
      );
      expect(postBoundarySnapshot.lookup).toBe("CLAIM_PRESENT");
      expect(postBoundarySnapshot.attempt).toEqual(boundAttempt);

      const postBoundaryRecovery = classifyDurableCrashRecovery(postBoundarySnapshot);
      expect(postBoundaryRecovery.code).toBe("BOUNDARY_ENTERED_OUTCOME_UNKNOWN");
      expect(postBoundaryRecovery.p1StatusMapping).toBe("OUTCOME_UNKNOWN");
      expect(postBoundaryRecovery.physicalRedispatchProhibited).toBe(true);
      expect(postBoundaryRecovery.sessionLatchRequired).toBe(true);
      expect(postBoundaryRecovery.operatorReviewRequired).toBe(true);
      expect(postBoundaryRecovery.knownFacts.join(" ")).toContain(
        "still does not prove physical execution"
      );
      expect(postBoundaryRecovery.uncertainFacts).toEqual(
        expect.arrayContaining([
          "Whether the external command was ever started",
          "Whether it completed, partially completed, or failed",
          "Whether post-state verification ran",
        ])
      );
      expect(postBoundaryRecovery.prohibitedActions).toEqual(
        expect.arrayContaining([
          "PHYSICAL_REDISPATCH",
          "REENTER_BOUNDARY",
          "ASSUME_SUCCESS",
          "ASSUME_NONEXECUTION",
        ])
      );

      // 3. Contradictory attempt in readModel is preserved by builder and caught by recovery classifier
      const mismatchedReadModelSnapshot = buildRecoverySnapshotFromReadModel(
        {
          claim: boundary.current,
          events: boundary.events,
          latch: null,
          attempt: makeAttempt(boundary.current.claimId, {
            dispatchAttemptId: crypto.randomUUID(),
            createdAt: boundary.current.boundaryEnteredAt ?? at(1),
          }),
          outcomeEvidence: null,
          commitCertainty: "COMMIT_VERIFIED",
        },
        false,
        false
      );
      expect(classifyDurableCrashRecovery(mismatchedReadModelSnapshot).code).toBe(
        "RECOVERY_SNAPSHOT_INCONSISTENT"
      );
    });

    it("fails closed when a post-boundary claim with a verified boundary event is missing its persisted dispatch attempt while preserving pre-boundary attempt = null states (R4)", () => {
      const boundary = atBoundary();
      const unknownCtx = atOutcomeUnknown();
      const { context: succeededCtx, evidence: succeededEvidence } = atSucceeded();
      const blockedAfterBoundaryCtx = advance(
        unknownCtx,
        propose(unknownCtx, "BLOCKED", {
          actor: "OPERATOR",
          proposedAt: at(unknownCtx.events.length),
          details: "Blocked after uncertainty",
        })
      );

      const postFailedAt = at(boundary.events.length);
      const postFailedClaim: DurableDispatchClaimRecord = {
        ...boundary.current,
        status: "FAILED_CONFIRMED",
        lockVersion: boundary.current.lockVersion + 1,
        terminalizedAt: postFailedAt,
      };
      const postFailedEvent: DurableDispatchTransitionEvent = {
        eventId: crypto.randomUUID(),
        claimId: boundary.current.claimId,
        sequence: boundary.events.length + 1,
        fromStatus: "DISPATCH_BOUNDARY_ENTERED",
        toStatus: "FAILED_CONFIRMED",
        occurredAt: postFailedAt,
        resultingLockVersion: postFailedClaim.lockVersion,
        attemptId: boundary.current.boundaryAttemptId,
        actor: "OPERATOR",
        details: "Persisted post-boundary failure state",
      };

      // 1-5: Missing persisted attempt across all post-boundary states must fail closed
      const missingAttemptPostBoundarySnapshots: readonly DurableRecoverySnapshot[] = [
        // 1. DISPATCH_BOUNDARY_ENTERED with valid boundary event but missing persisted attempt
        snapshotFor(boundary, { attempt: null }),
        // 2. OUTCOME_UNKNOWN with valid boundary history but missing persisted attempt
        snapshotFor(unknownCtx, { attempt: null }),
        // 3. SUCCEEDED with structurally valid outcome evidence but missing persisted attempt
        snapshotFor(succeededCtx, { outcomeEvidence: succeededEvidence, attempt: null }),
        // 4. FAILED_CONFIRMED with post-boundary history and missing persisted attempt
        {
          lookup: "CLAIM_PRESENT",
          claim: postFailedClaim,
          events: [...boundary.events, postFailedEvent],
          latch: null,
          attempt: null,
          outcomeEvidence: null,
          commitCertainty: "COMMIT_VERIFIED",
          boundaryAbsenceProvenByStorage: false,
          terminalWriteUncertain: false,
        },
        // 5. BLOCKED with post-boundary history and missing attempt
        snapshotFor(blockedAfterBoundaryCtx, { attempt: null }),
      ];

      for (const snap of missingAttemptPostBoundarySnapshots) {
        const res = classifyDurableCrashRecovery(snap);
        expect(res.code).toBe("RECOVERY_SNAPSHOT_INCONSISTENT");
        expect(res.p1StatusMapping).toBeNull();
        expect(res.physicalRedispatchProhibited).toBe(true);
        expect(res.sessionLatchRequired).toBe(true);
        expect(res.operatorReviewRequired).toBe(true);
        expect(res.recommendedTransition).toBeNull();
        expect(res.prohibitedActions).toEqual(
          expect.arrayContaining([
            "PHYSICAL_REDISPATCH",
            "REENTER_BOUNDARY",
            "ASSUME_SUCCESS",
            "ASSUME_NONEXECUTION",
          ])
        );
      }

      // 6. Valid CLAIMED pre-boundary state with attempt = null
      const claimed = admitContext(makeCandidate());
      const claimedVerifiedNoBoundary = classifyDurableCrashRecovery(
        snapshotFor(claimed, { attempt: null, boundaryAbsenceProvenByStorage: true })
      );
      expect(claimedVerifiedNoBoundary.code).toBe("CLAIMED_VERIFIED_NO_BOUNDARY");
      expect(claimedVerifiedNoBoundary.p1StatusMapping).toBe("FAILED_CONFIRMED");
      expect(claimedVerifiedNoBoundary.physicalRedispatchProhibited).toBe(true);
      expect(claimedVerifiedNoBoundary.sessionLatchRequired).toBe(false);
      expect(claimedVerifiedNoBoundary.operatorReviewRequired).toBe(false);

      const claimedInsufficient = classifyDurableCrashRecovery(
        snapshotFor(claimed, { attempt: null, boundaryAbsenceProvenByStorage: false })
      );
      expect(claimedInsufficient.code).toBe("CLAIMED_STORAGE_CERTAINTY_INSUFFICIENT");
      expect(claimedInsufficient.physicalRedispatchProhibited).toBe(true);
      expect(claimedInsufficient.sessionLatchRequired).toBe(true);
      expect(claimedInsufficient.operatorReviewRequired).toBe(true);

      // 7. Valid pre-boundary terminal states (FAILED_CONFIRMED and BLOCKED) with attempt = null
      const preFailed = advance(
        claimed,
        propose(claimed, "FAILED_CONFIRMED", {
          preBoundaryAbsence: makePreBoundaryAbsence(
            claimed,
            "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE"
          ),
        })
      );
      const preFailedRes = classifyDurableCrashRecovery(
        snapshotFor(preFailed, { attempt: null })
      );
      expect(preFailedRes.code).toBe("FAILED_CONFIRMED_PRE_BOUNDARY_VERIFIED");
      expect(preFailedRes.p1StatusMapping).toBe("FAILED_CONFIRMED");
      expect(preFailedRes.physicalRedispatchProhibited).toBe(true);
      expect(preFailedRes.sessionLatchRequired).toBe(false);
      expect(preFailedRes.operatorReviewRequired).toBe(false);

      const preBlocked = advance(claimed, propose(claimed, "BLOCKED"));
      const preBlockedRes = classifyDurableCrashRecovery(
        snapshotFor(preBlocked, { attempt: null })
      );
      expect(preBlockedRes.code).toBe("BLOCKED_PRE_BOUNDARY");
      expect(preBlockedRes.p1StatusMapping).toBe("BLOCKED");
      expect(preBlockedRes.physicalRedispatchProhibited).toBe(true);
      expect(preBlockedRes.sessionLatchRequired).toBe(false);
      expect(preBlockedRes.operatorReviewRequired).toBe(false);
    });

    it("enforces permanent session latch permissions across all recovery classifications and never recommends a fresh claim when latched (R4)", () => {
      const claimed = admitContext(makeCandidate());
      const permanentLatch: DurableSessionSafetyLatch = {
        sessionId: claimed.current.sessionId,
        triggeringClaimId: crypto.randomUUID(),
        reason: "OUTCOME_UNKNOWN",
        latchedAt: at(0),
        permanent: true,
      };

      // 8. CLAIMED_VERIFIED_NO_BOUNDARY with a permanent session latch
      const latchedClaimedNoBoundary = classifyDurableCrashRecovery(
        snapshotFor(claimed, {
          latch: permanentLatch,
          attempt: null,
          boundaryAbsenceProvenByStorage: true,
        })
      );
      expect(latchedClaimedNoBoundary.code).toBe("CLAIMED_VERIFIED_NO_BOUNDARY");
      expect(latchedClaimedNoBoundary.p1StatusMapping).toBe("FAILED_CONFIRMED");
      expect(latchedClaimedNoBoundary.physicalRedispatchProhibited).toBe(true);
      expect(latchedClaimedNoBoundary.sessionLatchRequired).toBe(true);
      expect(latchedClaimedNoBoundary.operatorReviewRequired).toBe(true);
      expect(latchedClaimedNoBoundary.recommendedTransition).toBeNull();
      expect(latchedClaimedNoBoundary.permittedActions).toEqual([
        "READ_ONLY_AUDIT",
        "APPEND_AUDIT_EVIDENCE",
        "OPERATOR_REVIEW",
      ]);
      expect(latchedClaimedNoBoundary.permittedActions).not.toContain(
        "SUBMIT_FRESH_CLAIM_WITH_NEW_IDENTITY_AND_GENERATION"
      );
      expect(latchedClaimedNoBoundary.permittedActions).not.toContain(
        "TERMINALIZE_AS_FAILED_CONFIRMED"
      );

      // 9. FAILED_CONFIRMED_PRE_BOUNDARY_VERIFIED with a permanent session latch
      const preFailed = advance(
        claimed,
        propose(claimed, "FAILED_CONFIRMED", {
          preBoundaryAbsence: makePreBoundaryAbsence(
            claimed,
            "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE"
          ),
        })
      );
      const latchedPreFailed = classifyDurableCrashRecovery(
        snapshotFor(preFailed, {
          latch: permanentLatch,
          attempt: null,
        })
      );
      expect(latchedPreFailed.code).toBe("FAILED_CONFIRMED_PRE_BOUNDARY_VERIFIED");
      expect(latchedPreFailed.p1StatusMapping).toBe("FAILED_CONFIRMED");
      expect(latchedPreFailed.physicalRedispatchProhibited).toBe(true);
      expect(latchedPreFailed.sessionLatchRequired).toBe(true);
      expect(latchedPreFailed.operatorReviewRequired).toBe(true);
      expect(latchedPreFailed.recommendedTransition).toBeNull();
      expect(latchedPreFailed.permittedActions).toEqual([
        "READ_ONLY_AUDIT",
        "APPEND_AUDIT_EVIDENCE",
        "OPERATOR_REVIEW",
      ]);
      expect(latchedPreFailed.permittedActions).not.toContain(
        "SUBMIT_FRESH_CLAIM_WITH_NEW_IDENTITY_AND_GENERATION"
      );

      // 10. Valid unlatched recovery preserving the permitted fresh-claim action where safe
      const unlatchedClaimedNoBoundary = classifyDurableCrashRecovery(
        snapshotFor(claimed, {
          latch: null,
          attempt: null,
          boundaryAbsenceProvenByStorage: true,
        })
      );
      expect(unlatchedClaimedNoBoundary.code).toBe("CLAIMED_VERIFIED_NO_BOUNDARY");
      expect(unlatchedClaimedNoBoundary.sessionLatchRequired).toBe(false);
      expect(unlatchedClaimedNoBoundary.operatorReviewRequired).toBe(false);
      expect(unlatchedClaimedNoBoundary.permittedActions).toContain(
        "SUBMIT_FRESH_CLAIM_WITH_NEW_IDENTITY_AND_GENERATION"
      );
      expect(unlatchedClaimedNoBoundary.permittedActions).toContain(
        "TERMINALIZE_AS_FAILED_CONFIRMED"
      );
      expect(unlatchedClaimedNoBoundary.recommendedTransition).toEqual({
        targetStatus: "FAILED_CONFIRMED",
        actor: "RECOVERY_RECONCILER",
      });

      const unlatchedPreFailed = classifyDurableCrashRecovery(
        snapshotFor(preFailed, { latch: null, attempt: null })
      );
      expect(unlatchedPreFailed.code).toBe("FAILED_CONFIRMED_PRE_BOUNDARY_VERIFIED");
      expect(unlatchedPreFailed.sessionLatchRequired).toBe(false);
      expect(unlatchedPreFailed.operatorReviewRequired).toBe(false);
      expect(unlatchedPreFailed.permittedActions).toContain(
        "SUBMIT_FRESH_CLAIM_WITH_NEW_IDENTITY_AND_GENERATION"
      );

      const unlatchedNoClaim = classifyDurableCrashRecovery({
        lookup: "CLAIM_ABSENT_VERIFIED",
        claim: null,
        events: [],
        latch: null,
        attempt: null,
        outcomeEvidence: null,
        commitCertainty: "COMMIT_VERIFIED",
        boundaryAbsenceProvenByStorage: false,
        terminalWriteUncertain: false,
      });
      expect(unlatchedNoClaim.code).toBe("NO_CLAIM_COMMITTED");
      expect(unlatchedNoClaim.permittedActions).toContain(
        "SUBMIT_FRESH_CLAIM_WITH_NEW_IDENTITY_AND_GENERATION"
      );
    });

    it("fails closed on terminal persistence uncertainty, inconsistent event chains and corrupt claims", () => {
      const boundary = atBoundary();

      const terminalUncertain = classifyDurableCrashRecovery(
        snapshotFor(boundary, { terminalWriteUncertain: true })
      );
      expect(terminalUncertain.code).toBe("TERMINAL_PERSISTENCE_UNCERTAIN");
      expect(terminalUncertain.p1StatusMapping).toBe("OUTCOME_UNKNOWN");
      expect(terminalUncertain.sessionLatchRequired).toBe(true);
      expect(terminalUncertain.operatorReviewRequired).toBe(true);
      expect(terminalUncertain.prohibitedActions).toContain("ASSUME_SUCCESS");

      const { context, evidence } = atSucceeded();
      const unverifiedTerminal = classifyDurableCrashRecovery(
        snapshotFor(context, { outcomeEvidence: evidence, commitCertainty: "COMMIT_UNVERIFIED" })
      );
      expect(unverifiedTerminal.code).toBe("TERMINAL_PERSISTENCE_UNCERTAIN");
      expect(unverifiedTerminal.sessionLatchRequired).toBe(true);

      const inconsistent = classifyDurableCrashRecovery(
        snapshotFor(boundary, { events: boundary.events.slice(1) })
      );
      expect(inconsistent.code).toBe("EVENT_CHAIN_INCONSISTENT");
      expect(inconsistent.p1StatusMapping).toBeNull();

      const corruptVersion = classifyDurableCrashRecovery(
        snapshotFor(boundary, { claim: { ...boundary.current, lockVersion: 0 } })
      );
      expect(corruptVersion.code).toBe("CORRUPT_OR_UNKNOWN_CLAIM_STATE");

      const missingRecord = classifyDurableCrashRecovery(snapshotFor(boundary, { claim: null }));
      expect(missingRecord.code).toBe("CORRUPT_OR_UNKNOWN_CLAIM_STATE");

      const unclaimedRecord = classifyDurableCrashRecovery(
        snapshotFor(boundary, { claim: { ...boundary.current, status: "UNCLAIMED" } })
      );
      expect(unclaimedRecord.code).toBe("CORRUPT_OR_UNKNOWN_CLAIM_STATE");
    });

    it("applies the conservative default: every unknown or inconsistent classification forbids redispatch", () => {
      const boundary = atBoundary();
      const claimed = admitContext(makeCandidate());
      const { context: succeeded } = atSucceeded();
      const all: DurableCrashRecoveryClassification[] = [
        classifyDurableCrashRecovery(snapshotFor(boundary, { claim: null })),
        classifyDurableCrashRecovery(snapshotFor(boundary, { events: boundary.events.slice(1) })),
        classifyDurableCrashRecovery(snapshotFor(boundary, { claim: { ...boundary.current, lockVersion: 0 } })),
        classifyDurableCrashRecovery(snapshotFor(succeeded)),
        classifyDurableCrashRecovery(snapshotFor(claimed)),
        classifyDurableCrashRecovery(snapshotFor(boundary, { terminalWriteUncertain: true })),
        classifyDurableCrashRecovery(snapshotFor(boundary)),
        classifyDurableCrashRecovery(snapshotFor(atOutcomeUnknown())),
        classifyDurableCrashRecovery({
          ...snapshotFor(claimed),
          lookup: "CLAIM_ABSENCE_UNCERTAIN",
          claim: null,
          events: [],
        }),
      ];
      const statusSet = new Set<string>(DISPATCH_CLAIM_STATUSES);
      for (const result of all) {
        expect(result.physicalRedispatchProhibited).toBe(true);
        expect(result.sessionLatchRequired).toBe(true);
        expect(result.operatorReviewRequired).toBe(true);
        expect(result.prohibitedActions).toEqual(
          expect.arrayContaining([
            "PHYSICAL_REDISPATCH",
            "REUSE_CONSUMED_CAPABILITY",
            "RECONSTRUCT_CAPABILITY_FROM_CLAIM_FIELDS",
            "AUTOMATIC_RETRY",
          ])
        );
        expect(result.permittedActions).not.toContain(
          "SUBMIT_FRESH_CLAIM_WITH_NEW_IDENTITY_AND_GENERATION"
        );
        expect(result.isAnalyticalLabelOnly).toBe(true);
        expect(statusSet.has(result.code)).toBe(false);
        if (result.p1StatusMapping !== null) {
          expect(statusSet.has(result.p1StatusMapping)).toBe(true);
        }
      }
    });

    it("executes authorized recovery terminalization of an interrupted boundary claim while the session is latched", () => {
      const boundary = atBoundary();
      const classificationResult = classifyDurableCrashRecovery(snapshotFor(boundary));
      expect(classificationResult.recommendedTransition?.targetStatus).toBe("OUTCOME_UNKNOWN");

      const recovered = acceptedOrThrow(
        boundary,
        propose(boundary, "OUTCOME_UNKNOWN", {
          actor: "RECOVERY_RECONCILER",
          proposedAt: at(30),
          details: "Recovery: boundary entered without terminal evidence",
        })
      );
      expect(recovered.latchToPersist?.reason).toBe("OUTCOME_UNKNOWN");
      const afterRecovery = applyDecision(boundary, recovered);
      expect(afterRecovery.sessionLatch).not.toBeNull();

      // New dispatch authority is blocked for the latched session...
      expect(
        evaluateLatchedSessionPermission(afterRecovery.sessionLatch, "NEW_BOUNDARY_ENTRY").allowed
      ).toBe(false);
      // ...but administrative settlement remains permitted and legal.
      const settled = acceptedOrThrow(
        afterRecovery,
        propose(afterRecovery, "BLOCKED", { actor: "OPERATOR", proposedAt: at(60) })
      );
      expect(settled.nextRecord.status).toBe("BLOCKED");
      expect(
        evaluateLatchedSessionPermission(afterRecovery.sessionLatch, "ADMINISTRATIVE_SETTLEMENT").allowed
      ).toBe(true);
    });

    it("builds recovery snapshots from port read models without adding authority", () => {
      const boundary = atBoundary();
      const attempt = makeAttempt(boundary.current.claimId, {
        dispatchAttemptId: boundary.current.boundaryAttemptId ?? crypto.randomUUID(),
        createdAt: boundary.current.boundaryEnteredAt ?? at(1),
      });
      const snapshot = buildRecoverySnapshotFromReadModel(
        {
          claim: boundary.current,
          events: boundary.events,
          latch: null,
          attempt,
          outcomeEvidence: null,
          commitCertainty: "COMMIT_VERIFIED",
        },
        false,
        false
      );
      expect(snapshot.lookup).toBe("CLAIM_PRESENT");
      expect(snapshot.attempt).toEqual(attempt);
      expect(classifyDurableCrashRecovery(snapshot).code).toBe("BOUNDARY_ENTERED_OUTCOME_UNKNOWN");
    });
  });

  describe("9. Storage failure semantics", () => {
    const preBoundary = { postBoundary: false } as const;
    const postBoundary = { postBoundary: true } as const;

    it("only a read-back-verified commit counts as durably committed", () => {
      const committed: DurableWriteResult = {
        kind: "COMMITTED_AND_VERIFIED",
        verification: "READ_BACK_MATCHES_PROPOSED",
      };
      expect(isDurablyCommitted(committed)).toBe(true);
      const classified = classifyDurableWriteResult(committed, postBoundary);
      expect(classified.durablyCommitted).toBe(true);
      expect(classified.latchRequired).toBe(false);

      const others: readonly DurableWriteResult[] = [
        { kind: "CONFIRMED_NOT_WRITTEN" },
        { kind: "WRITE_OUTCOME_UNKNOWN" },
        { kind: "READ_UNAVAILABLE" },
        { kind: "INCONSISTENT_STATE", detail: "x" },
        { kind: "VERSION_CONFLICT", expectedLockVersion: 1, actualLockVersion: 2 },
        { kind: "UNIQUE_CONSTRAINT_CONFLICT", constraint: "IDEMPOTENCY_KEY" },
        { kind: "AUTHORIZATION_EXPIRED_OR_REVOKED" },
      ];
      for (const result of others) {
        expect(isDurablyCommitted(result)).toBe(false);
        const classifiedOther = classifyDurableWriteResult(result, preBoundary);
        expect(classifiedOther.durablyCommitted).toBe(false);
        expect(classifiedOther.isOrdinaryValidationFailure).toBe(false);
        expect(classifiedOther.blindRetryPermitted).toBe(false);
        expect(classifiedOther.requiresFreshReadBeforeAnyFurtherAction).toBe(true);
      }
    });

    it("distinguishes CONFIRMED_NOT_WRITTEN from WRITE_OUTCOME_UNKNOWN for latching", () => {
      const notWrittenPre = classifyDurableWriteResult({ kind: "CONFIRMED_NOT_WRITTEN" }, preBoundary);
      expect(notWrittenPre.safeToTreatAsNotWritten).toBe(true);
      expect(notWrittenPre.latchRequired).toBe(false);

      const notWrittenPost = classifyDurableWriteResult({ kind: "CONFIRMED_NOT_WRITTEN" }, postBoundary);
      expect(notWrittenPost.safeToTreatAsNotWritten).toBe(true);
      expect(notWrittenPost.latchRequired).toBe(true);

      for (const context of [preBoundary, postBoundary]) {
        const unknown = classifyDurableWriteResult({ kind: "WRITE_OUTCOME_UNKNOWN" }, context);
        expect(unknown.safeToTreatAsNotWritten).toBe(false);
        expect(unknown.latchRequired).toBe(true);
        const inconsistent = classifyDurableWriteResult(
          { kind: "INCONSISTENT_STATE", detail: "diverged" },
          context
        );
        expect(inconsistent.latchRequired).toBe(true);
      }
    });

    it("treats version, unique and authorization conflicts as rejected writes, not storage uncertainty", () => {
      const version = classifyDurableWriteResult(
        { kind: "VERSION_CONFLICT", expectedLockVersion: 2, actualLockVersion: 3 },
        postBoundary
      );
      const unique = classifyDurableWriteResult(
        { kind: "UNIQUE_CONSTRAINT_CONFLICT", constraint: "BOUNDARY_ATTEMPT_ID" },
        postBoundary
      );
      const authorization = classifyDurableWriteResult(
        { kind: "AUTHORIZATION_EXPIRED_OR_REVOKED" },
        preBoundary
      );
      for (const result of [version, unique, authorization]) {
        expect(result.safeToTreatAsNotWritten).toBe(true);
        expect(result.latchRequired).toBe(false);
        expect(result.durablyCommitted).toBe(false);
      }
      const unavailablePre = classifyDurableWriteResult({ kind: "READ_UNAVAILABLE" }, preBoundary);
      const unavailablePost = classifyDurableWriteResult({ kind: "READ_UNAVAILABLE" }, postBoundary);
      expect(unavailablePre.latchRequired).toBe(false);
      expect(unavailablePost.latchRequired).toBe(true);
      expect(unavailablePre.safeToTreatAsNotWritten).toBe(false);
    });
  });

  describe("10. Port specification and purity", () => {
    it("specifies required atomicity without implementing storage", () => {
      const operations = DURABLE_LEDGER_ATOMICITY_REQUIREMENTS.map((entry) => entry.operation);
      expect(operations).toEqual(
        expect.arrayContaining([
          "admitClaim",
          "applyTransition",
          "persistSessionLatch",
          "all writes",
          "reads and recovery scans",
          "external execution",
        ])
      );
      const externalRequirement = DURABLE_LEDGER_ATOMICITY_REQUIREMENTS.find(
        (entry) => entry.operation === "external execution"
      );
      expect(externalRequirement?.requirement).toContain("never proof of execution");

      // A conforming stub compiles against the port; it provides no transactionality by itself.
      const stub: DurableDispatchLedgerPort = {
        kind: "durable_dispatch_ledger_port_contract",
        admitClaim: async () => ({ kind: "WRITE_OUTCOME_UNKNOWN" }),
        applyTransition: async () => ({ kind: "WRITE_OUTCOME_UNKNOWN" }),
        persistSessionLatch: async () => ({ kind: "WRITE_OUTCOME_UNKNOWN" }),
        readClaim: async () => ({ kind: "READ_UNAVAILABLE" }),
        readClaimByIdempotencyKey: async () => ({ kind: "READ_UNAVAILABLE" }),
        readSessionLatch: async () => ({ kind: "READ_UNAVAILABLE" }),
        scanUnterminalizedClaims: async () => ({ kind: "READ_UNAVAILABLE" }),
      };
      expect(stub.kind).toBe("durable_dispatch_ledger_port_contract");
    });

    it("lets the port stub's uncertain write drive a fail-closed classification without side effects", async () => {
      const claimed = admitContext(makeCandidate());
      const decision = acceptedOrThrow(claimed, boundaryProposal(claimed));
      const stubResult: DurableWriteResult = { kind: "WRITE_OUTCOME_UNKNOWN" };
      const classified = classifyDurableWriteResult(stubResult, { postBoundary: true });
      expect(classified.latchRequired).toBe(true);
      expect(isDurablyCommitted(stubResult)).toBe(false);
      // The pure decision is unchanged by the failed write; nothing was committed or executed.
      expect(decision.provesExternalExecution).toBe(false);
      expect(claimed.current.status).toBe("CLAIMED");
    });

    it("imports only pure modules and performs no database, process, network or filesystem access", () => {
      const source = fs.readFileSync(
        path.join(
          __dirname,
          "..",
          "lib",
          "evidence-ledger",
          "contracts",
          "durable-ledger-contract.ts"
        ),
        "utf8"
      );
      const specifiers = Array.from(source.matchAll(/^import[\s\S]*?from "([^"]+)";/gm)).map(
        (match) => match[1]
      );
      expect(specifiers.sort()).toEqual(
        [
          "node:crypto",
          "zod",
          "./evidence-ledger-primitives",
        ].sort()
      );
      for (const forbidden of [
        "child_process",
        "node:fs",
        "node:net",
        "node:http",
        "fetch(",
        "postgres(",
        "drizzle",
        "Date.now(",
        "new Date(",
        "Math.random(",
        "randomUUID",
      ]) {
        expect(source).not.toContain(forbidden);
      }
    });
  });
});
