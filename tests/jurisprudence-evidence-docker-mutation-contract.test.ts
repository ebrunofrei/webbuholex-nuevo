/**
 * PURE MOCK DOCKER MUTATION COMMAND CONTRACT & SAFETY VALIDATION TESTS
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-E3-I2-P2-I2-P2-I1
 *
 * Verifies:
 * - All five exact command shapes (CREATE_VOLUME, RUN_CONTAINER, STOP_CONTAINER,
 *   REMOVE_CONTAINER, REMOVE_VOLUME)
 * - Correct context (`desktop-linux`), endpoint, and Windows executable pinning
 * - Correct signed runId binding across all resource names and labels
 * - Correct immutable image digest association and explicit tag/digest convention disclosure
 * - Volume ownership labels in CREATE_VOLUME argv
 * - Exact 64-hex container ID requirement for STOP_CONTAINER and REMOVE_CONTAINER
 *   (no container-name fallback)
 * - Zero plaintext passwords or credentials in argv or errors
 * - Rejection of forbidden flags, remote endpoints, and command injection
 * - Fail-closed rejection of PURGE_SECRETS
 * - Pure claim-to-command identity reconciliation (`validateClaimToCommandIdentity`)
 * - Mock-only outcome classification (`classifyMockMutationOutcome`) distinguishing
 *   confirmed vs. uncertain outcomes and requiring post-creation ownership verification
 * - Zero real side effects, zero child_process imports, physicalExecutionAuthorized: false
 *
 * ZERO UNSAFE TYPE CASTS. ZERO ESLINT SUPPRESSIONS.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it, expect } from "vitest";
import {
  SUPPORTED_DOCKER_MUTATION_OPERATIONS,
  EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE,
  EVIDENCE_DOCKER_HARNESS_VERSION_VALUE,
  EVIDENCE_DOCKER_CONTAINER_STOP_TIMEOUT_SECONDS,
  EVIDENCE_DOCKER_POSTGRES_DATA_MOUNT_DEST,
  EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST,
  EVIDENCE_DOCKER_POSTGRES_INITDB_ARGS_VALUE,
  IMAGE_REFERENCE_CONVENTION_NOTE,
  MOCK_MUTATION_RESULT_CATEGORIES,
  DockerMutationContractError,
  buildDockerMutationCommandSpec,
  assertMutationArgvSafety,
  verifyMutationCommandSpecIntegrity,
  validateClaimToCommandIdentity,
  classifyMockMutationOutcome,
  type DockerMutationCommandSpec,
} from "./helpers/jurisprudence-evidence-docker-mutation-contract";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
} from "./helpers/jurisprudence-evidence-docker-controller";
import {
  DEFAULT_DOCKER_EXECUTABLE_WINDOWS,
  APPROVED_DOCKER_EXECUTABLE_PATHS_WINDOWS,
} from "./helpers/jurisprudence-evidence-docker-cli-reader";
import {
  EVIDENCE_TEST_ALLOWED_HOST,
  EVIDENCE_TEST_ALLOWED_PORT_NUM,
  EVIDENCE_TEST_ALLOWED_DATABASE,
  EVIDENCE_TEST_ADMIN_USER,
  EVIDENCE_TEST_DOCKER_IMAGE,
  EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX,
  EVIDENCE_TEST_DOCKER_VOLUME_PREFIX,
  EVIDENCE_TEST_DOCKER_LABEL_RUN_ID,
  EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT,
  EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB,
  EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT,
  EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION,
  validateDockerContainerInspection,
  createDisposableEvidenceDatabaseClientFactory,
  EVIDENCE_TEST_RUNNER_USER,
  EVIDENCE_TEST_ALLOWED_PORT,
} from "./helpers/jurisprudence-evidence-test-harness";
import { deriveCanonicalTargetIdentity } from "./helpers/jurisprudence-evidence-operator-authorizer";

const VALID_RUN_ID = "run_evidence_20261110_mut01";
const VALID_CONTAINER_NAME = `${EVIDENCE_TEST_DOCKER_CONTAINER_PREFIX}${VALID_RUN_ID}`;
const VALID_VOLUME_NAME = `${EVIDENCE_TEST_DOCKER_VOLUME_PREFIX}${VALID_RUN_ID}`;
const VALID_IMAGE_DIGEST =
  "sha256:31ba9c94a03ada9988f2bb493a22a75eef3a185884533e5cdbcd498ea835b08f";
const VALID_CONTAINER_ID_64 =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const VALID_CREATED_AT = "2026-11-10T21:00:00.000Z";
const VALID_SECRET_FILE_WIN = "C:\\buholex_secrets\\run_mut01\\pg_admin_password.txt";
const VALID_SECRET_FILE_NORMALIZED = "C:/buholex_secrets/run_mut01/pg_admin_password.txt";

describe("EVII-04-EVIDENCE-BRIDGE-E3-I2-P2-I2-P2-I1: Pure Mock Docker Mutation Command Contract & Safety Validation", () => {
  // =========================================================================
  // SECTION I: EXACT COMMAND SHAPES FOR ALL FIVE SUPPORTED OPERATIONS
  // =========================================================================

  it("1. CREATE_VOLUME constructs exact deterministic argv with volume ownership labels and local driver", () => {
    const spec = buildDockerMutationCommandSpec({
      operationType: "CREATE_VOLUME",
      signedRunId: VALID_RUN_ID,
      volumeName: VALID_VOLUME_NAME,
      createdAt: VALID_CREATED_AT,
    });

    expect(spec.kind).toBe("pure_docker_mutation_command_spec");
    expect(spec.operationType).toBe("CREATE_VOLUME");
    expect(spec.executablePath).toBe(DEFAULT_DOCKER_EXECUTABLE_WINDOWS);
    expect(spec.expectedDockerContext).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(spec.expectedDockerEndpoint).toBe(EXPECTED_DOCKER_ENDPOINT);
    expect(spec.signedRunId).toBe(VALID_RUN_ID);
    expect(spec.targetResourceIdentity).toBe(`vol:${VALID_VOLUME_NAME}`);
    expect(spec.shellInvocationAllowed).toBe(false);
    expect(spec.physicalExecutionAuthorized).toBe(false);
    expect(Object.isFrozen(spec)).toBe(true);
    expect(Object.isFrozen(spec.argv)).toBe(true);
    expect(Object.isFrozen(spec.metadata)).toBe(true);

    expect(spec.argv).toEqual([
      "--context",
      "desktop-linux",
      "volume",
      "create",
      "--driver",
      "local",
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_RUN_ID}=${VALID_RUN_ID}`,
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY}=${EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE}`,
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB}=${EVIDENCE_TEST_ALLOWED_DATABASE}`,
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT}=${VALID_CREATED_AT}`,
      VALID_VOLUME_NAME,
    ]);

    if (spec.operationType === "CREATE_VOLUME") {
      expect(spec.metadata.driver).toBe("local");
      expect(spec.metadata.labels[EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]).toBe(VALID_RUN_ID);
      expect(spec.metadata.labels[EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]).toBe(
        "buholex-test-harness"
      );
    }
  });

  it("2. RUN_CONTAINER constructs exact deterministic argv preserving ports, labels, mounts, secret-file mode, DB config, and image convention", () => {
    const spec = buildDockerMutationCommandSpec({
      operationType: "RUN_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerName: VALID_CONTAINER_NAME,
      volumeName: VALID_VOLUME_NAME,
      immutableImageDigest: VALID_IMAGE_DIGEST,
      secretFilePath: VALID_SECRET_FILE_WIN,
      createdAt: VALID_CREATED_AT,
    });

    expect(spec.operationType).toBe("RUN_CONTAINER");
    expect(spec.executablePath).toBe(DEFAULT_DOCKER_EXECUTABLE_WINDOWS);
    expect(spec.expectedDockerContext).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(spec.expectedDockerEndpoint).toBe(EXPECTED_DOCKER_ENDPOINT);
    expect(spec.signedRunId).toBe(VALID_RUN_ID);
    expect(spec.targetResourceIdentity).toBe(
      `container:${VALID_CONTAINER_NAME}:${VALID_VOLUME_NAME}:${VALID_IMAGE_DIGEST}`
    );
    expect(spec.shellInvocationAllowed).toBe(false);
    expect(spec.physicalExecutionAuthorized).toBe(false);

    expect(spec.argv).toEqual([
      "--context",
      "desktop-linux",
      "run",
      "-d",
      "--name",
      VALID_CONTAINER_NAME,
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_RUN_ID}=${VALID_RUN_ID}`,
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY}=${EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE}`,
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT}=${EVIDENCE_TEST_ALLOWED_PORT_NUM}`,
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB}=${EVIDENCE_TEST_ALLOWED_DATABASE}`,
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_CREATED_AT}=${VALID_CREATED_AT}`,
      "--label",
      `${EVIDENCE_TEST_DOCKER_LABEL_HARNESS_VERSION}=${EVIDENCE_DOCKER_HARNESS_VERSION_VALUE}`,
      "-p",
      `${EVIDENCE_TEST_ALLOWED_HOST}:${EVIDENCE_TEST_ALLOWED_PORT_NUM}:5432`,
      "-v",
      `${VALID_VOLUME_NAME}:${EVIDENCE_DOCKER_POSTGRES_DATA_MOUNT_DEST}`,
      "-v",
      `${VALID_SECRET_FILE_NORMALIZED}:${EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST}:ro`,
      "-e",
      `POSTGRES_DB=${EVIDENCE_TEST_ALLOWED_DATABASE}`,
      "-e",
      `POSTGRES_USER=${EVIDENCE_TEST_ADMIN_USER}`,
      "-e",
      `POSTGRES_PASSWORD_FILE=${EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST}`,
      "-e",
      `POSTGRES_INITDB_ARGS=${EVIDENCE_DOCKER_POSTGRES_INITDB_ARGS_VALUE}`,
      EVIDENCE_TEST_DOCKER_IMAGE,
      "-c",
      "password_encryption=scram-sha-256",
      "-c",
      "fsync=off",
      "-c",
      "synchronous_commit=off",
    ]);

    if (spec.operationType === "RUN_CONTAINER") {
      expect(spec.metadata.imageTagReference).toBe("postgres:17");
      expect(spec.metadata.expectedImmutableImageDigest).toBe(VALID_IMAGE_DIGEST);
      expect(spec.metadata.imageReferenceLimitationNote).toBe(
        IMAGE_REFERENCE_CONVENTION_NOTE
      );
      expect(spec.metadata.secretMountReadOnly).toBe(true);
      expect(spec.metadata.normalizedSecretFilePath).toBe(VALID_SECRET_FILE_NORMALIZED);
    }

    // Verify compatibility with validateDockerContainerInspection
    const inspectionResult = validateDockerContainerInspection(
      {
        id: VALID_CONTAINER_ID_64,
        name: `/${VALID_CONTAINER_NAME}`,
        image: EVIDENCE_TEST_DOCKER_IMAGE,
        imageId: VALID_IMAGE_DIGEST,
        running: true,
        labels: {
          [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: VALID_RUN_ID,
          [EVIDENCE_TEST_DOCKER_LABEL_MANAGED_BY]: EVIDENCE_DOCKER_HARNESS_MANAGED_BY_VALUE,
          [EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT]: String(EVIDENCE_TEST_ALLOWED_PORT_NUM),
          [EVIDENCE_TEST_DOCKER_LABEL_TARGET_DB]: EVIDENCE_TEST_ALLOWED_DATABASE,
        },
        portBindings: [
          {
            hostIp: EVIDENCE_TEST_ALLOWED_HOST,
            hostPort: String(EVIDENCE_TEST_ALLOWED_PORT_NUM),
            containerPort: "5432/tcp",
          },
        ],
        mounts: [
          {
            type: "volume",
            name: VALID_VOLUME_NAME,
            destination: EVIDENCE_DOCKER_POSTGRES_DATA_MOUNT_DEST,
            rw: true,
          },
          {
            type: "bind",
            source: VALID_SECRET_FILE_NORMALIZED,
            destination: EVIDENCE_DOCKER_POSTGRES_SECRET_MOUNT_DEST,
            rw: false,
          },
        ],
      },
      {
        expectedRunId: VALID_RUN_ID,
        expectedContainerId: VALID_CONTAINER_ID_64,
        expectedImageId: VALID_IMAGE_DIGEST,
        expectedSecretSourcePath: VALID_SECRET_FILE_WIN,
        validationMode: "connection",
      }
    );
    expect(inspectionResult.valid).toBe(true);
  });

  it("3. STOP_CONTAINER constructs exact deterministic argv targeting full 64-hex container ID only", () => {
    const spec = buildDockerMutationCommandSpec({
      operationType: "STOP_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerId: VALID_CONTAINER_ID_64,
      containerName: VALID_CONTAINER_NAME,
    });

    expect(spec.operationType).toBe("STOP_CONTAINER");
    expect(spec.targetResourceIdentity).toBe(
      `container:${VALID_CONTAINER_ID_64}:${VALID_CONTAINER_NAME}`
    );
    expect(spec.argv).toEqual([
      "--context",
      "desktop-linux",
      "stop",
      "-t",
      EVIDENCE_DOCKER_CONTAINER_STOP_TIMEOUT_SECONDS,
      VALID_CONTAINER_ID_64,
    ]);
    // Container name is NEVER passed as a CLI target in stop argv
    expect(spec.argv).not.toContain(VALID_CONTAINER_NAME);
  });

  it("4. REMOVE_CONTAINER constructs exact deterministic argv targeting full 64-hex container ID only", () => {
    const spec = buildDockerMutationCommandSpec({
      operationType: "REMOVE_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerId: VALID_CONTAINER_ID_64,
      containerName: VALID_CONTAINER_NAME,
    });

    expect(spec.operationType).toBe("REMOVE_CONTAINER");
    expect(spec.targetResourceIdentity).toBe(
      `container:${VALID_CONTAINER_ID_64}:${VALID_CONTAINER_NAME}`
    );
    expect(spec.argv).toEqual([
      "--context",
      "desktop-linux",
      "rm",
      "-v",
      VALID_CONTAINER_ID_64,
    ]);
    // Container name is NEVER passed as a CLI target in rm argv
    expect(spec.argv).not.toContain(VALID_CONTAINER_NAME);
  });

  it("5. REMOVE_VOLUME constructs exact deterministic argv targeting validated run-bound volume name", () => {
    const spec = buildDockerMutationCommandSpec({
      operationType: "REMOVE_VOLUME",
      signedRunId: VALID_RUN_ID,
      volumeName: VALID_VOLUME_NAME,
    });

    expect(spec.operationType).toBe("REMOVE_VOLUME");
    expect(spec.targetResourceIdentity).toBe(`vol:${VALID_VOLUME_NAME}`);
    expect(spec.argv).toEqual([
      "--context",
      "desktop-linux",
      "volume",
      "rm",
      VALID_VOLUME_NAME,
    ]);
  });

  // =========================================================================
  // SECTION II: NEGATIVE VALIDATION (PURGE_SECRETS, CONTEXT, ENDPOINT, EXE, IDs)
  // =========================================================================

  it("6. PURGE_SECRETS fails closed in both command builder and claim-to-command validator (SECRET_PATH_OWNERSHIP_UNVERIFIED)", () => {
    expect(() =>
      buildDockerMutationCommandSpec({
        operationType: "PURGE_SECRETS",
        signedRunId: VALID_RUN_ID,
        secretDirectoryPath: "C:\\buholex_secrets\\run_mut01",
      })
    ).toThrowError(/SECRET_PATH_OWNERSHIP_UNVERIFIED/);

    const validVolumeSpec = buildDockerMutationCommandSpec({
      operationType: "CREATE_VOLUME",
      signedRunId: VALID_RUN_ID,
      volumeName: VALID_VOLUME_NAME,
      createdAt: VALID_CREATED_AT,
    });

    expect(() =>
      validateClaimToCommandIdentity({
        scopeInput: {
          operationType: "PURGE_SECRETS",
          secretDirectoryPath: "C:\\buholex_secrets\\run_mut01",
        },
        commandSpec: validVolumeSpec,
        signedSessionRunId: VALID_RUN_ID,
        expectedImmutableImageDigest: VALID_IMAGE_DIGEST,
      })
    ).toThrowError(/SECRET_PATH_OWNERSHIP_UNVERIFIED/);
  });

  it("7. Rejects unapproved Docker contexts and remote or mismatched endpoints", () => {
    expect(() =>
      buildDockerMutationCommandSpec({
        operationType: "CREATE_VOLUME",
        signedRunId: VALID_RUN_ID,
        volumeName: VALID_VOLUME_NAME,
        createdAt: VALID_CREATED_AT,
        expectedDockerContext: "default",
      })
    ).toThrowError(/CONTEXT_NOT_APPROVED/);

    for (const remoteEndpoint of [
      "tcp://127.0.0.1:2375",
      "http://remote-host:2375",
      "https://remote-host:2376",
      "ssh://operator@remote-host",
      "unix:///var/run/docker.sock",
    ]) {
      expect(() =>
        buildDockerMutationCommandSpec({
          operationType: "CREATE_VOLUME",
          signedRunId: VALID_RUN_ID,
          volumeName: VALID_VOLUME_NAME,
          createdAt: VALID_CREATED_AT,
          expectedDockerEndpoint: remoteEndpoint,
        })
      ).toThrowError(/ENDPOINT_REMOTE_REJECTED/);
    }

    expect(() =>
      buildDockerMutationCommandSpec({
        operationType: "CREATE_VOLUME",
        signedRunId: VALID_RUN_ID,
        volumeName: VALID_VOLUME_NAME,
        createdAt: VALID_CREATED_AT,
        expectedDockerEndpoint: "npipe:////./pipe/docker_engine",
      })
    ).toThrowError(/ENDPOINT_PATH_MISMATCH/);
  });

  it("8. Accepts approved Windows Docker executable paths and rejects bare, relative, or unapproved paths", () => {
    for (const approvedPath of APPROVED_DOCKER_EXECUTABLE_PATHS_WINDOWS) {
      const spec = buildDockerMutationCommandSpec({
        operationType: "REMOVE_VOLUME",
        signedRunId: VALID_RUN_ID,
        volumeName: VALID_VOLUME_NAME,
        executablePath: approvedPath,
      });
      expect(spec.executablePath).toBe(approvedPath);
    }

    for (const unapprovedPath of [
      "docker",
      "docker.exe",
      "./docker.exe",
      "/usr/bin/docker",
      "C:\\Windows\\System32\\cmd.exe",
      "C:\\Temp\\docker.exe",
      "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe;whoami",
    ]) {
      expect(() =>
        buildDockerMutationCommandSpec({
          operationType: "REMOVE_VOLUME",
          signedRunId: VALID_RUN_ID,
          volumeName: VALID_VOLUME_NAME,
          executablePath: unapprovedPath,
        })
      ).toThrowError(/EXECUTABLE_NOT_APPROVED/);
    }
  });

  it("9. Rejects foreign container names, foreign volume names, and mismatched runId suffixes", () => {
    expect(() =>
      buildDockerMutationCommandSpec({
        operationType: "CREATE_VOLUME",
        signedRunId: VALID_RUN_ID,
        volumeName: "buholex_evidence_disposable_vol_foreign_run_999",
        createdAt: VALID_CREATED_AT,
      })
    ).toThrowError(/FOREIGN_VOLUME_NAME_REJECTED/);

    expect(() =>
      buildDockerMutationCommandSpec({
        operationType: "RUN_CONTAINER",
        signedRunId: VALID_RUN_ID,
        containerName: "buholex_evidence_disposable_foreign_run_999",
        volumeName: VALID_VOLUME_NAME,
        immutableImageDigest: VALID_IMAGE_DIGEST,
        secretFilePath: VALID_SECRET_FILE_WIN,
        createdAt: VALID_CREATED_AT,
      })
    ).toThrowError(/FOREIGN_CONTAINER_NAME_REJECTED/);

    expect(() =>
      buildDockerMutationCommandSpec({
        operationType: "REMOVE_VOLUME",
        signedRunId: VALID_RUN_ID,
        volumeName: "production_postgres_data",
      })
    ).toThrowError(/FOREIGN_VOLUME_NAME_REJECTED/);
  });

  it("10. STOP_CONTAINER and REMOVE_CONTAINER reject container names, short hex IDs, and non-hex IDs as target IDs", () => {
    const invalidContainerIds = [
      VALID_CONTAINER_NAME, // Container name fallback strictly forbidden!
      "0123456789abcdef", // Short 16-hex ID
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcde", // 63 chars
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0", // 65 chars
      "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", // Non-hex
      "",
    ];

    for (const badId of invalidContainerIds) {
      expect(() =>
        buildDockerMutationCommandSpec({
          operationType: "STOP_CONTAINER",
          signedRunId: VALID_RUN_ID,
          containerId: badId,
          containerName: VALID_CONTAINER_NAME,
        })
      ).toThrowError(/INVALID_CONTAINER_ID/);

      expect(() =>
        buildDockerMutationCommandSpec({
          operationType: "REMOVE_CONTAINER",
          signedRunId: VALID_RUN_ID,
          containerId: badId,
          containerName: VALID_CONTAINER_NAME,
        })
      ).toThrowError(/INVALID_CONTAINER_ID/);
    }
  });

  it("11. Rejects plaintext passwords, forbidden flags, shell metacharacters, and tampered command specs", () => {
    expect(() =>
      assertMutationArgvSafety([
        "--context",
        "desktop-linux",
        "run",
        "-e",
        "POSTGRES_PASSWORD=cleartext_secret",
        "postgres:17",
      ])
    ).toThrowError(/PLAINTEXT_PASSWORD_PROHIBITED/);

    expect(() =>
      assertMutationArgvSafety([
        "--context",
        "desktop-linux",
        "run",
        "--privileged",
        "postgres:17",
      ])
    ).toThrowError(/FORBIDDEN_DOCKER_FLAG_REJECTED/);

    expect(() =>
      assertMutationArgvSafety([
        "--context",
        "desktop-linux",
        "run",
        "--network=host",
        "postgres:17",
      ])
    ).toThrowError(/FORBIDDEN_DOCKER_FLAG_REJECTED/);

    expect(() =>
      assertMutationArgvSafety([
        "--context",
        "desktop-linux",
        "volume",
        "create",
        "vol_name;rm -rf /",
      ])
    ).toThrowError(/ARGV_INJECTION_REJECTED/);

    expect(() =>
      assertMutationArgvSafety(["volume", "create", VALID_VOLUME_NAME])
    ).toThrowError(/CONTEXT_PINNING_REQUIRED/);

    // Tampered spec argv rejected by verifyMutationCommandSpecIntegrity
    const validStopSpec = buildDockerMutationCommandSpec({
      operationType: "STOP_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerId: VALID_CONTAINER_ID_64,
      containerName: VALID_CONTAINER_NAME,
    });

    const tamperedStopSpec: DockerMutationCommandSpec = {
      ...validStopSpec,
      argv: [
        "--context",
        "desktop-linux",
        "stop",
        "-t",
        "10",
        VALID_CONTAINER_NAME, // Tampered to use containerName instead of 64-hex ID
      ],
    };

    expect(() => verifyMutationCommandSpecIntegrity(tamperedStopSpec)).toThrowError(
      /UNAPPROVED_ARGV_STRUCTURE/
    );
  });

  it("12. Rejects malformed runId, image digest, createdAt timestamp, and unsafe secretFilePath", () => {
    expect(() =>
      buildDockerMutationCommandSpec({
        operationType: "CREATE_VOLUME",
        signedRunId: "bad;run",
        volumeName: VALID_VOLUME_NAME,
        createdAt: VALID_CREATED_AT,
      })
    ).toThrowError(/INVALID_RUN_ID/);

    expect(() =>
      buildDockerMutationCommandSpec({
        operationType: "CREATE_VOLUME",
        signedRunId: VALID_RUN_ID,
        volumeName: VALID_VOLUME_NAME,
        createdAt: "not-a-timestamp",
      })
    ).toThrowError(/INVALID_CREATED_AT_TIMESTAMP/);

    expect(() =>
      buildDockerMutationCommandSpec({
        operationType: "RUN_CONTAINER",
        signedRunId: VALID_RUN_ID,
        containerName: VALID_CONTAINER_NAME,
        volumeName: VALID_VOLUME_NAME,
        immutableImageDigest: "postgres:17", // Missing sha256:64hex
        secretFilePath: VALID_SECRET_FILE_WIN,
        createdAt: VALID_CREATED_AT,
      })
    ).toThrowError(/IMAGE_DIGEST_INVALID/);

    for (const unsafeSecretPath of [
      "",
      "relative/path/pg_admin_password.txt",
      "C:\\buholex_secrets\\..\\traversal\\pg_admin_password.txt",
      "C:\\buholex_secrets\\injected:colon\\pg_admin_password.txt",
      "C:\\buholex_secrets\\null\x00byte.txt",
      "C:\\buholex_secrets\\shell$(whoami).txt",
    ]) {
      expect(() =>
        buildDockerMutationCommandSpec({
          operationType: "RUN_CONTAINER",
          signedRunId: VALID_RUN_ID,
          containerName: VALID_CONTAINER_NAME,
          volumeName: VALID_VOLUME_NAME,
          immutableImageDigest: VALID_IMAGE_DIGEST,
          secretFilePath: unsafeSecretPath,
          createdAt: VALID_CREATED_AT,
        })
      ).toThrowError(/SECRET_FILE_PATH_INVALID/);
    }
  });

  // =========================================================================
  // SECTION III: CLAIM-TO-COMMAND IDENTITY RECONCILIATION
  // =========================================================================

  it("13. validateClaimToCommandIdentity succeeds when scope, commandSpec, signedSessionRunId, and image digest match", () => {
    const runSpec = buildDockerMutationCommandSpec({
      operationType: "RUN_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerName: VALID_CONTAINER_NAME,
      volumeName: VALID_VOLUME_NAME,
      immutableImageDigest: VALID_IMAGE_DIGEST,
      secretFilePath: VALID_SECRET_FILE_WIN,
      createdAt: VALID_CREATED_AT,
    });

    const scope = {
      operationType: "RUN_CONTAINER" as const,
      containerName: VALID_CONTAINER_NAME,
      volumeName: VALID_VOLUME_NAME,
      immutableImageDigest: VALID_IMAGE_DIGEST,
    };

    const binding = validateClaimToCommandIdentity({
      scopeInput: scope,
      commandSpec: runSpec,
      signedSessionRunId: VALID_RUN_ID,
      expectedImmutableImageDigest: VALID_IMAGE_DIGEST,
      claimedOperationType: "RUN_CONTAINER",
      claimedTargetResourceIdentity: deriveCanonicalTargetIdentity(scope),
    });

    expect(binding.kind).toBe("verified_claim_to_command_binding");
    expect(binding.operationType).toBe("RUN_CONTAINER");
    expect(binding.canonicalTargetIdentity).toBe(runSpec.targetResourceIdentity);
    expect(binding.signedRunId).toBe(VALID_RUN_ID);
    expect(binding.expectedImmutableImageDigest).toBe(VALID_IMAGE_DIGEST);
    expect(Object.isFrozen(binding)).toBe(true);
  });

  it("14. validateClaimToCommandIdentity rejects operationType, target identity, runId, and image digest mismatches", () => {
    const createVolSpec = buildDockerMutationCommandSpec({
      operationType: "CREATE_VOLUME",
      signedRunId: VALID_RUN_ID,
      volumeName: VALID_VOLUME_NAME,
      createdAt: VALID_CREATED_AT,
    });

    const runSpec = buildDockerMutationCommandSpec({
      operationType: "RUN_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerName: VALID_CONTAINER_NAME,
      volumeName: VALID_VOLUME_NAME,
      immutableImageDigest: VALID_IMAGE_DIGEST,
      secretFilePath: VALID_SECRET_FILE_WIN,
      createdAt: VALID_CREATED_AT,
    });

    // A. Scope operationType != commandSpec operationType
    expect(() =>
      validateClaimToCommandIdentity({
        scopeInput: {
          operationType: "REMOVE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        commandSpec: createVolSpec,
        signedSessionRunId: VALID_RUN_ID,
        expectedImmutableImageDigest: VALID_IMAGE_DIGEST,
      })
    ).toThrowError(/CLAIM_COMMAND_OPERATION_MISMATCH/);

    // B. Claimed operationType != commandSpec operationType
    expect(() =>
      validateClaimToCommandIdentity({
        scopeInput: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        commandSpec: createVolSpec,
        signedSessionRunId: VALID_RUN_ID,
        expectedImmutableImageDigest: VALID_IMAGE_DIGEST,
        claimedOperationType: "REMOVE_VOLUME",
      })
    ).toThrowError(/CLAIM_COMMAND_OPERATION_MISMATCH/);

    // C. Signed session runId mismatch
    expect(() =>
      validateClaimToCommandIdentity({
        scopeInput: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        commandSpec: createVolSpec,
        signedSessionRunId: "other_session_run_9999",
        expectedImmutableImageDigest: VALID_IMAGE_DIGEST,
      })
    ).toThrowError(/CLAIM_COMMAND_RUN_ID_MISMATCH/);

    // D. Claimed targetResourceIdentity mismatch
    expect(() =>
      validateClaimToCommandIdentity({
        scopeInput: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
        },
        commandSpec: createVolSpec,
        signedSessionRunId: VALID_RUN_ID,
        expectedImmutableImageDigest: VALID_IMAGE_DIGEST,
        claimedTargetResourceIdentity: "vol:buholex_evidence_disposable_vol_other",
      })
    ).toThrowError(/CLAIM_COMMAND_TARGET_MISMATCH/);

    // E. Image digest mismatch on RUN_CONTAINER
    const differentDigest =
      "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
    expect(() =>
      validateClaimToCommandIdentity({
        scopeInput: {
          operationType: "RUN_CONTAINER",
          containerName: VALID_CONTAINER_NAME,
          volumeName: VALID_VOLUME_NAME,
          immutableImageDigest: VALID_IMAGE_DIGEST,
        },
        commandSpec: runSpec,
        signedSessionRunId: VALID_RUN_ID,
        expectedImmutableImageDigest: differentDigest,
      })
    ).toThrowError(/CLAIM_COMMAND_IMAGE_DIGEST_MISMATCH/);

    // F. Unknown extra property in scope rejected by strict schema
    expect(() =>
      validateClaimToCommandIdentity({
        scopeInput: {
          operationType: "CREATE_VOLUME",
          volumeName: VALID_VOLUME_NAME,
          extraForbiddenField: "injected",
        },
        commandSpec: createVolSpec,
        signedSessionRunId: VALID_RUN_ID,
        expectedImmutableImageDigest: VALID_IMAGE_DIGEST,
      })
    ).toThrowError(/SCOPE_SCHEMA_INVALID/);
  });

  // =========================================================================
  // SECTION IV: MOCK-ONLY OUTCOME CLASSIFICATION CONTRACT
  // =========================================================================

  it("15. Exit code 0 on CREATE_VOLUME and RUN_CONTAINER requires postcondition ownership verification before CONFIRMED_SUCCESS_CANDIDATE", () => {
    const createVolSpec = buildDockerMutationCommandSpec({
      operationType: "CREATE_VOLUME",
      signedRunId: VALID_RUN_ID,
      volumeName: VALID_VOLUME_NAME,
      createdAt: VALID_CREATED_AT,
    });

    // Without postVerificationPassed: returns OWNERSHIP_VERIFICATION_REQUIRED
    const unverifiedVolOutcome = classifyMockMutationOutcome(createVolSpec, {
      stage: "post_dispatch_completed",
      subprocessResult: {
        stdout: `${VALID_VOLUME_NAME}\n`,
        stderr: "",
        exitCode: 0,
      },
    });
    expect(unverifiedVolOutcome.category).toBe("OWNERSHIP_VERIFICATION_REQUIRED");
    expect(unverifiedVolOutcome.ownershipProven).toBe(false);
    expect(unverifiedVolOutcome.outcomeConfirmed).toBe(false);
    if (unverifiedVolOutcome.category === "OWNERSHIP_VERIFICATION_REQUIRED") {
      expect(unverifiedVolOutcome.requiredVerification).toBe(
        "VOLUME_INSPECTION_OWNERSHIP_REQUIRED"
      );
      expect(unverifiedVolOutcome.candidateIdentifier).toBe(VALID_VOLUME_NAME);
    }

    // With postVerificationPassed === true: returns CONFIRMED_SUCCESS_CANDIDATE
    const verifiedVolOutcome = classifyMockMutationOutcome(createVolSpec, {
      stage: "post_dispatch_completed",
      subprocessResult: {
        stdout: `${VALID_VOLUME_NAME}\n`,
        stderr: "",
        exitCode: 0,
      },
      postVerificationPassed: true,
    });
    expect(verifiedVolOutcome.category).toBe("CONFIRMED_SUCCESS_CANDIDATE");
    expect(verifiedVolOutcome.ownershipProven).toBe(true);
    expect(verifiedVolOutcome.outcomeConfirmed).toBe(true);

    // Same for RUN_CONTAINER
    const runSpec = buildDockerMutationCommandSpec({
      operationType: "RUN_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerName: VALID_CONTAINER_NAME,
      volumeName: VALID_VOLUME_NAME,
      immutableImageDigest: VALID_IMAGE_DIGEST,
      secretFilePath: VALID_SECRET_FILE_WIN,
      createdAt: VALID_CREATED_AT,
    });

    const unverifiedRunOutcome = classifyMockMutationOutcome(runSpec, {
      stage: "post_dispatch_completed",
      subprocessResult: {
        stdout: `${VALID_CONTAINER_ID_64}\n`,
        stderr: "",
        exitCode: 0,
      },
    });
    expect(unverifiedRunOutcome.category).toBe("OWNERSHIP_VERIFICATION_REQUIRED");
    expect(unverifiedRunOutcome.ownershipProven).toBe(false);

    const failedVerificationRunOutcome = classifyMockMutationOutcome(runSpec, {
      stage: "post_dispatch_completed",
      subprocessResult: {
        stdout: `${VALID_CONTAINER_ID_64}\n`,
        stderr: "",
        exitCode: 0,
      },
      postVerificationPassed: false,
    });
    expect(failedVerificationRunOutcome.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
    if (failedVerificationRunOutcome.category === "DISPATCH_OUTCOME_UNKNOWN") {
      expect(failedVerificationRunOutcome.diagnosticCode).toBe(
        "CONTAINER_OWNERSHIP_VERIFICATION_FAILED"
      );
    }

    const verifiedRunOutcome = classifyMockMutationOutcome(runSpec, {
      stage: "post_dispatch_completed",
      subprocessResult: {
        stdout: `${VALID_CONTAINER_ID_64}\n`,
        stderr: "",
        exitCode: 0,
      },
      postVerificationPassed: true,
    });
    expect(verifiedRunOutcome.category).toBe("CONFIRMED_SUCCESS_CANDIDATE");
    expect(verifiedRunOutcome.ownershipProven).toBe(true);
  });

  it("16. Explicit pre-dispatch rejection vs. post-dispatch non-zero exit code uncertainty", () => {
    const stopSpec = buildDockerMutationCommandSpec({
      operationType: "STOP_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerId: VALID_CONTAINER_ID_64,
      containerName: VALID_CONTAINER_NAME,
    });

    // A. Pre-dispatch failure
    const preDispatch = classifyMockMutationOutcome(stopSpec, {
      stage: "pre_dispatch_rejected",
      diagnosticCode: "SCOPE_MISMATCH",
      reason: "Rejected before crossing boundary at C:\\Users\\Admin\\secret.txt",
    });
    expect(preDispatch.category).toBe("CONFIRMED_PRE_DISPATCH_FAILURE");
    expect(preDispatch.dispatchMayHaveBegun).toBe(false);
    expect(preDispatch.outcomeConfirmed).toBe(true);
    if (preDispatch.category === "CONFIRMED_PRE_DISPATCH_FAILURE") {
      expect(preDispatch.sanitizedReason).toContain("[REDACTED_HOST_PATH]");
    }

    // B. Non-zero exit code after dispatch boundary entry fails closed as DISPATCH_OUTCOME_UNKNOWN
    const daemonDown = classifyMockMutationOutcome(stopSpec, {
      stage: "post_dispatch_completed",
      subprocessResult: {
        stdout: "",
        stderr:
          "error during connect: This error may indicate that the docker daemon is not running.",
        exitCode: 1,
      },
    });
    expect(daemonDown.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
    expect(daemonDown.dispatchMayHaveBegun).toBe(true);
    expect(daemonDown.outcomeConfirmed).toBe(false);

    // C. Ambiguous non-zero exit code fails closed as DISPATCH_OUTCOME_UNKNOWN
    const ambiguousFailure = classifyMockMutationOutcome(stopSpec, {
      stage: "post_dispatch_completed",
      subprocessResult: {
        stdout: "",
        stderr:
          "Error response from daemon: context deadline exceeded while stopping container",
        exitCode: 1,
      },
    });
    expect(ambiguousFailure.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
    expect(ambiguousFailure.dispatchMayHaveBegun).toBe(true);
    expect(ambiguousFailure.outcomeConfirmed).toBe(false);
  });

  it("17. Timeout, abort, buffer overflow, lost response, and malformed stdout classify as DISPATCH_OUTCOME_UNKNOWN", () => {
    const runSpec = buildDockerMutationCommandSpec({
      operationType: "RUN_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerName: VALID_CONTAINER_NAME,
      volumeName: VALID_VOLUME_NAME,
      immutableImageDigest: VALID_IMAGE_DIGEST,
      secretFilePath: VALID_SECRET_FILE_WIN,
      createdAt: VALID_CREATED_AT,
    });

    // 1. Timeout
    const timeoutErr = Object.assign(new Error("Command timed out"), {
      code: "ETIMEDOUT",
    });
    const timeoutOutcome = classifyMockMutationOutcome(runSpec, {
      stage: "post_dispatch_transport_error",
      error: timeoutErr,
    });
    expect(timeoutOutcome.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
    if (timeoutOutcome.category === "DISPATCH_OUTCOME_UNKNOWN") {
      expect(timeoutOutcome.diagnosticCode).toBe("DOCKER_TIMEOUT");
    }

    // 2. AbortError
    const abortErr = new Error("The operation was aborted");
    abortErr.name = "AbortError";
    const abortOutcome = classifyMockMutationOutcome(runSpec, {
      stage: "post_dispatch_transport_error",
      error: abortErr,
    });
    expect(abortOutcome.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
    if (abortOutcome.category === "DISPATCH_OUTCOME_UNKNOWN") {
      expect(abortOutcome.diagnosticCode).toBe("DOCKER_ABORTED");
    }

    // 3. Lost response
    const lostOutcome = classifyMockMutationOutcome(runSpec, {
      stage: "post_dispatch_lost_response",
      reason: "IPC channel closed unexpectedly",
    });
    expect(lostOutcome.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
    if (lostOutcome.category === "DISPATCH_OUTCOME_UNKNOWN") {
      expect(lostOutcome.diagnosticCode).toBe("DOCKER_RESPONSE_LOST");
    }

    // 4. Malformed stdout on RUN_CONTAINER (short ID instead of 64-hex)
    const malformedRunStdout = classifyMockMutationOutcome(runSpec, {
      stage: "post_dispatch_completed",
      subprocessResult: {
        stdout: "0123456789abcdef\n",
        stderr: "",
        exitCode: 0,
      },
    });
    expect(malformedRunStdout.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
    if (malformedRunStdout.category === "DISPATCH_OUTCOME_UNKNOWN") {
      expect(malformedRunStdout.diagnosticCode).toBe("CONTAINER_ID_STDOUT_MALFORMED");
    }
  });

  // =========================================================================
  // SECTION V: PURE NON-EXECUTABLE & ARCHITECTURAL ISOLATION INVARIANTS
  // =========================================================================

  it("18. Module source contains zero child_process imports, zero ledger calls, zero unsafe casts, and preserves hard-closed physical gates", () => {
    const contractFilePath = path.join(
      __dirname,
      "helpers",
      "jurisprudence-evidence-docker-mutation-contract.ts"
    );
    const sourceCode = fs.readFileSync(contractFilePath, "utf8");

    expect(sourceCode).not.toContain("child_process");
    expect(sourceCode).not.toContain("execFile(");
    expect(sourceCode).not.toContain("spawn(");
    expect(sourceCode).not.toContain("claimDispatch(");
    expect(sourceCode).not.toContain("transitionClaim(");
    expect(sourceCode).not.toMatch(/\bas\s+any\b/);
    expect(sourceCode).not.toMatch(/\bas\s+unknown\s+as\b/);
    expect(sourceCode).not.toMatch(/\bas\s+never\b/);
    expect(sourceCode).not.toContain("@ts-ignore");
    expect(sourceCode).not.toContain("@ts-expect-error");
    expect(sourceCode).not.toContain("eslint-disable");

    expect(SUPPORTED_DOCKER_MUTATION_OPERATIONS).toEqual([
      "CREATE_VOLUME",
      "RUN_CONTAINER",
      "STOP_CONTAINER",
      "REMOVE_CONTAINER",
      "REMOVE_VOLUME",
    ]);
    expect(MOCK_MUTATION_RESULT_CATEGORIES).toEqual([
      "CONFIRMED_SUCCESS_CANDIDATE",
      "CONFIRMED_PRE_DISPATCH_FAILURE",
      "CONFIRMED_EXECUTION_FAILURE",
      "DISPATCH_OUTCOME_UNKNOWN",
      "OWNERSHIP_VERIFICATION_REQUIRED",
    ]);

    // Physical client factory remains hard-closed
    const runnerUrl = `postgres://${EVIDENCE_TEST_RUNNER_USER}:pwd@${EVIDENCE_TEST_ALLOWED_HOST}:${EVIDENCE_TEST_ALLOWED_PORT}/${EVIDENCE_TEST_ALLOWED_DATABASE}`;
    const factory = createDisposableEvidenceDatabaseClientFactory(runnerUrl);
    expect(() =>
      factory({
        url: runnerUrl,
        maxConnections: 1,
        idleTimeoutSeconds: 10,
        connectTimeoutSeconds: 5,
        prepare: false,
      })
    ).toThrowError(/EVIDENCE_PHYSICAL_CONTROLLER_REQUIRED/);

    // Error class prototype check
    const err = new DockerMutationContractError("Test error", "TEST_CODE");
    expect(err).toBeInstanceOf(DockerMutationContractError);
    expect(err.diagnosticCode).toBe("TEST_CODE");
  });

  // =========================================================================
  // SECTION VI: P2-I2-P2-I1-R1 REGRESSION TESTS (OUTCOME & METADATA INTEGRITY)
  // =========================================================================

  it("19. [R1-1] Nonzero exit with 'daemon is not running' returns DISPATCH_OUTCOME_UNKNOWN", () => {
    const createVolSpec = buildDockerMutationCommandSpec({
      operationType: "CREATE_VOLUME",
      signedRunId: VALID_RUN_ID,
      volumeName: VALID_VOLUME_NAME,
      createdAt: VALID_CREATED_AT,
    });

    const outcome = classifyMockMutationOutcome(createVolSpec, {
      stage: "post_dispatch_completed",
      subprocessResult: {
        stdout: "",
        stderr:
          "error during connect: Get \"http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.47/volumes/create\": open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified. In the default daemon configuration on Windows, the docker client must be run with elevated privileges to connect. This error may also indicate that the docker daemon is not running.",
        exitCode: 1,
      },
    });

    expect(outcome.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
    expect(outcome.dispatchMayHaveBegun).toBe(true);
    expect(outcome.outcomeConfirmed).toBe(false);
    expect(outcome.ownershipProven).toBe(false);
    if (outcome.category === "DISPATCH_OUTCOME_UNKNOWN") {
      expect(outcome.diagnosticCode).toBe("DOCKER_MUTATION_OUTCOME_UNCERTAIN");
    }
  });

  it("20. [R1-2] Nonzero exit with 'cannot connect to the docker daemon' returns DISPATCH_OUTCOME_UNKNOWN", () => {
    const runSpec = buildDockerMutationCommandSpec({
      operationType: "RUN_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerName: VALID_CONTAINER_NAME,
      volumeName: VALID_VOLUME_NAME,
      immutableImageDigest: VALID_IMAGE_DIGEST,
      secretFilePath: VALID_SECRET_FILE_WIN,
      createdAt: VALID_CREATED_AT,
    });

    const outcome = classifyMockMutationOutcome(runSpec, {
      stage: "post_dispatch_completed",
      subprocessResult: {
        stdout: "",
        stderr:
          "Cannot connect to the Docker daemon at npipe:////./pipe/dockerDesktopLinuxEngine. Is the docker daemon running?",
        exitCode: 125,
      },
    });

    expect(outcome.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
    expect(outcome.dispatchMayHaveBegun).toBe(true);
    expect(outcome.outcomeConfirmed).toBe(false);
    expect(outcome.ownershipProven).toBe(false);
    if (outcome.category === "DISPATCH_OUTCOME_UNKNOWN") {
      expect(outcome.diagnosticCode).toBe("DOCKER_MUTATION_OUTCOME_UNCERTAIN");
    }
  });

  it("21. [R1-3] Nonzero exit with 'access is denied' returns DISPATCH_OUTCOME_UNKNOWN", () => {
    const stopSpec = buildDockerMutationCommandSpec({
      operationType: "STOP_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerId: VALID_CONTAINER_ID_64,
      containerName: VALID_CONTAINER_NAME,
    });

    const outcome = classifyMockMutationOutcome(stopSpec, {
      stage: "post_dispatch_completed",
      subprocessResult: {
        stdout: "",
        stderr:
          "error during connect: open //./pipe/dockerDesktopLinuxEngine: Access is denied.",
        exitCode: 1,
      },
    });

    expect(outcome.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
    expect(outcome.dispatchMayHaveBegun).toBe(true);
    expect(outcome.outcomeConfirmed).toBe(false);
    expect(outcome.ownershipProven).toBe(false);
    if (outcome.category === "DISPATCH_OUTCOME_UNKNOWN") {
      expect(outcome.diagnosticCode).toBe("DOCKER_MUTATION_OUTCOME_UNCERTAIN");
    }
  });

  it("22. [R1-4] Nonzero exit with 'context not found' returns DISPATCH_OUTCOME_UNKNOWN", () => {
    const removeVolSpec = buildDockerMutationCommandSpec({
      operationType: "REMOVE_VOLUME",
      signedRunId: VALID_RUN_ID,
      volumeName: VALID_VOLUME_NAME,
    });

    const outcome = classifyMockMutationOutcome(removeVolSpec, {
      stage: "post_dispatch_completed",
      subprocessResult: {
        stdout: "",
        stderr: 'context "desktop-linux": context not found',
        exitCode: 1,
      },
    });

    expect(outcome.category).toBe("DISPATCH_OUTCOME_UNKNOWN");
    expect(outcome.dispatchMayHaveBegun).toBe(true);
    expect(outcome.outcomeConfirmed).toBe(false);
    expect(outcome.ownershipProven).toBe(false);
    if (outcome.category === "DISPATCH_OUTCOME_UNKNOWN") {
      expect(outcome.diagnosticCode).toBe("DOCKER_MUTATION_OUTCOME_UNCERTAIN");
    }
  });

  it("23. [R1-5] Explicit pre-dispatch rejection remains CONFIRMED_PRE_DISPATCH_FAILURE", () => {
    const removeContainerSpec = buildDockerMutationCommandSpec({
      operationType: "REMOVE_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerId: VALID_CONTAINER_ID_64,
      containerName: VALID_CONTAINER_NAME,
    });

    const outcome = classifyMockMutationOutcome(removeContainerSpec, {
      stage: "pre_dispatch_rejected",
      diagnosticCode: "OPERATOR_GRANT_EXPIRED",
      reason:
        "Operator grant expired before dispatch boundary at C:\\Users\\Admin\\key.pem",
    });

    expect(outcome.category).toBe("CONFIRMED_PRE_DISPATCH_FAILURE");
    expect(outcome.dispatchMayHaveBegun).toBe(false);
    expect(outcome.outcomeConfirmed).toBe(true);
    expect(outcome.ownershipProven).toBe(false);
    if (outcome.category === "CONFIRMED_PRE_DISPATCH_FAILURE") {
      expect(outcome.diagnosticCode).toBe("OPERATOR_GRANT_EXPIRED");
      expect(outcome.sanitizedReason).toContain("[REDACTED_HOST_PATH]");
    }
  });

  it("24. [R1-6] Tampered volume ownership metadata is rejected", () => {
    const createVolSpec = buildDockerMutationCommandSpec({
      operationType: "CREATE_VOLUME",
      signedRunId: VALID_RUN_ID,
      volumeName: VALID_VOLUME_NAME,
      createdAt: VALID_CREATED_AT,
    });

    if (createVolSpec.operationType !== "CREATE_VOLUME") {
      throw new Error("Expected CREATE_VOLUME command spec");
    }

    // A. Tampered metadata.runId while signedRunId and argv remain canonical
    const tamperedVolRunId: DockerMutationCommandSpec = {
      ...createVolSpec,
      metadata: {
        ...createVolSpec.metadata,
        runId: "tampered_foreign_run_id",
      },
    };
    expect(() => verifyMutationCommandSpecIntegrity(tamperedVolRunId)).toThrowError(
      /COMMAND_METADATA_INTEGRITY_MISMATCH/
    );

    // B. Tampered metadata.labels[RUN_ID] ownership label
    const tamperedVolLabelRunId: DockerMutationCommandSpec = {
      ...createVolSpec,
      metadata: {
        ...createVolSpec.metadata,
        labels: {
          ...createVolSpec.metadata.labels,
          [EVIDENCE_TEST_DOCKER_LABEL_RUN_ID]: "tampered_foreign_run_id",
        },
      },
    };
    expect(() => verifyMutationCommandSpecIntegrity(tamperedVolLabelRunId)).toThrowError(
      /COMMAND_METADATA_INTEGRITY_MISMATCH/
    );

    // C. Tampered REMOVE_VOLUME metadata.runId
    const removeVolSpec = buildDockerMutationCommandSpec({
      operationType: "REMOVE_VOLUME",
      signedRunId: VALID_RUN_ID,
      volumeName: VALID_VOLUME_NAME,
    });
    if (removeVolSpec.operationType !== "REMOVE_VOLUME") {
      throw new Error("Expected REMOVE_VOLUME command spec");
    }
    const tamperedRemoveVolRunId: DockerMutationCommandSpec = {
      ...removeVolSpec,
      metadata: {
        ...removeVolSpec.metadata,
        runId: "tampered_foreign_run_id",
      },
    };
    expect(() =>
      verifyMutationCommandSpecIntegrity(tamperedRemoveVolRunId)
    ).toThrowError(/COMMAND_METADATA_INTEGRITY_MISMATCH/);
  });

  it("25. [R1-7] Tampered container metadata is rejected", () => {
    const runSpec = buildDockerMutationCommandSpec({
      operationType: "RUN_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerName: VALID_CONTAINER_NAME,
      volumeName: VALID_VOLUME_NAME,
      immutableImageDigest: VALID_IMAGE_DIGEST,
      secretFilePath: VALID_SECRET_FILE_WIN,
      createdAt: VALID_CREATED_AT,
    });
    if (runSpec.operationType !== "RUN_CONTAINER") {
      throw new Error("Expected RUN_CONTAINER command spec");
    }

    // A. Tampered container metadata.runId
    const tamperedRunIdSpec: DockerMutationCommandSpec = {
      ...runSpec,
      metadata: {
        ...runSpec.metadata,
        runId: "tampered_container_run_id",
      },
    };
    expect(() => verifyMutationCommandSpecIntegrity(tamperedRunIdSpec)).toThrowError(
      /COMMAND_METADATA_INTEGRITY_MISMATCH/
    );

    // B. Tampered container label target_port in metadata.labels
    const tamperedPortLabelSpec: DockerMutationCommandSpec = {
      ...runSpec,
      metadata: {
        ...runSpec.metadata,
        labels: {
          ...runSpec.metadata.labels,
          [EVIDENCE_TEST_DOCKER_LABEL_TARGET_PORT]: "5432",
        },
      },
    };
    expect(() => verifyMutationCommandSpecIntegrity(tamperedPortLabelSpec)).toThrowError(
      /COMMAND_METADATA_INTEGRITY_MISMATCH/
    );

    // C. Tampered unnormalized secretFilePath in metadata.normalizedSecretFilePath
    const tamperedSecretPathSpec: DockerMutationCommandSpec = {
      ...runSpec,
      metadata: {
        ...runSpec.metadata,
        normalizedSecretFilePath: VALID_SECRET_FILE_WIN, // Backslashes instead of canonical normalized forward slashes
      },
    };
    expect(() => verifyMutationCommandSpecIntegrity(tamperedSecretPathSpec)).toThrowError(
      /COMMAND_METADATA_INTEGRITY_MISMATCH/
    );

    // D. Tampered STOP_CONTAINER metadata.runId
    const stopSpec = buildDockerMutationCommandSpec({
      operationType: "STOP_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerId: VALID_CONTAINER_ID_64,
      containerName: VALID_CONTAINER_NAME,
    });
    if (stopSpec.operationType !== "STOP_CONTAINER") {
      throw new Error("Expected STOP_CONTAINER command spec");
    }
    const tamperedStopRunIdSpec: DockerMutationCommandSpec = {
      ...stopSpec,
      metadata: {
        ...stopSpec.metadata,
        runId: "tampered_stop_run_id",
      },
    };
    expect(() => verifyMutationCommandSpecIntegrity(tamperedStopRunIdSpec)).toThrowError(
      /COMMAND_METADATA_INTEGRITY_MISMATCH/
    );
  });

  it("26. [R1-8] Tampered immutable image digest metadata is rejected", () => {
    const runSpec = buildDockerMutationCommandSpec({
      operationType: "RUN_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerName: VALID_CONTAINER_NAME,
      volumeName: VALID_VOLUME_NAME,
      immutableImageDigest: VALID_IMAGE_DIGEST,
      secretFilePath: VALID_SECRET_FILE_WIN,
      createdAt: VALID_CREATED_AT,
    });
    if (runSpec.operationType !== "RUN_CONTAINER") {
      throw new Error("Expected RUN_CONTAINER command spec");
    }

    // A. Tampered to a different 64-hex digest while targetResourceIdentity retains original digest
    const alternateDigest =
      "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const tamperedDigestSpec: DockerMutationCommandSpec = {
      ...runSpec,
      metadata: {
        ...runSpec.metadata,
        expectedImmutableImageDigest: alternateDigest,
      },
    };
    expect(() => verifyMutationCommandSpecIntegrity(tamperedDigestSpec)).toThrowError(
      /COMMAND_TARGET_IDENTITY_MISMATCH/
    );

    // B. Tampered to a malformed non-digest string
    const malformedDigestSpec: DockerMutationCommandSpec = {
      ...runSpec,
      metadata: {
        ...runSpec.metadata,
        expectedImmutableImageDigest: "postgres:17-alpine",
      },
    };
    expect(() => verifyMutationCommandSpecIntegrity(malformedDigestSpec)).toThrowError(
      /IMAGE_DIGEST_INVALID/
    );
  });

  it("27. [R1-9] Additional or missing metadata properties are rejected", () => {
    const createVolSpec = buildDockerMutationCommandSpec({
      operationType: "CREATE_VOLUME",
      signedRunId: VALID_RUN_ID,
      volumeName: VALID_VOLUME_NAME,
      createdAt: VALID_CREATED_AT,
    });
    if (createVolSpec.operationType !== "CREATE_VOLUME") {
      throw new Error("Expected CREATE_VOLUME command spec");
    }

    // A. Additional property in metadata
    const extraMetaPropSpec: DockerMutationCommandSpec = {
      ...createVolSpec,
      metadata: Object.assign({}, createVolSpec.metadata, {
        extraInjectedField: "malicious",
      }),
    };
    expect(() => verifyMutationCommandSpecIntegrity(extraMetaPropSpec)).toThrowError(
      /COMMAND_METADATA_INTEGRITY_MISMATCH/
    );

    // B. Additional property in metadata.labels
    const extraLabelPropSpec: DockerMutationCommandSpec = {
      ...createVolSpec,
      metadata: {
        ...createVolSpec.metadata,
        labels: Object.assign({}, createVolSpec.metadata.labels, {
          "buholex.evidence.harness.injected": "true",
        }),
      },
    };
    expect(() => verifyMutationCommandSpecIntegrity(extraLabelPropSpec)).toThrowError(
      /COMMAND_METADATA_INTEGRITY_MISMATCH/
    );

    // C. Missing required property (stopTimeoutSeconds omitted on STOP_CONTAINER)
    const stopSpec = buildDockerMutationCommandSpec({
      operationType: "STOP_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerId: VALID_CONTAINER_ID_64,
      containerName: VALID_CONTAINER_NAME,
    });
    if (stopSpec.operationType !== "STOP_CONTAINER") {
      throw new Error("Expected STOP_CONTAINER command spec");
    }
    const missingStopTimeoutSpec: DockerMutationCommandSpec = {
      ...stopSpec,
      metadata: {
        runId: stopSpec.metadata.runId,
        containerId: stopSpec.metadata.containerId,
        containerName: stopSpec.metadata.containerName,
      },
    };
    expect(() => verifyMutationCommandSpecIntegrity(missingStopTimeoutSpec)).toThrowError(
      /COMMAND_METADATA_INTEGRITY_MISMATCH/
    );

    // D. Missing required property (removeAnonymousVolumes omitted on REMOVE_CONTAINER)
    const removeSpec = buildDockerMutationCommandSpec({
      operationType: "REMOVE_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerId: VALID_CONTAINER_ID_64,
      containerName: VALID_CONTAINER_NAME,
    });
    if (removeSpec.operationType !== "REMOVE_CONTAINER") {
      throw new Error("Expected REMOVE_CONTAINER command spec");
    }
    const missingRemoveAnonVolSpec: DockerMutationCommandSpec = {
      ...removeSpec,
      metadata: {
        runId: removeSpec.metadata.runId,
        containerId: removeSpec.metadata.containerId,
        containerName: removeSpec.metadata.containerName,
      },
    };
    expect(() =>
      verifyMutationCommandSpecIntegrity(missingRemoveAnonVolSpec)
    ).toThrowError(/COMMAND_METADATA_INTEGRITY_MISMATCH/);

    // E. Additional top-level property on specification object
    const extraTopLevelSpec: DockerMutationCommandSpec = Object.assign(
      {},
      createVolSpec,
      { extraTopLevelProperty: "unauthorized" }
    );
    expect(() => verifyMutationCommandSpecIntegrity(extraTopLevelSpec)).toThrowError(
      /COMMAND_SPEC_INTEGRITY_MISMATCH/
    );
  });

  it("28. [R1-10] Canonically generated specs continue to pass integrity validation for all five supported operations", () => {
    const createVolSpec = buildDockerMutationCommandSpec({
      operationType: "CREATE_VOLUME",
      signedRunId: VALID_RUN_ID,
      volumeName: VALID_VOLUME_NAME,
      createdAt: VALID_CREATED_AT,
    });
    const runContainerSpec = buildDockerMutationCommandSpec({
      operationType: "RUN_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerName: VALID_CONTAINER_NAME,
      volumeName: VALID_VOLUME_NAME,
      immutableImageDigest: VALID_IMAGE_DIGEST,
      secretFilePath: VALID_SECRET_FILE_WIN,
      createdAt: VALID_CREATED_AT,
    });
    const stopContainerSpec = buildDockerMutationCommandSpec({
      operationType: "STOP_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerId: VALID_CONTAINER_ID_64,
      containerName: VALID_CONTAINER_NAME,
    });
    const removeContainerSpec = buildDockerMutationCommandSpec({
      operationType: "REMOVE_CONTAINER",
      signedRunId: VALID_RUN_ID,
      containerId: VALID_CONTAINER_ID_64,
      containerName: VALID_CONTAINER_NAME,
    });
    const removeVolSpec = buildDockerMutationCommandSpec({
      operationType: "REMOVE_VOLUME",
      signedRunId: VALID_RUN_ID,
      volumeName: VALID_VOLUME_NAME,
    });

    for (const canonicalSpec of [
      createVolSpec,
      runContainerSpec,
      stopContainerSpec,
      removeContainerSpec,
      removeVolSpec,
    ]) {
      expect(() => verifyMutationCommandSpecIntegrity(canonicalSpec)).not.toThrow();
    }
  });
});
