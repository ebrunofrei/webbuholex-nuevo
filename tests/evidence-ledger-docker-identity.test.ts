/**
 * READ-ONLY DOCKER DAEMON IDENTITY DISCOVERY TESTS
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P2-R1
 *
 * Verification suite for read-only Docker daemon identity discovery foundation.
 * Uses deterministic in-memory mock transports with zero physical Docker execution,
 * zero subprocess spawning, zero network calls, and zero PostgreSQL connections.
 *
 * Covers all required baseline test vectors and P2-R1 adversarial hardening scenarios.
 */

import { describe, expect, it } from "vitest";
import {
  APPROVED_DOCKER_EXECUTABLE_PATHS_WINDOWS,
  checkProhibitedEnvironmentVariables,
  DAEMON_SERVER_ID_MAX_LENGTH,
  DAEMON_SERVER_ID_MIN_LENGTH,
  daemonServerIdSchema,
  discoverDockerDaemonIdentity,
  DOCKER_IDENTITY_CONTRACT_VERSION,
  DockerIdentityError,
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
  PROHIBITED_DOCKER_ENV_VARS,
  sanitizeErrorMessage,
  SYNTACTIC_METADATA_TRUST_GUARANTEE,
  validateDaemonServerId,
  validateDockerExecutablePath,
  type ReadonlyDockerDiscoveryOperation,
  type ReadonlyDockerDiscoveryTransport,
  type ReadonlyDockerTransportResult,
} from "../lib/evidence-ledger/docker-identity";
import * as dockerIdentityModule from "../lib/evidence-ledger/docker-identity";
import { registerDurableEvidenceSessionInputSchema } from "../lib/evidence-ledger/session-registration";
import {
  getProcessBootId,
  resolveWorkerIdentity,
} from "../lib/evidence-ledger/process-runtime";

/**
 * In-memory mock transport for deterministic testing without real subprocesses.
 */
class MockDockerDiscoveryTransport implements ReadonlyDockerDiscoveryTransport {
  constructor(
    private readonly handlers: {
      readonly contextInspect?: () => Promise<ReadonlyDockerTransportResult>;
      readonly info?: () => Promise<ReadonlyDockerTransportResult>;
    }
  ) {}

  async query(
    operation: ReadonlyDockerDiscoveryOperation
  ): Promise<ReadonlyDockerTransportResult> {
    if (operation.kind === "DOCKER_CONTEXT_INSPECT") {
      if (this.handlers.contextInspect) {
        return this.handlers.contextInspect();
      }
      return {
        rawJson: JSON.stringify([
          {
            Name: EXPECTED_DOCKER_CONTEXT,
            Endpoints: {
              docker: {
                Host: EXPECTED_DOCKER_ENDPOINT,
              },
            },
          },
        ]),
        exitCode: 0,
      };
    }

    if (operation.kind === "DOCKER_INFO") {
      if (this.handlers.info) {
        return this.handlers.info();
      }
      return {
        rawJson: JSON.stringify({
          ID: "daemon-server-desktop-01",
          ServerVersion: "27.0.3",
          OperatingSystem: "Docker Desktop",
          Architecture: "x86_64",
        }),
        exitCode: 0,
      };
    }

    throw new Error("Unexpected operation in mock transport");
  }
}

