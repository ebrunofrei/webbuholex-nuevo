import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
} from "./helpers/jurisprudence-evidence-docker-controller";
import { computeIdempotencyKey } from "./helpers/jurisprudence-evidence-operator-authorizer";
import {
  DURABLE_LEDGER_CONTRACT_VERSION,
  decideDurableClaimAdmission,
  decideDurableClaimTransition,
  type DurableAcceptedTransitionDecision,
  type DurableAuthorizationReference,
  type DurableAuthorizationRevalidation,
  type DurableClaimAdmissionSnapshot,
  type DurableClaimReadModel,
  type DurableClaimTransitionProposal,
  type DurableDispatchAttemptIdentity,
  type DurableDispatchClaimRecord,
  type DurableDispatchOutcomeEvidence,
  type DurableDispatchTransitionEvent,
  type DurablePreBoundaryAbsenceEstablishment,
  type DurableSessionSafetyLatch,
} from "./helpers/jurisprudence-evidence-durable-ledger-contract";
import {
  AUTHORIZATION_GATE_MAX_VERIFICATION_AGE_MS,
  AUTHORIZATION_GATE_MAX_WAIT_DURATION_MS,
  DURABLE_ADAPTER_VERSIONED_CHANGE_MANIFEST,
  DURABLE_COORDINATION_CONTRACT_VERSION,
  DURABLE_COORDINATION_LAYER_BOUNDARIES,
  DURABLE_COORDINATION_LOCK_ORDER,
  DURABLE_COORDINATION_NON_MIXING_INVARIANTS,
  DURABLE_LEDGER_PORT_V1_COMMITTED_OPERATIONS,
  DURABLE_TRANSACTIONAL_COORDINATION_REQUIREMENTS,
  P3_I1_PORT_PRESERVED_UNCHANGED,
  TRANSITION_DECISION_MAX_AGE_MS,
  decideDaemonReservationAcquisition,
  decideDaemonReservationRelease,
  decideSessionOwnershipRegistration,
  evaluateBoundaryPersistenceAuthorizationGate,
  evaluateCommitReadBackVerification,
  evaluateCoordinatedClaimAdmission,
  evaluateExternalExecutionAuthorizationGate,
  evaluateInitialSessionOwnershipRegistration,
  evaluateLockedCoordinationTransition,
  evaluateSessionExecutionOwnership,
  evaluateSessionWideRecovery,
  validateCoordinationLockOrder,
  validateInitialOwnershipRegistrationLockOrder,
  verifyInitialSessionOwnershipReadBack,
  type DurableDaemonReservationRecord,
  type DurableExpectedCommitBundle,
  type DurableLiveAuthorityVerification,
  type DurableLockAcquisitionStep,
  type DurableSessionOwnershipRecord,
  type DurableSessionRecoveryModel,
} from "./helpers/jurisprudence-evidence-durable-coordination-contract";

// =========================================================================
// DETERMINISTIC PURE FIXTURES (NO WALL CLOCK, NO IO)
// =========================================================================

const BASE_MS = Date.parse("2026-04-11T12:00:00.000Z");

function at(offsetSeconds: number): string {
  return new Date(BASE_MS + offsetSeconds * 1000).toISOString();
}

function sha256Hex(seed: string): string {
  return crypto.createHash("sha256").update(seed, "utf8").digest("hex");
}

const DEFAULT_SESSION_ID = "11111111-1111-4111-8111-111111111111";
const SECOND_SESSION_ID = "55555555-5555-4555-8555-555555555555";
const DEFAULT_TICKET_ID = "22222222-2222-4222-8222-222222222222";
const DEFAULT_BOOT_ID = "33333333-3333-4333-8333-333333333333";
const SECOND_BOOT_ID = "44444444-4444-4444-8444-444444444444";
const DEFAULT_DAEMON_ID = "daemon-pinned-server-0001";
const OTHER_DAEMON_ID = "daemon-other-server-9999";
const DEFAULT_WORKER_ID = "hermes-worker-01";
const SECOND_WORKER_ID = "hermes-worker-02";
const DEFAULT_RUN_ID = "run-hermes-p3-i2-0001";
const DEFAULT_KEY_ID = "operator_key_2026_01";
const DEFAULT_GRANT_DIGEST = sha256Hex("signed-grant-envelope-p3-i2-a");
const DEFAULT_IMAGE_DIGEST = `sha256:${sha256Hex("immutable-image-p3-i2-a")}`;

function makeOwnership(
  overrides: Partial<DurableSessionOwnershipRecord> = {}
): DurableSessionOwnershipRecord {
  return {
    sessionId: DEFAULT_SESSION_ID,
    daemonServerId: DEFAULT_DAEMON_ID,
    ownerBootId: DEFAULT_BOOT_ID,
    workerId: DEFAULT_WORKER_ID,
    registeredAt: at(0),
    commitVerification: "COMMITTED_AND_VERIFIED",
    immutableOwnership: true,
    implicitTransferPermitted: false,
    ...overrides,
  };
}

function makeAuthReference(
  overrides: Partial<DurableAuthorizationReference> = {}
): DurableAuthorizationReference {
  return {
    signedGrantDigest: DEFAULT_GRANT_DIGEST,
    keyId: DEFAULT_KEY_ID,
    ticketId: DEFAULT_TICKET_ID,
    sessionId: DEFAULT_SESSION_ID,
    operatorIdentity: "operator.alpha",
    authorizedRunId: DEFAULT_RUN_ID,
    permittedOperations: ["CREATE_VOLUME", "RUN_CONTAINER", "REMOVE_CONTAINER", "STOP_CONTAINER"],
    provisioningExpiresAt: at(60),
    cleanupGracePeriodExpiresAt: at(120),
    targetDaemonServerId: DEFAULT_DAEMON_ID,
    targetDockerContext: EXPECTED_DOCKER_CONTEXT,
    targetDockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
    targetImmutableImageDigest: DEFAULT_IMAGE_DIGEST,
    recordedAt: at(0),
    executionAuthority: "NONE_HISTORICAL_EVIDENCE_ONLY",
    ...overrides,
  };
}

function makeCandidateClaim(
  overrides: Partial<DurableDispatchClaimRecord> = {}
): DurableDispatchClaimRecord {
  const sessionId = overrides.sessionId ?? DEFAULT_SESSION_ID;
  const ticketId = overrides.ticketId ?? DEFAULT_TICKET_ID;
  const operationType = overrides.operationType ?? "CREATE_VOLUME";
  const targetResourceIdentity =
    overrides.targetResourceIdentity ?? "volume:hermes_ev_vol_01";
  const resourceGeneration = overrides.resourceGeneration ?? 1;
  const commandSpecDigest =
    overrides.commandSpecDigest ?? sha256Hex(`cmd:${targetResourceIdentity}:${resourceGeneration}`);
  const idempotencyKey =
    overrides.idempotencyKey ??
    computeIdempotencyKey(
      sessionId,
      operationType,
      resourceGeneration,
      targetResourceIdentity
    );

  return {
    claimId: overrides.claimId ?? crypto.randomUUID(),
    sessionId,
    ticketId,
    signedRunId: DEFAULT_RUN_ID,
    operationType,
    resourceGeneration,
    targetResourceIdentity,
    idempotencyKey,
    commandSpecDigest,
    expectedDaemonServerId: DEFAULT_DAEMON_ID,
    expectedDockerContext: EXPECTED_DOCKER_CONTEXT,
    expectedDockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
    status: "CLAIMED",
    lockVersion: 1,
    claimedAt: at(1),
    boundaryEnteredAt: null,
    boundaryAttemptId: null,
    terminalizedAt: null,
    authorization: makeAuthReference({ sessionId, ticketId }),
    ...overrides,
  };
}

