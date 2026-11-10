/**
 * DOCKER CLI METADATA ADAPTER MOCKED SAFETY TESTS
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-E3-I2-P2-I1-R3
 *
 * Unit tests for DockerCliMetadataReader using in-memory mocked subprocess
 * transports and injectable execFile runners. Validates command allowlisting,
 * argument sanitization, context provenance (explicit vs ambient context),
 * fail-closed engine ID validation, environment isolation, timeout and buffer
 * enforcement, JSON schema normalization, absence semantics, diagnostic
 * sanitization, and fail-closed error handling.
 *
 * ZERO UNSAFE TYPE CASTS. ZERO ESLINT SUPPRESSIONS.
 * RUNS ENTIRELY IN-MEMORY: ZERO REAL DOCKER.EXE PROCESSES SPAWNED.
 */

import { describe, it, expect } from "vitest";
import {
  DockerCliMetadataReader,
  DockerCliReaderError,
  DEFAULT_DOCKER_EXECUTABLE_WINDOWS,
  createRealExecFileTransport,
  validateDockerExecutablePath,
  validateDockerEngineId,
  type SubprocessTransport,
  type SubprocessExecutionOptions,
  type SubprocessResult,
  type ExecFileRunner,
} from "./helpers/jurisprudence-evidence-docker-cli-reader";
import {
  EXPECTED_DOCKER_CONTEXT,
  EXPECTED_DOCKER_ENDPOINT,
} from "./helpers/jurisprudence-evidence-docker-controller";

const VALID_CONTAINER_ID_64 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const VALID_IMAGE_ID_SHA256 =
  "sha256:31ba9c94a03ada9988f2bb493a22a75eef3a185884533e5cdbcd498ea835b08f";
const VALID_CONTAINER_NAME = "buholex_evidence_disposable_pg_run1234";
const VALID_VOLUME_NAME = "buholex_evidence_disposable_vol_run1234";
const VALID_ENGINE_UUID = "7f9c2ba0-4e11-4d8a-9b2c-13579bdf0246";
const VALID_ENGINE_LIBTRUST_ID =
  "ABCD:EFGH:IJKL:MNOP:QRST:UVWX:YZ23:4567:ABCD:EFGH:IJKL:MNOP";

interface RecordedCall {
  readonly executable: string;
  readonly args: readonly string[];
  readonly options: SubprocessExecutionOptions;
}

class MockSubprocessTransport implements SubprocessTransport {
  readonly calls: RecordedCall[] = [];
  private readonly _responses: Map<string, SubprocessResult> = new Map();
  private _defaultResponse: SubprocessResult = { stdout: "", stderr: "", exitCode: 0 };
  private _throwError?: Error | undefined;

  setResponseForSubcommand(subcommand: string, result: SubprocessResult): void {
    this._responses.set(subcommand, result);
  }

  setDefaultResponse(result: SubprocessResult): void {
    this._defaultResponse = result;
  }

  setThrowError(err: Error): void {
    this._throwError = err;
  }