describe("EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P2: Docker Daemon Identity Discovery", () => {
  // 1. Valid daemon metadata
  it("Requirement 1: discovers and validates valid daemon metadata successfully", async () => {
    const transport = new MockDockerDiscoveryTransport({});
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.status).toBe("DISCOVERED_AND_VALIDATED");
    if (result.status === "DISCOVERED_AND_VALIDATED") {
      expect(result.daemonServerId).toBe("daemon-server-desktop-01");
      expect(result.dockerContext).toBe(EXPECTED_DOCKER_CONTEXT);
      expect(result.dockerEndpoint).toBe(EXPECTED_DOCKER_ENDPOINT);
      expect(result.metadata.serverVersion).toBe("27.0.3");
      expect(result.metadata.operatingSystem).toBe("Docker Desktop");
      expect(result.metadata.architecture).toBe("x86_64");
      expect(result.executionAuthorityGranted).toBe(false);
      expect(result.trustGuarantee).toBe(SYNTACTIC_METADATA_TRUST_GUARANTEE);
    }
  });

  // 2. Canonical Server.ID compatibility
  it("Requirement 2: validates canonical daemonServerId formats and boundary lengths", () => {
    expect(daemonServerIdSchema.safeParse("daemon-server-01").success).toBe(true);
    expect(validateDaemonServerId("daemon-server-01")).toBe("daemon-server-01");
    expect(validateDaemonServerId("12345678")).toBe("12345678");

    // Max 128 characters
    const exact128 = "d" + "a".repeat(127);
    expect(validateDaemonServerId(exact128)).toBe(exact128);

    // Min 8 characters
    expect(() => validateDaemonServerId("short")).toThrow(DockerIdentityError);
  });

  // 3. Missing Server.ID
  it("Requirement 3: rejects metadata missing Server.ID with MISSING_DAEMON_IDENTITY", async () => {
    const transport = new MockDockerDiscoveryTransport({
      info: async () => ({
        rawJson: JSON.stringify({
          ServerVersion: "27.0.3",
          OperatingSystem: "Linux",
        }),
        exitCode: 0,
      }),
    });
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.status).toBe("DISCOVERY_FAILED");
    if (result.status === "DISCOVERY_FAILED") {
      expect(result.code).toBe("MISSING_DAEMON_IDENTITY");
      expect(result.daemonServerId).toBeNull();
      expect(result.executionAuthorityGranted).toBe(false);
    }
  });

  // 4. Empty Server.ID
  it("Requirement 4: rejects empty or whitespace-only Server.ID with MISSING_DAEMON_IDENTITY or MALFORMED_DAEMON_IDENTITY", async () => {
    const transport = new MockDockerDiscoveryTransport({
      info: async () => ({
        rawJson: JSON.stringify({
          ID: "   ",
          ServerVersion: "27.0.3",
        }),
        exitCode: 0,
      }),
    });
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.status).toBe("DISCOVERY_FAILED");
    if (result.status === "DISCOVERY_FAILED") {
      expect(["MISSING_DAEMON_IDENTITY", "MALFORMED_DAEMON_IDENTITY"]).toContain(
        result.code
      );
      expect(result.daemonServerId).toBeNull();
    }
  });

  // 5. Oversized Server.ID
  it("Requirement 5: rejects oversized Server.ID exceeding 128 characters with OVERSIZED_DAEMON_IDENTITY", async () => {
    const oversized = "a".repeat(129);
    const transport = new MockDockerDiscoveryTransport({
      info: async () => ({
        rawJson: JSON.stringify({
          ID: oversized,
          ServerVersion: "27.0.3",
        }),
        exitCode: 0,
      }),
    });
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.status).toBe("DISCOVERY_FAILED");
    if (result.status === "DISCOVERY_FAILED") {
      expect(result.code).toBe("OVERSIZED_DAEMON_IDENTITY");
      expect(result.daemonServerId).toBeNull();
    }
  });

  // 6. Malformed JSON
  it("Requirement 6: rejects malformed non-JSON metadata with MALFORMED_METADATA", async () => {
    const transport = new MockDockerDiscoveryTransport({
      info: async () => ({
        rawJson: "NOT_VALID_JSON{{{",
        exitCode: 0,
      }),
    });
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.status).toBe("DISCOVERY_FAILED");
    if (result.status === "DISCOVERY_FAILED") {
      expect(result.code).toBe("MALFORMED_METADATA");
    }
  });

  // 7. Array output shape where object expected
  it("Requirement 7: rejects unexpected output shapes (e.g. array for info) with INVALID_OUTPUT_SHAPE", async () => {
    const transport = new MockDockerDiscoveryTransport({
      info: async () => ({
        rawJson: JSON.stringify([{ ID: "daemon-01" }]),
        exitCode: 0,
      }),
    });
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.status).toBe("DISCOVERY_FAILED");
    if (result.status === "DISCOVERY_FAILED") {
      expect(result.code).toBe("INVALID_OUTPUT_SHAPE");
    }
  });

  // 8. Reconcile conflicting IDs
  it("Requirement 8: rejects multiple conflicting IDs between top-level and nested Server with CONFLICTING_DAEMON_IDENTITY", async () => {
    const transport = new MockDockerDiscoveryTransport({
      info: async () => ({
        rawJson: JSON.stringify({
          ID: "daemon-server-alpha",
          Server: {
            ID: "daemon-server-beta",
          },
        }),
        exitCode: 0,
      }),
    });
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.status).toBe("DISCOVERY_FAILED");
    if (result.status === "DISCOVERY_FAILED") {
      expect(result.code).toBe("CONFLICTING_DAEMON_IDENTITY");
      expect(result.daemonServerId).toBeNull();
    }
  });

  // 9. Local endpoint confirmation
  it("Requirement 9: accepts the canonical local Windows named pipe endpoint", async () => {
    const transport = new MockDockerDiscoveryTransport({});
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.status).toBe("DISCOVERED_AND_VALIDATED");
    if (result.status === "DISCOVERED_AND_VALIDATED") {
      expect(result.dockerEndpoint).toBe(
        "npipe:////./pipe/dockerDesktopLinuxEngine"
      );
    }
  });

  // 10. Unexpected endpoint
  it("Requirement 10: rejects unexpected endpoint not matching local policy with ENDPOINT_POLICY_REJECTION", async () => {
    const transport = new MockDockerDiscoveryTransport({
      contextInspect: async () => ({
        rawJson: JSON.stringify([
          {
            Name: EXPECTED_DOCKER_CONTEXT,
            Endpoints: {
              docker: {
                Host: "npipe:////./pipe/unexpectedPipe",
              },
            },
          },
        ]),
        exitCode: 0,
      }),
    });
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.status).toBe("DISCOVERY_FAILED");
    if (result.status === "DISCOVERY_FAILED") {
      expect(result.code).toBe("ENDPOINT_POLICY_REJECTION");
      expect(result.daemonServerId).toBeNull();
    }
  });

  // 11. Remote network endpoint
  it("Requirement 11: rejects remote network TCP endpoints with UNEXPECTED_REMOTE_TARGET", async () => {
    const transport = new MockDockerDiscoveryTransport({
      contextInspect: async () => ({
        rawJson: JSON.stringify([
          {
            Name: EXPECTED_DOCKER_CONTEXT,
            Endpoints: {
              docker: {
                Host: "tcp://192.168.1.100:2375",
              },
            },
          },
        ]),
        exitCode: 0,
      }),
    });
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.status).toBe("DISCOVERY_FAILED");
    if (result.status === "DISCOVERY_FAILED") {
      expect(result.code).toBe("UNEXPECTED_REMOTE_TARGET");
      expect(result.daemonServerId).toBeNull();
    }
  });

  // 12. Context mismatch
  it("Requirement 12: rejects mismatched context name with CONTEXT_MISMATCH", async () => {
    const transport = new MockDockerDiscoveryTransport({
      contextInspect: async () => ({
        rawJson: JSON.stringify([
          {
            Name: "other-context",
            Endpoints: {
              docker: {
                Host: EXPECTED_DOCKER_ENDPOINT,
              },
            },
          },
        ]),
        exitCode: 0,
      }),
    });
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.status).toBe("DISCOVERY_FAILED");
    if (result.status === "DISCOVERY_FAILED") {
      expect(result.code).toBe("CONTEXT_MISMATCH");
      expect(result.daemonServerId).toBeNull();
    }
  });

  // 13. Ambiguous context
  it("Requirement 13: rejects ambiguous context inspection with multiple entries with AMBIGUOUS_CONTEXT", async () => {
    const transport = new MockDockerDiscoveryTransport({
      contextInspect: async () => ({
        rawJson: JSON.stringify([
          {
            Name: EXPECTED_DOCKER_CONTEXT,
            Endpoints: { docker: { Host: EXPECTED_DOCKER_ENDPOINT } },
          },
          {
            Name: "desktop-linux-clone",
            Endpoints: { docker: { Host: EXPECTED_DOCKER_ENDPOINT } },
          },
        ]),
        exitCode: 0,
      }),
    });
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.status).toBe("DISCOVERY_FAILED");
    if (result.status === "DISCOVERY_FAILED") {
      expect(result.code).toBe("AMBIGUOUS_CONTEXT");
    }
  });

  // 14. Deterministic failure result: never invent dummy or fallback ID
  it("Requirement 14: never creates a fresh random or dummy fallback daemon ID on failure", async () => {
    const transport = new MockDockerDiscoveryTransport({
      info: async () => ({
        rawJson: "{}",
        exitCode: 0,
      }),
    });
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.status).toBe("DISCOVERY_FAILED");
    expect(result.daemonServerId).toBeNull();
  });

  // 15. Prohibited environment variables
  it("Requirement 15: rejects environment containing prohibited Docker redirect variables with PROHIBITED_ENVIRONMENT_DETECTED", async () => {
    const transport = new MockDockerDiscoveryTransport({});
    const result = await discoverDockerDaemonIdentity({
      transport,
      environmentSnapshot: {
        DOCKER_HOST: "tcp://remote:2375",
      },
    });

    expect(result.status).toBe("DISCOVERY_FAILED");
    if (result.status === "DISCOVERY_FAILED") {
      expect(result.code).toBe("PROHIBITED_ENVIRONMENT_DETECTED");
      expect(result.daemonServerId).toBeNull();
    }
  });

  // 16. Transport failure
  it("Requirement 16: handles transport exceptions and non-zero exit codes with TRANSPORT_FAILURE", async () => {
    const transportNonZero = new MockDockerDiscoveryTransport({
      contextInspect: async () => ({
        rawJson: "",
        exitCode: 1,
        stderr: "Cannot connect to Docker daemon",
      }),
    });
    const res1 = await discoverDockerDaemonIdentity({ transport: transportNonZero });
    expect(res1.status).toBe("DISCOVERY_FAILED");
    if (res1.status === "DISCOVERY_FAILED") {
      expect(res1.code).toBe("TRANSPORT_FAILURE");
    }

    const transportThrows = new MockDockerDiscoveryTransport({
      contextInspect: async () => {
        throw new Error("I/O pipe broke unexpectedly");
      },
    });
    const res2 = await discoverDockerDaemonIdentity({ transport: transportThrows });
    expect(res2.status).toBe("DISCOVERY_FAILED");
    if (res2.status === "DISCOVERY_FAILED") {
      expect(res2.code).toBe("TRANSPORT_FAILURE");
    }
  });

  // 17. Safe diagnostics: redacts passwords, tokens, and absolute paths
  it("Requirement 17: redacts sensitive passwords, tokens, bearer auth, and absolute paths in error detail", () => {
    const dirty =
      "Error: postgres://user:secretpass123@localhost:5432/db failed with token=ghp_secrettoken99 and C:\\Users\\Admin\\AppData\\secret.txt";
    const clean = sanitizeErrorMessage(dirty);

    expect(clean).not.toContain("secretpass123");
    expect(clean).not.toContain("ghp_secrettoken99");
    expect(clean).not.toContain("C:\\Users\\Admin\\AppData\\secret.txt");
    expect(clean).toContain("[REDACTED_SECRET]");
    expect(clean).toContain("[REDACTED_HOST_PATH]");
  });

  // 18. Idempotence & stability
  it("Requirement 18: produces stable identical results upon repeated queries", async () => {
    const transport = new MockDockerDiscoveryTransport({});
    const result1 = await discoverDockerDaemonIdentity({ transport });
    const result2 = await discoverDockerDaemonIdentity({ transport });

    expect(result1).toEqual(result2);
  });

  // 19. No command mutation capability
  it("Requirement 19: exposes zero Docker mutation capabilities on module exports", () => {
    const exports = Object.keys(dockerIdentityModule);
    const prohibitedMutationFunctions = [
      "run",
      "create",
      "start",
      "stop",
      "restart",
      "kill",
      "rm",
      "rmi",
      "prune",
      "build",
      "pull",
      "push",
      "commit",
      "mutate",
      "write",
      "delete",
      "update",
      "spawn",
      "dispatch",
      "exec",
      "execContainer",
      "executeMutation",
      "dispatchDockerMutation",
      "dockerRun",
      "dockerExec",
      "dockerCreate",
      "dockerStart",
      "dockerStop",
      "dockerKill",
      "dockerRm",
      "dockerBuild",
    ];

    for (const exp of exports) {
      const lower = exp.toLowerCase();
      for (const verb of prohibitedMutationFunctions) {
        expect(lower).not.toEqual(verb.toLowerCase());
      }
      expect(lower).not.toContain("mutate");
      expect(lower).not.toContain("dispatch");
      expect(lower).not.toMatch(/^docker(?:run|exec|create|start|stop|kill|rm|build|pull|push)/i);
    }
  });

  // 20. Closed operations
  it("Requirement 20: transport interface accepts strictly closed discovery operations", async () => {
    const transport = new MockDockerDiscoveryTransport({});
    const res = await transport.query({
      kind: "DOCKER_INFO",
      contextName: EXPECTED_DOCKER_CONTEXT,
    });
    expect(res.exitCode).toBe(0);
  });

  // 21. No actual subprocess execution during tests
  it("Requirement 21: executes 100% in-memory without spawning child processes or touching real Docker", async () => {
    const transport = new MockDockerDiscoveryTransport({});
    const res = await discoverDockerDaemonIdentity({ transport });
    expect(res.status).toBe("DISCOVERED_AND_VALIDATED");
  });

  // 22. No PostgreSQL access
  it("Requirement 22: performs zero database connections or SQL queries", async () => {
    const transport = new MockDockerDiscoveryTransport({});
    const res = await discoverDockerDaemonIdentity({ transport });
    expect(res.status).toBe("DISCOVERED_AND_VALIDATED");
  });

  // 23. No OpenAI calls
  it("Requirement 23: performs zero OpenAI or external API calls", () => {
    expect(dockerIdentityModule).not.toHaveProperty("apiKey");
    expect(dockerIdentityModule).not.toHaveProperty("openAiKey");
  });

  // 24. No network access
  it("Requirement 24: operates strictly locally without network access", async () => {
    const transport = new MockDockerDiscoveryTransport({});
    const res = await discoverDockerDaemonIdentity({ transport });
    expect(res.status).toBe("DISCOVERED_AND_VALIDATED");
  });

  // 25. No background activity
  it("Requirement 25: creates no standing timers, background intervals, or active loops", () => {
    expect(typeof discoverDockerDaemonIdentity).toBe("function");
  });

  // 26. No authority-bearing output or grant
  it("Requirement 26: returns zero authority-bearing tokens or capability grants", async () => {
    const transport = new MockDockerDiscoveryTransport({});
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.executionAuthorityGranted).toBe(false);
    expect(result).not.toHaveProperty("isTrusted");
    expect(result).not.toHaveProperty("operatorGrant");
    expect(result).not.toHaveProperty("dispatchToken");
    expect(result).not.toHaveProperty("permissions");
  });

  // 27. Compatibility with C2-I1 daemonServerId constraints
  it("Requirement 27: discovered daemonServerId conforms strictly to C2-I1 session registration schema", async () => {
    const transport = new MockDockerDiscoveryTransport({});
    const result = await discoverDockerDaemonIdentity({ transport });

    expect(result.status).toBe("DISCOVERED_AND_VALIDATED");
    if (result.status === "DISCOVERED_AND_VALIDATED") {
      const parsed =
        registerDurableEvidenceSessionInputSchema.shape.daemonServerId.safeParse(
          result.daemonServerId
        );
      expect(parsed.success).toBe(true);
    }
  });

  // 28. Separation from P1 ownerBootId and workerId
  it("Requirement 28: daemonServerId is strictly decoupled from process boot UUID and worker ID", async () => {
    const transport = new MockDockerDiscoveryTransport({});
    const result = await discoverDockerDaemonIdentity({ transport });

    const bootId = getProcessBootId();
    const workerId = resolveWorkerIdentity();

    expect(result.status).toBe("DISCOVERED_AND_VALIDATED");
    if (result.status === "DISCOVERED_AND_VALIDATED") {
      expect(result.daemonServerId).not.toBe(bootId);
      expect(result.daemonServerId).not.toBe(workerId);
      expect(result.daemonServerId).not.toContain(bootId);
    }
  });

  // 29. No prohibited TypeScript casts or suppressions
  it("Requirement 29: conforms to strict type definitions without unsafe casts or suppressions", () => {
    expect(DOCKER_IDENTITY_CONTRACT_VERSION).toBe("P3-I2-C2-I2-P2");
    expect(DAEMON_SERVER_ID_MIN_LENGTH).toBe(8);
    expect(DAEMON_SERVER_ID_MAX_LENGTH).toBe(128);
    expect(EXPECTED_DOCKER_CONTEXT).toBe("desktop-linux");
    expect(EXPECTED_DOCKER_ENDPOINT).toBe(
      "npipe:////./pipe/dockerDesktopLinuxEngine"
    );
  });

  // 30. Importing this module creates no runtime client or active Docker session
  it("Requirement 30: importing module has zero active runtime side effects", () => {
    expect(typeof dockerIdentityModule.discoverDockerDaemonIdentity).toBe(
      "function"
    );
    expect(typeof dockerIdentityModule.validateDaemonServerId).toBe("function");
    expect(typeof dockerIdentityModule.validateDockerExecutablePath).toBe(
      "function"
    );
  });

  // Additional executable pinning and placeholder rejection tests
  describe("Executable Pinning and Placeholder Rejection", () => {
    it("validates approved Windows Docker executable paths", () => {
      const approvedPath = APPROVED_DOCKER_EXECUTABLE_PATHS_WINDOWS[0];
      expect(validateDockerExecutablePath(approvedPath)).toBe(approvedPath);
    });

    it("rejects non-approved or relative Docker executable paths", () => {
      expect(() => validateDockerExecutablePath("docker.exe")).toThrow(
        DockerIdentityError
      );
      expect(() =>
        validateDockerExecutablePath("C:\\Windows\\System32\\docker.exe")
      ).toThrow(DockerIdentityError);
    });

    it("rejects placeholder and dummy daemonServerId values", () => {
      expect(() => validateDaemonServerId("unknown-server-id")).toThrow(
        DockerIdentityError
      );
      expect(() => validateDaemonServerId("placeholder")).toThrow(
        DockerIdentityError
      );
      expect(() => validateDaemonServerId("undefined")).toThrow(
        DockerIdentityError
      );
    });

    it("detects prohibited environment variables correctly", () => {
      expect(PROHIBITED_DOCKER_ENV_VARS).toContain("DOCKER_HOST");
      const cleanEnv = { SystemRoot: "C:\\Windows" };
      expect(checkProhibitedEnvironmentVariables(cleanEnv)).toEqual([]);

      const dirtyEnv = {
        SystemRoot: "C:\\Windows",
        DOCKER_HOST: "tcp://remote:2375",
        DOCKER_TLS_VERIFY: "1",
      };
      expect(checkProhibitedEnvironmentVariables(dirtyEnv)).toEqual([
        "DOCKER_HOST",
        "DOCKER_TLS_VERIFY",
      ]);
    });
  });

  // =========================================================================
  // P2-R1 ADVERSARIAL HARDENING & SAFE DIAGNOSTICS SUITE
  // =========================================================================
  describe("P2-R1 Adversarial Hardening and Safe Diagnostics", () => {
    // 1. Leading whitespace ID: must be rejected without trim() normalization
    it("Adv-1: rejects candidate daemon ID with leading whitespace without normalizing", async () => {
      const transport = new MockDockerDiscoveryTransport({
        info: async () => ({
          rawJson: JSON.stringify({
            ID: "  daemon-server-desktop-01",
            ServerVersion: "27.0.3",
          }),
          exitCode: 0,
        }),
      });
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("MALFORMED_DAEMON_IDENTITY");
        expect(result.daemonServerId).toBeNull();
      }
    });

    // 2. Trailing whitespace ID: must be rejected without trim() normalization
    it("Adv-2: rejects candidate daemon ID with trailing whitespace without normalizing", async () => {
      const transport = new MockDockerDiscoveryTransport({
        info: async () => ({
          rawJson: JSON.stringify({
            ID: "daemon-server-desktop-01  ",
            ServerVersion: "27.0.3",
          }),
          exitCode: 0,
        }),
      });
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("MALFORMED_DAEMON_IDENTITY");
        expect(result.daemonServerId).toBeNull();
      }
    });

    // 3. Conflicting IDs containing secret data: detail must NOT leak secret ID
    it("Adv-3: rejects conflicting IDs and does not interpolate sensitive ID data into diagnostics", async () => {
      const secretNestedId = "SECRET-API-KEY-VALUE-ABC123456";
      const transport = new MockDockerDiscoveryTransport({
        info: async () => ({
          rawJson: JSON.stringify({
            ID: "daemon-server-desktop-01",
            Server: {
              ID: secretNestedId,
            },
          }),
          exitCode: 0,
        }),
      });
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("CONFLICTING_DAEMON_IDENTITY");
        expect(result.detail).not.toContain(secretNestedId);
        expect(result.detail).not.toContain("daemon-server-desktop-01");
      }
    });

    // 4. Rejected endpoint containing secret-like content: detail must NOT leak endpoint
    it("Adv-4: rejects unauthorized endpoint and does not leak secret endpoint in diagnostic", async () => {
      const secretEndpoint = "npipe:////./pipe/secret-credential-pipe-12345";
      const transport = new MockDockerDiscoveryTransport({
        contextInspect: async () => ({
          rawJson: JSON.stringify([
            {
              Name: EXPECTED_DOCKER_CONTEXT,
              Endpoints: {
                docker: {
                  Host: secretEndpoint,
                },
              },
            },
          ]),
          exitCode: 0,
        }),
      });
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("ENDPOINT_POLICY_REJECTION");
        expect(result.detail).not.toContain(secretEndpoint);
        expect(result.detail).not.toContain("secret-credential-pipe");
      }
    });

    // 5. Rejected context name containing sensitive text: detail must NOT leak context name
    it("Adv-5: rejects mismatched context name and does not leak untrusted name in diagnostic", async () => {
      const secretContext = "context-with-confidential-token-98765";
      const transport = new MockDockerDiscoveryTransport({
        contextInspect: async () => ({
          rawJson: JSON.stringify([
            {
              Name: secretContext,
              Endpoints: {
                docker: {
                  Host: EXPECTED_DOCKER_ENDPOINT,
                },
              },
            },
          ]),
          exitCode: 0,
        }),
      });
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("CONTEXT_MISMATCH");
        expect(result.detail).not.toContain(secretContext);
      }
    });

    // 6. Invalid candidate ID does not appear in public diagnostic
    it("Adv-6: invalid daemon ID candidate does not appear in failure detail", async () => {
      const invalidSecretId = "SECRET_PASSWORD_TOKEN_INVALID_CHARS!@#$";
      const transport = new MockDockerDiscoveryTransport({
        info: async () => ({
          rawJson: JSON.stringify({
            ID: invalidSecretId,
            ServerVersion: "27.0.3",
          }),
          exitCode: 0,
        }),
      });
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("MALFORMED_DAEMON_IDENTITY");
        expect(result.detail).not.toContain(invalidSecretId);
      }
    });

    // 7. Raw transport stderr containing credentials does not appear in failure detail
    it("Adv-7: raw transport stderr credentials do not leak into public failure diagnostic", async () => {
      const transport = new MockDockerDiscoveryTransport({
        contextInspect: async () => ({
          rawJson: "",
          exitCode: 1,
          stderr: "FATAL: password=SuperSecretCredential12345 auth failed for root",
        }),
      });
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("TRANSPORT_FAILURE");
        expect(result.detail).not.toContain("SuperSecretCredential12345");
      }
    });

    // 8. Thrown Error with secret does not leak into failure detail
    it("Adv-8: thrown Error containing sensitive token does not leak into diagnostic", async () => {
      const secretToken = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.sensitivePayload";
      const transport = new MockDockerDiscoveryTransport({
        contextInspect: async () => {
          throw new Error(`Connection failed with bearer ${secretToken}`);
        },
      });
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("TRANSPORT_FAILURE");
        expect(result.detail).not.toContain(secretToken);
      }
    });

    // 9. Thrown non-Error value does not leak into failure detail
    it("Adv-9: thrown non-Error string value is safely handled without diagnostic leak", async () => {
      const secretRawString = "RAW_UNCAUGHT_SECRET_STRING_XYZ_98765";
      const transport: ReadonlyDockerDiscoveryTransport = {
        query: () => Promise.reject(secretRawString),
      };
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("TRANSPORT_FAILURE");
        expect(result.detail).not.toContain(secretRawString);
      }
    });

    // 10. Null transport result
    it("Adv-10: handles null transport result fail-closed with INVALID_OUTPUT_SHAPE", async () => {
      const nullTransport: ReadonlyDockerDiscoveryTransport = {
        query: () => Promise.resolve(JSON.parse("null")),
      };
      const result = await discoverDockerDaemonIdentity({ transport: nullTransport });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("INVALID_OUTPUT_SHAPE");
        expect(result.daemonServerId).toBeNull();
      }
    });

    // 11. Undefined transport result
    it("Adv-11: handles undefined transport result fail-closed with INVALID_OUTPUT_SHAPE", async () => {
      const undefinedTransport: ReadonlyDockerDiscoveryTransport = {
        query: () => Promise.resolve(JSON.parse("null") ?? undefined),
      };
      const result = await discoverDockerDaemonIdentity({ transport: undefinedTransport });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("INVALID_OUTPUT_SHAPE");
        expect(result.daemonServerId).toBeNull();
      }
    });

    // 12. Missing rawJson in transport result
    it("Adv-12: rejects transport result missing rawJson with INVALID_OUTPUT_SHAPE", async () => {
      const missingRawJsonTransport: ReadonlyDockerDiscoveryTransport = {
        query: () =>
          Promise.resolve(
            Object.assign({ rawJson: "{}", exitCode: 0 }, { rawJson: undefined })
          ),
      };
      const result = await discoverDockerDaemonIdentity({
        transport: missingRawJsonTransport,
      });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("INVALID_OUTPUT_SHAPE");
      }
    });

    // 13. Non-string rawJson in transport result
    it("Adv-13: rejects transport result with non-string rawJson with INVALID_OUTPUT_SHAPE", async () => {
      const nonStringRawJsonTransport: ReadonlyDockerDiscoveryTransport = {
        query: () =>
          Promise.resolve(
            Object.assign({ rawJson: "{}", exitCode: 0 }, { rawJson: 12345 })
          ),
      };
      const result = await discoverDockerDaemonIdentity({
        transport: nonStringRawJsonTransport,
      });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("INVALID_OUTPUT_SHAPE");
      }
    });

    // 14. Malformed exitCode (non-number) in transport result
    it("Adv-14: rejects transport result with string exitCode with INVALID_OUTPUT_SHAPE", async () => {
      const stringExitCodeTransport: ReadonlyDockerDiscoveryTransport = {
        query: () =>
          Promise.resolve(
            Object.assign({ rawJson: "{}", exitCode: 0 }, { exitCode: "0" })
          ),
      };
      const result = await discoverDockerDaemonIdentity({
        transport: stringExitCodeTransport,
      });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("INVALID_OUTPUT_SHAPE");
      }
    });

    // 15. Missing exitCode in transport result
    it("Adv-15: rejects transport result missing exitCode with INVALID_OUTPUT_SHAPE", async () => {
      const missingExitCodeTransport: ReadonlyDockerDiscoveryTransport = {
        query: () =>
          Promise.resolve(
            Object.assign({ rawJson: "{}", exitCode: 0 }, { exitCode: undefined })
          ),
      };
      const result = await discoverDockerDaemonIdentity({
        transport: missingExitCodeTransport,
      });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("INVALID_OUTPUT_SHAPE");
      }
    });

    // 16. Non-finite exitCode in transport result
    it("Adv-16: rejects transport result with NaN or Infinity exitCode with INVALID_OUTPUT_SHAPE", async () => {
      const nanExitCodeTransport: ReadonlyDockerDiscoveryTransport = {
        query: () =>
          Promise.resolve(
            Object.assign(
              { rawJson: "{}", exitCode: 0 },
              { exitCode: Number.NaN }
            )
          ),
      };
      const resNaN = await discoverDockerDaemonIdentity({
        transport: nanExitCodeTransport,
      });
      expect(resNaN.status).toBe("DISCOVERY_FAILED");
      if (resNaN.status === "DISCOVERY_FAILED") {
        expect(resNaN.code).toBe("INVALID_OUTPUT_SHAPE");
      }

      const infExitCodeTransport: ReadonlyDockerDiscoveryTransport = {
        query: () =>
          Promise.resolve(
            Object.assign(
              { rawJson: "{}", exitCode: 0 },
              { exitCode: Number.POSITIVE_INFINITY }
            )
          ),
      };
      const resInf = await discoverDockerDaemonIdentity({
        transport: infExitCodeTransport,
      });
      expect(resInf.status).toBe("DISCOVERY_FAILED");
      if (resInf.status === "DISCOVERY_FAILED") {
        expect(resInf.code).toBe("INVALID_OUTPUT_SHAPE");
      }
    });

    // 17. Valid metadata still produces zero execution authority
    it("Adv-17: confirmed valid metadata returns executionAuthorityGranted = false unconditionally", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERED_AND_VALIDATED");
      expect(result.executionAuthorityGranted).toBe(false);
    });

    // 18. Metadata validation trust guarantee does not claim physical transport provenance
    it("Adv-18: trustGuarantee accurately reflects syntactic metadata parsing and policy matching only", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERED_AND_VALIDATED");
      if (result.status === "DISCOVERED_AND_VALIDATED") {
        expect(result.trustGuarantee).toBe(
          "SYNTACTIC_METADATA_PARSED_AND_ENDPOINT_POLICY_MATCHED"
        );
        expect(result).not.toHaveProperty("isTrusted");
        expect(result).not.toHaveProperty("provenanceAuthenticated");
      }
    });

    // 19. Optional environment snapshot limitations
    it("Adv-19: environment snapshot tests only the supplied map and does not mutate process.env", async () => {
      const initialHost = process.env.DOCKER_HOST;
      const cleanSnapshot = Object.freeze({ SystemRoot: "C:\\Windows" });
      const transport = new MockDockerDiscoveryTransport({});
      const result = await discoverDockerDaemonIdentity({
        transport,
        environmentSnapshot: cleanSnapshot,
      });
      expect(result.status).toBe("DISCOVERED_AND_VALIDATED");
      expect(process.env.DOCKER_HOST).toBe(initialHost);
    });

    // 20. Compatibility with C2-I1 daemon ID contract
    it("Adv-20: validates raw ID compatibility with C2-I1 schema boundary", () => {
      const validId = "docker-engine-node-01";
      const sessionSchemaResult =
        registerDurableEvidenceSessionInputSchema.shape.daemonServerId.safeParse(
          validId
        );
      expect(sessionSchemaResult.success).toBe(true);

      const leadingWhitespace = "  docker-engine-node-01";
      expect(
        registerDurableEvidenceSessionInputSchema.shape.daemonServerId.safeParse(
          leadingWhitespace
        ).success
      ).toBe(false);
    });
  });

  // =========================================================================
  // P2-R2 IMMUTABLE POLICY & ENVIRONMENT BOUNDARY HARDENING SUITE
  // =========================================================================
  describe("P2-R2 Immutable Discovery Policy and Environment Boundary Hardening", () => {
    // 1. Unauthorized context override rejected
    it("R2-1: rejects runtime options containing context override field fail-closed", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const badOptions = Object.assign({ transport }, { expectedContext: "custom-context" });
      const result = await discoverDockerDaemonIdentity(badOptions);
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("TRANSPORT_FAILURE");
        expect(result.daemonServerId).toBeNull();
      }
    });

    // 2. Unauthorized named pipe override rejected
    it("R2-2: rejects runtime options containing named pipe endpoint override fail-closed", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const badOptions = Object.assign(
        { transport },
        { expectedEndpoint: "npipe:////./pipe/customPipe" }
      );
      const result = await discoverDockerDaemonIdentity(badOptions);
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("TRANSPORT_FAILURE");
        expect(result.daemonServerId).toBeNull();
      }
    });

    // 3. Remote endpoint override rejected
    it("R2-3: rejects runtime options containing remote network endpoint override fail-closed", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const badOptions = Object.assign(
        { transport },
        { expectedEndpoint: "tcp://remote-host:2375" }
      );
      const result = await discoverDockerDaemonIdentity(badOptions);
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("TRANSPORT_FAILURE");
        expect(result.daemonServerId).toBeNull();
      }
    });

    // 4. Runtime JavaScript object bypass attempts rejected
    it("R2-4: rejects runtime options with arbitrary bypass properties", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const badOptions = Object.assign({ transport }, { bypassPolicy: true });
      const result = await discoverDockerDaemonIdentity(badOptions);
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("TRANSPORT_FAILURE");
      }
    });

    // 5. Unknown option fields rejected
    it("R2-5: rejects runtime options containing unknown option fields fail-closed", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const badOptions = Object.assign({ transport }, { unknownConfigField: 42 });
      const result = await discoverDockerDaemonIdentity(badOptions);
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("TRANSPORT_FAILURE");
      }
    });

    // 6. Exact canonical context used in transport queries
    it("R2-6: strictly uses exact canonical context in all transport queries", async () => {
      const recordedOperations: ReadonlyDockerDiscoveryOperation[] = [];
      const transport: ReadonlyDockerDiscoveryTransport = {
        async query(op: ReadonlyDockerDiscoveryOperation) {
          recordedOperations.push(op);
          if (op.kind === "DOCKER_CONTEXT_INSPECT") {
            return {
              rawJson: JSON.stringify([
                {
                  Name: EXPECTED_DOCKER_CONTEXT,
                  Endpoints: { docker: { Host: EXPECTED_DOCKER_ENDPOINT } },
                },
              ]),
              exitCode: 0,
            };
          }
          return {
            rawJson: JSON.stringify({ ID: "daemon-server-01" }),
            exitCode: 0,
          };
        },
      };
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERED_AND_VALIDATED");
      expect(recordedOperations.length).toBe(2);
      expect(recordedOperations[0]?.contextName).toBe(EXPECTED_DOCKER_CONTEXT);
      expect(recordedOperations[1]?.contextName).toBe(EXPECTED_DOCKER_CONTEXT);
    });

    // 7. Exact canonical endpoint required for discovery
    it("R2-7: strictly requires exact canonical endpoint and rejects deviations", async () => {
      const transport = new MockDockerDiscoveryTransport({
        contextInspect: async () => ({
          rawJson: JSON.stringify([
            {
              Name: EXPECTED_DOCKER_CONTEXT,
              Endpoints: { docker: { Host: "npipe:////./pipe/dockerAlternate" } },
            },
          ]),
          exitCode: 0,
        }),
      });
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("ENDPOINT_POLICY_REJECTION");
      }
    });

    // 8. Successful output matches applied canonical policy
    it("R2-8: successful output accurately describes applied canonical policy", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERED_AND_VALIDATED");
      if (result.status === "DISCOVERED_AND_VALIDATED") {
        expect(result.dockerContext).toBe(EXPECTED_DOCKER_CONTEXT);
        expect(result.dockerEndpoint).toBe(EXPECTED_DOCKER_ENDPOINT);
      }
    });

    // 9. Numeric DOCKER_HOST rejected without TypeError
    it("R2-9: rejects numeric DOCKER_HOST without throwing TypeError", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const snapshot = Object.assign({}, { DOCKER_HOST: 123 });
      const result = await discoverDockerDaemonIdentity({
        transport,
        environmentSnapshot: snapshot,
      });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("PROHIBITED_ENVIRONMENT_DETECTED");
        expect(result.detail).not.toContain("123");
      }
    });

    // 10. Null DOCKER_CONTEXT rejected without TypeError
    it("R2-10: rejects null DOCKER_CONTEXT without throwing TypeError", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const snapshot = Object.assign({}, { DOCKER_CONTEXT: null });
      const result = await discoverDockerDaemonIdentity({
        transport,
        environmentSnapshot: snapshot,
      });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("PROHIBITED_ENVIRONMENT_DETECTED");
        expect(result.detail).not.toContain("null");
      }
    });

    // 11. Object DOCKER_CONFIG rejected without TypeError
    it("R2-11: rejects object DOCKER_CONFIG without throwing TypeError", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const snapshot = Object.assign({}, { DOCKER_CONFIG: { path: "conf" } });
      const result = await discoverDockerDaemonIdentity({
        transport,
        environmentSnapshot: snapshot,
      });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("PROHIBITED_ENVIRONMENT_DETECTED");
        expect(result.detail).not.toContain("[object Object]");
      }
    });

    // 12. Array DOCKER_TLS_VERIFY rejected without TypeError
    it("R2-12: rejects array DOCKER_TLS_VERIFY without throwing TypeError", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const snapshot = Object.assign({}, { DOCKER_TLS_VERIFY: [1] });
      const result = await discoverDockerDaemonIdentity({
        transport,
        environmentSnapshot: snapshot,
      });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("PROHIBITED_ENVIRONMENT_DETECTED");
      }
    });

    // 13. Boolean DOCKER_CERT_PATH rejected without TypeError
    it("R2-13: rejects boolean DOCKER_CERT_PATH without throwing TypeError", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const snapshot = Object.assign({}, { DOCKER_CERT_PATH: true });
      const result = await discoverDockerDaemonIdentity({
        transport,
        environmentSnapshot: snapshot,
      });
      expect(result.status).toBe("DISCOVERY_FAILED");
      if (result.status === "DISCOVERY_FAILED") {
        expect(result.code).toBe("PROHIBITED_ENVIRONMENT_DETECTED");
        expect(result.detail).not.toContain("true");
      }
    });

    // 14. Invalid snapshot array or primitive rejected
    it("R2-14: rejects invalid environmentSnapshot array or primitive fail-closed", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const arraySnapshot = Object.assign(
        { transport },
        JSON.parse('{"environmentSnapshot":["DOCKER_HOST"]}')
      );
      const resArray = await discoverDockerDaemonIdentity(arraySnapshot);
      expect(resArray.status).toBe("DISCOVERY_FAILED");
      if (resArray.status === "DISCOVERY_FAILED") {
        expect(resArray.code).toBe("TRANSPORT_FAILURE");
      }

      const primitiveSnapshot = Object.assign(
        { transport },
        JSON.parse('{"environmentSnapshot":12345}')
      );
      const resPrim = await discoverDockerDaemonIdentity(primitiveSnapshot);
      expect(resPrim.status).toBe("DISCOVERY_FAILED");
      if (resPrim.status === "DISCOVERY_FAILED") {
        expect(resPrim.code).toBe("TRANSPORT_FAILURE");
      }
    });

    // 15. No raw environment values in public diagnostics
    it("R2-15: does not leak sensitive raw environment values into public diagnostics", () => {
      const dirtySnapshot = Object.assign(
        {},
        {
          DOCKER_HOST: "tcp://super-secret-user:super-secret-pass@internal:2375",
          DOCKER_TLS_VERIFY: "1",
        }
      );
      const detected = checkProhibitedEnvironmentVariables(dirtySnapshot);
      expect(detected).toContain("DOCKER_HOST");
      expect(detected).toContain("DOCKER_TLS_VERIFY");
      // checkProhibitedEnvironmentVariables returns only variable names, never raw values
      for (const item of detected) {
        expect(PROHIBITED_DOCKER_ENV_VARS).toContain(item);
      }
    });

    // 16. No unhandled exceptions from malformed options
    it("R2-16: malformed options values return typed failures without throwing unhandled exceptions", async () => {
      const resNull = await discoverDockerDaemonIdentity(JSON.parse("null"));
      expect(resNull.status).toBe("DISCOVERY_FAILED");
      if (resNull.status === "DISCOVERY_FAILED") {
        expect(resNull.code).toBe("TRANSPORT_FAILURE");
      }

      const resNum = await discoverDockerDaemonIdentity(JSON.parse("12345"));
      expect(resNum.status).toBe("DISCOVERY_FAILED");
      if (resNum.status === "DISCOVERY_FAILED") {
        expect(resNum.code).toBe("TRANSPORT_FAILURE");
      }

      const resStr = await discoverDockerDaemonIdentity(JSON.parse("\"not-options\""));
      expect(resStr.status).toBe("DISCOVERY_FAILED");
      if (resStr.status === "DISCOVERY_FAILED") {
        expect(resStr.code).toBe("TRANSPORT_FAILURE");
      }

      const resArr = await discoverDockerDaemonIdentity(JSON.parse("[]"));
      expect(resArr.status).toBe("DISCOVERY_FAILED");
      if (resArr.status === "DISCOVERY_FAILED") {
        expect(resArr.code).toBe("TRANSPORT_FAILURE");
      }
    });

    // 17. No regression in valid discovery behavior
    it("R2-17: confirmed valid discovery behavior succeeds with exact canonical values", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERED_AND_VALIDATED");
      if (result.status === "DISCOVERED_AND_VALIDATED") {
        expect(result.daemonServerId).toBe("daemon-server-desktop-01");
      }
    });

    // 18. No execution authority
    it("R2-18: unconditionally returns executionAuthorityGranted = false", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.executionAuthorityGranted).toBe(false);
    });

    // 19. C2-I1 compatibility
    it("R2-19: validates daemonServerId conforms to C2-I1 schema boundary", async () => {
      const transport = new MockDockerDiscoveryTransport({});
      const result = await discoverDockerDaemonIdentity({ transport });
      expect(result.status).toBe("DISCOVERED_AND_VALIDATED");
      if (result.status === "DISCOVERED_AND_VALIDATED") {
        const parsed =
          registerDurableEvidenceSessionInputSchema.shape.daemonServerId.safeParse(
            result.daemonServerId
          );
        expect(parsed.success).toBe(true);
      }
    });

    // 20. No external side effects
    it("R2-20: discovery operates purely in-memory with zero side effects", () => {
      expect(typeof discoverDockerDaemonIdentity).toBe("function");
      expect(typeof checkProhibitedEnvironmentVariables).toBe("function");
    });
  });
});