function makeEmptyAdmissionSnapshot(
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

function makeFullLockSteps(): readonly DurableLockAcquisitionStep[] {
  return [
    { level: "DAEMON", targetIdentity: DEFAULT_DAEMON_ID },
    {
      level: "SESSION",
      targetIdentity: DEFAULT_SESSION_ID,
      sessionAnchorKind: "COMMITTED_SESSION_OWNERSHIP_ROW",
    },
    { level: "CLAIM", targetIdentity: "claim-lock-target" },
    { level: "RELATED_RECORDS", targetIdentity: "related-records-target" },
  ];
}

function makeInitialOwnershipLockSteps(): readonly DurableLockAcquisitionStep[] {
  return [
    { level: "DAEMON", targetIdentity: DEFAULT_DAEMON_ID },
    {
      level: "SESSION",
      targetIdentity: DEFAULT_SESSION_ID,
      sessionAnchorKind:
        "INITIAL_SESSION_OWNERSHIP_UNIQUE_INSERT_UNDER_DAEMON_ANCHOR",
    },
  ];
}

function makeAttempt(
  claimId: string,
  overrides: Partial<DurableDispatchAttemptIdentity> = {}
): DurableDispatchAttemptIdentity {
  return {
    dispatchAttemptId: crypto.randomUUID(),
    claimId,
    attemptOrdinal: 1,
    workerId: DEFAULT_WORKER_ID,
    createdAt: at(2),
    ...overrides,
  };
}

function makeRevalidation(
  claim: DurableDispatchClaimRecord,
  dispatchAttemptId: string,
  overrides: Partial<DurableAuthorizationRevalidation> = {}
): DurableAuthorizationRevalidation {
  return {
    attestationKind: "TRUSTED_AUTHORIZER_ATTESTATION_NOT_VERIFIED_BY_THIS_MODULE",
    revalidatedAt: at(2),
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

function admitAndEnterBoundary(
  candidate = makeCandidateClaim(),
  boundaryAt = at(2)
): {
  readonly admittedClaim: DurableDispatchClaimRecord;
  readonly admissionEvent: DurableDispatchTransitionEvent;
  readonly attempt: DurableDispatchAttemptIdentity;
  readonly boundaryProposal: DurableClaimTransitionProposal;
  readonly boundaryDecision: DurableAcceptedTransitionDecision;
  readonly reservation: DurableDaemonReservationRecord;
} {
  const adm = decideDurableClaimAdmission({
    candidate,
    initialEventId: crypto.randomUUID(),
    snapshot: makeEmptyAdmissionSnapshot(),
  });
  if (!adm.accepted) {
    throw new Error(`Unexpected admission failure: ${adm.code}`);
  }
  const attempt = makeAttempt(adm.record.claimId, { createdAt: boundaryAt });
  const boundaryProposal: DurableClaimTransitionProposal = {
    claimId: adm.record.claimId,
    expectedPreviousStatus: "CLAIMED",
    expectedLockVersion: 1,
    targetStatus: "DISPATCH_BOUNDARY_ENTERED",
    proposedEventId: crypto.randomUUID(),
    proposedAt: boundaryAt,
    actor: "DISPATCHER",
    details: "Enter dispatch boundary",
    attempt,
    authorizationRevalidation: makeRevalidation(adm.record, attempt.dispatchAttemptId, {
      revalidatedAt: boundaryAt,
    }),
    preBoundaryAbsence: null,
    outcomeEvidence: null,
  };
  const decision = decideDurableClaimTransition(
    {
      current: adm.record,
      events: [adm.initialEvent],
      sessionLatch: null,
    },
    boundaryProposal
  );
  if (!decision.accepted) {
    throw new Error(`Unexpected boundary transition failure: ${decision.code}`);
  }

  const reservationCandidate: DurableDaemonReservationRecord = {
    reservationId: crypto.randomUUID(),
    daemonServerId: adm.record.expectedDaemonServerId,
    sessionId: adm.record.sessionId,
    claimId: adm.record.claimId,
    dispatchAttemptId: attempt.dispatchAttemptId,
    ownerBootId: DEFAULT_BOOT_ID,
    boundaryEventId: decision.event.eventId,
    boundaryLockVersion: decision.nextRecord.lockVersion,
    reservedAt: decision.event.occurredAt,
    state: "ACTIVE_RESERVED",
    releasedAt: null,
    releaseReason: null,
    expiresAt: null,
    isExecutionCapability: false,
  };
  const resDecision = decideDaemonReservationAcquisition({
    candidateReservation: reservationCandidate,
    existingActiveReservationOnDaemon: null,
    ownership: makeOwnership({ sessionId: adm.record.sessionId }),
    currentProcessBootId: DEFAULT_BOOT_ID,
    sessionLatch: null,
    boundaryDecision: decision,
  });
  if (!resDecision.accepted) {
    throw new Error(`Unexpected reservation failure: ${resDecision.code}`);
  }

  return {
    admittedClaim: adm.record,
    admissionEvent: adm.initialEvent,
    attempt,
    boundaryProposal,
    boundaryDecision: decision,
    reservation: resDecision.reservation,
  };
}

function makeTerminalPreBoundaryFailedReadModel(
  candidate: DurableDispatchClaimRecord,
  failedAt: string
): DurableClaimReadModel {
  const adm = decideDurableClaimAdmission({
    candidate,
    initialEventId: crypto.randomUUID(),
    snapshot: makeEmptyAdmissionSnapshot(),
  });
  if (!adm.accepted) {
    throw new Error(`Unexpected admission failure: ${adm.code}`);
  }
  const preBoundaryAbsence: DurablePreBoundaryAbsenceEstablishment = {
    claimId: adm.record.claimId,
    basis: "SAME_PROCESS_REJECTION_BEFORE_BOUNDARY_WRITE",
    source: "LIVE_DISPATCHER_PRE_BOUNDARY_ABORT",
    trustBoundary: "CALLER_ATTESTED_NOT_INDEPENDENTLY_VERIFIED_BY_THIS_MODULE",
    durableReadVerification: "NOT_APPLICABLE_SAME_PROCESS_PRE_WRITE",
    observedLockVersion: 1,
    observedLastEventSequence: 1,
    observedAt: failedAt,
    boundaryEntryAbsent: true,
  };
  const failedDecision = decideDurableClaimTransition(
    {
      current: adm.record,
      events: [adm.initialEvent],
      sessionLatch: null,
    },
    {
      claimId: adm.record.claimId,
      expectedPreviousStatus: "CLAIMED",
      expectedLockVersion: 1,
      targetStatus: "FAILED_CONFIRMED",
      proposedEventId: crypto.randomUUID(),
      proposedAt: failedAt,
      actor: "DISPATCHER",
      details: "Pre-boundary abort",
      attempt: null,
      authorizationRevalidation: null,
      preBoundaryAbsence,
      outcomeEvidence: null,
    }
  );
  if (!failedDecision.accepted) {
    throw new Error(`Unexpected pre-boundary failure transition: ${failedDecision.code}`);
  }
  return {
    claim: failedDecision.nextRecord,
    events: [adm.initialEvent, failedDecision.event],
    latch: null,
    attempt: null,
    outcomeEvidence: null,
    commitCertainty: "COMMIT_VERIFIED",
  };
}

function makeLiveVerification(
  claim: DurableDispatchClaimRecord,
  dispatchAttemptId: string,
  gateStage: "BOUNDARY_PERSISTENCE_GATE" | "EXTERNAL_EXECUTION_GATE",
  overrides: Partial<DurableLiveAuthorityVerification> = {}
): DurableLiveAuthorityVerification {
  return {
    source: "TRUSTED_OPERATOR_AUTHORIZER_LIVE_EVALUATION",
    gateStage,
    verificationId: crypto.randomUUID(),
    verifiedAt: at(2),
    signedGrantDigest: claim.authorization.signedGrantDigest,
    keyId: claim.authorization.keyId,
    sessionId: claim.sessionId,
    ticketId: claim.ticketId,
    claimId: claim.claimId,
    dispatchAttemptId,
    operationType: claim.operationType,
    permittedOperations: [...claim.authorization.permittedOperations],
    provisioningExpiresAt: claim.authorization.provisioningExpiresAt,
    cleanupGracePeriodExpiresAt: claim.authorization.cleanupGracePeriodExpiresAt,
    expectedDaemonServerId: claim.expectedDaemonServerId,
    observedDaemonServerId: claim.expectedDaemonServerId,
    observedDockerContext: EXPECTED_DOCKER_CONTEXT,
    observedDockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
    targetImmutableImageDigest: claim.authorization.targetImmutableImageDigest,
    cryptographicSignatureVerified: true,
    signerKeyTrusted: true,
    revoked: false,
    revocationCheckedAt: at(2),
    verificationPerformedUnderDatabaseLock: false,
    ...overrides,
  };
}

function makeSessionLatch(
  sessionId = DEFAULT_SESSION_ID,
  triggeringClaimId: string | null = null
): DurableSessionSafetyLatch {
  return {
    sessionId,
    triggeringClaimId,
    reason: "OUTCOME_UNKNOWN",
    latchedAt: at(3),
    permanent: true,
  };
}

describe("P3-I2-A-R1 Durable Coordination Integration Contract", () => {
  describe("1. Architectural Separation, Non-Mixing, and Versioned Contract Boundary", () => {
    it("preserves P3-I1 DurableDispatchLedgerPort V1 unchanged and documents versioned V2 boundaries", () => {
      expect(DURABLE_LEDGER_CONTRACT_VERSION).toBe("P2-I2-P3-I1");
      expect(DURABLE_COORDINATION_CONTRACT_VERSION).toBe("P2-I2-P3-I2-A");
      expect(P3_I1_PORT_PRESERVED_UNCHANGED).toBe(true);
      expect(DURABLE_LEDGER_PORT_V1_COMMITTED_OPERATIONS).toEqual([
        "admitClaim",
        "applyTransition",
        "persistSessionLatch",
        "readClaim",
        "readClaimByIdempotencyKey",
        "readSessionLatch",
        "scanUnterminalizedClaims",
      ]);

      expect(DURABLE_COORDINATION_LAYER_BOUNDARIES).toHaveLength(4);
      expect(
        DURABLE_COORDINATION_LAYER_BOUNDARIES.every(
          (layer) => layer.physicalExecutionPermitted === false
        )
      ).toBe(true);
      expect(
        DURABLE_COORDINATION_LAYER_BOUNDARIES.filter((l) => l.implementedInThisIncrement).map(
          (l) => l.layer
        )
      ).toEqual(["PURE_DURABLE_LEDGER_POLICY"]);

      expect(DURABLE_COORDINATION_NON_MIXING_INVARIANTS).toEqual({
        isolatedFromHermesLlmMessageDispatch: true,
        isolatedFromTx1Tx2Tx3Workflows: true,
        isolatedFromQuotaSubsystems: true,
        timeBasedLeasesProhibited: true,
        heartbeatBasedOwnershipExpiryProhibited: true,
        genericMultiResourceLockManagerProhibited: true,
      });

      expect(DURABLE_ADAPTER_VERSIONED_CHANGE_MANIFEST.length).toBeGreaterThanOrEqual(4);
      for (const item of DURABLE_ADAPTER_VERSIONED_CHANGE_MANIFEST) {
        expect(item.requiresVersionedAdapterContract).toBe(true);
        expect(item.requiresExplicitOperatorGovernanceApproval).toBe(true);
        expect(item.authorizedInP3I2A).toBe(false);
      }
    });

    it("enforces canonical lock order DAEMON -> SESSION -> CLAIM -> RELATED_RECORDS and distinguishes initial ownership anchor from subsequent committed-row anchors", () => {
      expect(DURABLE_COORDINATION_LOCK_ORDER).toEqual([
        "DAEMON",
        "SESSION",
        "CLAIM",
        "RELATED_RECORDS",
      ]);

      const validFull = validateCoordinationLockOrder(makeFullLockSteps());
      expect(validFull).toEqual({
        valid: true,
        acquiredOrder: ["DAEMON", "SESSION", "CLAIM", "RELATED_RECORDS"],
      });

      // Out-of-order SESSION before DAEMON
      const inverted = validateCoordinationLockOrder([
        {
          level: "SESSION",
          targetIdentity: DEFAULT_SESSION_ID,
          sessionAnchorKind: "COMMITTED_SESSION_OWNERSHIP_ROW",
        },
        { level: "DAEMON", targetIdentity: DEFAULT_DAEMON_ID },
      ]);
      expect(inverted.valid).toBe(false);
      if (!inverted.valid) {
        expect(inverted.code).toBe("MISSING_PREREQUISITE_LOCK_LEVEL");
      }

      // Missing latch row used as session anchor must fail closed
      const missingLatchAnchor = validateCoordinationLockOrder([
        { level: "DAEMON", targetIdentity: DEFAULT_DAEMON_ID },
        {
          level: "SESSION",
          targetIdentity: DEFAULT_SESSION_ID,
          sessionAnchorKind: "MISSING_LATCH_ROW_NON_ANCHOR",
        },
      ]);
      expect(missingLatchAnchor.valid).toBe(false);
      if (!missingLatchAnchor.valid) {
        expect(missingLatchAnchor.code).toBe("MISSING_LATCH_ROW_NOT_ADEQUATE_ANCHOR");
      }

      // Initial ownership registration uses STABLE_DAEMON_ANCHOR_AND_SESSION_UNIQUE_CONSTRAINT,
      // whereas subsequent operations require COMMITTED_SESSION_OWNERSHIP_ROW
      const initialReq = DURABLE_TRANSACTIONAL_COORDINATION_REQUIREMENTS.find(
        (r) => r.workflow === "SESSION_OWNERSHIP_REGISTRATION"
      );
      expect(initialReq?.sessionAnchorRequirement).toBe(
        "STABLE_DAEMON_ANCHOR_AND_SESSION_UNIQUE_CONSTRAINT"
      );
      expect(initialReq?.requiresPostCommitReadBackVerification).toBe(true);
      expect(initialReq?.grantsExecutionAuthorityBeforeVerification).toBe(false);

      for (const req of DURABLE_TRANSACTIONAL_COORDINATION_REQUIREMENTS.filter(
        (r) => r.workflow !== "SESSION_OWNERSHIP_REGISTRATION"
      )) {
        expect(req.sessionAnchorRequirement).toBe("COMMITTED_SESSION_OWNERSHIP_ROW");
        expect(req.requiresPostCommitReadBackVerification).toBe(true);
        expect(req.grantsExecutionAuthorityBeforeVerification).toBe(false);
        expect(req.automaticRetryAfterUncertainBoundaryPermitted).toBe(false);
      }
    });
  });

  describe("2. Initial P3-I2-A Adversarial Scenarios (Items 1–18)", () => {
    it("Scenario 1: fails closed on ownerBootId mismatch and restricts historical ownership to recovery-only", () => {
      const ownership = makeOwnership({ ownerBootId: DEFAULT_BOOT_ID });

      for (const intent of [
        "CLAIM_ADMISSION",
        "BOUNDARY_ENTRY",
        "EXTERNAL_EXECUTION",
      ] as const) {
        const res = evaluateSessionExecutionOwnership({
          ownership,
          expectedSessionId: DEFAULT_SESSION_ID,
          expectedDaemonServerId: DEFAULT_DAEMON_ID,
          currentProcessBootId: SECOND_BOOT_ID,
          sessionLatch: null,
          intent,
        });
        expect(res.authorized).toBe(false);
        expect(res.executionAuthorityGranted).toBe(false);
        if (!res.authorized) {
          expect(res.code).toBe("OWNER_BOOT_ID_MISMATCH");
          expect(res.historicalOwnership).toEqual({
            sessionId: DEFAULT_SESSION_ID,
            daemonServerId: DEFAULT_DAEMON_ID,
            historicalOwnerBootId: DEFAULT_BOOT_ID,
            currentProcessBootId: SECOND_BOOT_ID,
            registeredAt: ownership.registeredAt,
            authorityMode: "RECOVERY_AND_AUDIT_ONLY",
            executionAuthorityPermitted: false,
            automaticReacquisitionPermitted: false,
          });
        }
      }

      const recoveryCheck = evaluateSessionExecutionOwnership({
        ownership,
        expectedSessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: SECOND_BOOT_ID,
        sessionLatch: null,
        intent: "RECOVERY_ONLY_INSPECTION",
      });
      expect(recoveryCheck.authorized).toBe(true);
      expect(recoveryCheck.executionAuthorityGranted).toBe(false);
      if (recoveryCheck.authorized) {
        expect(recoveryCheck.mode).toBe("RECOVERY_AND_AUDIT_ONLY");
        expect(recoveryCheck.historicalOwnership?.executionAuthorityPermitted).toBe(false);
      }
    });

    it("Scenario 2: fails closed when session owner is unknown (missing ownership record)", () => {
      const evalMissing = evaluateSessionExecutionOwnership({
        ownership: null,
        expectedSessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        intent: "CLAIM_ADMISSION",
      });
      expect(evalMissing.authorized).toBe(false);
      expect(evalMissing.executionAuthorityGranted).toBe(false);
      if (!evalMissing.authorized) {
        expect(evalMissing.code).toBe("UNKNOWN_SESSION_OWNER");
      }

      const candidate = makeCandidateClaim();
      const coordinatedAdmission = evaluateCoordinatedClaimAdmission({
        candidate,
        initialEventId: crypto.randomUUID(),
        ownership: null,
        currentProcessBootId: DEFAULT_BOOT_ID,
        activeDaemonReservation: null,
        admissionSnapshot: makeEmptyAdmissionSnapshot(),
        lockSteps: makeFullLockSteps(),
      });
      expect(coordinatedAdmission.accepted).toBe(false);
      if (!coordinatedAdmission.accepted) {
        expect(coordinatedAdmission.code).toBe("OWNERSHIP_REJECTED");
      }
    });

    it("Scenario 3: fails closed on unverified ownership commit for registration, admission, and execution", () => {
      const unverifiedOwnership = makeOwnership({
        commitVerification: "COMMIT_UNVERIFIED",
      });

      const regDecision = decideSessionOwnershipRegistration({
        candidate: unverifiedOwnership,
        existingOwnership: null,
        sessionLatch: null,
      });
      expect(regDecision.accepted).toBe(false);
      if (!regDecision.accepted) {
        expect(regDecision.code).toBe("OWNERSHIP_COMMIT_UNVERIFIED");
      }

      const execCheck = evaluateSessionExecutionOwnership({
        ownership: unverifiedOwnership,
        expectedSessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        intent: "EXTERNAL_EXECUTION",
      });
      expect(execCheck.authorized).toBe(false);
      if (!execCheck.authorized) {
        expect(execCheck.code).toBe("OWNERSHIP_COMMIT_UNVERIFIED");
      }

      const admission = evaluateCoordinatedClaimAdmission({
        candidate: makeCandidateClaim(),
        initialEventId: crypto.randomUUID(),
        ownership: unverifiedOwnership,
        currentProcessBootId: DEFAULT_BOOT_ID,
        activeDaemonReservation: null,
        admissionSnapshot: makeEmptyAdmissionSnapshot(),
        lockSteps: makeFullLockSteps(),
      });
      expect(admission.accepted).toBe(false);
      if (!admission.accepted) {
        expect(admission.code).toBe("OWNERSHIP_REJECTED");
      }
    });

    it("Scenario 4: fails closed on any attempt to transfer session ownership after process restart", () => {
      const originalOwnership = makeOwnership({ ownerBootId: DEFAULT_BOOT_ID });
      const newBootCandidate = makeOwnership({
        ownerBootId: SECOND_BOOT_ID,
        registeredAt: at(10),
      });

      const explicitTransfer = decideSessionOwnershipRegistration({
        candidate: newBootCandidate,
        existingOwnership: originalOwnership,
        sessionLatch: null,
        attemptedTransferAfterRestart: true,
      });
      expect(explicitTransfer.accepted).toBe(false);
      if (!explicitTransfer.accepted) {
        expect(explicitTransfer.code).toBe("OWNERSHIP_TRANSFER_PROHIBITED");
        expect(explicitTransfer.historicalOwnership?.historicalOwnerBootId).toBe(DEFAULT_BOOT_ID);
        expect(explicitTransfer.historicalOwnership?.executionAuthorityPermitted).toBe(false);
      }

      const implicitTransfer = decideSessionOwnershipRegistration({
        candidate: newBootCandidate,
        existingOwnership: originalOwnership,
        sessionLatch: null,
      });
      expect(implicitTransfer.accepted).toBe(false);
      if (!implicitTransfer.accepted) {
        expect(implicitTransfer.code).toBe("SESSION_OWNERSHIP_CONFLICT");
        expect(implicitTransfer.historicalOwnership?.automaticReacquisitionPermitted).toBe(false);
      }
    });

    it("Scenario 5: fails closed on daemon reservation conflict when an unresolved post-boundary attempt already reserves the daemon", () => {
      const first = admitAndEnterBoundary(
        makeCandidateClaim({ targetResourceIdentity: "volume:vol_a" })
      );
      const second = admitAndEnterBoundary(
        makeCandidateClaim({
          sessionId: SECOND_SESSION_ID,
          targetResourceIdentity: "volume:vol_b",
        })
      );

      const secondOwnership = makeOwnership({
        sessionId: second.admittedClaim.sessionId,
      });
      const conflictingReservationDecision = decideDaemonReservationAcquisition({
        candidateReservation: second.reservation,
        existingActiveReservationOnDaemon: first.reservation,
        ownership: secondOwnership,
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        boundaryDecision: second.boundaryDecision,
      });

      expect(conflictingReservationDecision.accepted).toBe(false);
      if (!conflictingReservationDecision.accepted) {
        expect(conflictingReservationDecision.code).toBe("DAEMON_RESERVATION_CONFLICT");
      }
    });

    it("Scenario 6: fails closed on uncertain reservation release (non-terminal claim, unverified terminal commit, elapsed time, or lost heartbeat)", () => {
      const { admittedClaim, admissionEvent, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const releaseWhileBoundaryEntered = decideDaemonReservationRelease({
        currentReservation: reservation,
        claim: boundaryDecision.nextRecord,
        events: [admissionEvent, boundaryDecision.event],
        outcomeEvidence: null,
        terminalCommitVerified: true,
        proposedReleaseReason: "POST_STATE_VERIFIED_TERMINAL_SETTLED",
        proposedReleasedAt: at(10),
      });
      expect(releaseWhileBoundaryEntered.accepted).toBe(false);
      if (!releaseWhileBoundaryEntered.accepted) {
        expect(releaseWhileBoundaryEntered.code).toBe("UNCERTAIN_OUTCOME_RELEASE_PROHIBITED");
      }

      const unknownDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: admittedClaim.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "OUTCOME_UNKNOWN",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(5),
          actor: "DISPATCHER",
          details: "Subprocess timeout",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: null,
        }
      );
      if (!unknownDecision.accepted) {
        throw new Error("Expected OUTCOME_UNKNOWN transition to be accepted");
      }
      const releaseWhileUnknown = decideDaemonReservationRelease({
        currentReservation: reservation,
        claim: unknownDecision.nextRecord,
        events: [admissionEvent, boundaryDecision.event, unknownDecision.event],
        outcomeEvidence: null,
        terminalCommitVerified: true,
        proposedReleaseReason: "OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED",
        proposedReleasedAt: at(10),
      });
      expect(releaseWhileUnknown.accepted).toBe(false);
      if (!releaseWhileUnknown.accepted) {
        expect(releaseWhileUnknown.code).toBe("UNCERTAIN_OUTCOME_RELEASE_PROHIBITED");
      }

      const releaseOnTimeout = decideDaemonReservationRelease({
        currentReservation: reservation,
        claim: unknownDecision.nextRecord,
        events: [admissionEvent, boundaryDecision.event, unknownDecision.event],
        outcomeEvidence: null,
        terminalCommitVerified: true,
        proposedReleaseReason: "OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED",
        proposedReleasedAt: at(10),
        releaseTriggeredByElapsedTime: true,
      });
      expect(releaseOnTimeout.accepted).toBe(false);
      if (!releaseOnTimeout.accepted) {
        expect(releaseOnTimeout.code).toBe("EXPIRY_OR_HEARTBEAT_RELEASE_PROHIBITED");
      }

      const blockedWithoutEvidence = decideDurableClaimTransition(
        {
          current: unknownDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event, unknownDecision.event],
          sessionLatch: unknownDecision.latchToPersist,
        },
        {
          claimId: admittedClaim.claimId,
          expectedPreviousStatus: "OUTCOME_UNKNOWN",
          expectedLockVersion: 3,
          targetStatus: "BLOCKED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(8),
          actor: "OPERATOR",
          details: "Blocked without settlement evidence",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: null,
        }
      );
      if (!blockedWithoutEvidence.accepted) {
        throw new Error("Expected BLOCKED transition to be accepted");
      }

      const releaseBlockedUnsettled = decideDaemonReservationRelease({
        currentReservation: reservation,
        claim: blockedWithoutEvidence.nextRecord,
        events: [
          admissionEvent,
          boundaryDecision.event,
          unknownDecision.event,
          blockedWithoutEvidence.event,
        ],
        outcomeEvidence: null,
        terminalCommitVerified: true,
        proposedReleaseReason: "OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED",
        proposedReleasedAt: at(10),
      });
      expect(releaseBlockedUnsettled.accepted).toBe(false);
      if (!releaseBlockedUnsettled.accepted) {
        expect(releaseBlockedUnsettled.code).toBe("UNCERTAIN_OUTCOME_RELEASE_PROHIBITED");
      }
    });

    it("Scenario 7: preserves daemon reservation across simulated process restart and blocks new capabilities", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const releaseOnRestart = decideDaemonReservationRelease({
        currentReservation: reservation,
        claim: boundaryDecision.nextRecord,
        events: [admissionEvent, boundaryDecision.event],
        outcomeEvidence: null,
        terminalCommitVerified: true,
        proposedReleaseReason: "OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED",
        proposedReleasedAt: at(10),
        releaseTriggeredByProcessRestart: true,
      });
      expect(releaseOnRestart.accepted).toBe(false);
      if (!releaseOnRestart.accepted) {
        expect(releaseOnRestart.code).toBe("RESTART_RELEASE_PROHIBITED");
      }

      const recoveryAfterRestart = evaluateSessionWideRecovery({
        sessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: SECOND_BOOT_ID,
        storageReadStatus: "STORAGE_READ_OK",
        ownership: makeOwnership({ ownerBootId: DEFAULT_BOOT_ID }),
        latch: null,
        latchPersistenceCertainty: "LATCH_STATE_VERIFIED",
        daemonReservation: reservation,
        claimHistoryCompleteness: "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES",
        expectedTotalSessionClaimCount: 1,
        claims: [
          {
            claim: boundaryDecision.nextRecord,
            events: [admissionEvent, boundaryDecision.event],
            latch: null,
            attempt,
            outcomeEvidence: null,
            commitCertainty: "COMMIT_VERIFIED",
          },
        ],
      });

      expect(recoveryAfterRestart.code).toBe("DAEMON_RESERVATION_SURVIVED_RESTART_HOLD");
      expect(recoveryAfterRestart.reservationSurvivesRestart).toBe(true);
      expect(recoveryAfterRestart.newCapabilitiesPermitted).toBe(false);
      expect(recoveryAfterRestart.newDispatchPermitted).toBe(false);
      expect(recoveryAfterRestart.ownershipTakeoverPermitted).toBe(false);
      expect(recoveryAfterRestart.sessionLatchRequired).toBe(true);
      expect(recoveryAfterRestart.operatorReviewRequired).toBe(true);
      expect(recoveryAfterRestart.executionCapabilitiesReconstructedFromRecords).toBe(false);
    });

    it("Scenario 8: fails closed when authorization expires or becomes stale during a simulated wait", () => {
      const { admittedClaim, attempt, boundaryDecision } = admitAndEnterBoundary();

      const expiredVerification = makeLiveVerification(
        admittedClaim,
        attempt.dispatchAttemptId,
        "BOUNDARY_PERSISTENCE_GATE",
        {
          verifiedAt: at(64),
          revocationCheckedAt: at(64),
        }
      );

      const gateDecision = evaluateBoundaryPersistenceAuthorizationGate({
        claim: admittedClaim,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        acceptedBoundaryTransitionDecision: boundaryDecision,
        decisionProducedAt: at(64),
        waitStartedAt: at(2),
        evaluatedAt: at(65),
        liveVerification: expiredVerification,
      });

      expect(gateDecision.permitted).toBe(false);
      expect(gateDecision.failureCodes).toContain("PROVISIONING_WINDOW_EXPIRED");

      const stalePreWaitVerification = makeLiveVerification(
        admittedClaim,
        attempt.dispatchAttemptId,
        "BOUNDARY_PERSISTENCE_GATE",
        {
          verifiedAt: at(2),
          revocationCheckedAt: at(2),
        }
      );
      const staleWaitDecision = evaluateBoundaryPersistenceAuthorizationGate({
        claim: admittedClaim,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        acceptedBoundaryTransitionDecision: boundaryDecision,
        decisionProducedAt: at(10),
        waitStartedAt: at(2),
        evaluatedAt: at(12),
        liveVerification: stalePreWaitVerification,
      });
      expect(staleWaitDecision.permitted).toBe(false);
      expect(staleWaitDecision.failureCodes).toContain("WAIT_EXCEEDED_REVERIFICATION_REQUIRED");
      expect(staleWaitDecision.failureCodes).toContain("VERIFICATION_STALE_OR_FUTURE_DATED");
    });

    it("Scenario 9: fails closed when authorization is revoked before boundary persistence (Gate A)", () => {
      const { admittedClaim, attempt, boundaryDecision } = admitAndEnterBoundary();

      const revokedBoundaryGate = evaluateBoundaryPersistenceAuthorizationGate({
        claim: admittedClaim,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        acceptedBoundaryTransitionDecision: boundaryDecision,
        decisionProducedAt: at(2),
        waitStartedAt: null,
        evaluatedAt: at(3),
        liveVerification: makeLiveVerification(
          admittedClaim,
          attempt.dispatchAttemptId,
          "BOUNDARY_PERSISTENCE_GATE",
          {
            verifiedAt: at(3),
            revocationCheckedAt: at(3),
            revoked: true,
          }
        ),
      });

      expect(revokedBoundaryGate.permitted).toBe(false);
      expect(revokedBoundaryGate.failureCodes).toContain("AUTHORIZATION_REVOKED");
    });

    it("Scenario 10: fails closed when authorization is revoked after boundary commit but before external execution (Gate B)", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const boundaryCommitVerification = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });
      expect(boundaryCommitVerification.status).toBe("POST_COMMIT_READ_BACK_VERIFIED");

      const revokedExecutionGate = evaluateExternalExecutionAuthorizationGate({
        claimAfterBoundaryCommit: boundaryDecision.nextRecord,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        activeDaemonReservation: reservation,
        boundaryCommitVerification,
        boundaryCommittedAt: at(2),
        waitStartedAt: at(2),
        evaluatedAt: at(3),
        liveVerification: makeLiveVerification(
          boundaryDecision.nextRecord,
          attempt.dispatchAttemptId,
          "EXTERNAL_EXECUTION_GATE",
          {
            verifiedAt: at(3),
            revocationCheckedAt: at(3),
            revoked: true,
          }
        ),
      });

      expect(revokedExecutionGate.permitted).toBe(false);
      expect(revokedExecutionGate.failureCodes).toContain("AUTHORIZATION_REVOKED");
    });

    it("Scenario 11: fails closed when caller supplies favorable attestation booleans without independent live verification", () => {
      const { admittedClaim, attempt, boundaryDecision } = admitAndEnterBoundary();

      const favorableCallerAttestation = makeRevalidation(
        admittedClaim,
        attempt.dispatchAttemptId,
        { revalidatedAt: at(2) }
      );

      const gateWithCallerAttestationOnly = evaluateBoundaryPersistenceAuthorizationGate({
        claim: admittedClaim,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        acceptedBoundaryTransitionDecision: boundaryDecision,
        decisionProducedAt: at(2),
        waitStartedAt: null,
        evaluatedAt: at(2),
        liveVerification: null,
        callerSuppliedAttestation: favorableCallerAttestation,
      });
      expect(gateWithCallerAttestationOnly.permitted).toBe(false);
      expect(gateWithCallerAttestationOnly.failureCodes).toContain(
        "UNVERIFIED_CALLER_ATTESTATION_REJECTED"
      );

      const gateWithCallerSource = evaluateBoundaryPersistenceAuthorizationGate({
        claim: admittedClaim,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        acceptedBoundaryTransitionDecision: boundaryDecision,
        decisionProducedAt: at(2),
        waitStartedAt: null,
        evaluatedAt: at(2),
        liveVerification: makeLiveVerification(
          admittedClaim,
          attempt.dispatchAttemptId,
          "BOUNDARY_PERSISTENCE_GATE",
          { source: "CALLER_ASSERTED_BOOLEANS" }
        ),
      });
      expect(gateWithCallerSource.permitted).toBe(false);
      expect(gateWithCallerSource.failureCodes).toContain(
        "UNVERIFIED_CALLER_ATTESTATION_REJECTED"
      );
    });

    it("Scenario 12: fails closed when a session latch is present concurrently with proposed claim admission", () => {
      const candidate = makeCandidateClaim();
      const activeLatch = makeSessionLatch(candidate.sessionId, crypto.randomUUID());

      const decision = evaluateCoordinatedClaimAdmission({
        candidate,
        initialEventId: crypto.randomUUID(),
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        activeDaemonReservation: null,
        admissionSnapshot: makeEmptyAdmissionSnapshot({
          sessionLatch: activeLatch,
        }),
        lockSteps: makeFullLockSteps(),
      });

      expect(decision.accepted).toBe(false);
      if (!decision.accepted) {
        expect(decision.code).toBe("SESSION_LATCHED");
      }
    });

    it("Scenario 13: fails closed when a previously accepted P3-I1 transition decision is stale by age or concurrent lockVersion change", () => {
      const { admittedClaim, admissionEvent, attempt, boundaryProposal, boundaryDecision } =
        admitAndEnterBoundary();

      const staleByAge = evaluateLockedCoordinationTransition({
        currentClaimUnderLock: admittedClaim,
        currentEventsUnderLock: [admissionEvent],
        currentLatchUnderLock: null,
        proposal: boundaryProposal,
        precomputedDecision: boundaryDecision,
        precomputedDecisionProducedAt: at(2),
        evaluatedAt: new Date(
          Date.parse(at(2)) + TRANSITION_DECISION_MAX_AGE_MS + 1000
        ).toISOString(),
      });
      expect(staleByAge.accepted).toBe(false);
      if (!staleByAge.accepted) {
        expect(staleByAge.code).toBe("STALE_TRANSITION_DECISION");
      }

      const blockedUnderLock = decideDurableClaimTransition(
        {
          current: admittedClaim,
          events: [admissionEvent],
          sessionLatch: null,
        },
        {
          claimId: admittedClaim.claimId,
          expectedPreviousStatus: "CLAIMED",
          expectedLockVersion: 1,
          targetStatus: "BLOCKED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(2),
          actor: "OPERATOR",
          details: "Concurrent operator block",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: null,
        }
      );
      if (!blockedUnderLock.accepted) {
        throw new Error("Expected operator block transition to succeed");
      }

      const staleByVersion = evaluateLockedCoordinationTransition({
        currentClaimUnderLock: blockedUnderLock.nextRecord,
        currentEventsUnderLock: [admissionEvent, blockedUnderLock.event],
        currentLatchUnderLock: null,
        proposal: boundaryProposal,
        precomputedDecision: boundaryDecision,
        precomputedDecisionProducedAt: at(2),
        evaluatedAt: at(3),
      });
      expect(staleByVersion.accepted).toBe(false);
      if (!staleByVersion.accepted) {
        expect(staleByVersion.code).toBe("STALE_TRANSITION_DECISION");
      }

      const gateWithStaleDecision = evaluateBoundaryPersistenceAuthorizationGate({
        claim: admittedClaim,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        acceptedBoundaryTransitionDecision: boundaryDecision,
        decisionProducedAt: at(2),
        waitStartedAt: null,
        evaluatedAt: at(20),
        liveVerification: makeLiveVerification(
          admittedClaim,
          attempt.dispatchAttemptId,
          "BOUNDARY_PERSISTENCE_GATE",
          {
            verifiedAt: at(20),
            revocationCheckedAt: at(20),
          }
        ),
      });
      expect(gateWithStaleDecision.permitted).toBe(false);
      expect(gateWithStaleDecision.failureCodes).toContain("STALE_TRANSITION_DECISION");
    });

    it("Scenario 14: proves an earlier committed event when post-commit read-back observes a legitimate later transition", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const laterTransition = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "OUTCOME_UNKNOWN",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "RECOVERY_RECONCILER",
          details: "Concurrent uncertainty transition",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: null,
        }
      );
      if (!laterTransition.accepted) {
        throw new Error("Expected later transition to be accepted");
      }

      const expectedBoundaryBundle: DurableExpectedCommitBundle = {
        claimId: boundaryDecision.nextRecord.claimId,
        expectedEventId: boundaryDecision.event.eventId,
        expectedSequence: 2,
        expectedFromStatus: "CLAIMED",
        expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
        expectedLockVersion: 2,
        expectedAttempt: attempt,
        expectedDaemonReservation: reservation,
        expectedOutcomeEvidence: null,
        expectedSessionLatchRequired: false,
      };

      const evaluation = evaluateCommitReadBackVerification({
        expected: expectedBoundaryBundle,
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: laterTransition.nextRecord,
              events: [admissionEvent, boundaryDecision.event, laterTransition.event],
              latch: laterTransition.latchToPersist,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });

      expect(evaluation.status).toBe("CONCURRENT_LATER_VALID_TRANSITION_OBSERVED");
      expect(evaluation.earlierCommitProven).toBe(true);
      expect(evaluation.verifiedTransition?.toStatus).toBe("DISPATCH_BOUNDARY_ENTERED");
      expect(evaluation.verifiedTransition?.eventId).toBe(boundaryDecision.event.eventId);
      expect(evaluation.provesPhysicalDurabilityInMockTests).toBe(false);
    });

    it("Scenario 15: fails closed on partially persisted related evidence, attempt, reservation, or latch during read-back", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const successEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "POST_STATE_VERIFIED_SUCCESS",
        failureKind: null,
        rawExitCode: 0,
        rawStdoutDigest: sha256Hex("stdout"),
        sanitizedDiagnostic: "Volume created and verified",
        postInspectionDigest: sha256Hex("inspect"),
        verifiedResourceId: "hermes_ev_vol_01",
        recordedAt: at(3),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const succeededDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "SUCCEEDED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "DISPATCHER",
          details: "Succeeded with evidence",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: successEvidence,
        }
      );
      if (!succeededDecision.accepted) {
        throw new Error("Expected SUCCEEDED transition to be accepted");
      }

      const missingEvidenceEval = evaluateCommitReadBackVerification({
        expected: {
          claimId: succeededDecision.nextRecord.claimId,
          expectedEventId: succeededDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "SUCCEEDED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: successEvidence,
          expectedSessionLatchRequired: false,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: succeededDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });

      expect(missingEvidenceEval.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(missingEvidenceEval.earlierCommitProven).toBe(false);
      expect(missingEvidenceEval.verifiedTransition).toBeNull();
      expect(missingEvidenceEval.sessionLatchRequired).toBe(true);
      expect(missingEvidenceEval.operatorReviewRequired).toBe(true);
    });

    it("Scenario 16: fails closed when session latch persistence is uncertain or storage is unavailable", () => {
      const baseModel: DurableSessionRecoveryModel = {
        sessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: DEFAULT_BOOT_ID,
        storageReadStatus: "STORAGE_READ_OK",
        ownership: makeOwnership(),
        latch: null,
        latchPersistenceCertainty: "LATCH_PERSISTENCE_UNCERTAIN",
        daemonReservation: null,
        claimHistoryCompleteness: "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES",
        expectedTotalSessionClaimCount: 0,
        claims: [],
      };

      const uncertainLatchDecision = evaluateSessionWideRecovery(baseModel);
      expect(uncertainLatchDecision.code).toBe("LATCH_PERSISTENCE_UNCERTAIN_FAIL_CLOSED");
      expect(uncertainLatchDecision.newCapabilitiesPermitted).toBe(false);
      expect(uncertainLatchDecision.newDispatchPermitted).toBe(false);
      expect(uncertainLatchDecision.ownershipTakeoverPermitted).toBe(false);
      expect(uncertainLatchDecision.recoveryRequired).toBe(true);
      expect(uncertainLatchDecision.operatorReviewRequired).toBe(true);
      expect(uncertainLatchDecision.sessionLatchRequired).toBe(true);
      expect(uncertainLatchDecision.missingDataInterpretedAsAbsence).toBe(false);

      const unavailableStorageDecision = evaluateSessionWideRecovery({
        ...baseModel,
        storageReadStatus: "STORAGE_READ_UNAVAILABLE",
        latchPersistenceCertainty: "LATCH_STATE_VERIFIED",
      });
      expect(unavailableStorageDecision.code).toBe("STORAGE_READ_UNAVAILABLE_FAIL_CLOSED");
      expect(unavailableStorageDecision.newCapabilitiesPermitted).toBe(false);
      expect(unavailableStorageDecision.newDispatchPermitted).toBe(false);
      expect(unavailableStorageDecision.ownershipTakeoverPermitted).toBe(false);
      expect(unavailableStorageDecision.missingDataInterpretedAsAbsence).toBe(false);
    });

    it("Scenario 17: fails closed when a terminal claim is omitted from the session recovery model based on grounded completeness evidence", () => {
      const gen2Candidate = makeCandidateClaim({
        targetResourceIdentity: "volume:hermes_ev_vol_01",
        resourceGeneration: 2,
      });
      const gen2Admission = decideDurableClaimAdmission({
        candidate: gen2Candidate,
        initialEventId: crypto.randomUUID(),
        snapshot: makeEmptyAdmissionSnapshot(),
      });
      if (!gen2Admission.accepted) {
        throw new Error("Expected gen2 fixture admission to succeed");
      }

      const gen2ReadModel: DurableClaimReadModel = {
        claim: gen2Admission.record,
        events: [gen2Admission.initialEvent],
        latch: null,
        attempt: null,
        outcomeEvidence: null,
        commitCertainty: "COMMIT_VERIFIED",
      };

      const omittedTerminalClaimId = crypto.randomUUID();

      // Case A: Explicit completeness flag reports TERMINAL_CLAIM_HISTORIES_OMITTED
      const explicitOmission = evaluateSessionWideRecovery({
        sessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: DEFAULT_BOOT_ID,
        storageReadStatus: "STORAGE_READ_OK",
        ownership: makeOwnership(),
        latch: null,
        latchPersistenceCertainty: "LATCH_STATE_VERIFIED",
        daemonReservation: null,
        claimHistoryCompleteness: "TERMINAL_CLAIM_HISTORIES_OMITTED",
        expectedTotalSessionClaimCount: 2,
        claims: [gen2ReadModel],
      });
      expect(explicitOmission.code).toBe("TERMINAL_CLAIM_OMITTED_FROM_RECOVERY_MODEL");
      expect(explicitOmission.newCapabilitiesPermitted).toBe(false);
      expect(explicitOmission.newDispatchPermitted).toBe(false);
      expect(explicitOmission.sessionLatchRequired).toBe(true);
      expect(explicitOmission.operatorReviewRequired).toBe(true);

      // Case B: Authoritative storage inventory lists a terminal claim omitted from `claims`
      const inventoryOmission = evaluateSessionWideRecovery({
        sessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: DEFAULT_BOOT_ID,
        storageReadStatus: "STORAGE_READ_OK",
        ownership: makeOwnership(),
        latch: null,
        latchPersistenceCertainty: "LATCH_STATE_VERIFIED",
        daemonReservation: null,
        claimHistoryCompleteness: "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES",
        expectedTotalSessionClaimCount: 2,
        authoritativeClaimIdInventory: [omittedTerminalClaimId, gen2Admission.record.claimId],
        claims: [gen2ReadModel],
      });
      expect(inventoryOmission.code).toBe("TERMINAL_CLAIM_OMITTED_FROM_RECOVERY_MODEL");
      expect(inventoryOmission.newCapabilitiesPermitted).toBe(false);
      expect(inventoryOmission.sessionLatchRequired).toBe(true);
    });

    it("Scenario 18: fails closed when historical authorization reference or outcome evidence is misused as current authority", () => {
      const { admittedClaim, attempt, boundaryDecision, reservation, admissionEvent } =
        admitAndEnterBoundary();

      const gateAMisuse = evaluateBoundaryPersistenceAuthorizationGate({
        claim: admittedClaim,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        acceptedBoundaryTransitionDecision: boundaryDecision,
        decisionProducedAt: at(2),
        waitStartedAt: null,
        evaluatedAt: at(2),
        liveVerification: makeLiveVerification(
          admittedClaim,
          attempt.dispatchAttemptId,
          "BOUNDARY_PERSISTENCE_GATE",
          { source: "HISTORICAL_LEDGER_REFERENCE" }
        ),
        historicalArtifactPresentedAsAuthority: admittedClaim.authorization,
      });
      expect(gateAMisuse.permitted).toBe(false);
      expect(gateAMisuse.failureCodes).toContain("HISTORICAL_EVIDENCE_MISUSED_AS_AUTHORITY");

      const boundaryCommitVerification = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });

      const outcomeArtifact: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "POST_STATE_VERIFIED_SUCCESS",
        failureKind: null,
        rawExitCode: 0,
        rawStdoutDigest: sha256Hex("out"),
        sanitizedDiagnostic: "historical",
        postInspectionDigest: sha256Hex("inspect"),
        verifiedResourceId: "vol_01",
        recordedAt: at(2),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const gateBMisuse = evaluateExternalExecutionAuthorizationGate({
        claimAfterBoundaryCommit: boundaryDecision.nextRecord,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        activeDaemonReservation: reservation,
        boundaryCommitVerification,
        boundaryCommittedAt: at(2),
        waitStartedAt: null,
        evaluatedAt: at(2),
        liveVerification: makeLiveVerification(
          boundaryDecision.nextRecord,
          attempt.dispatchAttemptId,
          "EXTERNAL_EXECUTION_GATE",
          { source: "PERSISTED_OUTCOME_EVIDENCE" }
        ),
        historicalArtifactPresentedAsAuthority: outcomeArtifact,
      });
      expect(gateBMisuse.permitted).toBe(false);
      expect(gateBMisuse.failureCodes).toContain("HISTORICAL_EVIDENCE_MISUSED_AS_AUTHORITY");
    });
  });

  describe("3. R1 Audit Remediation Adversarial Regressions (Section VI Items 1–22)", () => {
    it("R1-1: rejects Gate B when supplied with a valid UNCLAIMED -> CLAIMED admission commit proof", () => {
      const { admittedClaim, admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      // Verify the initial UNCLAIMED -> CLAIMED admission commit
      const admissionProof = evaluateCommitReadBackVerification({
        expected: {
          claimId: admittedClaim.claimId,
          expectedEventId: admissionEvent.eventId,
          expectedSequence: 1,
          expectedFromStatus: "UNCLAIMED",
          expectedToStatus: "CLAIMED",
          expectedLockVersion: 1,
          expectedAttempt: null,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: admittedClaim,
              events: [admissionEvent],
              latch: null,
              attempt: null,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: null,
        },
      });
      expect(admissionProof.status).toBe("POST_COMMIT_READ_BACK_VERIFIED");
      expect(admissionProof.earlierCommitProven).toBe(true);
      expect(admissionProof.verifiedTransition?.toStatus).toBe("CLAIMED");

      // Supplying admissionProof to Gate B MUST fail closed with BOUNDARY_COMMIT_NOT_VERIFIED
      const gateBWithAdmissionProof = evaluateExternalExecutionAuthorizationGate({
        claimAfterBoundaryCommit: boundaryDecision.nextRecord,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        activeDaemonReservation: reservation,
        boundaryCommitVerification: admissionProof,
        boundaryCommittedAt: at(2),
        waitStartedAt: at(2),
        evaluatedAt: at(3),
        liveVerification: makeLiveVerification(
          boundaryDecision.nextRecord,
          attempt.dispatchAttemptId,
          "EXTERNAL_EXECUTION_GATE",
          { verifiedAt: at(3), revocationCheckedAt: at(3) }
        ),
      });

      expect(gateBWithAdmissionProof.permitted).toBe(false);
      expect(gateBWithAdmissionProof.failureCodes).toContain("BOUNDARY_COMMIT_NOT_VERIFIED");
      expect(gateBWithAdmissionProof.proofDistinction).toBe(
        "STRUCTURAL_VERIFICATION_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY"
      );
    });

    it("R1-2: permits Gate B when supplied with an exact, valid CLAIMED -> DISPATCH_BOUNDARY_ENTERED boundary commit proof", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const boundaryProof = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });

      expect(boundaryProof.status).toBe("POST_COMMIT_READ_BACK_VERIFIED");
      expect(boundaryProof.earlierCommitProven).toBe(true);
      expect(boundaryProof.verifiedTransition).toEqual({
        claimId: boundaryDecision.nextRecord.claimId,
        sessionId: boundaryDecision.nextRecord.sessionId,
        daemonServerId: boundaryDecision.nextRecord.expectedDaemonServerId,
        eventId: boundaryDecision.event.eventId,
        eventSequence: 2,
        resultingLockVersion: 2,
        fromStatus: "CLAIMED",
        toStatus: "DISPATCH_BOUNDARY_ENTERED",
        occurredAt: at(2),
        dispatchAttemptId: attempt.dispatchAttemptId,
        daemonReservationId: reservation.reservationId,
        boundaryEventId: boundaryDecision.event.eventId,
        verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
      });

      const gateB = evaluateExternalExecutionAuthorizationGate({
        claimAfterBoundaryCommit: boundaryDecision.nextRecord,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        activeDaemonReservation: reservation,
        boundaryCommitVerification: boundaryProof,
        boundaryCommittedAt: at(2),
        expectedBoundaryEventId: boundaryDecision.event.eventId,
        waitStartedAt: at(2),
        evaluatedAt: at(3),
        liveVerification: makeLiveVerification(
          boundaryDecision.nextRecord,
          attempt.dispatchAttemptId,
          "EXTERNAL_EXECUTION_GATE",
          { verifiedAt: at(3), revocationCheckedAt: at(3) }
        ),
      });

      expect(gateB.permitted).toBe(true);
      expect(gateB.failureCodes).toEqual([]);
      expect(gateB.proofDistinction).toBe(
        "STRUCTURAL_VERIFICATION_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY"
      );
    });

    it("R1-3: rejects Gate B when supplied with a boundary commit proof for a different claim", () => {
      const claimA = admitAndEnterBoundary(
        makeCandidateClaim({ targetResourceIdentity: "volume:vol_a" })
      );
      const claimB = admitAndEnterBoundary(
        makeCandidateClaim({ targetResourceIdentity: "volume:vol_b" })
      );

      const proofForClaimB = evaluateCommitReadBackVerification({
        expected: {
          claimId: claimB.boundaryDecision.nextRecord.claimId,
          expectedEventId: claimB.boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: claimB.attempt,
          expectedDaemonReservation: claimB.reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: claimB.boundaryDecision.nextRecord,
              events: [claimB.admissionEvent, claimB.boundaryDecision.event],
              latch: null,
              attempt: claimB.attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: claimB.reservation,
        },
      });
      expect(proofForClaimB.status).toBe("POST_COMMIT_READ_BACK_VERIFIED");

      const gateB = evaluateExternalExecutionAuthorizationGate({
        claimAfterBoundaryCommit: claimA.boundaryDecision.nextRecord,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        activeDaemonReservation: claimA.reservation,
        boundaryCommitVerification: proofForClaimB,
        boundaryCommittedAt: at(2),
        waitStartedAt: at(2),
        evaluatedAt: at(3),
        liveVerification: makeLiveVerification(
          claimA.boundaryDecision.nextRecord,
          claimA.attempt.dispatchAttemptId,
          "EXTERNAL_EXECUTION_GATE",
          { verifiedAt: at(3), revocationCheckedAt: at(3) }
        ),
      });

      expect(gateB.permitted).toBe(false);
      expect(gateB.failureCodes).toContain("BOUNDARY_COMMIT_NOT_VERIFIED");
    });

    it("R1-4: rejects Gate B when supplied with a boundary commit proof for a different dispatchAttemptId", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const validProof = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });
      if (validProof.verifiedTransition === null) {
        throw new Error("Expected verifiedTransition to be populated");
      }

      const proofWithDifferentAttempt = {
        ...validProof,
        verifiedTransition: {
          ...validProof.verifiedTransition,
          dispatchAttemptId: crypto.randomUUID(),
        },
      };

      const gateB = evaluateExternalExecutionAuthorizationGate({
        claimAfterBoundaryCommit: boundaryDecision.nextRecord,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        activeDaemonReservation: reservation,
        boundaryCommitVerification: proofWithDifferentAttempt,
        boundaryCommittedAt: at(2),
        waitStartedAt: at(2),
        evaluatedAt: at(3),
        liveVerification: makeLiveVerification(
          boundaryDecision.nextRecord,
          attempt.dispatchAttemptId,
          "EXTERNAL_EXECUTION_GATE",
          { verifiedAt: at(3), revocationCheckedAt: at(3) }
        ),
      });

      expect(gateB.permitted).toBe(false);
      expect(gateB.failureCodes).toContain("BOUNDARY_COMMIT_NOT_VERIFIED");
    });

    it("R1-5: rejects Gate B when supplied with a boundary commit proof for a different boundaryEventId", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const validProof = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });
      if (validProof.verifiedTransition === null) {
        throw new Error("Expected verifiedTransition to be populated");
      }

      const otherBoundaryEventId = crypto.randomUUID();
      const proofWithDifferentBoundaryEvent = {
        ...validProof,
        verifiedTransition: {
          ...validProof.verifiedTransition,
          eventId: otherBoundaryEventId,
          boundaryEventId: otherBoundaryEventId,
        },
      };

      const gateB = evaluateExternalExecutionAuthorizationGate({
        claimAfterBoundaryCommit: boundaryDecision.nextRecord,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        activeDaemonReservation: reservation,
        boundaryCommitVerification: proofWithDifferentBoundaryEvent,
        boundaryCommittedAt: at(2),
        expectedBoundaryEventId: boundaryDecision.event.eventId,
        waitStartedAt: at(2),
        evaluatedAt: at(3),
        liveVerification: makeLiveVerification(
          boundaryDecision.nextRecord,
          attempt.dispatchAttemptId,
          "EXTERNAL_EXECUTION_GATE",
          { verifiedAt: at(3), revocationCheckedAt: at(3) }
        ),
      });

      expect(gateB.permitted).toBe(false);
      expect(gateB.failureCodes).toContain("BOUNDARY_COMMIT_NOT_VERIFIED");
    });

    it("R1-6: fails closed during read-back when the DISPATCH_BOUNDARY_ENTERED event is present but the persisted attempt is missing", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const res = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt: null,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });

      expect(res.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(res.earlierCommitProven).toBe(false);
      expect(res.verifiedTransition).toBeNull();
      expect(res.sessionLatchRequired).toBe(true);
    });

    it("R1-7: fails closed during read-back when the DISPATCH_BOUNDARY_ENTERED event is present but the daemon reservation is missing", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const res = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: null,
        },
      });

      expect(res.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(res.earlierCommitProven).toBe(false);
      expect(res.verifiedTransition).toBeNull();
      expect(res.sessionLatchRequired).toBe(true);
    });

    it("R1-8: prevents callers from bypassing companion checks by passing null expectedAttempt, expectedDaemonReservation, or expectedOutcomeEvidence", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      // Passing expectedAttempt = null and expectedDaemonReservation = null for DISPATCH_BOUNDARY_ENTERED
      // even when observed records are also null MUST fail closed!
      const bypassAttemptAndReservation = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: null,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt: null,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: null,
        },
      });

      expect(bypassAttemptAndReservation.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(bypassAttemptAndReservation.earlierCommitProven).toBe(false);
      expect(bypassAttemptAndReservation.verifiedTransition).toBeNull();

      // Even if observed records ARE present, passing expectedAttempt = null or expectedDaemonReservation = null
      // on DISPATCH_BOUNDARY_ENTERED must fail closed!
      const omittedExpectedReservationOnly = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });
      expect(omittedExpectedReservationOnly.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(omittedExpectedReservationOnly.earlierCommitProven).toBe(false);
    });

    it("R1-9: fails closed when the daemon reservation is bound to another daemonServerId", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const wrongDaemonReservation: DurableDaemonReservationRecord = {
        ...reservation,
        daemonServerId: OTHER_DAEMON_ID,
      };

      const readBackEval = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: wrongDaemonReservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: wrongDaemonReservation,
        },
      });

      expect(readBackEval.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(readBackEval.earlierCommitProven).toBe(false);
      expect(readBackEval.verifiedTransition).toBeNull();
    });

    it("R1-10: fails closed when the daemon reservation is bound to another sessionId", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const wrongSessionReservation: DurableDaemonReservationRecord = {
        ...reservation,
        sessionId: SECOND_SESSION_ID,
      };

      const readBackEval = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: wrongSessionReservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: wrongSessionReservation,
        },
      });

      expect(readBackEval.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(readBackEval.earlierCommitProven).toBe(false);
    });

    it("R1-11: fails closed when the daemon reservation is bound to another ownerBootId", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const wrongBootReservation: DurableDaemonReservationRecord = {
        ...reservation,
        ownerBootId: SECOND_BOOT_ID,
      };

      const readBackEval = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: wrongBootReservation,
        },
      });

      expect(readBackEval.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(readBackEval.earlierCommitProven).toBe(false);
    });

    it("R1-12: fails closed when the daemon reservation is bound to another boundaryEventId", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const wrongBoundaryEventReservation: DurableDaemonReservationRecord = {
        ...reservation,
        boundaryEventId: crypto.randomUUID(),
      };

      const readBackEval = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: wrongBoundaryEventReservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: wrongBoundaryEventReservation,
        },
      });

      expect(readBackEval.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(readBackEval.earlierCommitProven).toBe(false);
    });

    it("R1-13: fails closed when outcome evidence has matching identifiers and timestamp but altered content fields", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const expectedEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "POST_STATE_VERIFIED_SUCCESS",
        failureKind: null,
        rawExitCode: 0,
        rawStdoutDigest: sha256Hex("expected-stdout"),
        sanitizedDiagnostic: "Expected diagnostic",
        postInspectionDigest: sha256Hex("expected-inspect"),
        verifiedResourceId: "hermes_ev_vol_01",
        recordedAt: at(3),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const succeededDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "SUCCEEDED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "DISPATCHER",
          details: "Succeeded",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: expectedEvidence,
        }
      );
      if (!succeededDecision.accepted) {
        throw new Error("Expected SUCCEEDED transition to succeed");
      }

      const alteredVariants: readonly DurableDispatchOutcomeEvidence[] = [
        { ...expectedEvidence, rawExitCode: 1 },
        { ...expectedEvidence, rawStdoutDigest: sha256Hex("tampered-stdout") },
        { ...expectedEvidence, sanitizedDiagnostic: "Tampered diagnostic" },
        { ...expectedEvidence, postInspectionDigest: sha256Hex("tampered-inspect") },
        { ...expectedEvidence, verifiedResourceId: "wrong_vol_99" },
        { ...expectedEvidence, mockDerived: false, physicalOutcomeAssertedByProducer: true },
      ];

      for (const alteredEvidence of alteredVariants) {
        const res = evaluateCommitReadBackVerification({
          expected: {
            claimId: succeededDecision.nextRecord.claimId,
            expectedEventId: succeededDecision.event.eventId,
            expectedSequence: 3,
            expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
            expectedToStatus: "SUCCEEDED",
            expectedLockVersion: 3,
            expectedAttempt: attempt,
            expectedDaemonReservation: null,
            expectedOutcomeEvidence: expectedEvidence,
            expectedSessionLatchRequired: false,
            expectedOwnerBootId: DEFAULT_BOOT_ID,
          },
          transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
          postCommitReadBack: {
            readResult: {
              kind: "READ_OK",
              value: {
                claim: succeededDecision.nextRecord,
                events: [
                  admissionEvent,
                  boundaryDecision.event,
                  succeededDecision.event,
                ],
                latch: null,
                attempt,
                outcomeEvidence: alteredEvidence,
                commitCertainty: "COMMIT_VERIFIED",
              },
            },
            observedDaemonReservation: reservation,
          },
        });
        expect(res.status).toBe("INCONSISTENT_RELATED_RECORDS");
        expect(res.earlierCommitProven).toBe(false);
        expect(res.verifiedTransition).toBeNull();
      }
    });

    it("R1-14: preserves earlier commit proof across a valid later state transition while verifying all companion records", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const successEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "POST_STATE_VERIFIED_SUCCESS",
        failureKind: null,
        rawExitCode: 0,
        rawStdoutDigest: sha256Hex("stdout"),
        sanitizedDiagnostic: "Completed",
        postInspectionDigest: sha256Hex("inspect"),
        verifiedResourceId: "hermes_ev_vol_01",
        recordedAt: at(3),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const succeededDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "SUCCEEDED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "DISPATCHER",
          details: "Succeeded",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: successEvidence,
        }
      );
      if (!succeededDecision.accepted) {
        throw new Error("Expected SUCCEEDED transition to succeed");
      }

      const releaseDecision = decideDaemonReservationRelease({
        currentReservation: reservation,
        claim: succeededDecision.nextRecord,
        events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
        outcomeEvidence: successEvidence,
        terminalCommitVerified: true,
        proposedReleaseReason: "POST_STATE_VERIFIED_TERMINAL_SETTLED",
        proposedReleasedAt: at(5),
      });
      if (!releaseDecision.accepted) {
        throw new Error("Expected reservation release to succeed");
      }

      // Verify the earlier DISPATCH_BOUNDARY_ENTERED (v2) event when read-back observes SUCCEEDED (v3)
      // and the released reservation (valid because claim is now terminal SUCCEEDED!)
      const evalEarlierBoundary = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: succeededDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: successEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: releaseDecision.releasedReservation,
        },
      });

      expect(evalEarlierBoundary.status).toBe(
        "CONCURRENT_LATER_VALID_TRANSITION_OBSERVED"
      );
      expect(evalEarlierBoundary.earlierCommitProven).toBe(true);
      expect(evalEarlierBoundary.verifiedTransition?.toStatus).toBe(
        "DISPATCH_BOUNDARY_ENTERED"
      );
    });

    it("R1-15: accepts an initial legitimate claim with resourceGeneration = 2 in session-wide recovery", () => {
      const gen2Terminal = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({
          targetResourceIdentity: "volume:first_at_gen_2",
          resourceGeneration: 2,
          claimedAt: at(1),
        }),
        at(2)
      );

      const recovery = evaluateSessionWideRecovery({
        sessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: DEFAULT_BOOT_ID,
        storageReadStatus: "STORAGE_READ_OK",
        ownership: makeOwnership(),
        latch: null,
        latchPersistenceCertainty: "LATCH_STATE_VERIFIED",
        daemonReservation: null,
        claimHistoryCompleteness: "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES",
        expectedTotalSessionClaimCount: 1,
        authoritativeClaimIdInventory: [gen2Terminal.claim.claimId],
        claims: [gen2Terminal],
      });

      expect(recovery.code).toBe("SESSION_CLEAN_AND_OWNED_BY_CURRENT_BOOT");
      expect(recovery.newCapabilitiesPermitted).toBe(true);
      expect(recovery.newDispatchPermitted).toBe(true);
      expect(recovery.sessionLatchRequired).toBe(false);
    });

    it("R1-16: accepts legitimate generation gaps (2, 5, 9) within the same (sessionId, operationType, targetResourceIdentity) scope", () => {
      const claimGen2 = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({
          targetResourceIdentity: "volume:gapped_target",
          resourceGeneration: 2,
          claimedAt: at(1),
        }),
        at(2)
      );
      const claimGen5 = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({
          targetResourceIdentity: "volume:gapped_target",
          resourceGeneration: 5,
          claimedAt: at(3),
        }),
        at(4)
      );
      const claimGen9 = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({
          targetResourceIdentity: "volume:gapped_target",
          resourceGeneration: 9,
          claimedAt: at(5),
        }),
        at(6)
      );

      const recovery = evaluateSessionWideRecovery({
        sessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: DEFAULT_BOOT_ID,
        storageReadStatus: "STORAGE_READ_OK",
        ownership: makeOwnership(),
        latch: null,
        latchPersistenceCertainty: "LATCH_STATE_VERIFIED",
        daemonReservation: null,
        claimHistoryCompleteness: "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES",
        expectedTotalSessionClaimCount: 3,
        authoritativeClaimIdInventory: [
          claimGen2.claim.claimId,
          claimGen5.claim.claimId,
          claimGen9.claim.claimId,
        ],
        claims: [claimGen2, claimGen5, claimGen9],
      });

      expect(recovery.code).toBe("SESSION_CLEAN_AND_OWNED_BY_CURRENT_BOOT");
      expect(recovery.newCapabilitiesPermitted).toBe(true);
      expect(recovery.newDispatchPermitted).toBe(true);
      expect(recovery.sessionLatchRequired).toBe(false);
    });

    it("R1-17: treats independent operationTypes sharing a targetResourceIdentity as separate generation sequences", () => {
      const sharedTarget = "container:hermes_shared_target_01";
      const runContainerGen5 = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({
          operationType: "RUN_CONTAINER",
          targetResourceIdentity: sharedTarget,
          resourceGeneration: 5,
          claimedAt: at(1),
        }),
        at(2)
      );
      const removeContainerGen2 = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({
          operationType: "REMOVE_CONTAINER",
          targetResourceIdentity: sharedTarget,
          resourceGeneration: 2,
          claimedAt: at(3),
        }),
        at(4)
      );

      const recovery = evaluateSessionWideRecovery({
        sessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: DEFAULT_BOOT_ID,
        storageReadStatus: "STORAGE_READ_OK",
        ownership: makeOwnership(),
        latch: null,
        latchPersistenceCertainty: "LATCH_STATE_VERIFIED",
        daemonReservation: null,
        claimHistoryCompleteness: "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES",
        expectedTotalSessionClaimCount: 2,
        authoritativeClaimIdInventory: [
          runContainerGen5.claim.claimId,
          removeContainerGen2.claim.claimId,
        ],
        claims: [runContainerGen5, removeContainerGen2],
      });

      expect(recovery.code).toBe("SESSION_CLEAN_AND_OWNED_BY_CURRENT_BOOT");
      expect(recovery.newCapabilitiesPermitted).toBe(true);
      expect(recovery.newDispatchPermitted).toBe(true);
      expect(recovery.sessionLatchRequired).toBe(false);
    });

    it("R1-18: fails closed on a truly incomplete recovery inventory using grounded authoritativeClaimIdInventory and reference checks", () => {
      const claim1 = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({ resourceGeneration: 2, claimedAt: at(1) }),
        at(2)
      );
      const missingClaimId = crypto.randomUUID();

      // 1. Authoritative inventory contains an ID missing from `claims`
      const missingFromInventory = evaluateSessionWideRecovery({
        sessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: DEFAULT_BOOT_ID,
        storageReadStatus: "STORAGE_READ_OK",
        ownership: makeOwnership(),
        latch: null,
        latchPersistenceCertainty: "LATCH_STATE_VERIFIED",
        daemonReservation: null,
        claimHistoryCompleteness: "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES",
        expectedTotalSessionClaimCount: 2,
        authoritativeClaimIdInventory: [claim1.claim.claimId, missingClaimId],
        claims: [claim1],
      });
      expect(missingFromInventory.code).toBe("TERMINAL_CLAIM_OMITTED_FROM_RECOVERY_MODEL");
      expect(missingFromInventory.newCapabilitiesPermitted).toBe(false);
      expect(missingFromInventory.sessionLatchRequired).toBe(true);

      // 2. Session latch references a triggeringClaimId omitted from `claims`
      const latchWithOmittedClaim = evaluateSessionWideRecovery({
        sessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: DEFAULT_BOOT_ID,
        storageReadStatus: "STORAGE_READ_OK",
        ownership: makeOwnership(),
        latch: makeSessionLatch(DEFAULT_SESSION_ID, missingClaimId),
        latchPersistenceCertainty: "LATCH_STATE_VERIFIED",
        daemonReservation: null,
        claimHistoryCompleteness: "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES",
        expectedTotalSessionClaimCount: 1,
        claims: [claim1],
      });
      expect(latchWithOmittedClaim.code).toBe("TERMINAL_CLAIM_OMITTED_FROM_RECOVERY_MODEL");
      expect(latchWithOmittedClaim.newCapabilitiesPermitted).toBe(false);
    });

    it("R1-19: executes initial session ownership registration with no prior row under the stable daemon anchor and withholds authority until read-back verification", () => {
      const lockCheck = validateInitialOwnershipRegistrationLockOrder(
        makeInitialOwnershipLockSteps()
      );
      expect(lockCheck.valid).toBe(true);

      const initialStage = evaluateInitialSessionOwnershipRegistration({
        sessionId: DEFAULT_SESSION_ID,
        daemonServerId: DEFAULT_DAEMON_ID,
        ownerBootId: DEFAULT_BOOT_ID,
        workerId: DEFAULT_WORKER_ID,
        registeredAt: at(0),
        existingOwnershipUnderDaemonLock: null,
        sessionLatch: null,
        lockSteps: makeInitialOwnershipLockSteps(),
      });

      expect(initialStage.accepted).toBe(true);
      if (!initialStage.accepted) {
        throw new Error("Expected initial ownership registration stage to succeed");
      }
      expect(initialStage.stage).toBe("INITIAL_INSERT_READY_AWAITING_READ_BACK");
      expect(initialStage.executionAuthorityGrantedBeforeReadBack).toBe(false);
      expect(initialStage.pendingRecordToInsert.commitVerification).toBe("COMMIT_UNVERIFIED");

      // Before read-back verification, commit acknowledged alone grants NO execution authority
      const ackOnlyReadBack = verifyInitialSessionOwnershipReadBack({
        expectedPendingRecord: initialStage.pendingRecordToInsert,
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: null,
      });
      expect(ackOnlyReadBack.status).toBe("OWNERSHIP_COMMIT_ACKNOWLEDGED_UNVERIFIED");
      expect(ackOnlyReadBack.executionAuthorityEligible).toBe(false);
      expect(ackOnlyReadBack.verifiedOwnership).toBeNull();

      // After post-commit read-back verification, ownership is upgraded to COMMITTED_AND_VERIFIED
      const verifiedReadBack = verifyInitialSessionOwnershipReadBack({
        expectedPendingRecord: initialStage.pendingRecordToInsert,
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          kind: "READ_OK",
          value: {
            ...initialStage.pendingRecordToInsert,
            commitVerification: "COMMITTED_AND_VERIFIED",
          },
        },
      });
      expect(verifiedReadBack.status).toBe("OWNERSHIP_COMMIT_READ_BACK_VERIFIED");
      expect(verifiedReadBack.executionAuthorityEligible).toBe(true);
      expect(verifiedReadBack.verifiedOwnership?.commitVerification).toBe(
        "COMMITTED_AND_VERIFIED"
      );
    });

    it("R1-20: fails closed on two conflicting simulated initial ownership registrations for the same session", () => {
      const firstStage = evaluateInitialSessionOwnershipRegistration({
        sessionId: DEFAULT_SESSION_ID,
        daemonServerId: DEFAULT_DAEMON_ID,
        ownerBootId: DEFAULT_BOOT_ID,
        workerId: DEFAULT_WORKER_ID,
        registeredAt: at(0),
        existingOwnershipUnderDaemonLock: null,
        sessionLatch: null,
        lockSteps: makeInitialOwnershipLockSteps(),
      });
      if (!firstStage.accepted) {
        throw new Error("Expected first initial registration to be accepted");
      }

      // Second concurrent registration under the daemon lock sees the first row
      const secondStageUnderLock = evaluateInitialSessionOwnershipRegistration({
        sessionId: DEFAULT_SESSION_ID,
        daemonServerId: DEFAULT_DAEMON_ID,
        ownerBootId: SECOND_BOOT_ID,
        workerId: SECOND_WORKER_ID,
        registeredAt: at(0),
        existingOwnershipUnderDaemonLock: firstStage.pendingRecordToInsert,
        sessionLatch: null,
        lockSteps: makeInitialOwnershipLockSteps(),
      });
      expect(secondStageUnderLock.accepted).toBe(false);
      if (!secondStageUnderLock.accepted) {
        expect(secondStageUnderLock.code).toBe("SESSION_OWNERSHIP_CONFLICT");
        expect(secondStageUnderLock.executionAuthorityGrantedBeforeReadBack).toBe(false);
        expect(secondStageUnderLock.historicalOwnership?.historicalOwnerBootId).toBe(
          DEFAULT_BOOT_ID
        );
      }

      // Or if two concurrent inserts raced to the unique constraint and the second observed conflict on read-back
      const secondLostRaceReadBack = verifyInitialSessionOwnershipReadBack({
        expectedPendingRecord: makeOwnership({
          ownerBootId: SECOND_BOOT_ID,
          workerId: SECOND_WORKER_ID,
          commitVerification: "COMMIT_UNVERIFIED",
        }),
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          kind: "READ_OK",
          value: makeOwnership({
            ownerBootId: DEFAULT_BOOT_ID,
            workerId: DEFAULT_WORKER_ID,
            commitVerification: "COMMITTED_AND_VERIFIED",
          }),
        },
      });
      expect(secondLostRaceReadBack.status).toBe("OWNERSHIP_COMMIT_CONFLICT_OBSERVED");
      expect(secondLostRaceReadBack.executionAuthorityEligible).toBe(false);
      expect(secondLostRaceReadBack.verifiedOwnership).toBeNull();
    });

    it("R1-21: rejects later session operations (claim admission, boundary entry, execution) when ownership registration is missing or unverified", () => {
      // 1. Subsequent operation trying to use the initial-insert anchor instead of COMMITTED_SESSION_OWNERSHIP_ROW
      const admissionWithInitialAnchor = evaluateCoordinatedClaimAdmission({
        candidate: makeCandidateClaim(),
        initialEventId: crypto.randomUUID(),
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        activeDaemonReservation: null,
        admissionSnapshot: makeEmptyAdmissionSnapshot(),
        lockSteps: [
          { level: "DAEMON", targetIdentity: DEFAULT_DAEMON_ID },
          {
            level: "SESSION",
            targetIdentity: DEFAULT_SESSION_ID,
            sessionAnchorKind:
              "INITIAL_SESSION_OWNERSHIP_UNIQUE_INSERT_UNDER_DAEMON_ANCHOR",
          },
          { level: "CLAIM", targetIdentity: "claim-lock" },
          { level: "RELATED_RECORDS", targetIdentity: "related-lock" },
        ],
      });
      expect(admissionWithInitialAnchor.accepted).toBe(false);
      if (!admissionWithInitialAnchor.accepted) {
        expect(admissionWithInitialAnchor.code).toBe("LOCK_ORDER_INVALID");
      }

      // 2. Boundary entry Gate A and Execution Gate B with unverified ownership
      const { admittedClaim, attempt, boundaryDecision, reservation, admissionEvent } =
        admitAndEnterBoundary();
      const unverifiedOwnership = makeOwnership({
        commitVerification: "COMMIT_UNVERIFIED",
      });

      const gateAUnverified = evaluateBoundaryPersistenceAuthorizationGate({
        claim: admittedClaim,
        ownership: unverifiedOwnership,
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        acceptedBoundaryTransitionDecision: boundaryDecision,
        decisionProducedAt: at(2),
        waitStartedAt: null,
        evaluatedAt: at(2),
        liveVerification: makeLiveVerification(
          admittedClaim,
          attempt.dispatchAttemptId,
          "BOUNDARY_PERSISTENCE_GATE"
        ),
      });
      expect(gateAUnverified.permitted).toBe(false);
      expect(gateAUnverified.failureCodes).toContain("OWNERSHIP_INVALID");

      const boundaryProof = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });

      const gateBUnverified = evaluateExternalExecutionAuthorizationGate({
        claimAfterBoundaryCommit: boundaryDecision.nextRecord,
        ownership: unverifiedOwnership,
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        activeDaemonReservation: reservation,
        boundaryCommitVerification: boundaryProof,
        boundaryCommittedAt: at(2),
        waitStartedAt: null,
        evaluatedAt: at(3),
        liveVerification: makeLiveVerification(
          boundaryDecision.nextRecord,
          attempt.dispatchAttemptId,
          "EXTERNAL_EXECUTION_GATE",
          { verifiedAt: at(3), revocationCheckedAt: at(3) }
        ),
      });
      expect(gateBUnverified.permitted).toBe(false);
      expect(gateBUnverified.failureCodes).toContain("OWNERSHIP_INVALID");
    });

    it("R1-22: rejects execution and admission for previously registered ownership from another process boot while permitting recovery-only inspection", () => {
      const priorBootOwnership = makeOwnership({ ownerBootId: DEFAULT_BOOT_ID });
      const completedClaim = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({ resourceGeneration: 2, claimedAt: at(1) }),
        at(2)
      );

      // Admission under SECOND_BOOT_ID is rejected
      const admission = evaluateCoordinatedClaimAdmission({
        candidate: makeCandidateClaim({ resourceGeneration: 3, claimedAt: at(5) }),
        initialEventId: crypto.randomUUID(),
        ownership: priorBootOwnership,
        currentProcessBootId: SECOND_BOOT_ID,
        activeDaemonReservation: null,
        admissionSnapshot: makeEmptyAdmissionSnapshot({
          sessionClaims: [completedClaim.claim],
        }),
        lockSteps: makeFullLockSteps(),
      });
      expect(admission.accepted).toBe(false);
      if (!admission.accepted) {
        expect(admission.code).toBe("OWNERSHIP_REJECTED");
      }

      // Session-wide recovery under SECOND_BOOT_ID classifies as SESSION_OWNED_BY_PRIOR_BOOT_RECOVERY_ONLY
      const recovery = evaluateSessionWideRecovery({
        sessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: SECOND_BOOT_ID,
        storageReadStatus: "STORAGE_READ_OK",
        ownership: priorBootOwnership,
        latch: null,
        latchPersistenceCertainty: "LATCH_STATE_VERIFIED",
        daemonReservation: null,
        claimHistoryCompleteness: "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES",
        expectedTotalSessionClaimCount: 1,
        authoritativeClaimIdInventory: [completedClaim.claim.claimId],
        claims: [completedClaim],
      });

      expect(recovery.code).toBe("SESSION_OWNED_BY_PRIOR_BOOT_RECOVERY_ONLY");
      expect(recovery.newCapabilitiesPermitted).toBe(false);
      expect(recovery.newDispatchPermitted).toBe(false);
      expect(recovery.ownershipTakeoverPermitted).toBe(false);
      expect(recovery.historicalOwnership?.historicalOwnerBootId).toBe(DEFAULT_BOOT_ID);
      expect(recovery.historicalOwnership?.currentProcessBootId).toBe(SECOND_BOOT_ID);
      expect(recovery.historicalOwnership?.executionAuthorityPermitted).toBe(false);
    });
  });

  describe("4. Additional Coordination Safety & End-to-End Verification", () => {
    it("prohibits external authorization verification under database locks and enforces Gate A + Gate B + reservation lifecycle", () => {
      const { admittedClaim, admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      expect(AUTHORIZATION_GATE_MAX_VERIFICATION_AGE_MS).toBe(5_000);
      expect(AUTHORIZATION_GATE_MAX_WAIT_DURATION_MS).toBe(5_000);

      const underDbLockDecision = evaluateBoundaryPersistenceAuthorizationGate({
        claim: admittedClaim,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        acceptedBoundaryTransitionDecision: boundaryDecision,
        decisionProducedAt: at(2),
        waitStartedAt: null,
        evaluatedAt: at(2),
        liveVerification: makeLiveVerification(
          admittedClaim,
          attempt.dispatchAttemptId,
          "BOUNDARY_PERSISTENCE_GATE",
          { verificationPerformedUnderDatabaseLock: true }
        ),
      });
      expect(underDbLockDecision.permitted).toBe(false);
      expect(underDbLockDecision.failureCodes).toContain(
        "EXTERNAL_VERIFICATION_UNDER_DB_LOCK_PROHIBITED"
      );

      const validGateA = evaluateBoundaryPersistenceAuthorizationGate({
        claim: admittedClaim,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        acceptedBoundaryTransitionDecision: boundaryDecision,
        decisionProducedAt: at(2),
        waitStartedAt: at(1),
        evaluatedAt: at(2),
        liveVerification: makeLiveVerification(
          admittedClaim,
          attempt.dispatchAttemptId,
          "BOUNDARY_PERSISTENCE_GATE",
          { verifiedAt: at(2), revocationCheckedAt: at(2) }
        ),
      });
      expect(validGateA.permitted).toBe(true);
      expect(validGateA.failureCodes).toEqual([]);

      const boundaryReadBack = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });
      expect(boundaryReadBack.status).toBe("POST_COMMIT_READ_BACK_VERIFIED");
      expect(boundaryReadBack.earlierCommitProven).toBe(true);

      const validGateB = evaluateExternalExecutionAuthorizationGate({
        claimAfterBoundaryCommit: boundaryDecision.nextRecord,
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        sessionLatch: null,
        activeDaemonReservation: reservation,
        boundaryCommitVerification: boundaryReadBack,
        boundaryCommittedAt: at(2),
        expectedBoundaryEventId: boundaryDecision.event.eventId,
        waitStartedAt: at(2),
        evaluatedAt: at(3),
        liveVerification: makeLiveVerification(
          boundaryDecision.nextRecord,
          attempt.dispatchAttemptId,
          "EXTERNAL_EXECUTION_GATE",
          { verifiedAt: at(3), revocationCheckedAt: at(3) }
        ),
      });
      expect(validGateB.permitted).toBe(true);
      expect(validGateB.failureCodes).toEqual([]);

      const successEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "POST_STATE_VERIFIED_SUCCESS",
        failureKind: null,
        rawExitCode: 0,
        rawStdoutDigest: sha256Hex("stdout"),
        sanitizedDiagnostic: "Volume created",
        postInspectionDigest: sha256Hex("inspect"),
        verifiedResourceId: "hermes_ev_vol_01",
        recordedAt: at(4),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };
      const succeededDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "SUCCEEDED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "DISPATCHER",
          details: "Completed",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: successEvidence,
        }
      );
      if (!succeededDecision.accepted) {
        throw new Error("Expected SUCCEEDED transition to succeed");
      }

      const releaseDecision = decideDaemonReservationRelease({
        currentReservation: reservation,
        claim: succeededDecision.nextRecord,
        events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
        outcomeEvidence: successEvidence,
        terminalCommitVerified: true,
        proposedReleaseReason: "POST_STATE_VERIFIED_TERMINAL_SETTLED",
        proposedReleasedAt: at(5),
      });
      expect(releaseDecision.accepted).toBe(true);
      if (releaseDecision.accepted) {
        expect(releaseDecision.releasedReservation.state).toBe("RELEASED");
        expect(releaseDecision.releasedReservation.releasedAt).toBe(at(5));
        expect(releaseDecision.releasedReservation.isExecutionCapability).toBe(false);
      }
    });

    it("distinguishes commit acknowledged, rollback, outcome unknown, and read unavailable during read-back verification", () => {
      const { boundaryDecision, attempt, reservation } = admitAndEnterBoundary();
      const expectedBundle: DurableExpectedCommitBundle = {
        claimId: boundaryDecision.nextRecord.claimId,
        expectedEventId: boundaryDecision.event.eventId,
        expectedSequence: 2,
        expectedFromStatus: "CLAIMED",
        expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
        expectedLockVersion: 2,
        expectedAttempt: attempt,
        expectedDaemonReservation: reservation,
        expectedOutcomeEvidence: null,
        expectedSessionLatchRequired: false,
      };

      const ackOnly = evaluateCommitReadBackVerification({
        expected: expectedBundle,
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: null,
      });
      expect(ackOnly.status).toBe("COMMIT_ACKNOWLEDGED_UNVERIFIED");
      expect(ackOnly.earlierCommitProven).toBe(false);
      expect(ackOnly.verifiedTransition).toBeNull();
      expect(ackOnly.sessionLatchRequired).toBe(true);

      const unknownCommit = evaluateCommitReadBackVerification({
        expected: expectedBundle,
        transportOutcome: "DRIVER_COMMIT_OUTCOME_UNKNOWN",
        postCommitReadBack: null,
      });
      expect(unknownCommit.status).toBe("COMMIT_OUTCOME_UNKNOWN");
      expect(unknownCommit.earlierCommitProven).toBe(false);
      expect(unknownCommit.verifiedTransition).toBeNull();
      expect(unknownCommit.sessionLatchRequired).toBe(true);

      const rollback = evaluateCommitReadBackVerification({
        expected: expectedBundle,
        transportOutcome: "DRIVER_CONFIRMED_ROLLBACK",
        postCommitReadBack: null,
      });
      expect(rollback.status).toBe("CONFIRMED_ROLLBACK");
      expect(rollback.earlierCommitProven).toBe(false);
      expect(rollback.verifiedTransition).toBeNull();

      const readUnavailable = evaluateCommitReadBackVerification({
        expected: expectedBundle,
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: { kind: "READ_UNAVAILABLE" },
          observedDaemonReservation: null,
        },
      });
      expect(readUnavailable.status).toBe("READ_UNAVAILABLE");
      expect(readUnavailable.earlierCommitProven).toBe(false);
      expect(readUnavailable.verifiedTransition).toBeNull();
      expect(readUnavailable.sessionLatchRequired).toBe(true);
    });
  });

  describe("5. R2 Audit Remediation Regressions (Section VII Items 1–22)", () => {
    it("R2-1: verifies an earlier UNCLAIMED -> CLAIMED admission after a valid later DISPATCH_BOUNDARY_ENTERED transition", () => {
      const { admittedClaim, admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const evalEarlierAdmission = evaluateCommitReadBackVerification({
        expected: {
          claimId: admittedClaim.claimId,
          expectedEventId: admissionEvent.eventId,
          expectedSequence: 1,
          expectedFromStatus: "UNCLAIMED",
          expectedToStatus: "CLAIMED",
          expectedLockVersion: 1,
          expectedAttempt: null,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });

      expect(evalEarlierAdmission.status).toBe("CONCURRENT_LATER_VALID_TRANSITION_OBSERVED");
      expect(evalEarlierAdmission.earlierCommitProven).toBe(true);
      expect(evalEarlierAdmission.verifiedTransition).toEqual({
        claimId: admittedClaim.claimId,
        sessionId: admittedClaim.sessionId,
        daemonServerId: admittedClaim.expectedDaemonServerId,
        eventId: admissionEvent.eventId,
        eventSequence: 1,
        resultingLockVersion: 1,
        fromStatus: "UNCLAIMED",
        toStatus: "CLAIMED",
        occurredAt: admissionEvent.occurredAt,
        dispatchAttemptId: null,
        daemonReservationId: null,
        boundaryEventId: null,
        verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
      });
    });

    it("R2-2: fails closed when expected admission is followed by a later boundary entry that is missing its persisted attempt", () => {
      const { admittedClaim, admissionEvent, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const res = evaluateCommitReadBackVerification({
        expected: {
          claimId: admittedClaim.claimId,
          expectedEventId: admissionEvent.eventId,
          expectedSequence: 1,
          expectedFromStatus: "UNCLAIMED",
          expectedToStatus: "CLAIMED",
          expectedLockVersion: 1,
          expectedAttempt: null,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt: null,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });

      expect(res.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(res.earlierCommitProven).toBe(false);
      expect(res.verifiedTransition).toBeNull();
      expect(res.sessionLatchRequired).toBe(true);
      expect(res.operatorReviewRequired).toBe(true);
    });

    it("R2-3: fails closed when expected admission is followed by a later boundary entry that is missing its daemon reservation", () => {
      const { admittedClaim, admissionEvent, attempt, boundaryDecision } =
        admitAndEnterBoundary();

      const res = evaluateCommitReadBackVerification({
        expected: {
          claimId: admittedClaim.claimId,
          expectedEventId: admissionEvent.eventId,
          expectedSequence: 1,
          expectedFromStatus: "UNCLAIMED",
          expectedToStatus: "CLAIMED",
          expectedLockVersion: 1,
          expectedAttempt: null,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: null,
        },
      });

      expect(res.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(res.earlierCommitProven).toBe(false);
      expect(res.verifiedTransition).toBeNull();
      expect(res.sessionLatchRequired).toBe(true);
      expect(res.operatorReviewRequired).toBe(true);
    });

    it("R2-4: fails closed when expected boundary is followed by a later SUCCEEDED state without outcome evidence", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const successEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "POST_STATE_VERIFIED_SUCCESS",
        failureKind: null,
        rawExitCode: 0,
        rawStdoutDigest: sha256Hex("stdout"),
        sanitizedDiagnostic: "Completed",
        postInspectionDigest: sha256Hex("inspect"),
        verifiedResourceId: "hermes_ev_vol_01",
        recordedAt: at(3),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const succeededDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "SUCCEEDED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "DISPATCHER",
          details: "Succeeded",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: successEvidence,
        }
      );
      if (!succeededDecision.accepted) {
        throw new Error("Expected SUCCEEDED transition to succeed");
      }

      const res = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: succeededDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });

      expect(res.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(res.earlierCommitProven).toBe(false);
      expect(res.verifiedTransition).toBeNull();
      expect(res.sessionLatchRequired).toBe(true);
      expect(res.operatorReviewRequired).toBe(true);
    });

    it("R2-5: fails closed when expected boundary is followed by OUTCOME_UNKNOWN (or post-uncertainty BLOCKED) without a persistent latch", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const unknownDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "OUTCOME_UNKNOWN",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "RECOVERY_RECONCILER",
          details: "Outcome unknown",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: null,
        }
      );
      if (!unknownDecision.accepted) {
        throw new Error("Expected OUTCOME_UNKNOWN transition to succeed");
      }

      const resUnknownMissingLatch = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: unknownDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, unknownDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });

      expect(resUnknownMissingLatch.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(resUnknownMissingLatch.earlierCommitProven).toBe(false);
      expect(resUnknownMissingLatch.verifiedTransition).toBeNull();
      expect(resUnknownMissingLatch.sessionLatchRequired).toBe(true);
      expect(resUnknownMissingLatch.operatorReviewRequired).toBe(true);

      // Even if the claim later transitioned OUTCOME_UNKNOWN -> BLOCKED, missing latch must still fail closed
      const blockedAfterUnknown = decideDurableClaimTransition(
        {
          current: unknownDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event, unknownDecision.event],
          sessionLatch: unknownDecision.latchToPersist,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "OUTCOME_UNKNOWN",
          expectedLockVersion: 3,
          targetStatus: "BLOCKED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(5),
          actor: "OPERATOR",
          details: "Blocked after uncertainty",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: null,
        }
      );
      if (!blockedAfterUnknown.accepted) {
        throw new Error("Expected BLOCKED transition to succeed");
      }

      const resBlockedMissingLatch = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: blockedAfterUnknown.nextRecord,
              events: [
                admissionEvent,
                boundaryDecision.event,
                unknownDecision.event,
                blockedAfterUnknown.event,
              ],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });

      expect(resBlockedMissingLatch.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(resBlockedMissingLatch.earlierCommitProven).toBe(false);
      expect(resBlockedMissingLatch.verifiedTransition).toBeNull();
    });

    it("R2-6: verifies expected boundary when followed by a valid settled terminal result", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const successEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "POST_STATE_VERIFIED_SUCCESS",
        failureKind: null,
        rawExitCode: 0,
        rawStdoutDigest: sha256Hex("stdout"),
        sanitizedDiagnostic: "Settled success",
        postInspectionDigest: sha256Hex("inspect"),
        verifiedResourceId: "hermes_ev_vol_01",
        recordedAt: at(3),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const succeededDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "SUCCEEDED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "DISPATCHER",
          details: "Succeeded",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: successEvidence,
        }
      );
      if (!succeededDecision.accepted) {
        throw new Error("Expected SUCCEEDED transition to succeed");
      }

      const releaseDecision = decideDaemonReservationRelease({
        currentReservation: reservation,
        claim: succeededDecision.nextRecord,
        events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
        outcomeEvidence: successEvidence,
        terminalCommitVerified: true,
        proposedReleaseReason: "POST_STATE_VERIFIED_TERMINAL_SETTLED",
        proposedReleasedAt: at(5),
      });
      if (!releaseDecision.accepted) {
        throw new Error("Expected reservation release to succeed");
      }

      const res = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: succeededDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: successEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: releaseDecision.releasedReservation,
        },
      });

      expect(res.status).toBe("CONCURRENT_LATER_VALID_TRANSITION_OBSERVED");
      expect(res.earlierCommitProven).toBe(true);
      expect(res.verifiedTransition?.toStatus).toBe("DISPATCH_BOUNDARY_ENTERED");
      expect(res.verifiedTransition?.dispatchAttemptId).toBe(attempt.dispatchAttemptId);
      expect(res.verifiedTransition?.daemonReservationId).toBe(reservation.reservationId);
    });

    it("R2-7: fails closed on terminal read-back when observedDaemonReservation belongs to another daemon", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const successEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "POST_STATE_VERIFIED_SUCCESS",
        failureKind: null,
        rawExitCode: 0,
        rawStdoutDigest: sha256Hex("stdout"),
        sanitizedDiagnostic: "Completed",
        postInspectionDigest: sha256Hex("inspect"),
        verifiedResourceId: "hermes_ev_vol_01",
        recordedAt: at(3),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const succeededDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "SUCCEEDED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "DISPATCHER",
          details: "Succeeded",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: successEvidence,
        }
      );
      if (!succeededDecision.accepted) {
        throw new Error("Expected SUCCEEDED transition to succeed");
      }

      const res = evaluateCommitReadBackVerification({
        expected: {
          claimId: succeededDecision.nextRecord.claimId,
          expectedEventId: succeededDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "SUCCEEDED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: successEvidence,
          expectedSessionLatchRequired: false,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: succeededDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: successEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: {
            ...reservation,
            daemonServerId: OTHER_DAEMON_ID,
          },
        },
      });

      expect(res.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(res.earlierCommitProven).toBe(false);
      expect(res.verifiedTransition).toBeNull();
    });

    it("R2-8: fails closed on terminal read-back when observedDaemonReservation belongs to another session", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const successEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "POST_STATE_VERIFIED_SUCCESS",
        failureKind: null,
        rawExitCode: 0,
        rawStdoutDigest: sha256Hex("stdout"),
        sanitizedDiagnostic: "Completed",
        postInspectionDigest: sha256Hex("inspect"),
        verifiedResourceId: "hermes_ev_vol_01",
        recordedAt: at(3),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const succeededDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "SUCCEEDED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "DISPATCHER",
          details: "Succeeded",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: successEvidence,
        }
      );
      if (!succeededDecision.accepted) {
        throw new Error("Expected SUCCEEDED transition to succeed");
      }

      const res = evaluateCommitReadBackVerification({
        expected: {
          claimId: succeededDecision.nextRecord.claimId,
          expectedEventId: succeededDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "SUCCEEDED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: successEvidence,
          expectedSessionLatchRequired: false,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: succeededDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: successEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: {
            ...reservation,
            sessionId: SECOND_SESSION_ID,
          },
        },
      });

      expect(res.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(res.earlierCommitProven).toBe(false);
      expect(res.verifiedTransition).toBeNull();
    });

    it("R2-9: fails closed on terminal read-back when observedDaemonReservation belongs to another ownerBootId", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const successEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "POST_STATE_VERIFIED_SUCCESS",
        failureKind: null,
        rawExitCode: 0,
        rawStdoutDigest: sha256Hex("stdout"),
        sanitizedDiagnostic: "Completed",
        postInspectionDigest: sha256Hex("inspect"),
        verifiedResourceId: "hermes_ev_vol_01",
        recordedAt: at(3),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const succeededDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "SUCCEEDED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "DISPATCHER",
          details: "Succeeded",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: successEvidence,
        }
      );
      if (!succeededDecision.accepted) {
        throw new Error("Expected SUCCEEDED transition to succeed");
      }

      const res = evaluateCommitReadBackVerification({
        expected: {
          claimId: succeededDecision.nextRecord.claimId,
          expectedEventId: succeededDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "SUCCEEDED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: successEvidence,
          expectedSessionLatchRequired: false,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: succeededDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: successEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: {
            ...reservation,
            ownerBootId: SECOND_BOOT_ID,
          },
        },
      });

      expect(res.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(res.earlierCommitProven).toBe(false);
      expect(res.verifiedTransition).toBeNull();
    });

    it("R2-10: fails closed when observedDaemonReservation is RELEASED on an unsettled BLOCKED claim", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const blockedDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "BLOCKED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "OPERATOR",
          details: "Blocked without settlement evidence",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: null,
        }
      );
      if (!blockedDecision.accepted) {
        throw new Error("Expected BLOCKED transition to succeed");
      }

      const res = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: blockedDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, blockedDecision.event],
              latch: blockedDecision.latchToPersist,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: {
            ...reservation,
            state: "RELEASED",
            releasedAt: at(5),
            releaseReason: "OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED",
          },
        },
      });

      expect(res.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(res.earlierCommitProven).toBe(false);
      expect(res.verifiedTransition).toBeNull();
    });

    it("R2-11: fails closed when observedDaemonReservation is RELEASED before the required terminalization timestamp", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const successEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "POST_STATE_VERIFIED_SUCCESS",
        failureKind: null,
        rawExitCode: 0,
        rawStdoutDigest: sha256Hex("stdout"),
        sanitizedDiagnostic: "Completed",
        postInspectionDigest: sha256Hex("inspect"),
        verifiedResourceId: "hermes_ev_vol_01",
        recordedAt: at(3),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const succeededDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "SUCCEEDED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(5),
          actor: "DISPATCHER",
          details: "Succeeded at t=5",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: successEvidence,
        }
      );
      if (!succeededDecision.accepted) {
        throw new Error("Expected SUCCEEDED transition to succeed");
      }

      const res = evaluateCommitReadBackVerification({
        expected: {
          claimId: succeededDecision.nextRecord.claimId,
          expectedEventId: succeededDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "SUCCEEDED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: successEvidence,
          expectedSessionLatchRequired: false,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: succeededDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: successEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: {
            ...reservation,
            state: "RELEASED",
            releasedAt: at(4), // precedes terminalizedAt = at(5)
            releaseReason: "POST_STATE_VERIFIED_TERMINAL_SETTLED",
          },
        },
      });

      expect(res.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(res.earlierCommitProven).toBe(false);
      expect(res.verifiedTransition).toBeNull();
    });

    it("R2-12: accepts a valid RELEASED daemon reservation after verified terminal settlement (both SUCCEEDED and operator-settled BLOCKED)", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const operatorSettledEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "OPERATOR_SETTLED",
        failureKind: null,
        rawExitCode: null,
        rawStdoutDigest: null,
        sanitizedDiagnostic: "Operator inspected daemon and settled post-boundary block",
        postInspectionDigest: sha256Hex("operator-inspect"),
        verifiedResourceId: null,
        recordedAt: at(4),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const blockedDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "BLOCKED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(5),
          actor: "OPERATOR",
          details: "Operator settled block",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: operatorSettledEvidence,
        }
      );
      if (!blockedDecision.accepted) {
        throw new Error("Expected operator-settled BLOCKED transition to succeed");
      }

      const releaseDecision = decideDaemonReservationRelease({
        currentReservation: reservation,
        claim: blockedDecision.nextRecord,
        events: [admissionEvent, boundaryDecision.event, blockedDecision.event],
        outcomeEvidence: operatorSettledEvidence,
        terminalCommitVerified: true,
        proposedReleaseReason: "OPERATOR_EXPLICIT_SETTLEMENT_VERIFIED",
        proposedReleasedAt: at(6),
      });
      if (!releaseDecision.accepted) {
        throw new Error("Expected operator-settled reservation release to succeed");
      }

      const res = evaluateCommitReadBackVerification({
        expected: {
          claimId: blockedDecision.nextRecord.claimId,
          expectedEventId: blockedDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "BLOCKED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: operatorSettledEvidence,
          expectedSessionLatchRequired: true,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: blockedDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, blockedDecision.event],
              latch: blockedDecision.latchToPersist,
              attempt,
              outcomeEvidence: operatorSettledEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: releaseDecision.releasedReservation,
        },
      });

      expect(res.status).toBe("POST_COMMIT_READ_BACK_VERIFIED");
      expect(res.earlierCommitProven).toBe(true);
      expect(res.verifiedTransition?.toStatus).toBe("BLOCKED");
    });

    it("R2-13: fails closed when SESSION anchor kind is missing (undefined) in regular lock validation", () => {
      const stepsMissingAnchorKind: readonly DurableLockAcquisitionStep[] = [
        { level: "DAEMON", targetIdentity: DEFAULT_DAEMON_ID },
        { level: "SESSION", targetIdentity: DEFAULT_SESSION_ID },
        { level: "CLAIM", targetIdentity: "claim-lock" },
        { level: "RELATED_RECORDS", targetIdentity: "related-lock" },
      ];

      const lockValidation = validateCoordinationLockOrder(stepsMissingAnchorKind);
      expect(lockValidation.valid).toBe(false);
      if (!lockValidation.valid) {
        expect(lockValidation.code).toBe(
          "COMMITTED_OWNERSHIP_ROW_REQUIRED_FOR_SUBSEQUENT_OPERATION"
        );
      }

      const admission = evaluateCoordinatedClaimAdmission({
        candidate: makeCandidateClaim(),
        initialEventId: crypto.randomUUID(),
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        activeDaemonReservation: null,
        admissionSnapshot: makeEmptyAdmissionSnapshot(),
        lockSteps: stepsMissingAnchorKind,
      });
      expect(admission.accepted).toBe(false);
      if (!admission.accepted) {
        expect(admission.code).toBe("LOCK_ORDER_INVALID");
      }
    });

    it("R2-14: fails closed when SESSION anchor kind is missing (undefined) in initial ownership registration", () => {
      const stepsMissingInitialAnchor: readonly DurableLockAcquisitionStep[] = [
        { level: "DAEMON", targetIdentity: DEFAULT_DAEMON_ID },
        { level: "SESSION", targetIdentity: DEFAULT_SESSION_ID },
      ];

      const lockValidation = validateInitialOwnershipRegistrationLockOrder(
        stepsMissingInitialAnchor
      );
      expect(lockValidation.valid).toBe(false);
      if (!lockValidation.valid) {
        expect(lockValidation.code).toBe("MISSING_LATCH_ROW_NOT_ADEQUATE_ANCHOR");
      }

      const initialReg = evaluateInitialSessionOwnershipRegistration({
        sessionId: DEFAULT_SESSION_ID,
        daemonServerId: DEFAULT_DAEMON_ID,
        ownerBootId: DEFAULT_BOOT_ID,
        workerId: DEFAULT_WORKER_ID,
        registeredAt: at(0),
        existingOwnershipUnderDaemonLock: null,
        sessionLatch: null,
        lockSteps: stepsMissingInitialAnchor,
      });
      expect(initialReg.accepted).toBe(false);
      if (!initialReg.accepted) {
        expect(initialReg.code).toBe("INITIAL_REGISTRATION_LOCK_ANCHOR_INVALID");
      }
    });

    it("R2-15: fails closed when DAEMON lock targetIdentity does not match the request daemonServerId", () => {
      const wrongDaemonInitialSteps: readonly DurableLockAcquisitionStep[] = [
        { level: "DAEMON", targetIdentity: OTHER_DAEMON_ID },
        {
          level: "SESSION",
          targetIdentity: DEFAULT_SESSION_ID,
          sessionAnchorKind:
            "INITIAL_SESSION_OWNERSHIP_UNIQUE_INSERT_UNDER_DAEMON_ANCHOR",
        },
      ];

      const initialReg = evaluateInitialSessionOwnershipRegistration({
        sessionId: DEFAULT_SESSION_ID,
        daemonServerId: DEFAULT_DAEMON_ID,
        ownerBootId: DEFAULT_BOOT_ID,
        workerId: DEFAULT_WORKER_ID,
        registeredAt: at(0),
        existingOwnershipUnderDaemonLock: null,
        sessionLatch: null,
        lockSteps: wrongDaemonInitialSteps,
      });
      expect(initialReg.accepted).toBe(false);
      if (!initialReg.accepted) {
        expect(initialReg.code).toBe("INITIAL_REGISTRATION_LOCK_ANCHOR_INVALID");
      }

      const wrongDaemonFullSteps: readonly DurableLockAcquisitionStep[] = [
        { level: "DAEMON", targetIdentity: OTHER_DAEMON_ID },
        {
          level: "SESSION",
          targetIdentity: DEFAULT_SESSION_ID,
          sessionAnchorKind: "COMMITTED_SESSION_OWNERSHIP_ROW",
        },
        { level: "CLAIM", targetIdentity: "claim-lock" },
        { level: "RELATED_RECORDS", targetIdentity: "related-lock" },
      ];

      const admission = evaluateCoordinatedClaimAdmission({
        candidate: makeCandidateClaim(),
        initialEventId: crypto.randomUUID(),
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        activeDaemonReservation: null,
        admissionSnapshot: makeEmptyAdmissionSnapshot(),
        lockSteps: wrongDaemonFullSteps,
      });
      expect(admission.accepted).toBe(false);
      if (!admission.accepted) {
        expect(admission.code).toBe("LOCK_ORDER_INVALID");
      }
    });

    it("R2-16: fails closed when SESSION lock targetIdentity does not match the request sessionId", () => {
      const wrongSessionInitialSteps: readonly DurableLockAcquisitionStep[] = [
        { level: "DAEMON", targetIdentity: DEFAULT_DAEMON_ID },
        {
          level: "SESSION",
          targetIdentity: SECOND_SESSION_ID,
          sessionAnchorKind:
            "INITIAL_SESSION_OWNERSHIP_UNIQUE_INSERT_UNDER_DAEMON_ANCHOR",
        },
      ];

      const initialReg = evaluateInitialSessionOwnershipRegistration({
        sessionId: DEFAULT_SESSION_ID,
        daemonServerId: DEFAULT_DAEMON_ID,
        ownerBootId: DEFAULT_BOOT_ID,
        workerId: DEFAULT_WORKER_ID,
        registeredAt: at(0),
        existingOwnershipUnderDaemonLock: null,
        sessionLatch: null,
        lockSteps: wrongSessionInitialSteps,
      });
      expect(initialReg.accepted).toBe(false);
      if (!initialReg.accepted) {
        expect(initialReg.code).toBe("INITIAL_REGISTRATION_LOCK_ANCHOR_INVALID");
      }

      const wrongSessionFullSteps: readonly DurableLockAcquisitionStep[] = [
        { level: "DAEMON", targetIdentity: DEFAULT_DAEMON_ID },
        {
          level: "SESSION",
          targetIdentity: SECOND_SESSION_ID,
          sessionAnchorKind: "COMMITTED_SESSION_OWNERSHIP_ROW",
        },
        { level: "CLAIM", targetIdentity: "claim-lock" },
        { level: "RELATED_RECORDS", targetIdentity: "related-lock" },
      ];

      const admission = evaluateCoordinatedClaimAdmission({
        candidate: makeCandidateClaim(),
        initialEventId: crypto.randomUUID(),
        ownership: makeOwnership(),
        currentProcessBootId: DEFAULT_BOOT_ID,
        activeDaemonReservation: null,
        admissionSnapshot: makeEmptyAdmissionSnapshot(),
        lockSteps: wrongSessionFullSteps,
      });
      expect(admission.accepted).toBe(false);
      if (!admission.accepted) {
        expect(admission.code).toBe("LOCK_ORDER_INVALID");
      }
    });

    it("R2-17: refuses to promote an observed COMMIT_UNVERIFIED ownership record in memory during initial ownership read-back", () => {
      const pendingRecord = makeOwnership({
        commitVerification: "COMMIT_UNVERIFIED",
      });

      const unverifiedObserved = verifyInitialSessionOwnershipReadBack({
        expectedPendingRecord: pendingRecord,
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          kind: "READ_OK",
          value: {
            ...pendingRecord,
            commitVerification: "COMMIT_UNVERIFIED",
          },
        },
      });
      expect(unverifiedObserved.status).toBe("OWNERSHIP_COMMIT_ACKNOWLEDGED_UNVERIFIED");
      expect(unverifiedObserved.executionAuthorityEligible).toBe(false);
      expect(unverifiedObserved.verifiedOwnership).toBeNull();
      expect(unverifiedObserved.verificationScope).toBe(
        "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY"
      );

      // Also reject if expectedPendingRecord already claims COMMITTED_AND_VERIFIED
      const preVerifiedExpected = verifyInitialSessionOwnershipReadBack({
        expectedPendingRecord: makeOwnership({
          commitVerification: "COMMITTED_AND_VERIFIED",
        }),
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          kind: "READ_OK",
          value: makeOwnership({
            commitVerification: "COMMITTED_AND_VERIFIED",
          }),
        },
      });
      expect(preVerifiedExpected.status).toBe("OWNERSHIP_READ_BACK_UNAVAILABLE_OR_UNKNOWN");
      expect(preVerifiedExpected.executionAuthorityEligible).toBe(false);
      expect(preVerifiedExpected.verifiedOwnership).toBeNull();
    });

    it("R2-18: verifies initial ownership read-back when expectedPendingRecord is COMMIT_UNVERIFIED and observed record is COMMITTED_AND_VERIFIED with matching identity", () => {
      const pendingRecord = makeOwnership({
        commitVerification: "COMMIT_UNVERIFIED",
      });
      const committedRecord = makeOwnership({
        commitVerification: "COMMITTED_AND_VERIFIED",
      });

      const res = verifyInitialSessionOwnershipReadBack({
        expectedPendingRecord: pendingRecord,
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          kind: "READ_OK",
          value: committedRecord,
        },
      });

      expect(res.status).toBe("OWNERSHIP_COMMIT_READ_BACK_VERIFIED");
      expect(res.executionAuthorityEligible).toBe(true);
      expect(res.verifiedOwnership).toEqual(committedRecord);
      expect(res.verificationScope).toBe(
        "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY"
      );
    });

    it("R2-19: classifies recovery model as SESSION_RECOVERY_INCONSISTENT when authoritativeClaimIdInventory has 2 IDs and expectedTotalSessionClaimCount is 3", () => {
      const claim1 = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({ resourceGeneration: 2, claimedAt: at(1) }),
        at(2)
      );
      const claim2 = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({ resourceGeneration: 5, claimedAt: at(3) }),
        at(4)
      );

      const recovery = evaluateSessionWideRecovery({
        sessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: DEFAULT_BOOT_ID,
        storageReadStatus: "STORAGE_READ_OK",
        ownership: makeOwnership(),
        latch: null,
        latchPersistenceCertainty: "LATCH_STATE_VERIFIED",
        daemonReservation: null,
        claimHistoryCompleteness: "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES",
        expectedTotalSessionClaimCount: 3,
        authoritativeClaimIdInventory: [claim1.claim.claimId, claim2.claim.claimId],
        claims: [claim1, claim2],
      });

      expect(recovery.code).toBe("SESSION_RECOVERY_INCONSISTENT");
      expect(recovery.newCapabilitiesPermitted).toBe(false);
      expect(recovery.newDispatchPermitted).toBe(false);
      expect(recovery.sessionLatchRequired).toBe(true);
      expect(recovery.operatorReviewRequired).toBe(true);
    });

    it("R2-20: classifies recovery model as TERMINAL_CLAIM_OMITTED_FROM_RECOVERY_MODEL when inventory is internally consistent (2 IDs, expectedTotal 2) but a terminal claim is omitted", () => {
      const claim1 = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({ resourceGeneration: 2, claimedAt: at(1) }),
        at(2)
      );
      const omittedTerminalClaim = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({ resourceGeneration: 5, claimedAt: at(3) }),
        at(4)
      );

      const recovery = evaluateSessionWideRecovery({
        sessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: DEFAULT_BOOT_ID,
        storageReadStatus: "STORAGE_READ_OK",
        ownership: makeOwnership(),
        latch: null,
        latchPersistenceCertainty: "LATCH_STATE_VERIFIED",
        daemonReservation: null,
        claimHistoryCompleteness: "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES",
        expectedTotalSessionClaimCount: 2,
        authoritativeClaimIdInventory: [
          claim1.claim.claimId,
          omittedTerminalClaim.claim.claimId,
        ],
        claims: [claim1],
      });

      expect(recovery.code).toBe("TERMINAL_CLAIM_OMITTED_FROM_RECOVERY_MODEL");
      expect(recovery.newCapabilitiesPermitted).toBe(false);
      expect(recovery.newDispatchPermitted).toBe(false);
      expect(recovery.sessionLatchRequired).toBe(true);
      expect(recovery.operatorReviewRequired).toBe(true);
    });

    it("R2-21: classifies recovery model as SESSION_RECOVERY_INCONSISTENT when authoritativeClaimIdInventory contains duplicate IDs", () => {
      const claim1 = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({ resourceGeneration: 2, claimedAt: at(1) }),
        at(2)
      );

      const recovery = evaluateSessionWideRecovery({
        sessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: DEFAULT_BOOT_ID,
        storageReadStatus: "STORAGE_READ_OK",
        ownership: makeOwnership(),
        latch: null,
        latchPersistenceCertainty: "LATCH_STATE_VERIFIED",
        daemonReservation: null,
        claimHistoryCompleteness: "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES",
        expectedTotalSessionClaimCount: 2,
        authoritativeClaimIdInventory: [claim1.claim.claimId, claim1.claim.claimId],
        claims: [claim1],
      });

      expect(recovery.code).toBe("SESSION_RECOVERY_INCONSISTENT");
      expect(recovery.newCapabilitiesPermitted).toBe(false);
      expect(recovery.newDispatchPermitted).toBe(false);
      expect(recovery.sessionLatchRequired).toBe(true);
    });

    it("R2-22: accepts a valid complete recovery inventory with legal generation gaps across multiple (sessionId, operationType, targetResourceIdentity) scopes", () => {
      const volGen2 = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({
          operationType: "CREATE_VOLUME",
          targetResourceIdentity: "volume:shared_target",
          resourceGeneration: 2,
          claimedAt: at(1),
        }),
        at(2)
      );
      const volGen5 = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({
          operationType: "CREATE_VOLUME",
          targetResourceIdentity: "volume:shared_target",
          resourceGeneration: 5,
          claimedAt: at(3),
        }),
        at(4)
      );
      const volGen9 = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({
          operationType: "CREATE_VOLUME",
          targetResourceIdentity: "volume:shared_target",
          resourceGeneration: 9,
          claimedAt: at(5),
        }),
        at(6)
      );
      const runContainerGen3 = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({
          operationType: "RUN_CONTAINER",
          targetResourceIdentity: "volume:shared_target",
          resourceGeneration: 3,
          claimedAt: at(7),
        }),
        at(8)
      );

      const recovery = evaluateSessionWideRecovery({
        sessionId: DEFAULT_SESSION_ID,
        expectedDaemonServerId: DEFAULT_DAEMON_ID,
        currentProcessBootId: DEFAULT_BOOT_ID,
        storageReadStatus: "STORAGE_READ_OK",
        ownership: makeOwnership(),
        latch: null,
        latchPersistenceCertainty: "LATCH_STATE_VERIFIED",
        daemonReservation: null,
        claimHistoryCompleteness: "COMPLETE_ACTIVE_AND_TERMINAL_HISTORIES",
        expectedTotalSessionClaimCount: 4,
        authoritativeClaimIdInventory: [
          volGen2.claim.claimId,
          volGen5.claim.claimId,
          volGen9.claim.claimId,
          runContainerGen3.claim.claimId,
        ],
        claims: [volGen2, volGen5, volGen9, runContainerGen3],
      });

      expect(recovery.code).toBe("SESSION_CLEAN_AND_OWNED_BY_CURRENT_BOOT");
      expect(recovery.newCapabilitiesPermitted).toBe(true);
      expect(recovery.newDispatchPermitted).toBe(true);
      expect(recovery.sessionLatchRequired).toBe(false);
      expect(recovery.operatorReviewRequired).toBe(false);
    });
  });

  describe("6. R3 Mandatory Independent Owner Binding Regressions (Section VI)", () => {
    it("R3-1: rejects SUCCEEDED read-back when observed owner differs and expected owner is omitted, and refuses to treat omitted expectation as self-validating", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const successEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "POST_STATE_VERIFIED_SUCCESS",
        failureKind: null,
        rawExitCode: 0,
        rawStdoutDigest: sha256Hex("stdout"),
        sanitizedDiagnostic: "Completed",
        postInspectionDigest: sha256Hex("inspect"),
        verifiedResourceId: "hermes_ev_vol_01",
        recordedAt: at(3),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const succeededDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "SUCCEEDED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "DISPATCHER",
          details: "Succeeded",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: successEvidence,
        }
      );
      if (!succeededDecision.accepted) {
        throw new Error("Expected SUCCEEDED transition to succeed");
      }

      // Reproduced defect: different observed ownerBootId + omitted expectedOwnerBootId & expectedDaemonReservation
      const mismatchedAndOmitted = evaluateCommitReadBackVerification({
        expected: {
          claimId: succeededDecision.nextRecord.claimId,
          expectedEventId: succeededDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "SUCCEEDED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: successEvidence,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: succeededDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: successEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: {
            ...reservation,
            ownerBootId: SECOND_BOOT_ID,
          },
        },
      });
      expect(mismatchedAndOmitted.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(mismatchedAndOmitted.earlierCommitProven).toBe(false);
      expect(mismatchedAndOmitted.verifiedTransition).toBeNull();
      expect(mismatchedAndOmitted.sessionLatchRequired).toBe(true);
      expect(mismatchedAndOmitted.operatorReviewRequired).toBe(true);

      // Even with DEFAULT_BOOT_ID in observed reservation, omitting both independent owner references must fail closed
      const matchingObservedButOmittedExpected = evaluateCommitReadBackVerification({
        expected: {
          claimId: succeededDecision.nextRecord.claimId,
          expectedEventId: succeededDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "SUCCEEDED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: successEvidence,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: succeededDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: successEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });
      expect(matchingObservedButOmittedExpected.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(matchingObservedButOmittedExpected.earlierCommitProven).toBe(false);
      expect(matchingObservedButOmittedExpected.verifiedTransition).toBeNull();
      expect(matchingObservedButOmittedExpected.sessionLatchRequired).toBe(true);
      expect(matchingObservedButOmittedExpected.operatorReviewRequired).toBe(true);
    });

    it("R3-2: accepts SUCCEEDED read-back with correct explicit expectedOwnerBootId and rejects when only observed ownerBootId changes", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const successEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "POST_STATE_VERIFIED_SUCCESS",
        failureKind: null,
        rawExitCode: 0,
        rawStdoutDigest: sha256Hex("stdout"),
        sanitizedDiagnostic: "Completed",
        postInspectionDigest: sha256Hex("inspect"),
        verifiedResourceId: "hermes_ev_vol_01",
        recordedAt: at(3),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const succeededDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "SUCCEEDED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "DISPATCHER",
          details: "Succeeded",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: successEvidence,
        }
      );
      if (!succeededDecision.accepted) {
        throw new Error("Expected SUCCEEDED transition to succeed");
      }

      const validRes = evaluateCommitReadBackVerification({
        expected: {
          claimId: succeededDecision.nextRecord.claimId,
          expectedEventId: succeededDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "SUCCEEDED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: successEvidence,
          expectedSessionLatchRequired: false,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: succeededDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: successEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });

      expect(validRes.status).toBe("POST_COMMIT_READ_BACK_VERIFIED");
      expect(validRes.earlierCommitProven).toBe(true);
      expect(validRes.verifiedTransition?.toStatus).toBe("SUCCEEDED");

      // Changing ONLY observedDaemonReservation.ownerBootId cannot manufacture a verified transition
      const tamperedObservedOwner = evaluateCommitReadBackVerification({
        expected: {
          claimId: succeededDecision.nextRecord.claimId,
          expectedEventId: succeededDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "SUCCEEDED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: successEvidence,
          expectedSessionLatchRequired: false,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: succeededDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: successEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: {
            ...reservation,
            ownerBootId: SECOND_BOOT_ID,
          },
        },
      });
      expect(tamperedObservedOwner.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(tamperedObservedOwner.earlierCommitProven).toBe(false);
      expect(tamperedObservedOwner.verifiedTransition).toBeNull();
      expect(tamperedObservedOwner.sessionLatchRequired).toBe(true);
      expect(tamperedObservedOwner.operatorReviewRequired).toBe(true);
    });

    it("R3-3: accepts SUCCEEDED read-back using complete matching independently expectedDaemonReservation with expectedOwnerBootId omitted, and rejects owner mismatch", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const successEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "POST_STATE_VERIFIED_SUCCESS",
        failureKind: null,
        rawExitCode: 0,
        rawStdoutDigest: sha256Hex("stdout"),
        sanitizedDiagnostic: "Completed",
        postInspectionDigest: sha256Hex("inspect"),
        verifiedResourceId: "hermes_ev_vol_01",
        recordedAt: at(3),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const succeededDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "SUCCEEDED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "DISPATCHER",
          details: "Succeeded",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: successEvidence,
        }
      );
      if (!succeededDecision.accepted) {
        throw new Error("Expected SUCCEEDED transition to succeed");
      }

      const validWithExpectedRes = evaluateCommitReadBackVerification({
        expected: {
          claimId: succeededDecision.nextRecord.claimId,
          expectedEventId: succeededDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "SUCCEEDED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: successEvidence,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: succeededDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: successEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });
      expect(validWithExpectedRes.status).toBe("POST_COMMIT_READ_BACK_VERIFIED");
      expect(validWithExpectedRes.earlierCommitProven).toBe(true);
      expect(validWithExpectedRes.verifiedTransition?.daemonReservationId).toBe(
        reservation.reservationId
      );

      const tamperedObservedResOwner = evaluateCommitReadBackVerification({
        expected: {
          claimId: succeededDecision.nextRecord.claimId,
          expectedEventId: succeededDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "SUCCEEDED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation,
          expectedOutcomeEvidence: successEvidence,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: succeededDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, succeededDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: successEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: {
            ...reservation,
            ownerBootId: SECOND_BOOT_ID,
          },
        },
      });
      expect(tamperedObservedResOwner.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(tamperedObservedResOwner.earlierCommitProven).toBe(false);
      expect(tamperedObservedResOwner.verifiedTransition).toBeNull();
    });

    it("R3-4: fails closed when explicit expectedOwnerBootId conflicts with expectedDaemonReservation.ownerBootId", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const conflictingOwnerRefs = evaluateCommitReadBackVerification({
        expected: {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedEventId: boundaryDecision.event.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          expectedAttempt: attempt,
          expectedDaemonReservation: reservation, // ownerBootId = DEFAULT_BOOT_ID
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
          expectedOwnerBootId: SECOND_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });

      expect(conflictingOwnerRefs.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(conflictingOwnerRefs.earlierCommitProven).toBe(false);
      expect(conflictingOwnerRefs.verifiedTransition).toBeNull();
      expect(conflictingOwnerRefs.sessionLatchRequired).toBe(true);
      expect(conflictingOwnerRefs.operatorReviewRequired).toBe(true);
    });

    it("R3-5: rejects earlier CLAIMED admission followed by later observed DISPATCH_BOUNDARY_ENTERED when owner expectation is omitted", () => {
      const { admittedClaim, admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      // Even if observed reservation owner is DEFAULT_BOOT_ID or SECOND_BOOT_ID,
      // omitting expectedOwnerBootId when later observed history crossed boundary must fail closed
      for (const observedOwner of [DEFAULT_BOOT_ID, SECOND_BOOT_ID]) {
        const res = evaluateCommitReadBackVerification({
          expected: {
            claimId: admittedClaim.claimId,
            expectedEventId: admissionEvent.eventId,
            expectedSequence: 1,
            expectedFromStatus: "UNCLAIMED",
            expectedToStatus: "CLAIMED",
            expectedLockVersion: 1,
            expectedAttempt: null,
            expectedDaemonReservation: null,
            expectedOutcomeEvidence: null,
            expectedSessionLatchRequired: false,
          },
          transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
          postCommitReadBack: {
            readResult: {
              kind: "READ_OK",
              value: {
                claim: boundaryDecision.nextRecord,
                events: [admissionEvent, boundaryDecision.event],
                latch: null,
                attempt,
                outcomeEvidence: null,
                commitCertainty: "COMMIT_VERIFIED",
              },
            },
            observedDaemonReservation: {
              ...reservation,
              ownerBootId: observedOwner,
            },
          },
        });

        expect(res.status).toBe("INCONSISTENT_RELATED_RECORDS");
        expect(res.earlierCommitProven).toBe(false);
        expect(res.verifiedTransition).toBeNull();
        expect(res.sessionLatchRequired).toBe(true);
        expect(res.operatorReviewRequired).toBe(true);
      }
    });

    it("R3-6: accepts earlier CLAIMED admission followed by later observed DISPATCH_BOUNDARY_ENTERED when independent owner binding matches, and rejects when only observed owner changes", () => {
      const { admittedClaim, admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const acceptedRes = evaluateCommitReadBackVerification({
        expected: {
          claimId: admittedClaim.claimId,
          expectedEventId: admissionEvent.eventId,
          expectedSequence: 1,
          expectedFromStatus: "UNCLAIMED",
          expectedToStatus: "CLAIMED",
          expectedLockVersion: 1,
          expectedAttempt: null,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });

      expect(acceptedRes.status).toBe("CONCURRENT_LATER_VALID_TRANSITION_OBSERVED");
      expect(acceptedRes.earlierCommitProven).toBe(true);
      expect(acceptedRes.verifiedTransition).toEqual({
        claimId: admittedClaim.claimId,
        sessionId: admittedClaim.sessionId,
        daemonServerId: admittedClaim.expectedDaemonServerId,
        eventId: admissionEvent.eventId,
        eventSequence: 1,
        resultingLockVersion: 1,
        fromStatus: "UNCLAIMED",
        toStatus: "CLAIMED",
        occurredAt: admissionEvent.occurredAt,
        dispatchAttemptId: null,
        daemonReservationId: null,
        boundaryEventId: null,
        verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
      });

      const tamperedRes = evaluateCommitReadBackVerification({
        expected: {
          claimId: admittedClaim.claimId,
          expectedEventId: admissionEvent.eventId,
          expectedSequence: 1,
          expectedFromStatus: "UNCLAIMED",
          expectedToStatus: "CLAIMED",
          expectedLockVersion: 1,
          expectedAttempt: null,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: boundaryDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event],
              latch: null,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: {
            ...reservation,
            ownerBootId: SECOND_BOOT_ID,
          },
        },
      });
      expect(tamperedRes.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(tamperedRes.earlierCommitProven).toBe(false);
      expect(tamperedRes.verifiedTransition).toBeNull();
    });

    it("R3-7: rejects OUTCOME_UNKNOWN read-back when owner expectation is omitted or observed owner mismatches, and accepts when explicit owner matches", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const unknownDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "OUTCOME_UNKNOWN",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(4),
          actor: "RECOVERY_RECONCILER",
          details: "Subprocess timed out",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: null,
        }
      );
      if (!unknownDecision.accepted) {
        throw new Error("Expected OUTCOME_UNKNOWN transition to succeed");
      }

      const omittedAndMismatched = evaluateCommitReadBackVerification({
        expected: {
          claimId: unknownDecision.nextRecord.claimId,
          expectedEventId: unknownDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "OUTCOME_UNKNOWN",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: true,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: unknownDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, unknownDecision.event],
              latch: unknownDecision.latchToPersist,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: {
            ...reservation,
            ownerBootId: SECOND_BOOT_ID,
          },
        },
      });
      expect(omittedAndMismatched.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(omittedAndMismatched.earlierCommitProven).toBe(false);
      expect(omittedAndMismatched.verifiedTransition).toBeNull();
      expect(omittedAndMismatched.sessionLatchRequired).toBe(true);
      expect(omittedAndMismatched.operatorReviewRequired).toBe(true);

      const validWithOwner = evaluateCommitReadBackVerification({
        expected: {
          claimId: unknownDecision.nextRecord.claimId,
          expectedEventId: unknownDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "OUTCOME_UNKNOWN",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: true,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: unknownDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, unknownDecision.event],
              latch: unknownDecision.latchToPersist,
              attempt,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: reservation,
        },
      });
      expect(validWithOwner.status).toBe("POST_COMMIT_READ_BACK_VERIFIED");
      expect(validWithOwner.earlierCommitProven).toBe(true);
      expect(validWithOwner.verifiedTransition?.toStatus).toBe("OUTCOME_UNKNOWN");
    });

    it("R3-8: rejects post-boundary BLOCKED and FAILED_CONFIRMED read-backs when owner expectation is omitted or observed owner mismatches", () => {
      const { admissionEvent, attempt, boundaryDecision, reservation } =
        admitAndEnterBoundary();

      const operatorSettledEvidence: DurableDispatchOutcomeEvidence = {
        claimId: boundaryDecision.nextRecord.claimId,
        dispatchAttemptId: attempt.dispatchAttemptId,
        category: "OPERATOR_SETTLED",
        failureKind: null,
        rawExitCode: null,
        rawStdoutDigest: null,
        sanitizedDiagnostic: "Operator settled after boundary",
        postInspectionDigest: sha256Hex("operator-inspect"),
        verifiedResourceId: null,
        recordedAt: at(4),
        mockDerived: true,
        physicalOutcomeAssertedByProducer: false,
      };

      const blockedDecision = decideDurableClaimTransition(
        {
          current: boundaryDecision.nextRecord,
          events: [admissionEvent, boundaryDecision.event],
          sessionLatch: null,
        },
        {
          claimId: boundaryDecision.nextRecord.claimId,
          expectedPreviousStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedLockVersion: 2,
          targetStatus: "BLOCKED",
          proposedEventId: crypto.randomUUID(),
          proposedAt: at(5),
          actor: "OPERATOR",
          details: "Settled block",
          attempt: null,
          authorizationRevalidation: null,
          preBoundaryAbsence: null,
          outcomeEvidence: operatorSettledEvidence,
        }
      );
      if (!blockedDecision.accepted) {
        throw new Error("Expected BLOCKED transition to succeed");
      }

      const blockedOmittedOwner = evaluateCommitReadBackVerification({
        expected: {
          claimId: blockedDecision.nextRecord.claimId,
          expectedEventId: blockedDecision.event.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "BLOCKED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: operatorSettledEvidence,
          expectedSessionLatchRequired: true,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: blockedDecision.nextRecord,
              events: [admissionEvent, boundaryDecision.event, blockedDecision.event],
              latch: blockedDecision.latchToPersist,
              attempt,
              outcomeEvidence: operatorSettledEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: {
            ...reservation,
            ownerBootId: SECOND_BOOT_ID,
          },
        },
      });
      expect(blockedOmittedOwner.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(blockedOmittedOwner.earlierCommitProven).toBe(false);
      expect(blockedOmittedOwner.verifiedTransition).toBeNull();
      expect(blockedOmittedOwner.sessionLatchRequired).toBe(true);
      expect(blockedOmittedOwner.operatorReviewRequired).toBe(true);

      // Post-boundary FAILED_CONFIRMED read-back (constructed structurally) with omitted/mismatched owner
      const failedPostBoundaryEvent: DurableDispatchTransitionEvent = {
        eventId: crypto.randomUUID(),
        claimId: boundaryDecision.nextRecord.claimId,
        sequence: 3,
        fromStatus: "DISPATCH_BOUNDARY_ENTERED",
        toStatus: "FAILED_CONFIRMED",
        occurredAt: at(5),
        resultingLockVersion: 3,
        attemptId: attempt.dispatchAttemptId,
        actor: "RECOVERY_RECONCILER",
        details: "Post-boundary failure read-back",
      };
      const failedPostBoundaryClaim: DurableDispatchClaimRecord = {
        ...boundaryDecision.nextRecord,
        status: "FAILED_CONFIRMED",
        lockVersion: 3,
        terminalizedAt: at(5),
      };

      const failedOmittedOwner = evaluateCommitReadBackVerification({
        expected: {
          claimId: failedPostBoundaryClaim.claimId,
          expectedEventId: failedPostBoundaryEvent.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "FAILED_CONFIRMED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: operatorSettledEvidence,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: failedPostBoundaryClaim,
              events: [
                admissionEvent,
                boundaryDecision.event,
                failedPostBoundaryEvent,
              ],
              latch: null,
              attempt,
              outcomeEvidence: operatorSettledEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: {
            ...reservation,
            ownerBootId: SECOND_BOOT_ID,
          },
        },
      });
      expect(failedOmittedOwner.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(failedOmittedOwner.earlierCommitProven).toBe(false);
      expect(failedOmittedOwner.verifiedTransition).toBeNull();
      expect(failedOmittedOwner.sessionLatchRequired).toBe(true);
      expect(failedOmittedOwner.operatorReviewRequired).toBe(true);

      const failedTamperedOwnerWithExpectation = evaluateCommitReadBackVerification({
        expected: {
          claimId: failedPostBoundaryClaim.claimId,
          expectedEventId: failedPostBoundaryEvent.eventId,
          expectedSequence: 3,
          expectedFromStatus: "DISPATCH_BOUNDARY_ENTERED",
          expectedToStatus: "FAILED_CONFIRMED",
          expectedLockVersion: 3,
          expectedAttempt: attempt,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: operatorSettledEvidence,
          expectedSessionLatchRequired: false,
          expectedOwnerBootId: DEFAULT_BOOT_ID,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: failedPostBoundaryClaim,
              events: [
                admissionEvent,
                boundaryDecision.event,
                failedPostBoundaryEvent,
              ],
              latch: null,
              attempt,
              outcomeEvidence: operatorSettledEvidence,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: {
            ...reservation,
            ownerBootId: SECOND_BOOT_ID,
          },
        },
      });
      expect(failedTamperedOwnerWithExpectation.status).toBe("INCONSISTENT_RELATED_RECORDS");
      expect(failedTamperedOwnerWithExpectation.earlierCommitProven).toBe(false);
      expect(failedTamperedOwnerWithExpectation.verifiedTransition).toBeNull();
    });

    it("R3-9: preserves pure pre-boundary admission and pre-boundary FAILED_CONFIRMED read-back without requiring owner binding when no boundary was entered", () => {
      const candidate = makeCandidateClaim();
      const adm = decideDurableClaimAdmission({
        candidate,
        initialEventId: crypto.randomUUID(),
        snapshot: makeEmptyAdmissionSnapshot(),
      });
      if (!adm.accepted) {
        throw new Error(`Expected admission to succeed: ${adm.code}`);
      }

      const preBoundaryAdmissionRes = evaluateCommitReadBackVerification({
        expected: {
          claimId: adm.record.claimId,
          expectedEventId: adm.initialEvent.eventId,
          expectedSequence: 1,
          expectedFromStatus: "UNCLAIMED",
          expectedToStatus: "CLAIMED",
          expectedLockVersion: 1,
          expectedAttempt: null,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: {
              claim: adm.record,
              events: [adm.initialEvent],
              latch: null,
              attempt: null,
              outcomeEvidence: null,
              commitCertainty: "COMMIT_VERIFIED",
            },
          },
          observedDaemonReservation: null,
        },
      });

      expect(preBoundaryAdmissionRes.status).toBe("POST_COMMIT_READ_BACK_VERIFIED");
      expect(preBoundaryAdmissionRes.earlierCommitProven).toBe(true);
      expect(preBoundaryAdmissionRes.verifiedTransition).toEqual({
        claimId: adm.record.claimId,
        sessionId: adm.record.sessionId,
        daemonServerId: adm.record.expectedDaemonServerId,
        eventId: adm.initialEvent.eventId,
        eventSequence: 1,
        resultingLockVersion: 1,
        fromStatus: "UNCLAIMED",
        toStatus: "CLAIMED",
        occurredAt: adm.initialEvent.occurredAt,
        dispatchAttemptId: null,
        daemonReservationId: null,
        boundaryEventId: null,
        verificationScope: "STRUCTURAL_READ_BACK_ONLY_NOT_PHYSICAL_POSTGRESQL_DURABILITY",
      });

      const preBoundaryFailedModel = makeTerminalPreBoundaryFailedReadModel(
        makeCandidateClaim({ resourceGeneration: 2 }),
        at(2)
      );
      const secondEvent = preBoundaryFailedModel.events[1];
      if (secondEvent === undefined) {
        throw new Error("Expected second event in pre-boundary failed read model");
      }

      const preBoundaryFailedRes = evaluateCommitReadBackVerification({
        expected: {
          claimId: preBoundaryFailedModel.claim.claimId,
          expectedEventId: secondEvent.eventId,
          expectedSequence: 2,
          expectedFromStatus: "CLAIMED",
          expectedToStatus: "FAILED_CONFIRMED",
          expectedLockVersion: 2,
          expectedAttempt: null,
          expectedDaemonReservation: null,
          expectedOutcomeEvidence: null,
          expectedSessionLatchRequired: false,
        },
        transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
        postCommitReadBack: {
          readResult: {
            kind: "READ_OK",
            value: preBoundaryFailedModel,
          },
          observedDaemonReservation: null,
        },
      });

      expect(preBoundaryFailedRes.status).toBe("POST_COMMIT_READ_BACK_VERIFIED");
      expect(preBoundaryFailedRes.earlierCommitProven).toBe(true);
      expect(preBoundaryFailedRes.verifiedTransition?.toStatus).toBe("FAILED_CONFIRMED");
    });
  });
});
