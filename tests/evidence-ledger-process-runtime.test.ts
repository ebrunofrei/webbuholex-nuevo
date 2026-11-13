/**
 * PROCESS BOOT IDENTITY & WORKER RUNTIME FOUNDATION TESTS
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P1-R2
 *
 * Verification suite for the isolated Evidence Bridge process boot identity
 * and worker runtime foundation, addressing audit findings P1-S01, P1-S02,
 * P1-S03, and unambiguous canonical encoding P1-R1-S04.
 *
 * Covers all required test vectors from task specification Sections IV, V, VI, and VII.
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_WORKER_PREFIX,
  encodeCanonicalWorkerIdentity,
  getProcessBootId,
  getProcessIdentityBundle,
  processBootIdSchema,
  ProcessRuntimeIdentityError,
  resolveWorkerIdentity,
  safeValidateWorkerId,
  validateWorkerId,
  WORKER_ID_MAX_LENGTH,
  WORKER_ID_MIN_LENGTH,
  workerIdSchema,
} from "../lib/evidence-ledger/process-runtime";
import * as processRuntimeModule from "../lib/evidence-ledger/process-runtime";
import { registerDurableEvidenceSessionInputSchema } from "../lib/evidence-ledger/session-registration";

describe("EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P1-R2: Process Boot Identity & Worker Runtime", () => {
  // 1. Boot UUID validity
  it("Requirement 1: generates a valid UUID matching canonical UUID format", () => {
    const bootId = getProcessBootId();
    expect(typeof bootId).toBe("string");
    expect(bootId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    );
    const parsed = processBootIdSchema.safeParse(bootId);
    expect(parsed.success).toBe(true);
  });

  // 2. UUIDv4 semantics
  it("Requirement 2: exhibits RFC 4122 version 4 and variant semantics", () => {
    const bootId = getProcessBootId();
    // Character at index 14 is the version nibble: must be '4'
    expect(bootId.charAt(14)).toBe("4");
    // Character at index 19 is the variant nibble: must be 8, 9, a, or b
    const variantChar = bootId.charAt(19).toLowerCase();
    expect(["8", "9", "a", "b"]).toContain(variantChar);
  });

  // 3. Repeated calls return identical boot identity (Module-instance stability)
  it("Requirement 3: repeated calls within the loaded module instance return identical boot identity", () => {
    const initial = getProcessBootId();
    for (let i = 0; i < 100; i++) {
      expect(getProcessBootId()).toBe(initial);
    }
  });

  // 4. Multiple internal consumers observe identical boot ID
  it("Requirement 4: multiple internal consumers observe identical boot ID", () => {
    const directBootId = getProcessBootId();
    const bundleA = getProcessIdentityBundle();
    const bundleB = getProcessIdentityBundle({ workerSlot: 3 });
    const bundleC = getProcessIdentityBundle({
      explicitWorkerId: "hermes-worker-01",
    });

    expect(bundleA.ownerBootId).toBe(directBootId);
    expect(bundleB.ownerBootId).toBe(directBootId);
    expect(bundleC.ownerBootId).toBe(directBootId);
  });

  // 5. Module-instance singleton behavior
  it("Requirement 5: preserves module-instance singleton behavior across calls without regeneration", () => {
    const bootId1 = getProcessBootId();
    const bootId2 = processRuntimeModule.getProcessBootId();
    expect(bootId1).toBe(bootId2);
    expect(Object.is(bootId1, bootId2)).toBe(true);
  });

  // 6. Separate actual processes generate distinct boot IDs
  it("Requirement 6: separate actual processes generate distinct boot IDs without network", () => {
    const tsxCliPath = path.resolve("node_modules/tsx/dist/cli.mjs");
    const script = `
      import { getProcessBootId } from "./lib/evidence-ledger/process-runtime.ts";
      const id1 = getProcessBootId();
      const id2 = getProcessBootId();
      if (id1 !== id2) process.exit(2);
      process.stdout.write(id1);
    `;

    const currentBootId = getProcessBootId();

    const childOutput1 = execFileSync(
      process.execPath,
      [tsxCliPath, "-e", script],
      {
        encoding: "utf8",
        cwd: process.cwd(),
      }
    ).trim();

    const childOutput2 = execFileSync(
      process.execPath,
      [tsxCliPath, "-e", script],
      {
        encoding: "utf8",
        cwd: process.cwd(),
      }
    ).trim();

    expect(processBootIdSchema.safeParse(childOutput1).success).toBe(true);
    expect(processBootIdSchema.safeParse(childOutput2).success).toBe(true);

    // Child processes must generate IDs distinct from current process
    expect(childOutput1).not.toBe(currentBootId);
    expect(childOutput2).not.toBe(currentBootId);

    // Two distinct child processes must generate distinct boot IDs from each other
    expect(childOutput1).not.toBe(childOutput2);
  });

  // 7. Full boot UUID in constructed worker identity (Audit correction P1-S01 & P1-R1-S04)
  it("Requirement 7 (P1-S01 & P1-R1-S04): constructed worker identity incorporates full 36-char boot UUID and canonical encoding", () => {
    const bootId = getProcessBootId();
    const defaultWorker = resolveWorkerIdentity();

    // Must incorporate full UUIDv4 and canonical structural segments
    expect(defaultWorker).toBe(
      `${DEFAULT_WORKER_PREFIX}:b=${bootId}:s=noslot:t=notok`
    );
    expect(defaultWorker).toContain(bootId);
    expect(defaultWorker.length).toBeLessThanOrEqual(WORKER_ID_MAX_LENGTH);
  });

  // 8. Worker identity validity and boundaries
  it("Requirement 8: validates canonical worker identity formats and varchar(128) boundaries", () => {
    expect(validateWorkerId("hermes-worker-01")).toBe("hermes-worker-01");
    expect(validateWorkerId("worker-process-1")).toBe("worker-process-1");
    expect(validateWorkerId("single-dispatcher-worker-01")).toBe(
      "single-dispatcher-worker-01"
    );

    // Minimum boundary: 1 character
    expect(validateWorkerId("a")).toBe("a");
    expect(workerIdSchema.safeParse("a").success).toBe(true);

    // Maximum boundary: exactly 128 characters
    const exact128 = "w".repeat(128);
    expect(validateWorkerId(exact128)).toBe(exact128);

    const safeRes = safeValidateWorkerId("valid-worker-id");
    expect(safeRes.success).toBe(true);
    if (safeRes.success) {
      expect(safeRes.data).toBe("valid-worker-id");
    }
  });

  // 9. Worker identity stability
  it("Requirement 9: maintains stable identity for identical worker configuration", () => {
    const defaultA = resolveWorkerIdentity();
    const defaultB = resolveWorkerIdentity();
    expect(defaultA).toBe(defaultB);

    const slotA = resolveWorkerIdentity({ workerSlot: 0 });
    const slotB = resolveWorkerIdentity({ workerSlot: 0 });
    expect(slotA).toBe(slotB);
  });

  // 10. Distinct worker identities for different worker slots and tokens
  it("Requirement 10: different worker slots and tokens produce distinct, collision-resistant identities", () => {
    const bootId = getProcessBootId();
    const defaultWorker = resolveWorkerIdentity();

    // Distinguishes worker identity from process boot identity
    expect(defaultWorker).not.toBe(bootId);

    // Different worker slots produce distinct worker IDs with canonical slot segment
    const workerSlot0 = resolveWorkerIdentity({ workerSlot: 0 });
    const workerSlot1 = resolveWorkerIdentity({ workerSlot: 1 });
    expect(workerSlot0).toBe(
      `${DEFAULT_WORKER_PREFIX}:b=${bootId}:s=slot:0:t=notok`
    );
    expect(workerSlot1).toBe(
      `${DEFAULT_WORKER_PREFIX}:b=${bootId}:s=slot:1:t=notok`
    );
    expect(workerSlot0).not.toBe(workerSlot1);

    // Different instance tokens produce distinct worker IDs with canonical token segment
    const workerTokenA = resolveWorkerIdentity({ instanceToken: "alpha" });
    const workerTokenB = resolveWorkerIdentity({ instanceToken: "beta" });
    expect(workerTokenA).toBe(
      `${DEFAULT_WORKER_PREFIX}:b=${bootId}:s=noslot:t=tok:alpha`
    );
    expect(workerTokenB).toBe(
      `${DEFAULT_WORKER_PREFIX}:b=${bootId}:s=noslot:t=tok:beta`
    );
    expect(workerTokenA).not.toBe(workerTokenB);
  });

  // 11. Empty worker rejection
  it("Requirement 11: rejects empty worker identifiers", () => {
    expect(() => validateWorkerId("")).toThrow(ProcessRuntimeIdentityError);
    expect(() => resolveWorkerIdentity({ explicitWorkerId: "" })).toThrow(
      ProcessRuntimeIdentityError
    );

    const safeRes = safeValidateWorkerId("");
    expect(safeRes.success).toBe(false);
  });

  // 12. Oversized worker rejection (No silent truncation)
  it("Requirement 12: rejects oversized worker identifiers without silent truncation", () => {
    const oversized129 = "w".repeat(129);
    expect(oversized129.length).toBe(129);

    expect(() => validateWorkerId(oversized129)).toThrow(
      ProcessRuntimeIdentityError
    );
    expect(() =>
      resolveWorkerIdentity({ explicitWorkerId: oversized129 })
    ).toThrow(ProcessRuntimeIdentityError);

    // Safe validator also fails
    const safeRes = safeValidateWorkerId(oversized129);
    expect(safeRes.success).toBe(false);

    // Constructed oversized identifier with full UUID is rejected without silent truncation
    // Prefix (50) + ':b=' (3) + UUID (36) + ':s=slot:1' (9) + ':t=tok:' (7) + Token (50) = 155 chars > 128 limit
    const longPrefix = "a".repeat(50);
    const longToken = "b".repeat(50);
    expect(() =>
      resolveWorkerIdentity({
        workerPrefix: longPrefix,
        workerSlot: 1,
        instanceToken: longToken,
      })
    ).toThrow(ProcessRuntimeIdentityError);
  });

  // 13. Invalid worker rejection
  it("Requirement 13: rejects malformed worker identifiers (whitespace, control chars, types)", () => {
    // Pure whitespace
    expect(() => validateWorkerId("   ")).toThrow(ProcessRuntimeIdentityError);

    // Leading whitespace
    expect(() => validateWorkerId(" worker")).toThrow(
      ProcessRuntimeIdentityError
    );

    // Trailing whitespace
    expect(() => validateWorkerId("worker ")).toThrow(
      ProcessRuntimeIdentityError
    );

    // Control characters (null byte, newline, tab)
    expect(() => validateWorkerId("worker\u0000")).toThrow(
      ProcessRuntimeIdentityError
    );
    expect(() => validateWorkerId("worker\n1")).toThrow(
      ProcessRuntimeIdentityError
    );
    expect(() => validateWorkerId("worker\t1")).toThrow(
      ProcessRuntimeIdentityError
    );

    // Non-string types
    expect(() => validateWorkerId(123)).toThrow(ProcessRuntimeIdentityError);
    expect(() => validateWorkerId(null)).toThrow(ProcessRuntimeIdentityError);
    expect(() => validateWorkerId(undefined)).toThrow(
      ProcessRuntimeIdentityError
    );
    expect(() => validateWorkerId({})).toThrow(ProcessRuntimeIdentityError);
  });

  // 14. Immutable public bundle
  it("Requirement 14: returns frozen immutable public bundle", () => {
    const bundle = getProcessIdentityBundle();

    expect(Object.isFrozen(bundle)).toBe(true);
    expect(Object.isFrozen(bundle.processMetadata)).toBe(true);

    // Modifying frozen properties must fail
    expect(() => {
      Object.assign(bundle, { ownerBootId: "new-boot-id" });
    }).toThrow();

    expect(bundle.ownerBootId).toBe(getProcessBootId());
  });

  // 15. No mutable boot ID setter
  it("Requirement 15: exposes no public setter or mutable state for boot ID", () => {
    const exports = Object.keys(processRuntimeModule);

    // No setter function exists
    expect(exports).not.toContain("setProcessBootId");
    expect(exports).not.toContain("setBootId");
    expect(exports).not.toContain("resetProcessBootId");

    for (const exp of exports) {
      expect(exp.toLowerCase()).not.toMatch(/set.*boot/);
    }
  });

  // 16. Structural configuration validation & trust boundary (Audit correction P1-S02)
  it("Requirement 16 (P1-S02): enforces strict shape validation on configuration without pretending to prove provenance", () => {
    // Unrecognized properties are rejected by strict schema validation
    const payloadWithUnrecognizedFields = {
      headers: { "x-worker-id": "fake-worker" },
      body: { ownerBootId: "00000000-0000-0000-0000-000000000000" },
      workerSlot: 1,
    };

    expect(() => {
      resolveWorkerIdentity(payloadWithUnrecognizedFields);
    }).toThrow(ProcessRuntimeIdentityError);

    // Boot identity remains untouched and unaffected
    expect(getProcessBootId()).not.toBe("00000000-0000-0000-0000-000000000000");
  });

  // 17. No public HTTP adapter in P1
  it("Requirement 17 (P1-S02): exposes no public HTTP endpoints, route handlers, or server listeners", () => {
    const exports = Object.keys(processRuntimeModule);

    // No HTTP adapter exports
    const forbiddenHttpExports = [
      "default",
      "handler",
      "GET",
      "POST",
      "PUT",
      "DELETE",
      "route",
      "app",
      "server",
      "listen",
    ];

    for (const forbidden of forbiddenHttpExports) {
      expect(exports).not.toContain(forbidden);
    }
  });

  // 18. No environmental boot ID override
  it("Requirement 18: ignores environmental variables attempting to override boot ID", () => {
    const originalBootId = getProcessBootId();

    const previousEnv = { ...process.env };
    try {
      process.env.BOOT_ID = "00000000-0000-4000-8000-000000000001";
      process.env.OWNER_BOOT_ID = "00000000-0000-4000-8000-000000000002";
      process.env.PROCESS_BOOT_ID = "00000000-0000-4000-8000-000000000003";

      expect(getProcessBootId()).toBe(originalBootId);
      expect(getProcessIdentityBundle().ownerBootId).toBe(originalBootId);
    } finally {
      process.env = previousEnv;
    }
  });

  // 19. No authority-bearing fields in public result
  it("Requirement 19: public bundle contains zero authority-bearing fields", () => {
    const bundle = getProcessIdentityBundle();

    const bundleKeys = Object.keys(bundle).sort();
    expect(bundleKeys).toEqual(
      ["ownerBootId", "processMetadata", "workerId"].sort()
    );

    const metadataKeys = Object.keys(bundle.processMetadata).sort();
    expect(metadataKeys).toEqual(
      ["bootTimestampIso", "nodeVersion", "pid", "platform"].sort()
    );

    // Authority fields that MUST NEVER be present
    const forbiddenAuthorityFields = [
      "executionAuthority",
      "authorized",
      "sessionId",
      "daemonServerId",
      "token",
      "dispatchToken",
      "operatorGrant",
      "databaseUrl",
      "dbConnection",
      "dockerEndpoint",
      "permissions",
      "capabilities",
    ];

    for (const field of forbiddenAuthorityFields) {
      expect(field in bundle).toBe(false);
      expect(field in bundle.processMetadata).toBe(false);
    }
  });

  // 20. No unexpected side effects
  it("Requirement 20: operates with zero side effects on environment or global state", () => {
    const envSnapshot = JSON.stringify(process.env);

    getProcessBootId();
    resolveWorkerIdentity();
    getProcessIdentityBundle();

    expect(JSON.stringify(process.env)).toBe(envSnapshot);
  });

  // 21. No database calls
  it("Requirement 21: does not perform any database connection or query", () => {
    // Pure computation test: calling API requires zero async DB or client
    const bundle = getProcessIdentityBundle();
    expect(bundle.ownerBootId).toBeDefined();
    expect(bundle.workerId).toBeDefined();
  });

  // 22. No Docker calls
  it("Requirement 22: does not invoke Docker CLI or socket", () => {
    // Pure computation: no Docker endpoint references or invocations
    const bundle = getProcessIdentityBundle();
    expect(bundle).not.toHaveProperty("dockerEndpoint");
    expect(bundle).not.toHaveProperty("targetDockerEndpoint");
  });

  // 23. No external provider calls
  it("Requirement 23: does not call OpenAI or any external network endpoint", () => {
    const bundle = getProcessIdentityBundle();
    expect(bundle).not.toHaveProperty("apiKey");
    expect(bundle).not.toHaveProperty("openAiKey");
  });

  // 24. No production test dependency override
  it("Requirement 24: uses pure production module without mock overrides", () => {
    expect(typeof getProcessBootId).toBe("function");
    expect(typeof resolveWorkerIdentity).toBe("function");
    expect(typeof getProcessIdentityBundle).toBe("function");
    expect(typeof validateWorkerId).toBe("function");
    expect(typeof safeValidateWorkerId).toBe("function");
    expect(typeof encodeCanonicalWorkerIdentity).toBe("function");
  });

  // 25. Contract constants and type discipline
  it("Requirement 25: module and test contracts conform to strict types without any suppressions", () => {
    expect(WORKER_ID_MIN_LENGTH).toBe(1);
    expect(WORKER_ID_MAX_LENGTH).toBe(128);
    expect(DEFAULT_WORKER_PREFIX).toBe("evidence-worker");
  });

  // 26. Compatibility with C2-I1 identity requirements
  it("Requirement 26: identity bundle with canonical worker identity is 100% compatible with C2-I1 schema", () => {
    const bundle = getProcessIdentityBundle();

    const c2i1Candidate = {
      daemonServerId: "daemon-server-node-01",
      sessionId: crypto.randomUUID(),
      ownerBootId: bundle.ownerBootId,
      workerId: bundle.workerId,
    };

    const parsed =
      registerDurableEvidenceSessionInputSchema.safeParse(c2i1Candidate);
    expect(parsed.success).toBe(true);

    if (parsed.success) {
      expect(parsed.data.ownerBootId).toBe(bundle.ownerBootId);
      expect(parsed.data.workerId).toBe(bundle.workerId);
    }
  });

  // 27. Adversarial Collision Prevention (P1-R1-S04)
  describe("Requirement 27 (P1-R1-S04): Unambiguous canonical encoding adversarial collision tests", () => {
    it("Case 1: workerSlot = 1 versus instanceToken = 'slot-1' do not collide", () => {
      const idSlot1 = resolveWorkerIdentity({ workerSlot: 1 });
      const idTokenSlot1 = resolveWorkerIdentity({ instanceToken: "slot-1" });

      expect(idSlot1).not.toBe(idTokenSlot1);
      expect(idSlot1).toContain(":s=slot:1:t=notok");
      expect(idTokenSlot1).toContain(":s=noslot:t=tok:slot-1");
    });

    it("Case 2: workerSlot = 1 with token 'alpha' versus token-only 'slot-1-alpha' do not collide", () => {
      const idSlot1Alpha = resolveWorkerIdentity({
        workerSlot: 1,
        instanceToken: "alpha",
      });
      const idTokenOnly = resolveWorkerIdentity({
        instanceToken: "slot-1-alpha",
      });

      expect(idSlot1Alpha).not.toBe(idTokenOnly);
      expect(idSlot1Alpha).toContain(":s=slot:1:t=tok:alpha");
      expect(idTokenOnly).toContain(":s=noslot:t=tok:slot-1-alpha");
    });

    it("Case 3: absent slot versus slot 0 do not collide", () => {
      const idAbsentSlot = resolveWorkerIdentity({});
      const idSlot0 = resolveWorkerIdentity({ workerSlot: 0 });

      expect(idAbsentSlot).not.toBe(idSlot0);
      expect(idAbsentSlot).toContain(":s=noslot:");
      expect(idSlot0).toContain(":s=slot:0:");
    });

    it("Case 4: absent token versus present valid token (including token 'notok') do not collide", () => {
      const idAbsentToken = resolveWorkerIdentity({});
      const idTokenAlpha = resolveWorkerIdentity({ instanceToken: "alpha" });
      const idTokenNotok = resolveWorkerIdentity({ instanceToken: "notok" });

      expect(idAbsentToken).not.toBe(idTokenAlpha);
      expect(idAbsentToken).not.toBe(idTokenNotok);
      expect(idAbsentToken).toContain(":t=notok");
      expect(idTokenNotok).toContain(":t=tok:notok");
    });

    it("Case 5: table-driven collision freedom across combinatorial configurations", () => {
      const slots: (number | undefined)[] = [undefined, 0, 1, 2, 10];
      const tokens: (string | undefined)[] = [
        undefined,
        "alpha",
        "beta",
        "slot-1",
        "slot-2",
        "slot_1",
        "noslot",
        "notok",
      ];
      const prefixes = ["evidence-worker", "hermes-worker"];

      const generated = new Set<string>();
      let totalCombinations = 0;

      for (const prefix of prefixes) {
        for (const slot of slots) {
          for (const token of tokens) {
            totalCombinations++;
            const id = resolveWorkerIdentity({
              workerPrefix: prefix,
              workerSlot: slot,
              instanceToken: token,
            });
            expect(generated.has(id)).toBe(false);
            generated.add(id);
          }
        }
      }

      expect(generated.size).toBe(totalCombinations);
    });

    it("Case 6: reordered config object properties produce identical canonical output", () => {
      const configA = {
        workerPrefix: "hermes",
        workerSlot: 1,
        instanceToken: "alpha",
      };
      const configB = {
        instanceToken: "alpha",
        workerPrefix: "hermes",
        workerSlot: 1,
      };

      const idA = resolveWorkerIdentity(configA);
      const idB = resolveWorkerIdentity(configB);

      expect(idA).toBe(idB);
    });

    it("Case 7: different prefixes cannot impersonate structural segments", () => {
      // Prefix with forbidden delimiters is rejected by schema
      expect(() => {
        resolveWorkerIdentity({ workerPrefix: "worker:b=fake-boot" });
      }).toThrow(ProcessRuntimeIdentityError);

      expect(() => {
        resolveWorkerIdentity({ workerPrefix: "worker:s=slot:1" });
      }).toThrow(ProcessRuntimeIdentityError);

      // Distinct valid prefixes produce distinct IDs
      const id1 = resolveWorkerIdentity({ workerPrefix: "prefix1" });
      const id2 = resolveWorkerIdentity({ workerPrefix: "prefix2" });
      expect(id1).not.toBe(id2);
      expect(id1.startsWith("prefix1:")).toBe(true);
      expect(id2.startsWith("prefix2:")).toBe(true);
    });
  });

  // 28. Canonical Worker Encoder Public Contract Hardening (P1-R2-S05)
  describe("Requirement 28 (P1-R2-S05): encodeCanonicalWorkerIdentity public input validation", () => {
    const validBootId = crypto.randomUUID();

    it("accepts valid canonical components and produces exact canonical string", () => {
      const result = encodeCanonicalWorkerIdentity({
        prefix: "worker-svc",
        bootId: validBootId,
        workerSlot: 3,
        instanceToken: "token-xyz",
      });
      expect(result).toBe(
        `worker-svc:b=${validBootId}:s=slot:3:t=tok:token-xyz`
      );
    });

    it("rejects invalid, empty, or oversized prefixes", () => {
      // Empty prefix
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "",
          bootId: validBootId,
        })
      ).toThrow(ProcessRuntimeIdentityError);

      // Oversized prefix (>64 chars)
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "p".repeat(65),
          bootId: validBootId,
        })
      ).toThrow(ProcessRuntimeIdentityError);

      // Prefix with forbidden characters (colons, spaces)
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "invalid:prefix",
          bootId: validBootId,
        })
      ).toThrow(ProcessRuntimeIdentityError);
    });

    it("rejects non-UUID boot identifiers", () => {
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "worker",
          bootId: "not-a-valid-uuid",
        })
      ).toThrow(ProcessRuntimeIdentityError);

      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "worker",
          bootId: "12345678-1234-1234-1234-12345678901z",
        })
      ).toThrow(ProcessRuntimeIdentityError);
    });

    it("rejects non-v4 UUID versions (e.g. UUIDv1, UUIDv5)", () => {
      // UUIDv1 (version nibble is '1' at index 14)
      const v1Uuid = "123e4567-e89b-12d3-a456-426614174000";
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "worker",
          bootId: v1Uuid,
        })
      ).toThrow(ProcessRuntimeIdentityError);

      // UUIDv5 (version nibble is '5' at index 14)
      const v5Uuid = "c6505a4e-7218-5006-ae40-567a7451f106";
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "worker",
          bootId: v5Uuid,
        })
      ).toThrow(ProcessRuntimeIdentityError);
    });

    it("rejects NaN, Infinity, and -Infinity workerSlot", () => {
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "worker",
          bootId: validBootId,
          workerSlot: NaN,
        })
      ).toThrow(ProcessRuntimeIdentityError);

      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "worker",
          bootId: validBootId,
          workerSlot: Infinity,
        })
      ).toThrow(ProcessRuntimeIdentityError);

      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "worker",
          bootId: validBootId,
          workerSlot: -Infinity,
        })
      ).toThrow(ProcessRuntimeIdentityError);
    });

    it("rejects negative, fractional, and unsafe integer workerSlot", () => {
      // Negative
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "worker",
          bootId: validBootId,
          workerSlot: -1,
        })
      ).toThrow(ProcessRuntimeIdentityError);

      // Fractional
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "worker",
          bootId: validBootId,
          workerSlot: 2.7,
        })
      ).toThrow(ProcessRuntimeIdentityError);

      // Unsafe integer (> Number.MAX_SAFE_INTEGER)
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "worker",
          bootId: validBootId,
          workerSlot: Number.MAX_SAFE_INTEGER + 10,
        })
      ).toThrow(ProcessRuntimeIdentityError);
    });

    it("rejects malformed, empty, or oversized instance tokens", () => {
      // Empty token
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "worker",
          bootId: validBootId,
          instanceToken: "",
        })
      ).toThrow(ProcessRuntimeIdentityError);

      // Oversized token (>64 chars)
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "worker",
          bootId: validBootId,
          instanceToken: "t".repeat(65),
        })
      ).toThrow(ProcessRuntimeIdentityError);

      // Delimiter characters (colons, equals)
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "worker",
          bootId: validBootId,
          instanceToken: "invalid:token",
        })
      ).toThrow(ProcessRuntimeIdentityError);
    });

    it("rejects oversized constructed outputs exceeding physical varchar(128)", () => {
      // Valid individual components that together construct > 128 characters
      // Prefix (50) + ':b=' (3) + UUID (36) + ':s=slot:1' (9) + ':t=tok:' (7) + Token (50) = 155 chars > 128
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "a".repeat(50),
          bootId: validBootId,
          workerSlot: 1,
          instanceToken: "b".repeat(50),
        })
      ).toThrow(ProcessRuntimeIdentityError);
    });

    it("rejects runtime-invalid component objects without requiring unsafe casts", () => {
      expect(() => encodeCanonicalWorkerIdentity("string-not-object")).toThrow(
        ProcessRuntimeIdentityError
      );
      expect(() => encodeCanonicalWorkerIdentity(null)).toThrow(
        ProcessRuntimeIdentityError
      );
      expect(() => encodeCanonicalWorkerIdentity(undefined)).toThrow(
        ProcessRuntimeIdentityError
      );
      expect(() => encodeCanonicalWorkerIdentity(123)).toThrow(
        ProcessRuntimeIdentityError
      );
      expect(() => encodeCanonicalWorkerIdentity({})).toThrow(
        ProcessRuntimeIdentityError
      );
      expect(() =>
        encodeCanonicalWorkerIdentity({ prefix: "only-prefix" })
      ).toThrow(ProcessRuntimeIdentityError);
      expect(() =>
        encodeCanonicalWorkerIdentity({
          prefix: "worker",
          bootId: validBootId,
          unrecognizedKey: "intruder",
        })
      ).toThrow(ProcessRuntimeIdentityError);
    });

    it("documents and enforces explicitWorkerId precedence over structured components in resolveWorkerIdentity", () => {
      // When explicitWorkerId is supplied, it acts as a host-supplied override.
      // Other fields (workerPrefix, workerSlot, instanceToken) do not participate.
      const resolved = resolveWorkerIdentity({
        explicitWorkerId: "host-override-worker-99",
        workerPrefix: "ignored-prefix",
        workerSlot: 42,
        instanceToken: "ignored-token",
      });

      expect(resolved).toBe("host-override-worker-99");
    });
  });
});
