/**
 * MOCK-ONLY OPERATOR AUTHORIZATION & IN-MEMORY DISPATCH CLAIM TESTS
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-E3-I2-P2-I2-P1-R3
 *
 * Verifies:
 * - Authorizer instance-bound session provenance
 * - Transition serialization and re-reading latest committed state
 * - Strict signed run identity binding and naming reconciliation
 * - Storage binding consistency on rollback vs permanent latch
 * - Controlled concurrency barriers (zero sleeps)
 * - Complete cryptographic negative test coverage
 * - Strict runtime scope schema rejection of unknown fields without type assertions
 *
 * ZERO UNSAFE TYPE CASTS. ZERO ESLINT SUPPRESSIONS.
 * RUNS ENTIRELY IN-MEMORY: ZERO SUBPROCESS SPAWNS, ZERO REAL DISK I/O.
 */

import crypto from "node:crypto";
import { describe, it, expect } from "vitest";
import {
  OperatorAuthorizer,
  OperatorAuthorizationError,
  InMemoryDispatchClaimLedger,
  LedgerStorageError,
  computeIdempotencyKey,
  canTransitionClaimStatus,
  deriveCanonicalTargetIdentity,
  extractRunSuffix,
  authorizedOperationScopeSchema,
  type AuthorizationSessionGrantPayload,
  type SignedAuthorizationSessionGrant,
  type OperatorTrustStore,
  type RevocationRegistry,
  type InMemoryDispatchClaimLedgerStorage,
  type DispatchClaim,
  type StorageWriteOutcome,
  type DispatchTransitionAuthority,
} from "./helpers/jurisprudence-evidence-operator-authorizer";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
} from "./helpers/jurisprudence-evidence-docker-controller";
import {
  EVIDENCE_TEST_ALLOWED_HOST,
  EVIDENCE_TEST_ALLOWED_PORT_NUM,
  EVIDENCE_TEST_ALLOWED_DATABASE,
  EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX,
  EVIDENCE_TEST_DOCKER_VOLUME_PREFIX,
} from "./helpers/jurisprudence-evidence-test-harness";

// =========================================================================
// TEST FIXTURES & EPHEMERAL IN-MEMORY KEY GENERATION
// =========================================================================

const VALID_RUN_ID = "run_evidence_20261110_abc123";
const VALID_CONTAINER_NAME = `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${VALID_RUN_ID}`;
const VALID_VOLUME_NAME = `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${VALID_RUN_ID}`;
const VALID_DAEMON_SERVER_ID = "7f9c2ba0-4e11-4d8a-9b2c-13579bdf0246";
const VALID_IMAGE_DIGEST =
  "sha256:31ba9c94a03ada9988f2bb493a22a75eef3a185884533e5cdbcd498ea835b08f";
const VALID_CONTAINER_ID_64 =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

interface TestKeyPair {
  readonly keyId: string;
  readonly publicKey: crypto.KeyObject;
  readonly privateKey: crypto.KeyObject;
  readonly publicKeyPem: string;
}

function generateEphemeralKeyPair(keyId: string = "test-operator-key-1"): TestKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const exported = publicKey.export({ type: "spki", format: "pem" });
  const publicKeyPem = typeof exported === "string" ? exported : exported.toString("utf8");
  return {
    keyId,
    publicKey,
    privateKey,
    publicKeyPem,
  };
}

function buildValidPayload(
  overrides?: Partial<AuthorizationSessionGrantPayload>
): AuthorizationSessionGrantPayload {
  const now = new Date();
  const issuedAt = now.toISOString();
  const provisioningExpiresAt = new Date(now.getTime() + 600000).toISOString(); // +10m
  const cleanupGracePeriodExpiresAt = new Date(now.getTime() + 1200000).toISOString(); // +20m

  return {
    schemaVersion: "2.0",
    ticketId: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    runId: VALID_RUN_ID,
    operatorIdentity: "operator:admin@buholex.internal",
    targetDaemonServerId: VALID_DAEMON_SERVER_ID,
    targetDockerContext: EXPECTED_DOCKER_CONTEXT,
    targetDockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
    targetImmutableImageDigest: VALID_IMAGE_DIGEST,
    targetHostIp: EVIDENCE_TEST_ALLOWED_HOST,
    targetHostPort: EVIDENCE_TEST_ALLOWED_PORT_NUM,
    targetDatabaseName: EVIDENCE_TEST_ALLOWED_DATABASE,
    permittedOperations: [
      "CREATE_VOLUME",
      "RUN_CONTAINER",
      "STOP_CONTAINER",
      "REMOVE_CONTAINER",
      "REMOVE_VOLUME",
      "PURGE_SECRETS",
    ],
    issuedAt,
    provisioningExpiresAt,
    cleanupGracePeriodExpiresAt,
    sessionNonce: crypto.randomBytes(32).toString("hex"),
    ...overrides,
  };
}

function createSignedGrant<T extends object>(
  payload: T,
  privateKey: crypto.KeyObject,
  keyId: string
): SignedAuthorizationSessionGrant {
  const payloadJson = JSON.stringify(payload);
  const signature = crypto.sign(null, Buffer.from(payloadJson, "utf8"), privateKey);
  return {
    payloadJson,
    keyId,
    signatureHex: signature.toString("hex"),
  };
}

// =========================================================================
// MOCK TRUST STORES, REGISTRIES, AND CONTROLLED STORAGE
// =========================================================================

class InMemoryTrustStore implements OperatorTrustStore {
  private readonly _keys = new Map<string, string | crypto.KeyObject>();

  setKey(keyId: string, key: string | crypto.KeyObject): void {
    this._keys.set(keyId, key);
  }

  getPublicKey(keyId: string): string | crypto.KeyObject | undefined {
    return this._keys.get(keyId);
  }
}

class InMemoryRevocationRegistry implements RevocationRegistry {
  private readonly _revoked = new Set<string>();

  revoke(id: string): void {
    this._revoked.add(id);
  }

  isRevoked(id: string): boolean {
    return this._revoked.has(id);
  }
}

interface Deferred<T = void> {
  readonly promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface StorageBarrierHandle {
  readonly waitUntilEntered: Promise<void>;
  readonly release: () => void;
}

class ConcurrentControlledStorage implements InMemoryDispatchClaimLedgerStorage {
  private _onEnterBarrier: (() => void) | undefined = undefined;
  private _releaseBarrier: Deferred<void> | undefined = undefined;
  private _failureOutcome: StorageWriteOutcome | undefined = undefined;
  private _inFlightCount = 0;
  readonly savedClaims: DispatchClaim[] = [];

  armBarrier(): StorageBarrierHandle {
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    this._onEnterBarrier = () => entered.resolve();
    this._releaseBarrier = release;
    return {
      waitUntilEntered: entered.promise,
      release: () => {
        this._onEnterBarrier = undefined;
        this._releaseBarrier = undefined;
        release.resolve();
      },
    };
  }

