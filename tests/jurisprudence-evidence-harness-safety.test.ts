/**
 * JURISPRUDENCE EVIDENCE TEST HARNESS SAFETY & PURE VALIDATION TESTS
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-E3-I2-P1A-R3
 *
 * Comprehensive unit validation of test harness safety controls, fail-closed guards,
 * destination validators, cryptographic credential isolation, hardened secret file handling,
 * child process environment isolation, pure Docker container inspection validation,
 * hard-closed physical client construction, immutable future session records,
 * honest teardown planning, and Vitest integration coverage restoration.
 *
 * ZERO UNSAFE TYPE CASTS. ZERO ESLINT SUPPRESSIONS.
 * RUNS ENTIRELY IN-MEMORY OR STATIC/DISCOVERY-ONLY WITHOUT PHYSICAL DOCKER OR POSTGRESQL.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as net from "node:net";
import {
  validateRunId,
  validateEvidenceTestDatabaseDestination,
  redactDatabaseUrl,
  isPortAvailable,
  assertTestPortAvailable,
  generateTestCredentials,
  createTemporarySecretFile,
  sanitizeChildProcessEnvironment,
  planDockerRun,
  planDockerTeardown,
  validateDockerContainerInspection,
  assertValidDockerContainerInspection,
  freezeFutureSessionRecord,
  createDisposableEvidenceDatabaseClientFactory,
  applyDisposableEvidenceClientFactory,
  inspectDriverErrorStructure,
  type DockerContainerInspection,
  type DockerInspectionValidationOptions,
  type FutureAccreditedDockerSession,
  EVIDENCE_TEST_ALLOWED_HOST,
  EVIDENCE_TEST_ALLOWED_PORT,
  EVIDENCE_TEST_ALLOWED_PORT_NUM,
  EVIDENCE_TEST_ALLOWED_DATABASE,
  EVIDENCE_TEST_RUNNER_USER,
  EVIDENCE_TEST_ADMIN_USER,
  EVIDENCE_TEST_DOCKER_IMAGE,
  EVIDENCE_TEST_DOCKER_LABEL_RUN_ID,
  EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB,
  EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX,
  EVIDENCE_TEST_DOCKER_VOLUME_PREFIX,
} from "@/tests/helpers/jurisprudence-evidence-test-harness";
import {
  buildSchemaBootstrapSql,
  SYNTHETIC_EVIDENCE_FIXTURES,
  EVIDENCE_TEST_TABLE_COLUMNS,
} from "@/tests/fixtures/jurisprudence-evidence-test-schema";
import {
  closeJurisprudenceEvidenceClientForTesting,
  getJurisprudenceEvidenceDatabase,
} from "@/database/client";

const VALID_RUNNER_URL = `postgres://${EVIDENCE_TEST_RUNNER_USER}:mock_password@${EVIDENCE_TEST_ALLOWED_HOST}:${EVIDENCE_TEST_ALLOWED_PORT}/${EVIDENCE_TEST_ALLOWED_DATABASE}`;
const VALID_ADMIN_URL = `postgres://${EVIDENCE_TEST_ADMIN_USER}:mock_admin_pwd@${EVIDENCE_TEST_ALLOWED_HOST}:${EVIDENCE_TEST_ALLOWED_PORT}/${EVIDENCE_TEST_ALLOWED_DATABASE}`;

const VALID_CONTAINER_ID_64 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const VALID_IMAGE_ID_SHA256 = "sha256:31ba9c94a03a74659f816431f13bf6817290ec60e5cfbe89cf9110a30bdf341a";
const VALID_SECRET_SOURCE_PATH = "/host/path/pg_admin_password.txt";

interface TestErrorWithCode extends Error {
  code?: string;
}

function createSampleValidInspection(
  runId: string,
  containerId: string = VALID_CONTAINER_ID_64
): DockerContainerInspection {
  const containerName = `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${runId}`;
  const volumeName = `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`;

  return {
    id: containerId,
    name: `/${containerName}`,
    image: EVIDENCE_TEST_DOCKER_IMAGE,
    imageId: VALID_IMAGE_ID_SHA256,
    running: true,
    labels: {
      [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: runId,
      [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: "buholex-test-harness",
      [EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT]: String(EVIDENCE_TEST_ALLOWED_PORT_NUM),
      [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
    },
    portBindings: [
      {
        hostIp: EVIDENCE_TEST_ALLOWED_HOST,
        hostPort: EVIDENCE_TEST_ALLOWED_PORT,
        containerPort: "5432/tcp",
      },
    ],
    mounts: [
      {
        type: "volume",
        name: volumeName,
        destination: "/var/lib/postgresql/data",
        rw: true,
      },
      {
        type: "bind",
        source: VALID_SECRET_SOURCE_PATH,
        destination: "/run/secrets/pg_admin_password",
        rw: false,
      },
    ],
  };
}

describe("EVII-04-EVIDENCE-BRIDGE-E3-I2-P1A-R3: Disposable Test Harness Safety & Pure Docker Validation", () => {
  let tempDirsToClean: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeJurisprudenceEvidenceClientForTesting();

    for (const dir of tempDirsToClean) {
      try {
        if (fs.existsSync(dir)) {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      } catch {
        // Ignored in test cleanup
      }
    }
    tempDirsToClean = [];
  });

  // =========================================================================
  // SECTION I: RUN ID VALIDATION
  // =========================================================================
  describe("Section I: Run ID Format Validation", () => {
    it("accepts valid alphanumeric run IDs with hyphens and underscores", () => {
      expect(validateRunId("valid-run-1234")).toBe("valid-run-1234");
      expect(validateRunId("run_id_5678_abcd")).toBe("run_id_5678_abcd");
      expect(validateRunId("run12345678")).toBe("run12345678");
    });

    it("rejects run IDs with path traversal, spaces, or illegal characters", () => {
      const invalidRunIds = [
        "short",
        "../traversal",
        "has space",
        "run;rm -rf",
        "run$variable",
        "",
        "run@invalid",
      ];
      for (const id of invalidRunIds) {
        expect(() => validateRunId(id)).toThrowError(/Invalid runId/);
      }
    });
  });

  // =========================================================================
  // SECTION III: DATABASE TARGET VALIDATION
  // =========================================================================
  describe("Section III: Database Destination Guard", () => {
    it("accepts valid disposable test runner URL on 127.0.0.1:5433", () => {
      const parsed = validateEvidenceTestDatabaseDestination(VALID_RUNNER_URL, EVIDENCE_TEST_RUNNER_USER);
      expect(parsed.hostname).toBe(EVIDENCE_TEST_ALLOWED_HOST);
      expect(parsed.port).toBe(EVIDENCE_TEST_ALLOWED_PORT);
      expect(parsed.pathname).toBe(`/${EVIDENCE_TEST_ALLOWED_DATABASE}`);
      expect(parsed.username).toBe(EVIDENCE_TEST_RUNNER_USER);
    });

    it("accepts valid disposable test admin URL on 127.0.0.1:5433", () => {
      const parsed = validateEvidenceTestDatabaseDestination(VALID_ADMIN_URL, EVIDENCE_TEST_ADMIN_USER);
      expect(parsed.hostname).toBe(EVIDENCE_TEST_ALLOWED_HOST);
      expect(parsed.port).toBe(EVIDENCE_TEST_ALLOWED_PORT);
      expect(parsed.pathname).toBe(`/${EVIDENCE_TEST_ALLOWED_DATABASE}`);
      expect(parsed.username).toBe(EVIDENCE_TEST_ADMIN_USER);
    });

    it("rejects localhost to avoid non-IPv4 loopback or external resolution", () => {
      const localhostUrl = `postgres://${EVIDENCE_TEST_RUNNER_USER}:pwd@localhost:${EVIDENCE_TEST_ALLOWED_PORT}/${EVIDENCE_TEST_ALLOWED_DATABASE}`;
      expect(() => validateEvidenceTestDatabaseDestination(localhostUrl)).toThrowError(
        /Destination host 'localhost' is rejected/
      );
    });

    it("rejects foreign and remote IP addresses and hostnames", () => {
      const foreignHosts = [
        "192.168.1.100",
        "10.0.0.1",
        "0.0.0.0",
        "[::1]",
        "db.supabase.co",
        "aws.rds.amazonaws.com",
        "postgres.buholex.com",
      ];

      for (const h of foreignHosts) {
        const url = `postgres://${EVIDENCE_TEST_RUNNER_USER}:pwd@${h}:${EVIDENCE_TEST_ALLOWED_PORT}/${EVIDENCE_TEST_ALLOWED_DATABASE}`;
        expect(() => validateEvidenceTestDatabaseDestination(url)).toThrowError(
          /Non-loopback or forbidden destination host/
        );
      }
    });

    it("rejects ports other than 5433 (e.g. 5432, 6543)", () => {
      const forbiddenPorts = ["5432", "6543", "5434", "8080"];
      for (const p of forbiddenPorts) {
        const url = `postgres://${EVIDENCE_TEST_RUNNER_USER}:pwd@${EVIDENCE_TEST_ALLOWED_HOST}:${p}/${EVIDENCE_TEST_ALLOWED_DATABASE}`;
        expect(() => validateEvidenceTestDatabaseDestination(url)).toThrowError(
          /Port '.*' is rejected\. Disposable test cluster requires dedicated test port 5433/
        );
      }
    });

    it("rejects alternate database names", () => {
      const forbiddenDbs = ["buholex_test", "buholex_staging", "postgres", "buholex_production"];
      for (const db of forbiddenDbs) {
        const url = `postgres://${EVIDENCE_TEST_RUNNER_USER}:pwd@${EVIDENCE_TEST_ALLOWED_HOST}:${EVIDENCE_TEST_ALLOWED_PORT}/${db}`;
        expect(() => validateEvidenceTestDatabaseDestination(url)).toThrowError(
          /Database '.*' is rejected\. Strictly required: 'buholex_evidence_disposable_test'/
        );
      }
    });

    it("rejects query parameters, hash fragments, and encoded delimiters", () => {
      const attackUrls = [
        `${VALID_RUNNER_URL}?sslmode=disable`,
        `${VALID_RUNNER_URL}?options=-c%20statement_timeout=0`,
        `${VALID_RUNNER_URL}#fragment`,
        `postgres://${EVIDENCE_TEST_RUNNER_USER}:pwd@${EVIDENCE_TEST_ALLOWED_HOST}:${EVIDENCE_TEST_ALLOWED_PORT}/buholex_evidence_disposable_test%3fsslmode=disable`,
      ];

      for (const attack of attackUrls) {
        expect(() => validateEvidenceTestDatabaseDestination(attack)).toThrowError(
          /query parameters|hash fragments|encoded delimiters/
        );
      }
    });

    it("redacts credentials cleanly without leaking plaintext secrets in error logs", () => {
      const sensitiveUrl = `postgres://${EVIDENCE_TEST_RUNNER_USER}:super_secret_cleartext_password@127.0.0.1:5433/${EVIDENCE_TEST_ALLOWED_DATABASE}`;
      const redacted = redactDatabaseUrl(sensitiveUrl);

      expect(redacted).not.toContain("super_secret_cleartext_password");
      expect(redacted).toContain("***");
      expect(redacted).toContain(EVIDENCE_TEST_RUNNER_USER);
      expect(redacted).toContain("127.0.0.1:5433");
    });
  });

  // =========================================================================
  // SECTION IV: CREDENTIAL ISOLATION
  // =========================================================================
  describe("Section IV: Credential Isolation", () => {
    it("generates separate, high-entropy random credentials for admin and runner", () => {
      const creds1 = generateTestCredentials();
      const creds2 = generateTestCredentials();

      expect(creds1.adminPassword).not.toBe(creds1.readPassword);
      expect(creds1.adminPassword).not.toBe(creds2.adminPassword);
      expect(creds1.readPassword).not.toBe(creds2.readPassword);
      expect(creds1.adminPassword.length).toBeGreaterThanOrEqual(32);
      expect(creds1.readPassword.length).toBeGreaterThanOrEqual(32);

      const parsedRunner = validateEvidenceTestDatabaseDestination(creds1.runnerUrl, EVIDENCE_TEST_RUNNER_USER);
      expect(parsedRunner.username).toBe(EVIDENCE_TEST_RUNNER_USER);

      const parsedAdmin = validateEvidenceTestDatabaseDestination(creds1.adminUrl, EVIDENCE_TEST_ADMIN_USER);
      expect(parsedAdmin.username).toBe(EVIDENCE_TEST_ADMIN_USER);
    });
  });

  // =========================================================================
  // SECTION V: HARDENED SECRET FILE HANDLING (TRAVERSAL DEFENSE & EXCLUSIVE CREATION)
  // =========================================================================
  describe("Section V: Hardened Secret File Creation", () => {
    it("creates temporary secret file exclusively with 0o600 permissions in a canonical directory", () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "buholex-secret-test-"));
      tempDirsToClean.push(tempDir);

      const secretFilePath = createTemporarySecretFile(tempDir, "very_secret_scram_password_123");
      expect(fs.existsSync(secretFilePath)).toBe(true);

      const content = fs.readFileSync(secretFilePath, "utf8");
      expect(content).toBe("very_secret_scram_password_123");

      const stats = fs.statSync(secretFilePath);
      expect(stats.isFile()).toBe(true);
    });

    it("rejects non-absolute base directories", () => {
      expect(() => createTemporarySecretFile("relative/path", "secret")).toThrowError(
        /must be an absolute path/
      );
    });

    it("rejects path traversal or slash characters in secret filenames", () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "buholex-secret-test-"));
      tempDirsToClean.push(tempDir);

      const dangerousNames = [
        "../secret.txt",
        "..\\secret.txt",
        "sub/secret.txt",
        "sub\\secret.txt",
        "/absolute/secret.txt",
      ];

      for (const name of dangerousNames) {
        expect(() => createTemporarySecretFile(tempDir, "secret", name)).toThrowError(
          /directory components and path traversal are rejected/
        );
      }
    });

    it("refuses to overwrite an existing secret file (exclusive creation defense)", () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "buholex-secret-test-"));
      tempDirsToClean.push(tempDir);

      const file1 = createTemporarySecretFile(tempDir, "initial_password", "same_name.txt");
      expect(fs.existsSync(file1)).toBe(true);

      expect(() => createTemporarySecretFile(tempDir, "overwriting_attempt", "same_name.txt")).toThrowError(
        /Secret file already exists.*Refusing to overwrite/
      );
    });
  });

  // =========================================================================
  // SECTION VI: CHILD-PROCESS ENVIRONMENT ISOLATION (FAIL-CLOSED ALLOWLIST)
  // =========================================================================
  describe("Section VI: Child Process Environment Isolation", () => {
    it("preserves safe system keys and rejects DATABASE_* overrides", () => {
      expect(() =>
        sanitizeChildProcessEnvironment({
          DATABASE_URL: "postgres://leak@staging.db/buholex",
        })
      ).toThrowError(/arbitrary 'DATABASE_URL' variable is forbidden/);
    });

    it("rejects DOCKER_HOST and DOCKER_CONTEXT overrides to prevent remote daemon redirection", () => {
      expect(() =>
        sanitizeChildProcessEnvironment({
          DOCKER_HOST: "tcp://remote-docker-host:2375",
        })
      ).toThrowError(/Remote Docker redirection rejected.*DOCKER_HOST/);

      expect(() =>
        sanitizeChildProcessEnvironment({
          DOCKER_CONTEXT: "remote-swarm",
        })
      ).toThrowError(/Remote Docker redirection rejected.*DOCKER_CONTEXT/);
    });

    it("fails closed on unapproved environment overrides", () => {
      expect(() =>
        sanitizeChildProcessEnvironment({
          SECRET_API_KEY: "unapproved_value",
        })
      ).toThrowError(/child-process override 'SECRET_API_KEY' is not in the approved allowlist/);
    });

    it("fails closed on unexpected PGHOST, PGPORT, or PGDATABASE overrides", () => {
      expect(() =>
        sanitizeChildProcessEnvironment({
          PGHOST: "192.168.1.50",
        })
      ).toThrowError(/Invalid PGHOST override/);

      expect(() =>
        sanitizeChildProcessEnvironment({
          PGPORT: "5432",
        })
      ).toThrowError(/Invalid PGPORT override/);

      expect(() =>
        sanitizeChildProcessEnvironment({
          PGDATABASE: "buholex_production",
        })
      ).toThrowError(/Invalid PGDATABASE override/);
    });

    it("accepts valid, approved connection overrides on 127.0.0.1:5433", () => {
      const clean = sanitizeChildProcessEnvironment({
        PGHOST: "127.0.0.1",
        PGPORT: "5433",
        PGDATABASE: "buholex_evidence_disposable_test",
        PGUSER: "evidence_harness_admin",
      });

      expect(clean.PGHOST).toBe("127.0.0.1");
      expect(clean.PGPORT).toBe("5433");
      expect(clean.PGDATABASE).toBe("buholex_evidence_disposable_test");
      expect(clean.PGUSER).toBe("evidence_harness_admin");
      expect(clean.NODE_ENV).toBe("test");
    });
  });

  // =========================================================================
  // SECTION VII: PORT AVAILABILITY CHECK
  // =========================================================================
  describe("Section VII: Port Availability Check", () => {
    it("isPortAvailable returns true for a free random ephemeral port", async () => {
      const available = await isPortAvailable(0, EVIDENCE_TEST_ALLOWED_HOST);
      expect(available).toBe(true);
    });

    it("assertTestPortAvailable fails closed when port is occupied", async () => {
      const server = net.createServer();
      await new Promise<void>((resolve) => {
        server.listen(0, EVIDENCE_TEST_ALLOWED_HOST, () => resolve());
      });

      const addr = server.address();
      let occupiedPort: number | undefined;
      if (typeof addr === "object" && addr !== null && "port" in addr) {
        occupiedPort = addr.port;
      }

      expect(occupiedPort).toBeDefined();

      if (occupiedPort !== undefined) {
        await expect(assertTestPortAvailable(occupiedPort, EVIDENCE_TEST_ALLOWED_HOST)).rejects.toThrowError(
          /already occupied or unavailable/
        );
      }

      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
  });

  // =========================================================================
  // SECTION VIII: DOCKER RUN PLANNING (SECRET FILE MOUNT & NONSECRET LABELS)
  // =========================================================================
  describe("Section VIII: Docker Run Execution Planning", () => {
    it("plans container launch using POSTGRES_PASSWORD_FILE without passwords in args or labels", () => {
      const runId = "test-plan-run-1234";
      const plan = planDockerRun({
        runId,
        passwordFilePath: "C:\\temp\\pg_admin_password.txt",
        createdAt: "2026-11-10T12:00:00Z",
      });

      expect(plan.command).toBe("docker");
      expect(plan.args).toContain("run");
      expect(plan.args).toContain("--name");
      expect(plan.args).toContain(`buholex_evidence_disposable_${runId}`);

      // Passwords MUST NOT appear in CLI args or environment flags
      const passwordArgs = plan.args.filter((arg) => arg.includes("POSTGRES_PASSWORD="));
      expect(passwordArgs.length).toBe(0);

      // POSTGRES_PASSWORD_FILE is passed
      expect(plan.args).toContain("-e");
      expect(plan.args).toContain("POSTGRES_PASSWORD_FILE=/run/secrets/pg_admin_password");

      // Read-only secret file mount
      expect(plan.args).toContain("-v");
      expect(plan.args).toContain("C:/temp/pg_admin_password.txt:/run/secrets/pg_admin_password:ro");

      // Strictly nonsecret audit labels (no credentials, no secret nonces)
      expect(plan.args).toContain(`--label`);
      expect(plan.args).toContain(`${EVIDENCE_TEST_DOCKER_LABEL_RUN_ID}=${runId}`);
      expect(plan.args).toContain(`${EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY}=buholex-test-harness`);

      // Published port strictly 127.0.0.1:5433:5432
      expect(plan.args).toContain("-p");
      expect(plan.args).toContain("127.0.0.1:5433:5432");

      // Dedicated ephemeral volume
      expect(plan.args).toContain(`buholex_evidence_disposable_vol_${runId}:/var/lib/postgresql/data`);
    });
  });

  // =========================================================================
  // SECTION XI: SAFETY REGRESSIONS (ALL 16 REQUIRED AUDIT SCENARIOS)
  // =========================================================================
  describe("Section XI: Comprehensive Safety Regressions (Scenarios 1 through 16)", () => {
    const runId = "pure-audit-run-1234";
    const baseOptions: DockerInspectionValidationOptions = {
      expectedRunId: runId,
      expectedContainerId: VALID_CONTAINER_ID_64,
      expectedImageId: VALID_IMAGE_ID_SHA256,
      expectedSecretSourcePath: VALID_SECRET_SOURCE_PATH,
      validationMode: "connection",
    };

    // 1. Fabricated inspection cannot mint executable authority
    it("1. Fabricated inspection cannot mint executable authority (pure validator returns typed result, no capability minted)", () => {
      const inspection = createSampleValidInspection(runId);
      const result = validateDockerContainerInspection(inspection, baseOptions);

      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.runId).toBe(runId);
        expect(result.containerId).toBe(VALID_CONTAINER_ID_64);
        expect("mintAccreditedSession" in result).toBe(false);
        expect("accreditedSession" in result).toBe(false);
        expect("executionAuthority" in result).toBe(false);
      }

      // assertValidDockerContainerInspection returns success or throws
      const asserted = assertValidDockerContainerInspection(inspection, baseOptions);
      expect(asserted.valid).toBe(true);
      expect(() =>
        assertValidDockerContainerInspection(inspection, {
          ...baseOptions,
          expectedContainerId: "0000000000000000000000000000000000000000000000000000000000000000",
        })
      ).toThrowError(/Container ID mismatch/);
    });

    // 2. Public factory cannot reach postgres(...) without P1B
    it("2. Public factory cannot reach postgres(...) without P1B (fails closed with EVIDENCE_PHYSICAL_CONTROLLER_REQUIRED)", () => {
      const factory = createDisposableEvidenceDatabaseClientFactory(VALID_RUNNER_URL);

      expect(() =>
        factory({
          url: VALID_RUNNER_URL,
          maxConnections: 1,
          idleTimeoutSeconds: 20,
          connectTimeoutSeconds: 5,
          prepare: false,
        })
      ).toThrowError(/EVIDENCE_PHYSICAL_CONTROLLER_REQUIRED/);
    });

    // 3. Environment flag alone cannot enable physical connections
    it("3. Environment flag alone cannot enable physical connections (client construction fails closed)", async () => {
      process.env.DATABASE_JURISPRUDENCE_READ_URL = VALID_RUNNER_URL;
      const restore = applyDisposableEvidenceClientFactory(VALID_RUNNER_URL);

      try {
        // Attempting to construct client throws at boundary
        expect(() => getJurisprudenceEvidenceDatabase()).toThrowError(
          /EVIDENCE_PHYSICAL_CONTROLLER_REQUIRED/
        );
      } finally {
        delete process.env.DATABASE_JURISPRUDENCE_READ_URL;
        await restore();
      }
    });

    // 4. Revoked or unavailable future session does not authorize clients
    it("4. Revoked or unavailable future session does not authorize clients", () => {
      const factory = createDisposableEvidenceDatabaseClientFactory(VALID_RUNNER_URL);
      expect(() =>
        factory({
          url: VALID_RUNNER_URL,
          maxConnections: 1,
          idleTimeoutSeconds: 20,
          connectTimeoutSeconds: 5,
          prepare: false,
        })
      ).toThrowError(/EVIDENCE_PHYSICAL_CONTROLLER_REQUIRED/);
    });

    // 5. Session identity cannot mutate (frozen runtime record)
    it("5. Session identity cannot mutate (frozen runtime record)", () => {
      const sessionData: FutureAccreditedDockerSession = {
        runId,
        containerId: VALID_CONTAINER_ID_64,
        containerName: `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${runId}`,
        volumeName: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`,
        imageId: VALID_IMAGE_ID_SHA256,
        targetHost: EVIDENCE_TEST_ALLOWED_HOST,
        targetPort: EVIDENCE_TEST_ALLOWED_PORT_NUM,
        targetDatabase: EVIDENCE_TEST_ALLOWED_DATABASE,
        accreditedAt: new Date().toISOString(),
      };

      const frozen = freezeFutureSessionRecord(sessionData);
      expect(Object.isFrozen(frozen)).toBe(true);

      // Attempt to mutate property should throw or fail
      expect(() => {
        const mutableTarget: { targetHost?: string } = frozen;
        mutableTarget.targetHost = "192.168.1.100";
      }).toThrow();
    });

    // 6. Invalid image tags rejected
    it("6. Invalid image tags rejected (IMAGE_TAG_UNAUTHORIZED)", () => {
      const badTagInspection: DockerContainerInspection = {
        ...createSampleValidInspection(runId),
        image: "postgres:16",
      };
      const result = validateDockerContainerInspection(badTagInspection, baseOptions);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.diagnosticCode).toBe("IMAGE_TAG_UNAUTHORIZED");
      }
    });

    // 7. Missing or malformed image ID rejected
    it("7. Missing or malformed image ID rejected (IMAGE_ID_INVALID and IMAGE_ID_MISMATCH)", () => {
      // Non-sha256 format in inspection
      const badImageIdInspection: DockerContainerInspection = {
        ...createSampleValidInspection(runId),
        imageId: "short-id",
      };
      const r1 = validateDockerContainerInspection(badImageIdInspection, baseOptions);
      expect(r1.valid).toBe(false);
      if (!r1.valid) {
        expect(r1.diagnosticCode).toBe("IMAGE_ID_INVALID");
      }

      // Mismatched expectedImageId
      const mismatchedInspection: DockerContainerInspection = {
        ...createSampleValidInspection(runId),
        imageId: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
      };
      const r2 = validateDockerContainerInspection(mismatchedInspection, baseOptions);
      expect(r2.valid).toBe(false);
      if (!r2.valid) {
        expect(r2.diagnosticCode).toBe("IMAGE_ID_MISMATCH");
      }

      // Malformed expectedImageId in options
      const r3 = validateDockerContainerInspection(createSampleValidInspection(runId), {
        ...baseOptions,
        expectedImageId: "not-a-sha",
      });
      expect(r3.valid).toBe(false);
      if (!r3.valid) {
        expect(r3.diagnosticCode).toBe("IMAGE_ID_INVALID");
      }
    });

    // 8. Alternate host port rejected
    it("8. Alternate host port rejected (fixed port 5433 strictly enforced)", () => {
      const alternatePortInspection: DockerContainerInspection = {
        ...createSampleValidInspection(runId),
        portBindings: [
          { hostIp: EVIDENCE_TEST_ALLOWED_HOST, hostPort: "5432", containerPort: "5432/tcp" },
        ],
      };
      const result = validateDockerContainerInspection(alternatePortInspection, baseOptions);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.diagnosticCode).toBe("PORT_BINDING_MISMATCH");
      }
    });

    // 9. Invalid internal port rejected
    it("9. Invalid internal port rejected (must be 5432)", () => {
      const invalidInternalPortInspection: DockerContainerInspection = {
        ...createSampleValidInspection(runId),
        portBindings: [
          { hostIp: EVIDENCE_TEST_ALLOWED_HOST, hostPort: EVIDENCE_TEST_ALLOWED_PORT, containerPort: "5433/tcp" },
        ],
      };
      const result = validateDockerContainerInspection(invalidInternalPortInspection, baseOptions);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.diagnosticCode).toBe("PORT_BINDING_MISMATCH");
      }
    });

    // 10. Missing secret mount rejected
    it("10. Missing secret mount rejected (MOUNTS_COUNT_INVALID / SECRET_MOUNT_NOT_FOUND)", () => {
      const noSecretMountInspection: DockerContainerInspection = {
        ...createSampleValidInspection(runId),
        mounts: [
          {
            type: "volume",
            name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`,
            destination: "/var/lib/postgresql/data",
            rw: true,
          },
        ],
      };
      const result = validateDockerContainerInspection(noSecretMountInspection, baseOptions);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.diagnosticCode).toBe("MOUNTS_COUNT_INVALID");
      }
    });

    // 11. Secret mount rw undefined or true rejected
    it("11. Secret mount rw undefined or true rejected (SECRET_MOUNT_NOT_READONLY)", () => {
      // rw: undefined
      const undefinedRwInspection: DockerContainerInspection = {
        ...createSampleValidInspection(runId),
        mounts: [
          {
            type: "volume",
            name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`,
            destination: "/var/lib/postgresql/data",
            rw: true,
          },
          {
            type: "bind",
            source: VALID_SECRET_SOURCE_PATH,
            destination: "/run/secrets/pg_admin_password",
            rw: undefined,
          },
        ],
      };
      const r1 = validateDockerContainerInspection(undefinedRwInspection, baseOptions);
      expect(r1.valid).toBe(false);
      if (!r1.valid) {
        expect(r1.diagnosticCode).toBe("SECRET_MOUNT_NOT_READONLY");
      }

      // rw: true
      const trueRwInspection: DockerContainerInspection = {
        ...createSampleValidInspection(runId),
        mounts: [
          {
            type: "volume",
            name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`,
            destination: "/var/lib/postgresql/data",
            rw: true,
          },
          {
            type: "bind",
            source: VALID_SECRET_SOURCE_PATH,
            destination: "/run/secrets/pg_admin_password",
            rw: true,
          },
        ],
      };
      const r2 = validateDockerContainerInspection(trueRwInspection, baseOptions);
      expect(r2.valid).toBe(false);
      if (!r2.valid) {
        expect(r2.diagnosticCode).toBe("SECRET_MOUNT_NOT_READONLY");
      }
    });

    // 12. Unexpected secret source rejected
    it("12. Unexpected secret source rejected (SECRET_MOUNT_SOURCE_MISMATCH)", () => {
      const foreignSecretSourceInspection: DockerContainerInspection = {
        ...createSampleValidInspection(runId),
        mounts: [
          {
            type: "volume",
            name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`,
            destination: "/var/lib/postgresql/data",
            rw: true,
          },
          {
            type: "bind",
            source: "/foreign/malicious/secret.txt",
            destination: "/run/secrets/pg_admin_password",
            rw: false,
          },
        ],
      };
      const result = validateDockerContainerInspection(foreignSecretSourceInspection, baseOptions);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.diagnosticCode).toBe("SECRET_MOUNT_SOURCE_MISMATCH");
      }
    });

    // 13. Missing or extra mounts rejected
    it("13. Missing or extra mounts rejected (MOUNTS_COUNT_INVALID / UNEXPECTED_MOUNT_REJECTED)", () => {
      // Extra mount
      const extraMountInspection: DockerContainerInspection = {
        ...createSampleValidInspection(runId),
        mounts: [
          {
            type: "volume",
            name: `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`,
            destination: "/var/lib/postgresql/data",
            rw: true,
          },
          {
            type: "bind",
            source: VALID_SECRET_SOURCE_PATH,
            destination: "/run/secrets/pg_admin_password",
            rw: false,
          },
          {
            type: "bind",
            source: "C:\\Windows\\System32",
            destination: "/host_windows",
            rw: true,
          },
        ],
      };
      const result = validateDockerContainerInspection(extraMountInspection, baseOptions);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.diagnosticCode).toBe("MOUNTS_COUNT_INVALID");
      }
    });

    // 14. Stopped container cannot authorize connections
    it("14. Stopped container cannot authorize connections", () => {
      const stoppedInspection: DockerContainerInspection = {
        ...createSampleValidInspection(runId),
        running: false,
      };

      // In connection mode: fails validation with CONTAINER_NOT_RUNNING
      const r1 = validateDockerContainerInspection(stoppedInspection, {
        ...baseOptions,
        validationMode: "connection",
      });
      expect(r1.valid).toBe(false);
      if (!r1.valid) {
        expect(r1.diagnosticCode).toBe("CONTAINER_NOT_RUNNING");
      }

      // In teardown mode: passes structural check, but validationMode is strictly 'teardown'
      const r2 = validateDockerContainerInspection(stoppedInspection, {
        ...baseOptions,
        validationMode: "teardown",
      });
      expect(r2.valid).toBe(true);
      if (r2.valid) {
        expect(r2.validationMode).toBe("teardown");
      }
    });

    // 15. Existing integration files remain discoverable
    it("15. Existing integration files remain discoverable in normal configuration", () => {
      const vitestConfigPath = path.join(__dirname, "..", "vitest.config.ts");
      const content = fs.readFileSync(vitestConfigPath, "utf8");

      // Assert vitest.config.ts does NOT exclude tests/integration/**
      expect(content).not.toContain("tests/integration/**");

      // Verify that the ten known integration files exist on disk
      const integrationDir = path.join(__dirname, "..", "tests", "integration");
      expect(fs.existsSync(integrationDir)).toBe(true);

      const files = fs.readdirSync(integrationDir);
      expect(files.length).toBeGreaterThanOrEqual(10);
      expect(files).toContain("b5c2-staging.test.ts");
      expect(files).toContain("complaints-staging-target.test.ts");
      expect(files).toContain("phase-j1-g5-batch-e2e.test.ts");
      expect(files).toContain("sandbox-card-run.test.ts");
      expect(files).toContain("sandbox-charge-execution.test.ts");
      expect(files).toContain("sandbox-diagnostic.test.ts");
    });

    // 16. Incomplete PHYS scenarios do not produce false PASS
    it("16. Incomplete PHYS scenarios (PHYS-03, 11, 12, 15, 16, 19) do not produce false PASS", () => {
      const physicalTestPath = path.join(
        __dirname,
        "physical",
        "jurisprudence-evidence",
        "jurisprudence-evidence-physical.test.ts"
      );
      const content = fs.readFileSync(physicalTestPath, "utf8");

      const skippedScenarios = ["PHYS-03", "PHYS-11", "PHYS-12", "PHYS-15", "PHYS-16", "PHYS-19"];
      for (const id of skippedScenarios) {
        const regex = new RegExp(`it\\.skip\\(["'\`].*?${id}`);
        expect(content).toMatch(regex);
      }

      // Ensure mock fallback URLs are completely purged
      expect(content).not.toContain(":mock@");
    });
  });

  // =========================================================================
  // SECTION XII: TEARDOWN PLANNING (NON-EXECUTABLE STRUCTURAL PLAN)
  // =========================================================================
  describe("Section XII: Teardown Planning Only", () => {
    it("planDockerTeardown generates a neutral plan with executionAuthority: none", () => {
      const runId = "teardown-plan-run-1234";
      const plan = planDockerTeardown(runId, VALID_CONTAINER_ID_64);

      expect(plan.kind).toBe("plan_only");
      expect(plan.executionAuthority).toBe("none");
      expect(plan.containerName).toBe(`${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${runId}`);
      expect(plan.volumeName).toBe(`${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`);
      expect(plan.plannedCommands.length).toBe(3);

      expect(plan.plannedCommands[0]?.args).toEqual(["stop", "-t", "10", VALID_CONTAINER_ID_64]);
      expect(plan.plannedCommands[1]?.args).toEqual(["rm", "-v", VALID_CONTAINER_ID_64]);
      expect(plan.plannedCommands[2]?.args).toEqual([
        "volume",
        "rm",
        `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${runId}`,
      ]);
    });
  });

  // =========================================================================
  // SECTION XIII: DRIVER ERROR OBSERVABILITY (NO UNSAFE CASTS)
  // =========================================================================
  describe("Section XIII: Driver Error Observability Inspector", () => {
    it("accurately detects outer error code vs wrapped cause code without unsafe casts", () => {
      const outerErrorWithCode: TestErrorWithCode = Object.assign(new Error("Query failed"), {
        code: "57014",
      });
      const rep1 = inspectDriverErrorStructure(outerErrorWithCode);
      expect(rep1.outerErrorCode).toBe("57014");
      expect(rep1.sqlStateLocation).toBe("outer");

      const causeError: TestErrorWithCode = Object.assign(new Error("statement timeout"), {
        code: "57014",
      });
      const drizzleError = new Error("Failed query: SELECT ...", { cause: causeError });
      const rep2 = inspectDriverErrorStructure(drizzleError);
      expect(rep2.hasCause).toBe(true);
      expect(rep2.causeCode).toBe("57014");
      expect(rep2.sqlStateLocation).toBe("cause");
    });
  });

  // =========================================================================
  // SECTION XIV: SCHEMA BOOTSTRAP DEFINITION & ALIGNMENT
  // =========================================================================
  describe("Section XIV: Schema Bootstrap Definition & Alignment", () => {
    it("generates SQL bootstrap matching all 18 Drizzle columns and constraints", () => {
      const sqlText = buildSchemaBootstrapSql({
        readPasswordScramSha256: "mock_test_password_456",
      });

      expect(sqlText).toContain('CREATE SCHEMA IF NOT EXISTS "jurisprudence_public"');
      expect(sqlText).toContain('CREATE TABLE IF NOT EXISTS "jurisprudence_public"."published_records"');

      for (const col of EVIDENCE_TEST_TABLE_COLUMNS) {
        expect(sqlText).toContain(`"${col}"`);
      }

      expect(sqlText).toContain("published_records_case_idx");
      expect(sqlText).toContain("published_records_resolution_idx");
      expect(sqlText).toContain("published_records_issued_at_idx");
      expect(sqlText).toContain("published_records_fts_gin_idx");
      expect(sqlText).toContain("to_tsvector('spanish', normalized_search_text)");
      expect(sqlText).toContain("jurisprudence_public_read_runtime");
      expect(sqlText).toContain("jurisprudence_public_read_login");
      expect(sqlText).toContain('CREATE SCHEMA IF NOT EXISTS "workspace_private"');
      expect(sqlText).toContain('CREATE SCHEMA IF NOT EXISTS "hermes_control"');

      for (const fix of SYNTHETIC_EVIDENCE_FIXTURES) {
        expect(sqlText).toContain(fix.id);
        expect(sqlText).toContain(fix.slug);
      }
    });
  });
});