  async execFile(
    executable: string,
    args: readonly string[],
    options: SubprocessExecutionOptions
  ): Promise<SubprocessResult> {
    const call: RecordedCall = Object.freeze({
      executable,
      args: Object.freeze([...args]),
      options,
    });
    this.calls.push(call);

    if (this._throwError) {
      throw this._throwError;
    }

    if (options.signal?.aborted) {
      const abortErr = new Error("This operation was aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    }

    if (args.includes("context") && args.includes("ls")) {
      const lsResp = this._responses.get("context ls");
      if (lsResp) return lsResp;
      return this._defaultResponse;
    }

    if (args.includes("context") && args.includes("inspect")) {
      const inspectResp =
        this._responses.get("context inspect") ?? this._responses.get("context");
      if (inspectResp) return inspectResp;
      return this._defaultResponse;
    }

    if (args.includes("image") && this._responses.has("image")) {
      const resp = this._responses.get("image");
      if (resp) return resp;
    }
    if (args.includes("volume") && this._responses.has("volume")) {
      const resp = this._responses.get("volume");
      if (resp) return resp;
    }

    for (const [subcmd, resp] of this._responses.entries()) {
      if (subcmd !== "context" && subcmd !== "context inspect" && subcmd !== "context ls") {
        if (args.includes(subcmd)) {
          return resp;
        }
      }
    }

    return this._defaultResponse;
  }
}

function createReaderWithTransport(
  transport: SubprocessTransport,
  envOverrides?: Readonly<Record<string, string | undefined>>
): DockerCliMetadataReader {
  return new DockerCliMetadataReader({
    transport,
    dockerExecutablePath: DEFAULT_DOCKER_EXECUTABLE_WINDOWS,
    baseEnvironment: envOverrides ?? {
      SystemRoot: "C:\\Windows",
      PATH: "C:\\Program Files\\Docker\\Docker\\resources\\bin;C:\\Windows\\system32",
    },
  });
}

describe("EVII-04-EVIDENCE-BRIDGE-E3-I2-P2-I1-R3: Docker CLI Metadata Adapter Safety Tests", () => {
  // =========================================================================
  // 1. Approved context metadata returns expected DockerContextInfo
  // =========================================================================
  it("1. Approved context metadata returns expected DockerContextInfo", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("context inspect", {
      stdout: JSON.stringify([
        {
          Name: EXPECTED_DOCKER_CONTEXT,
          Metadata: { Description: "Docker Desktop" },
          Endpoints: {
            docker: {
              Host: EXPECTED_DOCKER_ENDPOINT,
              SkipTLSVerify: false,
            },
          },
          TLSMaterial: {},
          Storage: {},
        },
      ]),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("context ls", {
      stdout: [
        JSON.stringify({
          Name: "default",
          Current: false,
          DockerEndpoint: "npipe:////./pipe/docker_engine",
          Description: "Current DOCKER_HOST based configuration",
          Error: "",
        }),
        JSON.stringify({
          Name: EXPECTED_DOCKER_CONTEXT,
          Current: true,
          DockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
          Description: "Docker Desktop",
          Error: "",
        }),
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    const context = await reader.getCurrentContext();

    expect(context.name).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(context.endpoint).toBe(EXPECTED_DOCKER_ENDPOINT);
    expect(context.isCurrent).toBe(true);

    expect(transport.calls.length).toBe(2);
    const firstCall = transport.calls[0];
    expect(firstCall?.executable).toBe(DEFAULT_DOCKER_EXECUTABLE_WINDOWS);
    expect(firstCall?.args).toEqual([
      "--context",
      EXPECTED_DOCKER_CONTEXT,
      "context",
      "inspect",
      EXPECTED_DOCKER_CONTEXT,
      "--format",
      "{{json .}}",
    ]);
    const secondCall = transport.calls[1];
    expect(secondCall?.executable).toBe(DEFAULT_DOCKER_EXECUTABLE_WINDOWS);
    expect(secondCall?.args).toEqual([
      "context",
      "ls",
      "--format",
      "{{json .}}",
    ]);
  });

  // =========================================================================
  // 2. Wrong context name throws CONTEXT_NOT_APPROVED
  // =========================================================================
  it("2. Wrong context name throws CONTEXT_NOT_APPROVED", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("context", {
      stdout: JSON.stringify({
        Name: "remote-builder",
        Endpoints: {
          docker: {
            Host: EXPECTED_DOCKER_ENDPOINT,
          },
        },
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.getCurrentContext()).rejects.toThrowError(/CONTEXT_NOT_APPROVED/);
  });

  // =========================================================================
  // 3. Non-current context is returned with isCurrent false
  // =========================================================================
  it("3. Non-current context is reported accurately in isCurrent property", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("context inspect", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Endpoints: {
          docker: {
            Host: EXPECTED_DOCKER_ENDPOINT,
          },
        },
      }),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("context ls", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Current: false,
        DockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    const context = await reader.getCurrentContext();
    expect(context.isCurrent).toBe(false);
  });

  // =========================================================================
  // 4. Remote TCP endpoint throws ENDPOINT_REMOTE_REJECTED
  // =========================================================================
  it("4. Remote TCP endpoint throws ENDPOINT_REMOTE_REJECTED", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("context", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Endpoints: {
          docker: {
            Host: "tcp://192.168.1.100:2375",
          },
        },
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.getCurrentContext()).rejects.toThrowError(/ENDPOINT_REMOTE_REJECTED/);
  });

  // =========================================================================
  // 5. Context/environment redirection attempt throws ENVIRONMENT_REDIRECTION_DETECTED
  // =========================================================================
  it("5. Environment redirection attempt (DOCKER_HOST) throws ENVIRONMENT_REDIRECTION_DETECTED", () => {
    const transport = new MockSubprocessTransport();
    expect(() =>
      createReaderWithTransport(transport, {
        DOCKER_HOST: "tcp://remote-daemon:2375",
      })
    ).toThrowError(/ENVIRONMENT_REDIRECTION_DETECTED/);

    expect(() =>
      createReaderWithTransport(transport, {
        DOCKER_CONTEXT: "unauthorized-context",
      })
    ).toThrowError(/ENVIRONMENT_REDIRECTION_DETECTED/);
  });

  // =========================================================================
  // 6. Wrong daemon platform (Os: windows) throws DAEMON_PLATFORM_UNAUTHORIZED
  // =========================================================================
  it("6. Wrong daemon platform (Os: windows) throws DAEMON_PLATFORM_UNAUTHORIZED", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("version", {
      stdout: JSON.stringify({
        Server: {
          Version: "29.0.0",
          Os: "windows",
          Arch: "amd64",
        },
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.inspectEngineMetadata()).rejects.toThrowError(
      /DAEMON_PLATFORM_UNAUTHORIZED/
    );
  });

  // =========================================================================
  // 7. Malformed JSON from Docker CLI throws DOCKER_JSON_PARSE_ERROR
  // =========================================================================
  it("7. Malformed JSON from Docker CLI throws DOCKER_JSON_PARSE_ERROR", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("version", {
      stdout: "{ unquoted_key: invalid_json ",
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.inspectEngineMetadata()).rejects.toThrowError(/DOCKER_JSON_PARSE_ERROR/);
  });

  // =========================================================================
  // 8. Missing required JSON fields in container inspect throws DOCKER_SCHEMA_VALIDATION_ERROR
  // =========================================================================
  it("8. Missing required JSON fields in container inspect throws DOCKER_SCHEMA_VALIDATION_ERROR", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("inspect", {
      stdout: JSON.stringify({
        Id: VALID_CONTAINER_ID_64,
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.inspectContainerById(VALID_CONTAINER_ID_64)).rejects.toThrowError(
      /DOCKER_SCHEMA_VALIDATION_ERROR/
    );
  });

  // =========================================================================
  // 9. Invalid container ID (short or non-64hex) throws INVALID_CONTAINER_ID
  // =========================================================================
  it("9. Invalid container ID format throws INVALID_CONTAINER_ID before subprocess execution", async () => {
    const transport = new MockSubprocessTransport();
    const reader = createReaderWithTransport(transport);

    await expect(reader.inspectContainerById("short-id")).rejects.toThrowError(
      /INVALID_CONTAINER_ID/
    );
    await expect(
      reader.inspectContainerById("0123456789abcdef_contains_non_hex_characters_xyz")
    ).rejects.toThrowError(/INVALID_CONTAINER_ID/);
    expect(transport.calls.length).toBe(0);
  });

  // =========================================================================
  // 10. Invalid resource name (disallowed characters) throws INVALID_RESOURCE_NAME
  // =========================================================================
  it("10. Invalid resource name throws INVALID_RESOURCE_NAME without executing", async () => {
    const transport = new MockSubprocessTransport();
    const reader = createReaderWithTransport(transport);

    await expect(reader.findContainerByName("name;rm -rf /")).rejects.toThrowError(
      /INVALID_RESOURCE_NAME/
    );
    await expect(reader.findVolumeByName("vol $(whoami)")).rejects.toThrowError(
      /INVALID_RESOURCE_NAME/
    );
    expect(transport.calls.length).toBe(0);
  });

  // =========================================================================
  // 11. Container lookup partial name match is rejected (returns undefined)
  // =========================================================================
  it("11. Container lookup partial name match is rejected if exact name not present", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("ps", {
      stdout: JSON.stringify({
        ID: "abcd1234ef56",
        Names: "/buholex_evidence_disposable_pg_run1234_suffix",
        State: "running",
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    const found = await reader.findContainerByName(VALID_CONTAINER_NAME);
    expect(found).toBeUndefined();
  });

  // =========================================================================
  // 12. Image inspection returns normalized image ID and repo tags
  // =========================================================================
  it("12. Image inspection returns normalized image ID and repo tags", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("image", {
      stdout: JSON.stringify({
        Id: VALID_IMAGE_ID_SHA256,
        RepoTags: ["postgres:17", "postgres:latest"],
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    const img = await reader.inspectImage("postgres:17");

    expect(img).toBeDefined();
    expect(img?.id).toBe(VALID_IMAGE_ID_SHA256);
    expect(img?.repoTags).toEqual(["postgres:17", "postgres:latest"]);
  });

  // =========================================================================
  // 13. Volume inspection validates volume name, driver, and labels
  // =========================================================================
  it("13. Volume inspection validates volume name, driver, and labels", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("volume", {
      stdout: JSON.stringify({
        Name: VALID_VOLUME_NAME,
        Driver: "local",
        Labels: {
          "buholex.test.run_id": "run1234",
          "buholex.test.managed_by": "buholex-test-harness",
        },
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    const vol = await reader.findVolumeByName(VALID_VOLUME_NAME);

    expect(vol).toBeDefined();
    expect(vol?.name).toBe(VALID_VOLUME_NAME);
    expect(vol?.driver).toBe("local");
    expect(vol?.labels?.["buholex.test.run_id"]).toBe("run1234");
  });

  // =========================================================================
  // 14. Container inspection normalizes port bindings, mounts, labels
  // =========================================================================
  it("14. Container inspection normalizes port bindings, mounts, labels to DockerContainerInspection", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("inspect", {
      stdout: JSON.stringify({
        Id: VALID_CONTAINER_ID_64,
        Name: `/${VALID_CONTAINER_NAME}`,
        Image: VALID_IMAGE_ID_SHA256,
        State: { Running: true },
        Config: {
          Image: "postgres:17",
          Labels: {
            "buholex.test.run_id": "run1234",
            "buholex.test.managed_by": "buholex-test-harness",
          },
        },
        NetworkSettings: {
          Ports: {
            "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "5433" }],
          },
        },
        Mounts: [
          {
            Type: "volume",
            Name: VALID_VOLUME_NAME,
            Destination: "/var/lib/postgresql/data",
            RW: true,
          },
          {
            Type: "bind",
            Source: "C:/secrets/pg_admin_password.txt",
            Destination: "/run/secrets/pg_admin_password",
            RW: false,
          },
        ],
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    const inspection = await reader.inspectContainerById(VALID_CONTAINER_ID_64);

    expect(inspection).toBeDefined();
    expect(inspection?.id).toBe(VALID_CONTAINER_ID_64);
    expect(inspection?.name).toBe(`/${VALID_CONTAINER_NAME}`);
    expect(inspection?.image).toBe("postgres:17");
    expect(inspection?.imageId).toBe(VALID_IMAGE_ID_SHA256);
    expect(inspection?.running).toBe(true);
    expect(inspection?.portBindings).toEqual([
      { hostIp: "127.0.0.1", hostPort: "5433", containerPort: "5432/tcp" },
    ]);
    expect(inspection?.mounts.length).toBe(2);
    expect(inspection?.mounts[0]?.type).toBe("volume");
    expect(inspection?.mounts[1]?.type).toBe("bind");
  });

  // =========================================================================
  // 15. Nonzero subprocess exit with unknown error throws DOCKER_SUBPROCESS_FAILED
  // =========================================================================
  it("15. Nonzero subprocess exit with unknown error throws DOCKER_SUBPROCESS_FAILED", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("inspect", {
      stdout: "",
      stderr: "Error response from daemon: internal failure",
      exitCode: 2,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.inspectContainerById(VALID_CONTAINER_ID_64)).rejects.toThrowError(
      /DOCKER_SUBPROCESS_FAILED/
    );
  });

  // =========================================================================
  // 16. Genuine not-found outcome returns undefined
  // =========================================================================
  it("16. Genuine not-found outcome returns undefined without throwing", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("inspect", {
      stdout: "",
      stderr: "Error: No such container: " + VALID_CONTAINER_ID_64,
      exitCode: 1,
    });
    transport.setResponseForSubcommand("image", {
      stdout: "",
      stderr: "Error: No such image: postgres:17",
      exitCode: 1,
    });
    transport.setResponseForSubcommand("volume", {
      stdout: "",
      stderr: "Error: no such volume: " + VALID_VOLUME_NAME,
      exitCode: 1,
    });

    const reader = createReaderWithTransport(transport);
    expect(await reader.inspectContainerById(VALID_CONTAINER_ID_64)).toBeUndefined();
    expect(await reader.inspectImage("postgres:17")).toBeUndefined();
    expect(await reader.findVolumeByName(VALID_VOLUME_NAME)).toBeUndefined();
  });

  // =========================================================================
  // 17. Access denied error throws DOCKER_ACCESS_DENIED and is not treated as not-found
  // =========================================================================
  it("17. Access denied error throws DOCKER_ACCESS_DENIED and is not treated as not-found", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("inspect", {
      stdout: "",
      stderr: "open //./pipe/dockerDesktopLinuxEngine: Access is denied.",
      exitCode: 1,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.inspectContainerById(VALID_CONTAINER_ID_64)).rejects.toThrowError(
      /DOCKER_ACCESS_DENIED/
    );
  });

  // =========================================================================
  // 18. Daemon unavailable error throws DOCKER_DAEMON_UNAVAILABLE
  // =========================================================================
  it("18. Daemon unavailable error throws DOCKER_DAEMON_UNAVAILABLE", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("context", {
      stdout: "",
      stderr:
        "error during connect: This error may indicate that the docker daemon is not running.",
      exitCode: 1,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.getCurrentContext()).rejects.toThrowError(/DOCKER_DAEMON_UNAVAILABLE/);
  });

  // =========================================================================
  // 19. Execution timeout (> 5000ms) throws DOCKER_TIMEOUT
  // =========================================================================
  it("19. Execution timeout throws DOCKER_TIMEOUT", async () => {
    const transport = new MockSubprocessTransport();
    const timeoutErr = new Error("Command execution timed out");
    Object.defineProperty(timeoutErr, "code", { value: "ETIMEDOUT", configurable: true });
    transport.setThrowError(timeoutErr);

    const reader = createReaderWithTransport(transport);
    await expect(reader.getCurrentContext()).rejects.toThrowError(/DOCKER_TIMEOUT/);
  });

  // =========================================================================
  // 20. Buffer overflow (> 2MB) throws DOCKER_BUFFER_OVERFLOW
  // =========================================================================
  it("20. Buffer overflow throws DOCKER_BUFFER_OVERFLOW", async () => {
    const transport = new MockSubprocessTransport();
    const bufferErr = new Error("stdout maxBuffer length exceeded");
    Object.defineProperty(bufferErr, "code", {
      value: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      configurable: true,
    });
    transport.setThrowError(bufferErr);

    const reader = createReaderWithTransport(transport);
    await expect(reader.getCurrentContext()).rejects.toThrowError(/DOCKER_BUFFER_OVERFLOW/);
  });

  // =========================================================================
  // 21. Abort signal cancels execution and throws DOCKER_ABORTED
  // =========================================================================
  it("21. Abort signal throws DOCKER_ABORTED", async () => {
    const transport = new MockSubprocessTransport();
    const abortErr = new Error("This operation was aborted");
    abortErr.name = "AbortError";
    transport.setThrowError(abortErr);

    const reader = createReaderWithTransport(transport);
    await expect(reader.getCurrentContext()).rejects.toThrowError(/DOCKER_ABORTED/);
  });

  // =========================================================================
  // 22. Stderr and path sanitization: sensitive host paths are redacted
  // =========================================================================
  it("22. Stderr and path sanitization redacts sensitive host paths and secrets", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("inspect", {
      stdout: "",
      stderr:
        "Error accessing C:\\Users\\Administrator\\SecretDir\\file.txt with password=super_secret_123",
      exitCode: 1,
    });

    const reader = createReaderWithTransport(transport);
    try {
      await reader.inspectContainerById(VALID_CONTAINER_ID_64);
      expect.fail("Should have thrown");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(DockerCliReaderError);
      if (err instanceof DockerCliReaderError) {
        expect(err.sanitizedStderr).toBeDefined();
        expect(err.sanitizedStderr).toContain("[REDACTED_HOST_PATH]");
        expect(err.sanitizedStderr).toContain("[REDACTED_SECRET]");
        expect(err.sanitizedStderr).not.toContain("Administrator");
        expect(err.sanitizedStderr).not.toContain("super_secret_123");
      }
    }
  });

  // =========================================================================
  // 23. Attempted mutating command verb is rejected by allowlist
  // =========================================================================
  it("23. Attempted mutating command verbs are rejected by command allowlist", async () => {
    const transport = new MockSubprocessTransport();
    const reader = createReaderWithTransport(transport);

    await expect(reader.inspectImage("rm")).rejects.toThrowError(/COMMAND_NOT_ALLOWLISTED/);
    await expect(reader.inspectImage("run")).rejects.toThrowError(/COMMAND_NOT_ALLOWLISTED/);
    await expect(reader.inspectImage("stop")).rejects.toThrowError(/COMMAND_NOT_ALLOWLISTED/);
    expect(transport.calls.length).toBe(0);
  });

  // =========================================================================
  // 24. No process invocation during module import or constructor
  // =========================================================================
  it("24. No process invocation during module import or constructor instantiation", () => {
    const transport = new MockSubprocessTransport();
    const reader = createReaderWithTransport(transport);

    expect(reader).toBeDefined();
    expect(transport.calls.length).toBe(0);
  });

  // =========================================================================
  // 25. No real docker.exe invocation during tests
  // =========================================================================
  it("25. All operations route through injected mock transport; zero live processes executed", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("context inspect", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Endpoints: { docker: { Host: EXPECTED_DOCKER_ENDPOINT } },
      }),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("context ls", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Current: true,
        DockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    await reader.getCurrentContext();

    expect(transport.calls.length).toBe(2);
    const recordedCall = transport.calls[0];
    expect(recordedCall?.executable).toBe(DEFAULT_DOCKER_EXECUTABLE_WINDOWS);
    expect(recordedCall?.args[0]).toBe("--context");
    expect(recordedCall?.args[1]).toBe(EXPECTED_DOCKER_CONTEXT);
  });

  // =========================================================================
  // 26. Real execFile callback ETIMEDOUT (injectable runner)
  // =========================================================================
  it("26. Real execFile callback ETIMEDOUT normalizes to DOCKER_TIMEOUT via injectable runner", async () => {
    const mockRunner: ExecFileRunner = (_file, _args, _options, callback) => {
      const err = new Error("Command execution timed out");
      Object.defineProperty(err, "code", { value: "ETIMEDOUT", configurable: true });
      callback(err, "", "");
    };

    const transport = createRealExecFileTransport(mockRunner);
    const reader = createReaderWithTransport(transport);

    await expect(reader.getCurrentContext()).rejects.toThrowError(/DOCKER_TIMEOUT/);
  });

  // =========================================================================
  // 27. Real execFile maxBuffer error (injectable runner)
  // =========================================================================
  it("27. Real execFile maxBuffer error normalizes to DOCKER_BUFFER_OVERFLOW via injectable runner", async () => {
    const mockRunner: ExecFileRunner = (_file, _args, _options, callback) => {
      const err = new Error("stdout maxBuffer length exceeded");
      Object.defineProperty(err, "code", {
        value: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
        configurable: true,
      });
      callback(err, "", "");
    };

    const transport = createRealExecFileTransport(mockRunner);
    const reader = createReaderWithTransport(transport);

    await expect(reader.getCurrentContext()).rejects.toThrowError(/DOCKER_BUFFER_OVERFLOW/);
  });

  // =========================================================================
  // 28. Real execFile AbortError (injectable runner)
  // =========================================================================
  it("28. Real execFile AbortError normalizes to DOCKER_ABORTED via injectable runner", async () => {
    const mockRunner: ExecFileRunner = (_file, _args, _options, callback) => {
      const err = new Error("This operation was aborted");
      err.name = "AbortError";
      callback(err, "", "");
    };

    const transport = createRealExecFileTransport(mockRunner);
    const reader = createReaderWithTransport(transport);

    await expect(reader.getCurrentContext()).rejects.toThrowError(/DOCKER_ABORTED/);
  });

  // =========================================================================
  // 29. Real execFile ENOENT (injectable runner)
  // =========================================================================
  it("29. Real execFile ENOENT normalizes to EXECUTABLE_NOT_FOUND via injectable runner", async () => {
    const mockRunner: ExecFileRunner = (_file, _args, _options, callback) => {
      const err = new Error("spawn docker.exe ENOENT");
      Object.defineProperty(err, "code", { value: "ENOENT", configurable: true });
      callback(err, "", "");
    };

    const transport = createRealExecFileTransport(mockRunner);
    const reader = createReaderWithTransport(transport);

    await expect(reader.getCurrentContext()).rejects.toThrowError(/EXECUTABLE_NOT_FOUND/);
  });

  // =========================================================================
  // 30. Raw subprocess error redaction (secrets and host paths)
  // =========================================================================
  it("30. Raw subprocess error redaction sanitizes host paths and secrets from failure messages", async () => {
    const mockRunner: ExecFileRunner = (_file, _args, _options, callback) => {
      const sensitiveErr = new Error(
        "Failed reading C:\\Users\\Administrator\\SecretDir\\token.txt with token=sensitive_auth_token_xyz"
      );
      callback(sensitiveErr, "", "");
    };

    const transport = createRealExecFileTransport(mockRunner);
    const reader = createReaderWithTransport(transport);

    try {
      await reader.getCurrentContext();
      expect.fail("Should have thrown");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(DockerCliReaderError);
      if (err instanceof DockerCliReaderError) {
        expect(err.message).toContain("[REDACTED_HOST_PATH]");
        expect(err.message).toContain("[REDACTED_SECRET]");
        expect(err.message).not.toContain("Administrator");
        expect(err.message).not.toContain("sensitive_auth_token_xyz");
      }
    }
  });

  // =========================================================================
  // 31. Current field missing yields isCurrent: false
  // =========================================================================
  it("31. Current field missing yields isCurrent: false without fabrication", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("context inspect", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Endpoints: {
          docker: { Host: EXPECTED_DOCKER_ENDPOINT },
        },
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    const context = await reader.getCurrentContext();
    expect(context.isCurrent).toBe(false);
  });

  // =========================================================================
  // 32. Explicit false Current yields isCurrent: false
  // =========================================================================
  it("32. Explicit false Current yields isCurrent: false", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("context inspect", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Endpoints: {
          docker: { Host: EXPECTED_DOCKER_ENDPOINT },
        },
      }),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("context ls", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Current: false,
        DockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    const context = await reader.getCurrentContext();
    expect(context.isCurrent).toBe(false);
  });

  // =========================================================================
  // 33. Context identity versus selected-context status
  // =========================================================================
  it("33. Context identity confirms name and endpoint while distinguishing isCurrent state", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("context inspect", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Endpoints: {
          docker: { Host: EXPECTED_DOCKER_ENDPOINT },
        },
      }),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("context ls", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Current: true,
        DockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    const context = await reader.getCurrentContext();
    expect(context.name).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(context.endpoint).toBe(EXPECTED_DOCKER_ENDPOINT);
    expect(context.isCurrent).toBe(true);
  });

  // =========================================================================
  // 34. Compound error containing both no-such-object and access denied
  // =========================================================================
  it("34. Compound error containing both no-such-object and access denied throws DOCKER_ACCESS_DENIED", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("inspect", {
      stdout: "",
      stderr: `Error: No such container: ${VALID_CONTAINER_ID_64} - Access is denied.`,
      exitCode: 1,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.inspectContainerById(VALID_CONTAINER_ID_64)).rejects.toThrowError(
      /DOCKER_ACCESS_DENIED/
    );
  });

  // =========================================================================
  // 35. Daemon failure containing no-such-object text
  // =========================================================================
  it("35. Daemon failure containing no-such-object text throws DOCKER_DAEMON_UNAVAILABLE", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("inspect", {
      stdout: "",
      stderr: `Error response from daemon: Cannot connect to the Docker daemon. Error: No such container: ${VALID_CONTAINER_ID_64}`,
      exitCode: 1,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.inspectContainerById(VALID_CONTAINER_ID_64)).rejects.toThrowError(
      /DOCKER_DAEMON_UNAVAILABLE/
    );
  });

  // =========================================================================
  // 36. Not-found error for a different resource identifier
  // =========================================================================
  it("36. Not-found error for a different resource identifier throws DOCKER_SUBPROCESS_FAILED", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("inspect", {
      stdout: "",
      stderr:
        "Error: No such container: deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      exitCode: 1,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.inspectContainerById(VALID_CONTAINER_ID_64)).rejects.toThrowError(
      /DOCKER_SUBPROCESS_FAILED/
    );
  });

  // =========================================================================
  // 37. Invalid executable path (relative path rejected)
  // =========================================================================
  it("37. Relative executable path is rejected with EXECUTABLE_PATH_INVALID", () => {
    const transport = new MockSubprocessTransport();
    expect(
      () =>
        new DockerCliMetadataReader({
          transport,
          dockerExecutablePath: "./docker.exe",
        })
    ).toThrowError(/EXECUTABLE_PATH_INVALID/);
  });

  // =========================================================================
  // 38. Bare docker executable rejected
  // =========================================================================
  it("38. Bare 'docker' executable path is rejected with EXECUTABLE_PATH_INVALID", () => {
    const transport = new MockSubprocessTransport();
    expect(
      () =>
        new DockerCliMetadataReader({
          transport,
          dockerExecutablePath: "docker",
        })
    ).toThrowError(/EXECUTABLE_PATH_INVALID/);
  });

  // =========================================================================
  // 39. Wrong executable location rejected
  // =========================================================================
  it("39. Executable path outside approved locations is rejected with EXECUTABLE_NOT_APPROVED", () => {
    const transport = new MockSubprocessTransport();
    expect(
      () =>
        new DockerCliMetadataReader({
          transport,
          dockerExecutablePath: "C:\\temp\\docker.exe",
        })
    ).toThrowError(/EXECUTABLE_NOT_APPROVED/);
  });

  // =========================================================================
  // 40. Timeout override > 5000 rejected
  // =========================================================================
  it("40. Timeout override exceeding 5000 ms ceiling is rejected with INVALID_EXECUTION_LIMITS", () => {
    const transport = new MockSubprocessTransport();
    expect(
      () =>
        new DockerCliMetadataReader({
          transport,
          dockerExecutablePath: DEFAULT_DOCKER_EXECUTABLE_WINDOWS,
          timeoutMs: 6000,
        })
    ).toThrowError(/INVALID_EXECUTION_LIMITS/);
  });

  // =========================================================================
  // 41. Buffer override > 2 MB rejected
  // =========================================================================
  it("41. Buffer override exceeding 2 MB ceiling is rejected with INVALID_EXECUTION_LIMITS", () => {
    const transport = new MockSubprocessTransport();
    expect(
      () =>
        new DockerCliMetadataReader({
          transport,
          dockerExecutablePath: DEFAULT_DOCKER_EXECUTABLE_WINDOWS,
          maxBufferBytes: 3 * 1024 * 1024,
        })
    ).toThrowError(/INVALID_EXECUTION_LIMITS/);
  });

  // =========================================================================
  // 42. NaN, negative, or non-integer limits rejected
  // =========================================================================
  it("42. NaN, negative, zero, or non-integer execution limits are rejected with INVALID_EXECUTION_LIMITS", () => {
    const transport = new MockSubprocessTransport();

    expect(
      () =>
        new DockerCliMetadataReader({
          transport,
          dockerExecutablePath: DEFAULT_DOCKER_EXECUTABLE_WINDOWS,
          timeoutMs: -500,
        })
    ).toThrowError(/INVALID_EXECUTION_LIMITS/);

    expect(
      () =>
        new DockerCliMetadataReader({
          transport,
          dockerExecutablePath: DEFAULT_DOCKER_EXECUTABLE_WINDOWS,
          timeoutMs: 0,
        })
    ).toThrowError(/INVALID_EXECUTION_LIMITS/);

    expect(
      () =>
        new DockerCliMetadataReader({
          transport,
          dockerExecutablePath: DEFAULT_DOCKER_EXECUTABLE_WINDOWS,
          timeoutMs: Number.NaN,
        })
    ).toThrowError(/INVALID_EXECUTION_LIMITS/);

    expect(
      () =>
        new DockerCliMetadataReader({
          transport,
          dockerExecutablePath: DEFAULT_DOCKER_EXECUTABLE_WINDOWS,
          timeoutMs: 1234.56,
        })
    ).toThrowError(/INVALID_EXECUTION_LIMITS/);

    expect(
      () =>
        new DockerCliMetadataReader({
          transport,
          dockerExecutablePath: DEFAULT_DOCKER_EXECUTABLE_WINDOWS,
          maxBufferBytes: Number.POSITIVE_INFINITY,
        })
    ).toThrowError(/INVALID_EXECUTION_LIMITS/);
  });

  // =========================================================================
  // 43. Missing security-relevant JSON fields rejected
  // =========================================================================
  it("43. Missing security-relevant container inspect fields (Labels, Ports, Mounts) fail schema validation", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("inspect", {
      stdout: JSON.stringify({
        Id: VALID_CONTAINER_ID_64,
        Name: `/${VALID_CONTAINER_NAME}`,
        Image: VALID_IMAGE_ID_SHA256,
        State: { Running: true },
        Config: {
          Image: "postgres:17",
          // Missing Labels field
        },
        NetworkSettings: {
          Ports: {},
        },
        Mounts: [],
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.inspectContainerById(VALID_CONTAINER_ID_64)).rejects.toThrowError(
      /DOCKER_SCHEMA_VALIDATION_ERROR/
    );
  });

  // =========================================================================
  // 44. Malformed exact-name ps row rejected
  // =========================================================================
  it("44. Malformed exact-name ps row fails schema validation", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("ps", {
      stdout: JSON.stringify({
        ID: "abcd1234ef56",
        // Missing Names and State fields
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.findContainerByName(VALID_CONTAINER_NAME)).rejects.toThrowError(
      /DOCKER_SCHEMA_VALIDATION_ERROR/
    );
  });

  // =========================================================================
  // 45. Structural read-only surface & transport isolation invariant
  // =========================================================================
  it("45. Suite invariant: DockerCliMetadataReader exposes strictly read-only methods and requires explicit transport", () => {
    const methodNames = Object.getOwnPropertyNames(DockerCliMetadataReader.prototype).filter(
      (name) => name !== "constructor" && !name.startsWith("_")
    );

    expect(methodNames.sort()).toEqual(
      [
        "dockerExecutablePath",
        "findContainerByName",
        "findVolumeByName",
        "getCurrentContext",
        "inspectContainerById",
        "inspectContextProvenance",
        "inspectEngineMetadata",
        "inspectImage",
      ].sort()
    );

    const prohibitedMutatingMethods = [
      "run",
      "create",
      "start",
      "stop",
      "rm",
      "rmi",
      "exec",
      "prune",
      "createContainer",
      "removeContainer",
      "createVolume",
      "removeVolume",
    ];
    for (const prohibited of prohibitedMutatingMethods) {
      expect(Reflect.has(DockerCliMetadataReader.prototype, prohibited)).toBe(false);
    }
  });

  // =========================================================================
  // 46. R2-1: docker info returns exitCode 1
  // =========================================================================
  it("46. inspectEngineMetadata throws DOCKER_SUBPROCESS_FAILED when docker info returns exitCode 1", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("version", {
      stdout: JSON.stringify({
        Server: { Version: "29.9.2", Os: "linux", Arch: "amd64" },
      }),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("info", {
      stdout: "",
      stderr: "Error reading daemon info",
      exitCode: 1,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.inspectEngineMetadata()).rejects.toThrowError(/DOCKER_SUBPROCESS_FAILED/);
  });

  // =========================================================================
  // 47. R2-2: docker info returns empty or whitespace-only ID
  // =========================================================================
  it("47. inspectEngineMetadata throws DOCKER_ENGINE_ID_INVALID when docker info returns empty or whitespace ID", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("version", {
      stdout: JSON.stringify({
        Server: { Version: "29.9.2", Os: "linux", Arch: "amd64" },
      }),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("info", {
      stdout: "   \r\n  ",
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    await expect(reader.inspectEngineMetadata()).rejects.toThrowError(/DOCKER_ENGINE_ID_INVALID/);
  });

  // =========================================================================
  // 48. R2-3: docker info returns malformed ID
  // =========================================================================
  it("48. inspectEngineMetadata throws DOCKER_ENGINE_ID_INVALID on malformed or fabricated engine IDs", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("version", {
      stdout: JSON.stringify({
        Server: { Version: "29.9.2", Os: "linux", Arch: "amd64" },
      }),
      stderr: "",
      exitCode: 0,
    });

    for (const invalidId of ["unknown-server-id", "<no value>", "not-a-valid-engine-id", "12345"]) {
      transport.setResponseForSubcommand("info", {
        stdout: invalidId,
        stderr: "",
        exitCode: 0,
      });

      const reader = createReaderWithTransport(transport);
      await expect(reader.inspectEngineMetadata()).rejects.toThrowError(
        /DOCKER_ENGINE_ID_INVALID/
      );
    }
  });

  // =========================================================================
  // 49. R2-4: docker info reports daemon failure / access denied / context error
  // =========================================================================
  it("49. inspectEngineMetadata classifies daemon failure, access denied, and context errors from docker info", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("version", {
      stdout: JSON.stringify({
        Server: { Version: "29.9.2", Os: "linux", Arch: "amd64" },
      }),
      stderr: "",
      exitCode: 0,
    });

    transport.setResponseForSubcommand("info", {
      stdout: "",
      stderr: "Cannot connect to the Docker daemon at npipe:////./pipe/dockerDesktopLinuxEngine.",
      exitCode: 1,
    });
    const reader = createReaderWithTransport(transport);
    await expect(reader.inspectEngineMetadata()).rejects.toThrowError(
      /DOCKER_DAEMON_UNAVAILABLE/
    );

    transport.setResponseForSubcommand("info", {
      stdout: "",
      stderr: "open //./pipe/dockerDesktopLinuxEngine: Access is denied.",
      exitCode: 1,
    });
    await expect(reader.inspectEngineMetadata()).rejects.toThrowError(/DOCKER_ACCESS_DENIED/);

    transport.setResponseForSubcommand("info", {
      stdout: "",
      stderr: "Docker context not found: desktop-linux",
      exitCode: 1,
    });
    await expect(reader.inspectEngineMetadata()).rejects.toThrowError(/CONTEXT_NOT_APPROVED/);
  });

  // =========================================================================
  // 50. R2-5: Valid Docker Engine ID (UUID and Moby libtrust formats)
  // =========================================================================
  it("50. inspectEngineMetadata accepts valid Moby UUID and libtrust engine ID formats", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("version", {
      stdout: JSON.stringify({
        Server: { Version: "29.9.2", Os: "linux", Arch: "amd64" },
      }),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("context inspect", {
      stdout: JSON.stringify([
        {
          Name: EXPECTED_DOCKER_CONTEXT,
          Endpoints: { docker: { Host: EXPECTED_DOCKER_ENDPOINT } },
        },
      ]),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("context ls", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Current: true,
        DockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
      }),
      stderr: "",
      exitCode: 0,
    });

    transport.setResponseForSubcommand("info", {
      stdout: `${VALID_ENGINE_UUID}\n`,
      stderr: "",
      exitCode: 0,
    });
    const reader = createReaderWithTransport(transport);
    const metaUuid = await reader.inspectEngineMetadata();
    expect(metaUuid.serverId).toBe(VALID_ENGINE_UUID);
    expect(metaUuid.serverVersion).toBe("29.9.2");
    expect(metaUuid.os).toBe("linux");
    expect(metaUuid.architecture).toBe("amd64");
    expect(metaUuid.contextName).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(metaUuid.endpoint).toBe(EXPECTED_DOCKER_ENDPOINT);

    expect(validateDockerEngineId(VALID_ENGINE_LIBTRUST_ID)).toBe(VALID_ENGINE_LIBTRUST_ID);
  });

  // =========================================================================
  // 51. R2-6: Missing active-context evidence
  // =========================================================================
  it("51. Missing active-context evidence yields isCurrent: false even if context inspect includes a mocked Current: true", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("context inspect", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Current: true, // Mocked Current on context inspect must NOT be trusted
        Endpoints: {
          docker: { Host: EXPECTED_DOCKER_ENDPOINT },
        },
      }),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("context ls", {
      stdout: "",
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    const provenance = await reader.inspectContextProvenance();
    expect(provenance.inspectedContextName).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(provenance.effectiveSelectedContext).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(provenance.ambientSelectedContext).toBeUndefined();
    expect(provenance.isAmbientCurrent).toBe(false);

    const contextInfo = await reader.getCurrentContext();
    expect(contextInfo.isCurrent).toBe(false);
  });

  // =========================================================================
  // 52. R2-7: Explicitly selected context differs from ambient context
  // =========================================================================
  it("52. Explicitly selected context differing from ambient context yields isCurrent: false", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("context inspect", {
      stdout: JSON.stringify([
        {
          Name: EXPECTED_DOCKER_CONTEXT,
          Endpoints: {
            docker: { Host: EXPECTED_DOCKER_ENDPOINT, SkipTLSVerify: false },
          },
        },
      ]),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("context ls", {
      stdout: [
        JSON.stringify({
          Name: "default",
          Current: true,
          DockerEndpoint: "npipe:////./pipe/docker_engine",
        }),
        JSON.stringify({
          Name: EXPECTED_DOCKER_CONTEXT,
          Current: false,
          DockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
        }),
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    const provenance = await reader.inspectContextProvenance();
    expect(provenance.inspectedContextName).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(provenance.effectiveSelectedContext).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(provenance.ambientSelectedContext).toBe("default");
    expect(provenance.isAmbientCurrent).toBe(false);

    const contextInfo = await reader.getCurrentContext();
    expect(contextInfo.name).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(contextInfo.endpoint).toBe(EXPECTED_DOCKER_ENDPOINT);
    expect(contextInfo.isCurrent).toBe(false);
  });

  // =========================================================================
  // 53. R2-8: Context inspect metadata lacks a Current property
  // =========================================================================
  it("53. Authentic Docker context inspect output without Current property succeeds when ambient context ls confirms active status", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("context inspect", {
      stdout: JSON.stringify([
        {
          Name: EXPECTED_DOCKER_CONTEXT,
          Metadata: { Description: "Docker Desktop" },
          Endpoints: {
            docker: {
              Host: EXPECTED_DOCKER_ENDPOINT,
              SkipTLSVerify: false,
            },
          },
          TLSMaterial: {},
          Storage: {
            MetadataPath: "C:\\Users\\USER\\.docker\\contexts\\meta\\fe9c6bd7",
            TLSPath: "C:\\Users\\USER\\.docker\\contexts\\tls\\fe9c6bd7",
          },
        },
      ]),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("context ls", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Current: true,
        DockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
        Description: "Docker Desktop",
        Error: "",
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    const contextInfo = await reader.getCurrentContext();
    expect(contextInfo.name).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(contextInfo.endpoint).toBe(EXPECTED_DOCKER_ENDPOINT);
    expect(contextInfo.isCurrent).toBe(true);
  });

  // =========================================================================
  // 54. R2-9: Zod validation includes a sensitive host path
  // =========================================================================
  it("54. Zod schema validation failure does not leak sensitive host filesystem paths into error messages", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("inspect", {
      stdout: JSON.stringify({
        Id: "invalid-id-at-C:\\Users\\Administrator\\PrivateKeys\\id_rsa",
        Name: "/home/admin/.ssh/secret_key_container",
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    try {
      await reader.inspectContainerById(VALID_CONTAINER_ID_64);
      expect.fail("Should have thrown DOCKER_SCHEMA_VALIDATION_ERROR");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(DockerCliReaderError);
      if (err instanceof DockerCliReaderError) {
        expect(err.diagnosticCode).toBe("DOCKER_SCHEMA_VALIDATION_ERROR");
        expect(err.message).not.toContain("Administrator");
        expect(err.message).not.toContain("PrivateKeys");
        expect(err.message).not.toContain("id_rsa");
        expect(err.message).not.toContain("/home/admin");
      }
    }
  });

  // =========================================================================
  // 55. R2-10: Zod validation includes a credential-like value
  // =========================================================================
  it("55. Zod schema validation failure does not leak credential-like values into error messages", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("image", {
      stdout: JSON.stringify({
        Id: "postgres://admin:top_secret_pw_999@127.0.0.1:5433/db",
        RepoTags: "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_secret_token",
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);
    try {
      await reader.inspectImage("postgres:17");
      expect.fail("Should have thrown DOCKER_SCHEMA_VALIDATION_ERROR");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(DockerCliReaderError);
      if (err instanceof DockerCliReaderError) {
        expect(err.diagnosticCode).toBe("DOCKER_SCHEMA_VALIDATION_ERROR");
        expect(err.message).not.toContain("top_secret_pw_999");
        expect(err.message).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_secret_token");
      }
    }
  });

  // =========================================================================
  // 56. R2-11: Caller-controlled argument contains a sensitive string
  // =========================================================================
  it("56. Caller-controlled arguments with sensitive paths or credentials are never echoed unsanitized in errors", async () => {
    const transport = new MockSubprocessTransport();
    const reader = createReaderWithTransport(transport);
    const sensitiveInput =
      "C:\\Users\\Administrator\\Secrets\\db.env;password=super_secret_caller_pw_777";

    const operations: (() => Promise<unknown>)[] = [
      () => reader.inspectImage(sensitiveInput),
      () => reader.inspectContainerById(sensitiveInput),
      () => reader.findContainerByName(sensitiveInput),
      () => reader.findVolumeByName(sensitiveInput),
    ];

    for (const op of operations) {
      try {
        await op();
        expect.fail("Operation should have thrown");
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(DockerCliReaderError);
        if (err instanceof DockerCliReaderError) {
          expect(err.message).not.toContain("Administrator");
          expect(err.message).not.toContain("super_secret_caller_pw_777");
        }
      }
    }

    try {
      validateDockerExecutablePath(sensitiveInput);
      expect.fail("validateDockerExecutablePath should have thrown");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(DockerCliReaderError);
      if (err instanceof DockerCliReaderError) {
        expect(err.message).not.toContain("Administrator");
        expect(err.message).not.toContain("super_secret_caller_pw_777");
      }
    }
  });

  // =========================================================================
  // 57. R2-12: Unsupported context metadata fails closed
  // =========================================================================
  it("57. Unsupported context metadata (SkipTLSVerify, conflicting current contexts, context errors) fails closed", async () => {
    const transport = new MockSubprocessTransport();
    const reader = createReaderWithTransport(transport);

    // Case A: SkipTLSVerify: true in context inspect
    transport.setResponseForSubcommand("context inspect", {
      stdout: JSON.stringify([
        {
          Name: EXPECTED_DOCKER_CONTEXT,
          Endpoints: {
            docker: {
              Host: EXPECTED_DOCKER_ENDPOINT,
              SkipTLSVerify: true,
            },
          },
        },
      ]),
      stderr: "",
      exitCode: 0,
    });
    await expect(reader.getCurrentContext()).rejects.toThrowError(
      /CONTEXT_METADATA_UNSUPPORTED/
    );

    // Case B: Multiple contexts simultaneously marked Current: true in context ls
    transport.setResponseForSubcommand("context inspect", {
      stdout: JSON.stringify([
        {
          Name: EXPECTED_DOCKER_CONTEXT,
          Endpoints: {
            docker: {
              Host: EXPECTED_DOCKER_ENDPOINT,
              SkipTLSVerify: false,
            },
          },
        },
      ]),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("context ls", {
      stdout: [
        JSON.stringify({
          Name: "default",
          Current: true,
          DockerEndpoint: "npipe:////./pipe/docker_engine",
        }),
        JSON.stringify({
          Name: EXPECTED_DOCKER_CONTEXT,
          Current: true,
          DockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
        }),
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });
    await expect(reader.getCurrentContext()).rejects.toThrowError(
      /CONTEXT_METADATA_UNSUPPORTED/
    );

    // Case C: Non-empty Error reported for desktop-linux in context ls
    transport.setResponseForSubcommand("context ls", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Current: true,
        DockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
        Error: "context metadata corrupted",
      }),
      stderr: "",
      exitCode: 0,
    });
    await expect(reader.getCurrentContext()).rejects.toThrowError(
      /CONTEXT_METADATA_UNSUPPORTED/
    );
  });

  // =========================================================================
  // 58. R3-II: Exact Container ID Reconciliation in inspectContainerById()
  // =========================================================================
  it("58. inspectContainerById enforces exact 64-hex container ID reconciliation and throws CONTAINER_ID_MISMATCH on discrepancy", async () => {
    const transport = new MockSubprocessTransport();
    const reader = createReaderWithTransport(transport);

    const requestedContainerId =
      "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
    const mismatchedContainerId =
      "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";

    const buildContainerJson = (id: string) => ({
      Id: id,
      Name: `/${VALID_CONTAINER_NAME}`,
      Image: VALID_IMAGE_ID_SHA256,
      State: { Running: true },
      Config: {
        Image: "postgres:17",
        Labels: {
          "buholex.test.run_id": "run1234",
          "buholex.test.managed_by": "buholex-test-harness",
        },
      },
      NetworkSettings: {
        Ports: {
          "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "5433" }],
        },
      },
      Mounts: [],
    });

    // Positive: returned Id exactly equals requested 64-hex ID
    transport.setResponseForSubcommand("inspect", {
      stdout: JSON.stringify(buildContainerJson(requestedContainerId)),
      stderr: "",
      exitCode: 0,
    });

    const validInspection = await reader.inspectContainerById(requestedContainerId);
    expect(validInspection).toBeDefined();
    expect(validInspection?.id).toBe(requestedContainerId);

    // Negative A: returned Id is a different valid 64-hex container ID
    transport.setResponseForSubcommand("inspect", {
      stdout: JSON.stringify(buildContainerJson(mismatchedContainerId)),
      stderr: "",
      exitCode: 0,
    });

    await expect(
      reader.inspectContainerById(requestedContainerId)
    ).rejects.toMatchObject({
      diagnosticCode: "CONTAINER_ID_MISMATCH",
    });

    // Negative B: returned Id differs only in casing (no silent normalization)
    transport.setResponseForSubcommand("inspect", {
      stdout: JSON.stringify(buildContainerJson(requestedContainerId.toUpperCase())),
      stderr: "",
      exitCode: 0,
    });

    await expect(
      reader.inspectContainerById(requestedContainerId)
    ).rejects.toMatchObject({
      diagnosticCode: "CONTAINER_ID_MISMATCH",
    });
  });

  // =========================================================================
  // 59. R3-III: Docker Engine ID Contract compatibility for non-UUID/non-libtrust formats
  // =========================================================================
  it("59. validateDockerEngineId and inspectEngineMetadata accept legitimate non-UUID/non-libtrust Server.ID strings without fabrication", async () => {
    const transport = new MockSubprocessTransport();
    transport.setResponseForSubcommand("version", {
      stdout: JSON.stringify({
        Server: { Version: "29.9.2", Os: "linux", Arch: "amd64" },
      }),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("context inspect", {
      stdout: JSON.stringify([
        {
          Name: EXPECTED_DOCKER_CONTEXT,
          Endpoints: { docker: { Host: EXPECTED_DOCKER_ENDPOINT } },
        },
      ]),
      stderr: "",
      exitCode: 0,
    });
    transport.setResponseForSubcommand("context ls", {
      stdout: JSON.stringify({
        Name: EXPECTED_DOCKER_CONTEXT,
        Current: true,
        DockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
      }),
      stderr: "",
      exitCode: 0,
    });

    const reader = createReaderWithTransport(transport);

    const compatibleIds = [
      "eng_01HZX9K2M3N4P5Q6R7S8T9V0W1",
      "moby-engine-prod-node-2026.01",
      "0123456789abcdef0123456789abcdef",
      "daemon:node_01:instance-99",
    ];

    for (const rawId of compatibleIds) {
      expect(validateDockerEngineId(rawId)).toBe(rawId);

      transport.setResponseForSubcommand("info", {
        stdout: `${rawId}\n`,
        stderr: "",
        exitCode: 0,
      });

      const metadata = await reader.inspectEngineMetadata();
      expect(metadata.serverId).toBe(rawId);
    }
  });

  // =========================================================================
  // 60. R3-III: Docker Engine ID Contract rejects multiline, control chars, overlong, and placeholder values
  // =========================================================================
  it("60. validateDockerEngineId rejects multiline, control characters, internal whitespace, overlong strings, and placeholders", () => {
    const invalidEngineIds = [
      "",
      "   ",
      "short77",
      "line1-valid-id\nline2-contradictory-id",
      "engine-id\r\ninjected",
      "engine\x00nullbyte",
      "engine\x07bellchar",
      "engine id with spaces",
      "a".repeat(129),
      "unknown",
      "UNKNOWN",
      "null",
      "undefined",
      "none",
      "default",
      "invalid",
      "error",
      "n/a",
      "placeholder-engine-id",
      "<no value>",
    ];

    for (const badId of invalidEngineIds) {
      expect(() => validateDockerEngineId(badId)).toThrowError(
        /DOCKER_ENGINE_ID_INVALID/
      );
    }
  });

  // =========================================================================
  // 61. R3-IV: Context List Compatibility with ContextType and informational fields
  // =========================================================================
  it("61. getCurrentContext and inspectContextProvenance accept realistic Docker Desktop context ls entries containing ContextType", async () => {
    const transport = new MockSubprocessTransport();
    const reader = createReaderWithTransport(transport);

    transport.setResponseForSubcommand("context inspect", {
      stdout: JSON.stringify([
        {
          Name: EXPECTED_DOCKER_CONTEXT,
          Endpoints: { docker: { Host: EXPECTED_DOCKER_ENDPOINT } },
        },
      ]),
      stderr: "",
      exitCode: 0,
    });

    transport.setResponseForSubcommand("context ls", {
      stdout: [
        JSON.stringify({
          Name: "default",
          Description: "Current DOCKER_HOST based configuration",
          DockerEndpoint: "npipe:////./pipe/docker_engine",
          Current: false,
          Error: "",
          ContextType: "moby",
        }),
        JSON.stringify({
          Name: EXPECTED_DOCKER_CONTEXT,
          Description: "Docker Desktop",
          DockerEndpoint: EXPECTED_DOCKER_ENDPOINT,
          Current: true,
          Error: "",
          ContextType: "moby",
          KubernetesEndpoint: "",
        }),
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });

    const currentContext = await reader.getCurrentContext();
    expect(currentContext.name).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(currentContext.endpoint).toBe(EXPECTED_DOCKER_ENDPOINT);
    expect(currentContext.isCurrent).toBe(true);

    const provenance = await reader.inspectContextProvenance();
    expect(provenance.inspectedContextName).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(provenance.endpoint).toBe(EXPECTED_DOCKER_ENDPOINT);
    expect(provenance.effectiveSelectedContext).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(provenance.ambientSelectedContext).toBe(EXPECTED_DOCKER_CONTEXT);
    expect(provenance.isAmbientCurrent).toBe(true);
  });

  // =========================================================================
  // 62. R3-V: Image and Volume identity reconciliation and single-element array checks
  // =========================================================================
  it("62. inspectImage and findVolumeByName enforce exact identity reconciliation and single-element JSON arrays", async () => {
    const transport = new MockSubprocessTransport();
    const reader = createReaderWithTransport(transport);

    // A. inspectImage tag mismatch -> IMAGE_IDENTITY_MISMATCH
    transport.setResponseForSubcommand("image", {
      stdout: JSON.stringify([
        {
          Id: "sha256:4444444444444444444444444444444444444444444444444444444444444444",
          RepoTags: ["postgres:16-alpine"],
        },
      ]),
      stderr: "",
      exitCode: 0,
    });
    await expect(
      reader.inspectImage("postgres:17-alpine")
    ).rejects.toMatchObject({
      diagnosticCode: "IMAGE_IDENTITY_MISMATCH",
    });

    // B. inspectImage digest request positive and mismatch -> IMAGE_IDENTITY_MISMATCH
    const requestedDigest =
      "sha256:4444444444444444444444444444444444444444444444444444444444444444";
    const imageByDigest = await reader.inspectImage(requestedDigest);
    expect(imageByDigest?.id).toBe(requestedDigest);

    const differentDigest =
      "sha256:5555555555555555555555555555555555555555555555555555555555555555";
    await expect(reader.inspectImage(differentDigest)).rejects.toMatchObject({
      diagnosticCode: "IMAGE_IDENTITY_MISMATCH",
    });

    // C. Multi-element JSON array in inspectImage, inspectContainerById, findVolumeByName -> DOCKER_SCHEMA_VALIDATION_ERROR
    transport.setResponseForSubcommand("image", {
      stdout: JSON.stringify([
        {
          Id: requestedDigest,
          RepoTags: ["postgres:17-alpine"],
        },
        {
          Id: differentDigest,
          RepoTags: ["postgres:17-alpine"],
        },
      ]),
      stderr: "",
      exitCode: 0,
    });
    await expect(
      reader.inspectImage("postgres:17-alpine")
    ).rejects.toMatchObject({
      diagnosticCode: "DOCKER_SCHEMA_VALIDATION_ERROR",
    });

    const requestedContainerId =
      "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
    const containerItem = {
      Id: requestedContainerId,
      Name: `/${VALID_CONTAINER_NAME}`,
      Image: VALID_IMAGE_ID_SHA256,
      State: { Running: true },
      Config: { Image: "postgres:17", Labels: {} },
      NetworkSettings: { Ports: {} },
      Mounts: [],
    };
    transport.setResponseForSubcommand("inspect", {
      stdout: JSON.stringify([containerItem, containerItem]),
      stderr: "",
      exitCode: 0,
    });
    await expect(
      reader.inspectContainerById(requestedContainerId)
    ).rejects.toMatchObject({
      diagnosticCode: "DOCKER_SCHEMA_VALIDATION_ERROR",
    });

    transport.setResponseForSubcommand("volume", {
      stdout: JSON.stringify([
        {
          Name: "other-vol",
          Driver: "local",
          Labels: {},
        },
      ]),
      stderr: "",
      exitCode: 0,
    });
    await expect(
      reader.findVolumeByName("buholex_evii_pg17_vol_test")
    ).rejects.toMatchObject({
      diagnosticCode: "VOLUME_NAME_MISMATCH",
    });
  });
});