  get inFlightCount(): number {
    return this._inFlightCount;
  }

  setFailure(outcome: StorageWriteOutcome | undefined): void {
    this._failureOutcome = outcome;
  }

  async saveClaim(claim: DispatchClaim): Promise<void> {
    this._inFlightCount += 1;
    try {
      if (this._onEnterBarrier) {
        const notifyEntered = this._onEnterBarrier;
        this._onEnterBarrier = undefined;
        notifyEntered();
      }
      if (this._releaseBarrier) {
        await this._releaseBarrier.promise;
      }
      if (this._failureOutcome) {
        throw new LedgerStorageError(
          `Controlled storage failure: ${this._failureOutcome}`,
          this._failureOutcome
        );
      }
      this.savedClaims.push(claim);
    } finally {
      this._inFlightCount -= 1;
    }
  }

  getClaim(): undefined {
    return undefined;
  }

  getClaimByIdempotencyKey(): undefined {
    return undefined;
  }

  listClaimsBySession(): readonly DispatchClaim[] {
    return [];
  }
}

// =========================================================================
// MAIN TEST SUITE
// =========================================================================

describe("EVII-04-EVIDENCE-BRIDGE-E3-I2-P2-I2-P1-R4: Final Mock-Only Security Contract Closure", () => {
  // =========================================================================
  // SECTION I: INSTANCE-BOUND SESSION PROVENANCE
  // =========================================================================

  it("1. Session verified by authorizer A is rejected by authorizer B", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizerA = new OperatorAuthorizer({ trustStore });
    const authorizerB = new OperatorAuthorizer({ trustStore });

    const sessionA = await authorizerA.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    expect(authorizerA.isSessionAuthentic(sessionA)).toBe(true);
    expect(authorizerB.isSessionAuthentic(sessionA)).toBe(false);

    expect(() => authorizerB.assertSessionAuthentic(sessionA)).toThrowError(
      /UNTRUSTED_SESSION_PROVENANCE/
    );

    const ledgerB = new InMemoryDispatchClaimLedger(authorizerB);
    await expect(
      ledgerB.claimDispatch({
        session: sessionA,
        scope: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "UNTRUSTED_SESSION_PROVENANCE",
    });
  });

  it("2. Fabricated session object rejected by assertSessionAuthentic", () => {
    const trustStore = new InMemoryTrustStore();
    const authorizer = new OperatorAuthorizer({ trustStore });

    const fabricatedSession = {
      grant: buildValidPayload(),
      keyId: "fake-key",
      verifiedAt: new Date().toISOString(),
      isProvisioningValid: true,
      isCleanupValid: true,
      isRevoked: false,
    };

    expect(authorizer.isSessionAuthentic(fabricatedSession)).toBe(false);
    expect(() => authorizer.assertSessionAuthentic(fabricatedSession)).toThrowError(
      /UNTRUSTED_SESSION_PROVENANCE/
    );
  });

  it("3. Cloned verified session object rejected (WeakSet identity protection)", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const originalSession = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const clonedSession = { ...originalSession };

    expect(authorizer.isSessionAuthentic(originalSession)).toBe(true);
    expect(authorizer.isSessionAuthentic(clonedSession)).toBe(false);
    expect(() => authorizer.assertSessionAuthentic(clonedSession)).toThrowError(
      /UNTRUSTED_SESSION_PROVENANCE/
    );
  });

  // =========================================================================
  // SECTION II: SIGNED RUN BINDING & NAMING RECONCILIATION
  // =========================================================================

  it("4. Scope matching signed runId is admitted on first operation", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const result = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    expect(result.claim.status).toBe("CLAIMED");
    expect(result.claim.operation.targetResourceIdentity).toBe(`vol:${VALID_VOLUME_NAME}`);
  });

  it("5. Foreign volume suffix rejected on first operation against signed runId", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "CREATE_VOLUME",
          volumeName: "buholex_evidence_disposable_vol_foreign_suffix_999",
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "SCOPE_MISMATCH",
    });
  });

  it("6. Foreign container suffix rejected on RUN_CONTAINER against signed runId", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "RUN_CONTAINER",
          containerName: "buholex_evidence_disposable_foreign_container_888",
          volumeName: VALID_VOLUME_NAME,
          immutableImageDigest: VALID_IMAGE_DIGEST,
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "SCOPE_MISMATCH",
    });
  });

  it("7. Unknown extra field in scope rejected by strict runtime schema (zero casts)", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const untrustedScopeWithExtra = {
      operationType: "CREATE_VOLUME",
      volumeName: VALID_VOLUME_NAME,
      injectedForbiddenProperty: "malicious_payload",
    };

    await expect(
      ledger.claimDispatch({
        session,
        scope: untrustedScopeWithExtra,
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "SCOPE_MISMATCH",
    });
  });

  it("8. Control characters and path traversals in PURGE_SECRETS scope rejected", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "PURGE_SECRETS",
          secretDirectoryPath: "/var/run/secrets/../traversal",
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "SCOPE_MISMATCH",
    });

    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "PURGE_SECRETS",
          secretDirectoryPath: "/var/run/secrets/\x00nullbyte",
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "SCOPE_MISMATCH",
    });
  });

  // =========================================================================
  // SECTION III: REAL CONCURRENCY REGRESSIONS (CONTROLLED ASYNC BARRIERS)
  // =========================================================================

  it("9. Concurrency A-D: Overlapping transitions re-read committed state and prevent lost updates", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const storage = new ConcurrentControlledStorage();
    const ledger = new InMemoryDispatchClaimLedger(authorizer, storage);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const { claim, transitionAuthority } = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });
    expect(claim.status).toBe("CLAIMED");

    // Arm barrier on storage to hold the session mutex during Transition 1
    const barrier1 = storage.armBarrier();

    // Caller 1 starts transition to DISPATCH_BOUNDARY_ENTERED
    const t1Promise = ledger.transitionClaim(
      transitionAuthority,
      "DISPATCH_BOUNDARY_ENTERED",
      "T1 entering boundary"
    );

    // Wait for explicit reached-barrier signal (zero setTimeout sleeps)
    await barrier1.waitUntilEntered;
    expect(storage.inFlightCount).toBe(1);
    expect(ledger.activeMutexCount).toBe(1);
    expect(ledger.getQueuedOperationCount(session.grant.sessionId)).toBe(1);

    // Caller 2 initiates second transition to SUCCEEDED concurrently on same session and claim
    let t2Settled = false;
    const t2Promise = ledger
      .transitionClaim(transitionAuthority, "SUCCEEDED", "T2 succeeded")
      .finally(() => {
        t2Settled = true;
      });

    // Prove Caller 2 is queued on session mutex and pending
    expect(ledger.getQueuedOperationCount(session.grant.sessionId)).toBe(2);
    expect(t2Settled).toBe(false);
    expect(storage.inFlightCount).toBe(1);

    // Release barrier for Caller 1
    barrier1.release();

    const [t1Result, t2Result] = await Promise.all([t1Promise, t2Promise]);

    expect(t1Result.status).toBe("DISPATCH_BOUNDARY_ENTERED");
    expect(t2Result.status).toBe("SUCCEEDED");

    // Verify no lost history: contains UNCLAIMED->CLAIMED, CLAIMED->ENTERED, ENTERED->SUCCEEDED
    expect(t2Result.transitionHistory).toHaveLength(3);
    expect(t2Result.transitionHistory[0]?.toStatus).toBe("CLAIMED");
    expect(t2Result.transitionHistory[1]?.toStatus).toBe("DISPATCH_BOUNDARY_ENTERED");
    expect(t2Result.transitionHistory[2]?.toStatus).toBe("SUCCEEDED");

    // Verify mutex queue was completely released
    expect(ledger.activeMutexCount).toBe(0);
    expect(ledger.getQueuedOperationCount(session.grant.sessionId)).toBe(0);
    expect(storage.inFlightCount).toBe(0);
  });

  it("10. Concurrency A: Incompatible concurrent transition observes committed terminal status and rejects", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const storage = new ConcurrentControlledStorage();
    const ledger = new InMemoryDispatchClaimLedger(authorizer, storage);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const { transitionAuthority } = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    const barrier = storage.armBarrier();

    // Transition 1 transitions to FAILED_CONFIRMED (terminal)
    const t1Promise = ledger.transitionClaim(
      transitionAuthority,
      "FAILED_CONFIRMED",
      "Confirmed physical failure"
    );

    await barrier.waitUntilEntered;
    expect(storage.inFlightCount).toBe(1);
    expect(ledger.activeMutexCount).toBe(1);

    // Transition 2 attempts DISPATCH_BOUNDARY_ENTERED (incompatible from FAILED_CONFIRMED)
    let t2Settled = false;
    const t2Promise = ledger
      .transitionClaim(
        transitionAuthority,
        "DISPATCH_BOUNDARY_ENTERED",
        "Incompatible attempt"
      )
      .finally(() => {
        t2Settled = true;
      });

    expect(ledger.getQueuedOperationCount(session.grant.sessionId)).toBe(2);
    expect(t2Settled).toBe(false);

    barrier.release();

    const t1Result = await t1Promise;
    expect(t1Result.status).toBe("FAILED_CONFIRMED");

    await expect(t2Promise).rejects.toMatchObject({
      diagnosticCode: "ILLEGAL_CLAIM_TRANSITION",
    });

    expect(ledger.activeMutexCount).toBe(0);
    expect(ledger.getQueuedOperationCount(session.grant.sessionId)).toBe(0);
  });

  it("11. Concurrency E-F: Revocation occurring while admission is waiting rejects queued admission", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const registry = new InMemoryRevocationRegistry();

    const authorizer = new OperatorAuthorizer({
      trustStore,
      revocationRegistry: registry,
    });
    const storage = new ConcurrentControlledStorage();
    const ledger = new InMemoryDispatchClaimLedger(authorizer, storage);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const barrier = storage.armBarrier();

    // Claim 1 acquires session lock and pauses in storage
    const op1Promise = ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    await barrier.waitUntilEntered;
    expect(storage.inFlightCount).toBe(1);
    expect(ledger.activeMutexCount).toBe(1);

    // Claim 2 calls claimDispatch and waits behind active lock
    let op2Settled = false;
    const op2Promise = ledger
      .claimDispatch({
        session,
        scope: {
          operationType: "RUN_CONTAINER",
          containerName: VALID_CONTAINER_NAME,
          volumeName: VALID_VOLUME_NAME,
          immutableImageDigest: VALID_IMAGE_DIGEST,
        },
        resourceGeneration: 1,
      })
      .finally(() => {
        op2Settled = true;
      });

    expect(ledger.getQueuedOperationCount(session.grant.sessionId)).toBe(2);
    expect(op2Settled).toBe(false);

    // While Claim 1 holds lock and Claim 2 is waiting, ticket is revoked!
    registry.revoke(session.grant.ticketId);

    barrier.release();

    await op1Promise;

    // Operation 2 enters lock, evaluates revocation inside mutex, and rejects
    await expect(op2Promise).rejects.toMatchObject({
      diagnosticCode: "AUTHORIZATION_REVOKED",
    });

    expect(ledger.activeMutexCount).toBe(0);
    expect(ledger.getQueuedOperationCount(session.grant.sessionId)).toBe(0);
  });

  it("12. Concurrency G: Expiry occurring while admission is waiting rejects queued admission", async () => {
    let mockCurrentTime = new Date("2026-11-10T20:00:00.000Z");
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({
      trustStore,
      getNow: () => mockCurrentTime,
    });
    const storage = new ConcurrentControlledStorage();
    const ledger = new InMemoryDispatchClaimLedger(authorizer, storage);

    const payload = buildValidPayload({
      issuedAt: "2026-11-10T20:00:00.000Z",
      provisioningExpiresAt: "2026-11-10T20:05:00.000Z", // 5 min
      cleanupGracePeriodExpiresAt: "2026-11-10T20:20:00.000Z",
    });
    const session = await authorizer.verifySessionGrant(
      createSignedGrant(payload, keyPair.privateKey, keyPair.keyId)
    );

    const barrier = storage.armBarrier();

    const op1Promise = ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    await barrier.waitUntilEntered;
    expect(storage.inFlightCount).toBe(1);
    expect(ledger.activeMutexCount).toBe(1);

    // Queued admission call
    let op2Settled = false;
    const op2Promise = ledger
      .claimDispatch({
        session,
        scope: {
          operationType: "RUN_CONTAINER",
          containerName: VALID_CONTAINER_NAME,
          volumeName: VALID_VOLUME_NAME,
          immutableImageDigest: VALID_IMAGE_DIGEST,
        },
        resourceGeneration: 1,
      })
      .finally(() => {
        op2Settled = true;
      });

    expect(ledger.getQueuedOperationCount(session.grant.sessionId)).toBe(2);
    expect(op2Settled).toBe(false);

    // Advance clock past provisioning expiration while Operation 2 is waiting
    mockCurrentTime = new Date("2026-11-10T20:06:00.000Z");

    barrier.release();

    await op1Promise;

    // Operation 2 evaluates expiration inside mutex and rejects
    await expect(op2Promise).rejects.toMatchObject({
      diagnosticCode: "PROVISIONING_AUTHORIZATION_EXPIRED",
    });

    expect(ledger.activeMutexCount).toBe(0);
    expect(ledger.getQueuedOperationCount(session.grant.sessionId)).toBe(0);
  });

  it("13. Concurrency H: Uncertainty transition and subsequent admission are deterministically ordered", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const storage = new ConcurrentControlledStorage();
    const ledger = new InMemoryDispatchClaimLedger(authorizer, storage);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const { transitionAuthority } = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    const barrier = storage.armBarrier();

    // Transition 1 enters saveClaim and pauses
    const t1Promise = ledger.transitionClaim(
      transitionAuthority,
      "DISPATCH_BOUNDARY_ENTERED"
    );

    await barrier.waitUntilEntered;
    expect(storage.inFlightCount).toBe(1);
    expect(ledger.activeMutexCount).toBe(1);

    // Admission 2 queues behind session lock
    let op2Settled = false;
    const op2Promise = ledger
      .claimDispatch({
        session,
        scope: {
          operationType: "RUN_CONTAINER",
          containerName: VALID_CONTAINER_NAME,
          volumeName: VALID_VOLUME_NAME,
          immutableImageDigest: VALID_IMAGE_DIGEST,
        },
        resourceGeneration: 1,
      })
      .finally(() => {
        op2Settled = true;
      });

    expect(ledger.getQueuedOperationCount(session.grant.sessionId)).toBe(2);
    expect(op2Settled).toBe(false);

    // Storage fails with WRITE_OUTCOME_UNKNOWN for Transition 1
    storage.setFailure("WRITE_OUTCOME_UNKNOWN");
    barrier.release();

    await expect(t1Promise).rejects.toMatchObject({
      diagnosticCode: "STORAGE_WRITE_UNCERTAIN",
    });

    // Queued Admission 2 observes permanent uncertainty latch and fails closed
    await expect(op2Promise).rejects.toMatchObject({
      diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
    });

    expect(ledger.activeMutexCount).toBe(0);
    expect(ledger.getQueuedOperationCount(session.grant.sessionId)).toBe(0);
  });

  // =========================================================================
  // SECTION IV: STORAGE REGRESSIONS & BINDING CONSISTENCY
  // =========================================================================

  it("14. CONFIRMED_NOT_WRITTEN rolls back in-memory claim, idempotency key, and session suffix", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const storage = new ConcurrentControlledStorage();
    const ledger = new InMemoryDispatchClaimLedger(authorizer, storage);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    storage.setFailure("CONFIRMED_NOT_WRITTEN");

    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "STORAGE_ADAPTER_ERROR",
    });

    // Clear failure
    storage.setFailure(undefined);

    // Safe retry with same parameters succeeds because state was cleanly rolled back
    const retryResult = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    expect(retryResult.claim.status).toBe("CLAIMED");
  });

  it("15. WRITE_OUTCOME_UNKNOWN latches session permanently and blocks different claim ID and gen 2", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const storage = new ConcurrentControlledStorage();
    const ledger = new InMemoryDispatchClaimLedger(authorizer, storage);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    storage.setFailure("WRITE_OUTCOME_UNKNOWN");

    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "STORAGE_WRITE_UNCERTAIN",
    });

    storage.setFailure(undefined);

    // Attempt with different claim ID is blocked
    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        resourceGeneration: 1,
        dispatchClaimId: crypto.randomUUID(),
      })
    ).rejects.toMatchObject({
      diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
    });

    // Attempt with generation 2 is blocked
    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        resourceGeneration: 2,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
    });
  });

  // =========================================================================
  // SECTION V: NON-FORGEABLE TRANSITION AUTHORITY
  // =========================================================================

  it("16. Rejection of transitions attempted without authentic transition authority", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const { claim } = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    // Forged authority object
    const forgedAuthority: DispatchTransitionAuthority = {
      claimId: claim.claimId,
      sessionId: session.grant.sessionId,
      ticketId: session.grant.ticketId,
    };

    await expect(
      ledger.transitionClaim(forgedAuthority, "DISPATCH_BOUNDARY_ENTERED")
    ).rejects.toMatchObject({
      diagnosticCode: "UNAUTHORIZED_TRANSITION_AUTHORITY",
    });
  });

  it("17. Rejection of transition authority from a different ledger instance", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger1 = new InMemoryDispatchClaimLedger(authorizer);
    const ledger2 = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const { transitionAuthority } = await ledger1.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    await expect(
      ledger2.transitionClaim(transitionAuthority, "DISPATCH_BOUNDARY_ENTERED")
    ).rejects.toMatchObject({
      diagnosticCode: "UNAUTHORIZED_TRANSITION_AUTHORITY",
    });
  });

  // =========================================================================
  // SECTION VI: RESTORED CRYPTOGRAPHIC NEGATIVE TEST COVERAGE
  // =========================================================================

  it("18. Tampered signed payload (1 byte altered) fails verification (SIGNATURE_VERIFICATION_FAILED)", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const authorizer = new OperatorAuthorizer({ trustStore });

    const grant = createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId);
    // Tamper JSON payload string
    const tamperedPayloadJson = grant.payloadJson.replace(VALID_DAEMON_SERVER_ID, "00000000-0000-0000-0000-000000000000");

    await expect(
      authorizer.verifySessionGrant({
        payloadJson: tamperedPayloadJson,
        keyId: grant.keyId,
        signatureHex: grant.signatureHex,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "SIGNATURE_VERIFICATION_FAILED",
    });
  });

  it("19. Tampered signature bytes fail verification (SIGNATURE_VERIFICATION_FAILED)", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const authorizer = new OperatorAuthorizer({ trustStore });

    const grant = createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId);
    const tamperedSig = "ff" + grant.signatureHex.slice(2);

    await expect(
      authorizer.verifySessionGrant({
        payloadJson: grant.payloadJson,
        keyId: grant.keyId,
        signatureHex: tamperedSig,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "SIGNATURE_VERIFICATION_FAILED",
    });
  });

  it("20. Signature created with Key A rejected by trust store containing Key B", async () => {
    const keyPairA = generateEphemeralKeyPair("key-operator-a");
    const keyPairB = generateEphemeralKeyPair("key-operator-b");
    const trustStore = new InMemoryTrustStore();
    // Key B registered under key-operator-a ID
    trustStore.setKey("key-operator-a", keyPairB.publicKey);
    const authorizer = new OperatorAuthorizer({ trustStore });

    const grant = createSignedGrant(buildValidPayload(), keyPairA.privateKey, "key-operator-a");

    await expect(authorizer.verifySessionGrant(grant)).rejects.toMatchObject({
      diagnosticCode: "SIGNATURE_VERIFICATION_FAILED",
    });
  });

  it("21. Unknown keyId rejected (UNTRUSTED_KEY_ID)", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    const authorizer = new OperatorAuthorizer({ trustStore });

    const grant = createSignedGrant(buildValidPayload(), keyPair.privateKey, "unregistered-key");

    await expect(authorizer.verifySessionGrant(grant)).rejects.toMatchObject({
      diagnosticCode: "UNTRUSTED_KEY_ID",
    });
  });

  it("22. Private key supplied as trusted public key rejected (PUBLIC_KEY_INVALID)", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    // Injected private key instead of public
    trustStore.setKey(keyPair.keyId, keyPair.privateKey);
    const authorizer = new OperatorAuthorizer({ trustStore });

    const grant = createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId);

    await expect(authorizer.verifySessionGrant(grant)).rejects.toMatchObject({
      diagnosticCode: "PUBLIC_KEY_INVALID",
    });
  });

  it("23. Malformed JSON payload fails schema validation (SCHEMA_VALIDATION_FAILED)", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const authorizer = new OperatorAuthorizer({ trustStore });

    const malformedJson = "{ not valid json";
    const sig = crypto.sign(null, Buffer.from(malformedJson, "utf8"), keyPair.privateKey);

    await expect(
      authorizer.verifySessionGrant({
        payloadJson: malformedJson,
        keyId: keyPair.keyId,
        signatureHex: sig.toString("hex"),
      })
    ).rejects.toMatchObject({
      diagnosticCode: "SCHEMA_VALIDATION_FAILED",
    });
  });

  it("24. Wrong schema version rejected (SCHEMA_VALIDATION_FAILED)", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const authorizer = new OperatorAuthorizer({ trustStore });

    const payload = { ...buildValidPayload(), schemaVersion: "3.0" };
    const grant = createSignedGrant(payload, keyPair.privateKey, keyPair.keyId);

    await expect(authorizer.verifySessionGrant(grant)).rejects.toMatchObject({
      diagnosticCode: "SCHEMA_VALIDATION_FAILED",
    });
  });

  it("25. Unknown payload fields rejected by strict schema (SCHEMA_VALIDATION_FAILED)", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const authorizer = new OperatorAuthorizer({ trustStore });

    const payload = { ...buildValidPayload(), forbiddenExtraProperty: true };
    const grant = createSignedGrant(payload, keyPair.privateKey, keyPair.keyId);

    await expect(authorizer.verifySessionGrant(grant)).rejects.toMatchObject({
      diagnosticCode: "SCHEMA_VALIDATION_FAILED",
    });
  });

  it("26. Duplicate operations in permittedOperations rejected", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const authorizer = new OperatorAuthorizer({ trustStore });

    const payload = {
      ...buildValidPayload(),
      permittedOperations: ["CREATE_VOLUME", "CREATE_VOLUME"],
    };
    const grant = createSignedGrant(payload, keyPair.privateKey, keyPair.keyId);

    await expect(authorizer.verifySessionGrant(grant)).rejects.toMatchObject({
      diagnosticCode: "SCHEMA_VALIDATION_FAILED",
    });
  });

  it("27. Invalid Docker context or endpoint rejected", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const authorizer = new OperatorAuthorizer({ trustStore });

    const invalidContextPayload = { ...buildValidPayload(), targetDockerContext: "default" };
    await expect(
      authorizer.verifySessionGrant(createSignedGrant(invalidContextPayload, keyPair.privateKey, keyPair.keyId))
    ).rejects.toMatchObject({ diagnosticCode: "SCHEMA_VALIDATION_FAILED" });

    const invalidEndpointPayload = { ...buildValidPayload(), targetDockerEndpoint: "tcp://localhost:2375" };
    await expect(
      authorizer.verifySessionGrant(createSignedGrant(invalidEndpointPayload, keyPair.privateKey, keyPair.keyId))
    ).rejects.toMatchObject({ diagnosticCode: "SCHEMA_VALIDATION_FAILED" });
  });

  it("28. Invalid host, port, or database target rejected", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const authorizer = new OperatorAuthorizer({ trustStore });

    const invalidHost = { ...buildValidPayload(), targetHostIp: "192.168.1.100" };
    await expect(
      authorizer.verifySessionGrant(createSignedGrant(invalidHost, keyPair.privateKey, keyPair.keyId))
    ).rejects.toMatchObject({ diagnosticCode: "SCHEMA_VALIDATION_FAILED" });

    const invalidPort = { ...buildValidPayload(), targetHostPort: 5432 };
    await expect(
      authorizer.verifySessionGrant(createSignedGrant(invalidPort, keyPair.privateKey, keyPair.keyId))
    ).rejects.toMatchObject({ diagnosticCode: "SCHEMA_VALIDATION_FAILED" });

    const invalidDb = { ...buildValidPayload(), targetDatabaseName: "production_db" };
    await expect(
      authorizer.verifySessionGrant(createSignedGrant(invalidDb, keyPair.privateKey, keyPair.keyId))
    ).rejects.toMatchObject({ diagnosticCode: "SCHEMA_VALIDATION_FAILED" });
  });

  it("29. Mismatched image digest in scope rejected (SCOPE_MISMATCH)", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const mismatchedDigest = "sha256:" + "f".repeat(64);

    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "RUN_CONTAINER",
          containerName: VALID_CONTAINER_NAME,
          volumeName: VALID_VOLUME_NAME,
          immutableImageDigest: mismatchedDigest,
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "SCOPE_MISMATCH",
    });
  });

  it("30. Future issuance beyond clock skew tolerance (30s) rejected", async () => {
    const now = new Date("2026-11-10T20:00:00.000Z");
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const authorizer = new OperatorAuthorizer({
      trustStore,
      getNow: () => now,
    });

    // 35 seconds in the future (exceeds 30s skew tolerance)
    const futureIssuedAt = new Date(now.getTime() + 35000).toISOString();
    const payload = buildValidPayload({
      issuedAt: futureIssuedAt,
      provisioningExpiresAt: new Date(now.getTime() + 600000).toISOString(),
      cleanupGracePeriodExpiresAt: new Date(now.getTime() + 1200000).toISOString(),
    });

    await expect(
      authorizer.verifySessionGrant(createSignedGrant(payload, keyPair.privateKey, keyPair.keyId))
    ).rejects.toMatchObject({
      diagnosticCode: "TEMPORAL_VALIDATION_FAILED",
    });
  });

  it("31. Expired provisioning window blocks creation operations but allows cleanup", async () => {
    const now = new Date("2026-11-10T20:15:00.000Z"); // +15m past issuedAt
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const authorizer = new OperatorAuthorizer({
      trustStore,
      getNow: () => now,
    });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const payload = buildValidPayload({
      issuedAt: "2026-11-10T20:00:00.000Z",
      provisioningExpiresAt: "2026-11-10T20:10:00.000Z", // Expired at +10m
      cleanupGracePeriodExpiresAt: "2026-11-10T20:25:00.000Z", // Valid until +25m
    });

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(payload, keyPair.privateKey, keyPair.keyId)
    );

    // Creation op blocked
    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "PROVISIONING_AUTHORIZATION_EXPIRED",
    });

    // Cleanup op allowed
    const cleanupClaim = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "STOP_CONTAINER",
        containerId: VALID_CONTAINER_ID_64,
        containerName: VALID_CONTAINER_NAME,
      },
      resourceGeneration: 1,
    });
    expect(cleanupClaim.claim.status).toBe("CLAIMED");
  });

  it("32. Expired cleanup grace period (> 25m) blocks all operations", async () => {
    let now = new Date("2026-11-10T20:20:00.000Z"); // Valid during grant verification
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const authorizer = new OperatorAuthorizer({
      trustStore,
      getNow: () => now,
    });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const payload = buildValidPayload({
      issuedAt: "2026-11-10T20:00:00.000Z",
      provisioningExpiresAt: "2026-11-10T20:10:00.000Z",
      cleanupGracePeriodExpiresAt: "2026-11-10T20:25:00.000Z",
    });

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(payload, keyPair.privateKey, keyPair.keyId)
    );

    // Advance clock past cleanup grace period (+26m)
    now = new Date("2026-11-10T20:26:00.000Z");

    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "REMOVE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "CLEANUP_AUTHORIZATION_EXPIRED",
    });
  });

  it("33. Excessive session TTL (> 25m) rejected during grant verification and construction", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const authorizer = new OperatorAuthorizer({ trustStore });

    const now = new Date();
    const payload = buildValidPayload({
      issuedAt: now.toISOString(),
      cleanupGracePeriodExpiresAt: new Date(now.getTime() + 1500001).toISOString(), // 25m + 1ms
    });

    await expect(
      authorizer.verifySessionGrant(createSignedGrant(payload, keyPair.privateKey, keyPair.keyId))
    ).rejects.toMatchObject({
      diagnosticCode: "TEMPORAL_VALIDATION_FAILED",
    });

    // Constructor configuration > 25m rejected
    expect(
      () => new OperatorAuthorizer({ trustStore, maxSessionTtlMs: 1500001 })
    ).toThrowError(/INVALID_POLICY_CONFIGURATION/);
  });

  it("34. Revoked ticket or revoked session rejected during verification", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const registry = new InMemoryRevocationRegistry();
    const authorizer = new OperatorAuthorizer({
      trustStore,
      revocationRegistry: registry,
    });

    const payload = buildValidPayload();
    registry.revoke(payload.ticketId);

    await expect(
      authorizer.verifySessionGrant(createSignedGrant(payload, keyPair.privateKey, keyPair.keyId))
    ).rejects.toMatchObject({
      diagnosticCode: "AUTHORIZATION_REVOKED",
    });
  });

  it("35. Frozen permission array cannot be mutated to elevate privileges", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);
    const authorizer = new OperatorAuthorizer({ trustStore });

    const payload = buildValidPayload({
      permittedOperations: ["CREATE_VOLUME"],
    });
    const session = await authorizer.verifySessionGrant(
      createSignedGrant(payload, keyPair.privateKey, keyPair.keyId)
    );

    expect(Object.isFrozen(session.grant)).toBe(true);
    expect(Object.isFrozen(session.grant.permittedOperations)).toBe(true);

    const ledger = new InMemoryDispatchClaimLedger(authorizer);
    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "RUN_CONTAINER",
          containerName: VALID_CONTAINER_NAME,
          volumeName: VALID_VOLUME_NAME,
          immutableImageDigest: VALID_IMAGE_DIGEST,
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "OPERATION_NOT_PERMITTED",
    });
  });

  it("36. Exact duplicate logical operation is rejected with DUPLICATE_LOGICAL_OPERATION_REJECTED (AT_MOST_ONCE_DISPATCH)", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const result1 = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    // Replay identical logical operation
    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "DUPLICATE_LOGICAL_OPERATION_REJECTED",
    });

    const storedClaim = await ledger.getClaim(result1.claim.claimId);
    expect(storedClaim?.claimId).toBe(result1.claim.claimId);
  });

  // =========================================================================
  // SECTION VII: PURE HELPER CONTRACTS & DIAGNOSTICS
  // =========================================================================

  it("37. State machine transitions strictly validated by canTransitionClaimStatus", () => {
    expect(canTransitionClaimStatus("UNCLAIMED", "CLAIMED")).toBe(true);
    expect(canTransitionClaimStatus("CLAIMED", "DISPATCH_BOUNDARY_ENTERED")).toBe(true);
    expect(canTransitionClaimStatus("CLAIMED", "FAILED_CONFIRMED")).toBe(true);
    expect(canTransitionClaimStatus("CLAIMED", "BLOCKED")).toBe(true);
    expect(canTransitionClaimStatus("CLAIMED", "SUCCEEDED")).toBe(false);

    expect(canTransitionClaimStatus("DISPATCH_BOUNDARY_ENTERED", "SUCCEEDED")).toBe(true);
    expect(canTransitionClaimStatus("DISPATCH_BOUNDARY_ENTERED", "FAILED_CONFIRMED")).toBe(true);
    expect(canTransitionClaimStatus("DISPATCH_BOUNDARY_ENTERED", "OUTCOME_UNKNOWN")).toBe(true);

    // Terminal and safety transitions
    expect(canTransitionClaimStatus("OUTCOME_UNKNOWN", "BLOCKED")).toBe(true);
    expect(canTransitionClaimStatus("OUTCOME_UNKNOWN", "SUCCEEDED")).toBe(false);
    expect(canTransitionClaimStatus("SUCCEEDED", "CLAIMED")).toBe(false);
    expect(canTransitionClaimStatus("FAILED_CONFIRMED", "SUCCEEDED")).toBe(false);
    expect(canTransitionClaimStatus("BLOCKED", "CLAIMED")).toBe(false);
  });

  it("38. deriveCanonicalTargetIdentity and extractRunSuffix return exact deterministic strings", () => {
    const volScope = {
      operationType: "CREATE_VOLUME" as const,
      volumeName: VALID_VOLUME_NAME,
    };
    expect(deriveCanonicalTargetIdentity(volScope)).toBe(`vol:${VALID_VOLUME_NAME}`);
    expect(extractRunSuffix(volScope)).toBe(VALID_RUN_ID);

    const containerScope = {
      operationType: "RUN_CONTAINER" as const,
      containerName: VALID_CONTAINER_NAME,
      volumeName: VALID_VOLUME_NAME,
      immutableImageDigest: VALID_IMAGE_DIGEST,
    };
    expect(deriveCanonicalTargetIdentity(containerScope)).toBe(
      `container:${VALID_CONTAINER_NAME}:${VALID_VOLUME_NAME}:${VALID_IMAGE_DIGEST}`
    );
    expect(extractRunSuffix(containerScope)).toBe(VALID_RUN_ID);

    const secretScope = {
      operationType: "PURGE_SECRETS" as const,
      secretDirectoryPath: "C:\\secrets\\evidence",
    };
    expect(deriveCanonicalTargetIdentity(secretScope)).toBe("secret:C:\\secrets\\evidence");
    expect(extractRunSuffix(secretScope)).toBeUndefined();
  });

  it("39. computeIdempotencyKey generates deterministic sha256 hex digest", () => {
    const key1 = computeIdempotencyKey("session-1", "CREATE_VOLUME", 1, "vol:vol-1");
    const key2 = computeIdempotencyKey("session-1", "CREATE_VOLUME", 1, "vol:vol-1");
    const keyDiff = computeIdempotencyKey("session-1", "CREATE_VOLUME", 2, "vol:vol-1");

    expect(key1).toBe(key2);
    expect(key1).toMatch(/^[a-f0-9]{64}$/);
    expect(key1).not.toBe(keyDiff);
  });

  it("40. OperatorAuthorizationError diagnostic code and schema parsing work as expected", () => {
    const err = new OperatorAuthorizationError("Test message", "TEST_CODE");
    expect(err.name).toBe("OperatorAuthorizationError");
    expect(err.diagnosticCode).toBe("TEST_CODE");
    expect(err.message).toBe("[TEST_CODE] Test message");

    const validParsed = authorizedOperationScopeSchema.safeParse({
      operationType: "CREATE_VOLUME",
      volumeName: VALID_VOLUME_NAME,
    });
    expect(validParsed.success).toBe(true);

    const invalidParsed = authorizedOperationScopeSchema.safeParse({
      operationType: "UNKNOWN_OP",
    });
    expect(invalidParsed.success).toBe(false);
  });

  // =========================================================================
  // SECTION VIII: R4 TARGETED SECURITY CLOSURE REGRESSIONS
  // =========================================================================

  it("41. OUTCOME_UNKNOWN -> BLOCKED administrative terminalization succeeds while keeping session permanently latched", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const storage = new ConcurrentControlledStorage();
    const ledger = new InMemoryDispatchClaimLedger(authorizer, storage);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const { transitionAuthority } = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    await ledger.transitionClaim(transitionAuthority, "DISPATCH_BOUNDARY_ENTERED");
    const uncertainClaim = await ledger.transitionClaim(
      transitionAuthority,
      "OUTCOME_UNKNOWN",
      "Timeout waiting for daemon response"
    );
    expect(uncertainClaim.status).toBe("OUTCOME_UNKNOWN");

    // Administrative terminalization OUTCOME_UNKNOWN -> BLOCKED is permitted under valid authority
    const blockedClaim = await ledger.transitionClaim(
      transitionAuthority,
      "BLOCKED",
      "Operator quarantined uncertain resource"
    );
    expect(blockedClaim.status).toBe("BLOCKED");
    expect(blockedClaim.transitionHistory).toHaveLength(4);
    expect(blockedClaim.transitionHistory[3]?.fromStatus).toBe("OUTCOME_UNKNOWN");
    expect(blockedClaim.transitionHistory[3]?.toStatus).toBe("BLOCKED");

    // Session latch is NEVER cleared: new dispatches and generation 2 remain permanently blocked
    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "RUN_CONTAINER",
          containerName: VALID_CONTAINER_NAME,
          volumeName: VALID_VOLUME_NAME,
          immutableImageDigest: VALID_IMAGE_DIGEST,
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
    });

    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        resourceGeneration: 2,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
    });
  });

  it("42. Uncertain claim rejects SUCCEEDED / FAILED_CONFIRMED and rejects unauthorized terminalization", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const { claim, transitionAuthority } = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    await ledger.transitionClaim(transitionAuthority, "DISPATCH_BOUNDARY_ENTERED");
    await ledger.transitionClaim(transitionAuthority, "OUTCOME_UNKNOWN");

    // Cannot transition uncertain operation to SUCCEEDED or FAILED_CONFIRMED
    await expect(
      ledger.transitionClaim(transitionAuthority, "SUCCEEDED")
    ).rejects.toMatchObject({
      diagnosticCode: "UNKNOWN_OUTCOME_RETRIAL_BLOCKED",
    });

    await expect(
      ledger.transitionClaim(transitionAuthority, "FAILED_CONFIRMED")
    ).rejects.toMatchObject({
      diagnosticCode: "UNKNOWN_OUTCOME_RETRIAL_BLOCKED",
    });

    // Unauthorized terminalization is rejected
    const forgedAuthority: DispatchTransitionAuthority = {
      claimId: claim.claimId,
      sessionId: session.grant.sessionId,
      ticketId: session.grant.ticketId,
    };
    await expect(
      ledger.transitionClaim(forgedAuthority, "BLOCKED")
    ).rejects.toMatchObject({
      diagnosticCode: "UNAUTHORIZED_TRANSITION_AUTHORITY",
    });
  });

  it("43. Syntactically valid arbitrary PURGE_SECRETS path is rejected fail-closed (SECRET_PATH_OWNERSHIP_UNVERIFIED)", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "PURGE_SECRETS",
          secretDirectoryPath: `C:\\buholex\\secrets\\${VALID_RUN_ID}`,
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "SECRET_PATH_OWNERSHIP_UNVERIFIED",
    });
  });

  it("44. Cloned transition authority and prototype-delegated authority are rejected by private WeakMap", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const { transitionAuthority } = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    expect(Object.isFrozen(transitionAuthority)).toBe(true);

    const shallowClone: DispatchTransitionAuthority = { ...transitionAuthority };
    await expect(
      ledger.transitionClaim(shallowClone, "DISPATCH_BOUNDARY_ENTERED")
    ).rejects.toMatchObject({
      diagnosticCode: "UNAUTHORIZED_TRANSITION_AUTHORITY",
    });

    const protoClone: DispatchTransitionAuthority = Object.create(transitionAuthority);
    await expect(
      ledger.transitionClaim(protoClone, "DISPATCH_BOUNDARY_ENTERED")
    ).rejects.toMatchObject({
      diagnosticCode: "UNAUTHORIZED_TRANSITION_AUTHORITY",
    });
  });

  it("45. Mutated authority fields and authority targeting another claim are rejected", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const claim1Result = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    // Complete claim 1 so a second claim can be admitted in the session
    await ledger.transitionClaim(
      claim1Result.transitionAuthority,
      "DISPATCH_BOUNDARY_ENTERED"
    );
    await ledger.transitionClaim(claim1Result.transitionAuthority, "SUCCEEDED");

    const claim2Result = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "RUN_CONTAINER",
        containerName: VALID_CONTAINER_NAME,
        volumeName: VALID_VOLUME_NAME,
        immutableImageDigest: VALID_IMAGE_DIGEST,
      },
      resourceGeneration: 1,
    });

    // 1. Direct property mutation is blocked by Object.freeze
    expect(
      Reflect.set(
        claim1Result.transitionAuthority,
        "claimId",
        claim2Result.claim.claimId
      )
    ).toBe(false);
    expect(claim1Result.transitionAuthority.claimId).toBe(claim1Result.claim.claimId);

    // 2. Overriding claimId via Object.defineProperty on prototype-delegated object is rejected
    const definedOverrideAuthority: DispatchTransitionAuthority = Object.defineProperty(
      Object.create(claim1Result.transitionAuthority),
      "claimId",
      {
        value: claim2Result.claim.claimId,
        enumerable: true,
      }
    );

    await expect(
      ledger.transitionClaim(definedOverrideAuthority, "DISPATCH_BOUNDARY_ENTERED")
    ).rejects.toMatchObject({
      diagnosticCode: "UNAUTHORIZED_TRANSITION_AUTHORITY",
    });

    // 3. Proxy intercepting claimId to target Claim 2 using Claim 1's authority is rejected
    const proxiedAuthority = new Proxy(claim1Result.transitionAuthority, {
      get(target, prop, receiver) {
        if (prop === "claimId") {
          return claim2Result.claim.claimId;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    await expect(
      ledger.transitionClaim(proxiedAuthority, "DISPATCH_BOUNDARY_ENTERED")
    ).rejects.toMatchObject({
      diagnosticCode: "UNAUTHORIZED_TRANSITION_AUTHORITY",
    });

    // Claim 2 remains untouched in CLAIMED state
    const untouchedClaim2 = await ledger.getClaim(claim2Result.claim.claimId);
    expect(untouchedClaim2?.status).toBe("CLAIMED");
  });

  // =========================================================================
  // SECTION IX: R4.1 DISPATCH-BOUNDARY TERMINAL BLOCK SAFETY INVARIANT
  // =========================================================================

  it("46. CLAIMED -> DISPATCH_BOUNDARY_ENTERED -> BLOCKED activates permanent session barrier against RUN_CONTAINER, generation 2, and new dispatchClaimId", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const { transitionAuthority } = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    // 1. Enter dispatch boundary then transition directly to BLOCKED without confirmed outcome
    await ledger.transitionClaim(transitionAuthority, "DISPATCH_BOUNDARY_ENTERED");
    const blockedAfterBoundary = await ledger.transitionClaim(
      transitionAuthority,
      "BLOCKED",
      "Emergency abort after boundary entry"
    );
    expect(blockedAfterBoundary.status).toBe("BLOCKED");
    expect(blockedAfterBoundary.transitionHistory).toHaveLength(3);
    expect(blockedAfterBoundary.transitionHistory[2]?.fromStatus).toBe("DISPATCH_BOUNDARY_ENTERED");
    expect(blockedAfterBoundary.transitionHistory[2]?.toStatus).toBe("BLOCKED");

    // 2. Subsequent RUN_CONTAINER claim in same session is rejected
    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "RUN_CONTAINER",
          containerName: VALID_CONTAINER_NAME,
          volumeName: VALID_VOLUME_NAME,
          immutableImageDigest: VALID_IMAGE_DIGEST,
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
    });

    // 3. Generation 2 claim cannot bypass the safety barrier
    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        resourceGeneration: 2,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
    });

    // 4. New dispatchClaimId cannot bypass the safety barrier
    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        resourceGeneration: 1,
        dispatchClaimId: crypto.randomUUID(),
      })
    ).rejects.toMatchObject({
      diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
    });
  });

  it("47. CLAIMED -> BLOCKED pre-dispatch transition remains distinct from post-boundary BLOCKED", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const ledger = new InMemoryDispatchClaimLedger(authorizer);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const { transitionAuthority } = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    // Pre-dispatch BLOCKED before DISPATCH_BOUNDARY_ENTERED
    const preDispatchBlocked = await ledger.transitionClaim(
      transitionAuthority,
      "BLOCKED",
      "Cancelled before entering dispatch boundary"
    );
    expect(preDispatchBlocked.status).toBe("BLOCKED");
    expect(preDispatchBlocked.transitionHistory).toHaveLength(2);
    expect(preDispatchBlocked.transitionHistory[1]?.fromStatus).toBe("CLAIMED");
    expect(preDispatchBlocked.transitionHistory[1]?.toStatus).toBe("BLOCKED");

    // Exact duplicate logical operation in generation 1 is still rejected by AT_MOST_ONCE_DISPATCH
    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "DUPLICATE_LOGICAL_OPERATION_REJECTED",
    });

    // Generation 2 is permitted because no physical dispatch boundary was ever entered
    const gen2Result = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 2,
    });
    expect(gen2Result.claim.status).toBe("CLAIMED");
  });

  it("48. CONFIRMED_NOT_WRITTEN during DISPATCH_BOUNDARY_ENTERED -> BLOCKED preserves conservative safety barrier", async () => {
    const keyPair = generateEphemeralKeyPair();
    const trustStore = new InMemoryTrustStore();
    trustStore.setKey(keyPair.keyId, keyPair.publicKey);

    const authorizer = new OperatorAuthorizer({ trustStore });
    const storage = new ConcurrentControlledStorage();
    const ledger = new InMemoryDispatchClaimLedger(authorizer, storage);

    const session = await authorizer.verifySessionGrant(
      createSignedGrant(buildValidPayload(), keyPair.privateKey, keyPair.keyId)
    );

    const { claim, transitionAuthority } = await ledger.claimDispatch({
      session,
      scope: {
        operationType: "CREATE_VOLUME",
        volumeName: VALID_VOLUME_NAME,
      },
      resourceGeneration: 1,
    });

    await ledger.transitionClaim(transitionAuthority, "DISPATCH_BOUNDARY_ENTERED");

    // Simulate CONFIRMED_NOT_WRITTEN when attempting to persist BLOCKED after boundary entry
    storage.setFailure("CONFIRMED_NOT_WRITTEN");
    await expect(
      ledger.transitionClaim(transitionAuthority, "BLOCKED")
    ).rejects.toMatchObject({
      diagnosticCode: "STORAGE_ADAPTER_ERROR",
    });

    storage.setFailure(undefined);

    // Claim rolled back to DISPATCH_BOUNDARY_ENTERED and session latch remains active
    const current = await ledger.getClaim(claim.claimId);
    expect(current?.status).toBe("DISPATCH_BOUNDARY_ENTERED");

    await expect(
      ledger.claimDispatch({
        session,
        scope: {
          operationType: "RUN_CONTAINER",
          containerName: VALID_CONTAINER_NAME,
          volumeName: VALID_VOLUME_NAME,
          immutableImageDigest: VALID_IMAGE_DIGEST,
        },
        resourceGeneration: 1,
      })
    ).rejects.toMatchObject({
      diagnosticCode: "PRIOR_UNKNOWN_OUTCOME_UNRESOLVED",
    });
  });
});
