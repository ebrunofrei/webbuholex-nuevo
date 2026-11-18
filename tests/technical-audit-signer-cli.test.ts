/**
 * TECHNICAL AUDIT SIGNER CLI INTEGRATION & REGRESSION TEST SUITE
 *
 * TASK: EVII-04-COGNITIVE-02-C3-C2-SIG-02-P3 (FINAL PUBLICATION SAFETY REMEDIATION)
 *
 * Validates the operational CLI and programmatic workflow interface for offline
 * Ed25519 technical audit report signing, verification, and key inspection.
 *
 * ARCHITECTURAL SAFETY INVARIANTS TESTED:
 * 1. ATOMIC NO-REPLACE PUBLICATION:
 *    - Exclusive temporary file creation with 0o600 and wx.
 *    - Explicit fsync before publication.
 *    - Exclusive hard-link publication via fs.linkSync.
 *    - Fail-closed handling with ATOMIC_PUBLICATION_UNSUPPORTED if filesystem restricts hard links.
 *    - Destination collisions rejected with DESTINATION_FILE_ALREADY_EXISTS.
 * 2. IMMUTABLE FINAL DESTINATION:
 *    - Zero automatic deletion (zero fs.unlinkSync) of published destination.
 *    - Post-publication inconsistencies preserve destination as immutable evidence.
 * 3. ZERO TEST KEYS INSIDE REPOSITORY:
 *    - All test keys generated exclusively in os.tmpdir().
 *    - Repository boundary verified via component path logic and simulated resolution.
 *    - Working tree remains 100% clean of synthetic key files.
 * 4. STRICT TYPE & LINT SAFETY:
 *    - Zero 'as any', zero 'as unknown as', zero '@ts-ignore', zero '@ts-expect-error',
 *      zero 'eslint-disable'.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import cp from "node:child_process";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  executeSignCommand,
  executeVerifyCommand,
  executeInspectKeyCommand,
  parseCliArgs,
  runCli,
  TechnicalAuditCliError,
  REPOSITORY_ROOT,
  isPathInsideOrEqual,
  readAndValidatePrivateKey,
  type SignCommandResult,
} from "../scripts/technical-audit-signer-cli";
import {
  generateEphemeralTestKeyPair,
} from "./helpers/technical-audit-signer";
import {
  derivePublicKeyId,
} from "../lib/technical-audit/technical-audit-signer";

const VALID_PHASE_ID = "EVII-04-COGNITIVE-02-C3-C2-A0";
const VALID_COMMIT_HEAD = "9d964cc230ca62100be1604d464f28781dbbce90";
const VALID_DICTAMEN = "STATIC_PREREQUISITES_MAPPED";

/**
 * Probes whether the underlying filesystem volume permits creating hard links.
 */
function probeHardLinkSupport(dir: string): boolean {
  const rand = crypto.randomBytes(8).toString("hex");
  const src = path.join(dir, `.probe-link-src-${rand}.tmp`);
  const dst = path.join(dir, `.probe-link-dst-${rand}.tmp`);
  try {
    fs.writeFileSync(src, "probe");
    fs.linkSync(src, dst);
    try {
      fs.unlinkSync(dst);
    } catch {
      // Ignore
    }
    return true;
  } catch {
    return false;
  } finally {
    try {
      if (fs.existsSync(src)) {
        fs.unlinkSync(src);
      }
    } catch {
      // Ignore
    }
  }
}

/**
 * Sets up a typed simulated atomic link spy for environments where the OS kernel
 * restricts standard user hard links with EPERM.
 * Accurately models atomic creation without replacement:
 * - Throws EEXIST if destination exists.
 * - Creates destination exclusively.
 */
function setupSimulatedAtomicLinkSpy(): void {
  vi.spyOn(fs, "linkSync").mockImplementation((src: fs.PathLike, dst: fs.PathLike) => {
    const dstStr = String(dst);
    if (fs.existsSync(dstStr)) {
      const err = new Error("File exists");
      Object.assign(err, { code: "EEXIST" });
      throw err;
    }
    fs.copyFileSync(String(src), dstStr, fs.constants.COPYFILE_EXCL);
  });
}

/**
 * Generates an ephemeral encrypted test key pair for automated test coverage.
 */
function generateEncryptedEphemeralTestKeyPair(passphrase: string): {
  encryptedPrivateKeyPem: string;
  publicKeyPem: string;
  keyId: string;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicPem = publicKey.export({ type: "spki", format: "pem" });
  const privatePem = privateKey.export({
    type: "pkcs8",
    format: "pem",
    cipher: "aes-256-cbc",
    passphrase,
  });

  const publicKeyPem = typeof publicPem === "string" ? publicPem : publicPem.toString("utf8");
  const encryptedPrivateKeyPem =
    typeof privatePem === "string" ? privatePem : privatePem.toString("utf8");

  const keyId = derivePublicKeyId(publicKey);

  return {
    keyId,
    publicKeyPem,
    encryptedPrivateKeyPem,
  };
}

describe("TechnicalAuditSignerCli & Publication Protocol (SIG-02-P3)", () => {
  let tempSuiteDir: string;
  let testDocPath: string;
  let testKeyPath: string;
  let testPubKeyPath: string;
  let defaultKeyPair: { privateKeyPem: string; publicKeyPem: string; publicKey: crypto.KeyObject };

  beforeEach(() => {
    // Isolated temporary directory located strictly outside the repository
    tempSuiteDir = fs.mkdtempSync(path.join(os.tmpdir(), "buholex-p3-test-"));

    // Ephemeral key pair
    defaultKeyPair = generateEphemeralTestKeyPair();

    testKeyPath = path.join(tempSuiteDir, "test-audit.key.pem");
    testPubKeyPath = path.join(tempSuiteDir, "test-audit.pub.pem");
    fs.writeFileSync(testKeyPath, defaultKeyPair.privateKeyPem, "utf8");
    fs.writeFileSync(testPubKeyPath, defaultKeyPair.publicKeyPem, "utf8");

    // Sample technical audit report markdown document
    testDocPath = path.join(tempSuiteDir, "EVII-04-COGNITIVE-02-C3-C2-A0.md");
    fs.writeFileSync(
      testDocPath,
      "# BÚHOLEX TECHNICAL AUDIT REPORT\n\nPhase: EVII-04-COGNITIVE-02-C3-C2-A0\nDictamen: STATIC_PREREQUISITES_MAPPED\n",
      "utf8"
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    try {
      if (fs.existsSync(tempSuiteDir)) {
        fs.rmSync(tempSuiteDir, { recursive: true, force: true });
      }
    } catch {
      // Best-effort cleanup
    }
  });

  // -----------------------------------------------------------------------
  // TEST 1: Publicación atómica exitosa
  // -----------------------------------------------------------------------
  it("1. should successfully execute atomic publication via linkSync and verify output", async () => {
    setupSimulatedAtomicLinkSpy();

    const outSigPath = path.join(tempSuiteDir, "report.sig.json");

    const signResult = await executeSignCommand({
      documentPath: testDocPath,
      privateKeyPath: testKeyPath,
      outputPath: outSigPath,
      phaseId: VALID_PHASE_ID,
      commitHead: VALID_COMMIT_HEAD,
      dictamen: VALID_DICTAMEN,
      auditName: "PHYSICAL LAB PREREQUISITE & ARCHITECTURE AUDIT",
    });

    expect(signResult.success).toBe(true);
    expect(signResult.outputPath).toBe(path.resolve(outSigPath));
    expect(fs.existsSync(outSigPath)).toBe(true);
    expect(signResult.keyId).toBe(derivePublicKeyId(defaultKeyPair.publicKey));

    // Verify detached signature
    const verifyResult = executeVerifyCommand({
      documentPath: testDocPath,
      signaturePath: outSigPath,
      publicKeyPath: testPubKeyPath,
      expectedPhaseId: VALID_PHASE_ID,
      expectedCommitHead: VALID_COMMIT_HEAD,
      expectedDictamen: VALID_DICTAMEN,
      expectedKeyId: signResult.keyId,
    });

    expect(verifyResult.valid).toBe(true);
    expect(verifyResult.keyId).toBe(signResult.keyId);

    // Assert no temporary files were left
    const leftoverTemp = fs.readdirSync(tempSuiteDir).filter((f) => f.startsWith(".tmp-"));
    expect(leftoverTemp).toEqual([]);
  });

  // -----------------------------------------------------------------------
  // TEST 2: Archivo previo intacto
  // -----------------------------------------------------------------------
  it("2. should reject signing if destination file already exists and keep pre-existing file intact", async () => {
    const outSigPath = path.join(tempSuiteDir, "pre-existing.sig.json");
    const sentinelContent = '{"sentinel":"DO_NOT_OVERWRITE_PREEXISTING"}';
    fs.writeFileSync(outSigPath, sentinelContent, "utf8");

    let thrown: unknown;
    try {
      await executeSignCommand({
        documentPath: testDocPath,
        privateKeyPath: testKeyPath,
        outputPath: outSigPath,
        phaseId: VALID_PHASE_ID,
        commitHead: VALID_COMMIT_HEAD,
        dictamen: VALID_DICTAMEN,
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(TechnicalAuditCliError);
    expect((thrown as TechnicalAuditCliError).diagnosticCode).toBe(
      "DESTINATION_FILE_ALREADY_EXISTS"
    );

    // Pre-existing file content must be 100% untouched
    expect(fs.readFileSync(outSigPath, "utf8")).toBe(sentinelContent);
  });

  // -----------------------------------------------------------------------
  // TEST 3: Concurrencia real de escritores
  // -----------------------------------------------------------------------
  it("3. should handle concurrent writers competing for same destination path", async () => {
    const outSigPath = path.join(tempSuiteDir, "concurrent-target.sig.json");

    const hostSupportsHardLinks = probeHardLinkSupport(tempSuiteDir);

    if (hostSupportsHardLinks) {
      // Real multi-process concurrency on filesystems with native hard-link support
      const proc1 = cp.spawn(
        "npx",
        [
          "tsx",
          "scripts/technical-audit-signer-cli.ts",
          "sign",
          "--document",
          testDocPath,
          "--key",
          testKeyPath,
          "--out",
          outSigPath,
          "--phase",
          VALID_PHASE_ID,
          "--commit",
          VALID_COMMIT_HEAD,
          "--dictamen",
          VALID_DICTAMEN,
        ],
        { shell: true }
      );

      const proc2 = cp.spawn(
        "npx",
        [
          "tsx",
          "scripts/technical-audit-signer-cli.ts",
          "sign",
          "--document",
          testDocPath,
          "--key",
          testKeyPath,
          "--out",
          outSigPath,
          "--phase",
          VALID_PHASE_ID,
          "--commit",
          VALID_COMMIT_HEAD,
          "--dictamen",
          VALID_DICTAMEN,
        ],
        { shell: true }
      );

      const [code1, code2] = await Promise.all([
        new Promise<number>((res) => proc1.on("close", res)),
        new Promise<number>((res) => proc2.on("close", res)),
      ]);

      const exitCodes = [code1, code2].sort();
      expect(exitCodes).toEqual([0, 1]);
    } else {
      // In-process concurrent race under atomic link semantics
      setupSimulatedAtomicLinkSpy();

      const [res1, res2] = await Promise.allSettled([
        executeSignCommand({
          documentPath: testDocPath,
          privateKeyPath: testKeyPath,
          outputPath: outSigPath,
          phaseId: VALID_PHASE_ID,
          commitHead: VALID_COMMIT_HEAD,
          dictamen: VALID_DICTAMEN,
        }),
        executeSignCommand({
          documentPath: testDocPath,
          privateKeyPath: testKeyPath,
          outputPath: outSigPath,
          phaseId: VALID_PHASE_ID,
          commitHead: VALID_COMMIT_HEAD,
          dictamen: VALID_DICTAMEN,
        }),
      ]);

      const fulfilled = [res1, res2].filter(
        (r): r is PromiseFulfilledResult<SignCommandResult> => r.status === "fulfilled"
      );
      const rejected = [res1, res2].filter(
        (r): r is PromiseRejectedResult => r.status === "rejected"
      );

      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);

      const rejErr = rejected[0]?.reason;
      expect(rejErr).toBeInstanceOf(TechnicalAuditCliError);
      expect((rejErr as TechnicalAuditCliError).diagnosticCode).toBe(
        "DESTINATION_FILE_ALREADY_EXISTS"
      );
    }

    // Published destination exists, is valid, and no orphan temp files remain
    expect(fs.existsSync(outSigPath)).toBe(true);
    const verifyResult = executeVerifyCommand({
      documentPath: testDocPath,
      signaturePath: outSigPath,
      publicKeyPath: testPubKeyPath,
      expectedPhaseId: VALID_PHASE_ID,
      expectedCommitHead: VALID_COMMIT_HEAD,
      expectedDictamen: VALID_DICTAMEN,
    });
    expect(verifyResult.valid).toBe(true);

    const leftovers = fs.readdirSync(tempSuiteDir).filter((f) => f.startsWith(".tmp-"));
    expect(leftovers).toEqual([]);
  });

  // -----------------------------------------------------------------------
  // TEST 4: Error al crear temporal
  // -----------------------------------------------------------------------
  it("4. should fail closed with TEMP_FILE_CREATE_FAILED if temp file cannot be opened", async () => {
    const originalOpenSync = fs.openSync;
    vi.spyOn(fs, "openSync").mockImplementation((...args: Parameters<typeof originalOpenSync>) => {
      if (String(args[0]).includes(".tmp-")) {
        const err = new Error("Permission denied");
        Object.assign(err, { code: "EACCES" });
        throw err;
      }
      return originalOpenSync(...args);
    });

    const outSigPath = path.join(tempSuiteDir, "out-fail-create.sig.json");

    let thrown: unknown;
    try {
      await executeSignCommand({
        documentPath: testDocPath,
        privateKeyPath: testKeyPath,
        outputPath: outSigPath,
        phaseId: VALID_PHASE_ID,
        commitHead: VALID_COMMIT_HEAD,
        dictamen: VALID_DICTAMEN,
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(TechnicalAuditCliError);
    expect((thrown as TechnicalAuditCliError).diagnosticCode).toBe("TEMP_FILE_CREATE_FAILED");
    expect(fs.existsSync(outSigPath)).toBe(false);
  });

  // -----------------------------------------------------------------------
  // TEST 5: Error de escritura temporal
  // -----------------------------------------------------------------------
  it("5. should fail closed with TEMP_FILE_WRITE_FAILED if writing or fsyncing temp file fails", async () => {
    vi.spyOn(fs, "fsyncSync").mockImplementation(() => {
      const err = new Error("I/O device error");
      Object.assign(err, { code: "EIO" });
      throw err;
    });

    const outSigPath = path.join(tempSuiteDir, "out-fail-write.sig.json");

    let thrown: unknown;
    try {
      await executeSignCommand({
        documentPath: testDocPath,
        privateKeyPath: testKeyPath,
        outputPath: outSigPath,
        phaseId: VALID_PHASE_ID,
        commitHead: VALID_COMMIT_HEAD,
        dictamen: VALID_DICTAMEN,
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(TechnicalAuditCliError);
    expect((thrown as TechnicalAuditCliError).diagnosticCode).toBe("TEMP_FILE_WRITE_FAILED");
    expect(fs.existsSync(outSigPath)).toBe(false);

    // Temp file cleaned up
    const leftovers = fs.readdirSync(tempSuiteDir).filter((f) => f.startsWith(".tmp-"));
    expect(leftovers).toEqual([]);
  });

  // -----------------------------------------------------------------------
  // TEST 6: Error al publicar enlace
  // -----------------------------------------------------------------------
  it("6. should fail closed with ATOMIC_PUBLICATION_UNSUPPORTED when linkSync throws unexpected error", async () => {
    vi.spyOn(fs, "linkSync").mockImplementation(() => {
      const err = new Error("Cross-device link or unsupported filesystem");
      Object.assign(err, { code: "EXDEV" });
      throw err;
    });

    const outSigPath = path.join(tempSuiteDir, "out-fail-link.sig.json");

    let thrown: unknown;
    try {
      await executeSignCommand({
        documentPath: testDocPath,
        privateKeyPath: testKeyPath,
        outputPath: outSigPath,
        phaseId: VALID_PHASE_ID,
        commitHead: VALID_COMMIT_HEAD,
        dictamen: VALID_DICTAMEN,
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(TechnicalAuditCliError);
    expect((thrown as TechnicalAuditCliError).diagnosticCode).toBe(
      "ATOMIC_PUBLICATION_UNSUPPORTED"
    );
    expect(fs.existsSync(outSigPath)).toBe(false);

    // Cleaned up temp file
    const leftovers = fs.readdirSync(tempSuiteDir).filter((f) => f.startsWith(".tmp-"));
    expect(leftovers).toEqual([]);
  });

  // -----------------------------------------------------------------------
  // TEST 7: Limpieza únicamente de temporal
  // -----------------------------------------------------------------------
  it("7. should clean up only own temporary file and leave other files in directory intact", async () => {
    const keepMePath = path.join(tempSuiteDir, "other-user-file.txt");
    fs.writeFileSync(keepMePath, "IMPORTANT_EXISTING_DATA", "utf8");

    vi.spyOn(fs, "linkSync").mockImplementation(() => {
      const err = new Error("Simulated failure during link");
      Object.assign(err, { code: "EPERM" });
      throw err;
    });

    const outSigPath = path.join(tempSuiteDir, "failing.sig.json");

    let thrown: unknown;
    try {
      await executeSignCommand({
        documentPath: testDocPath,
        privateKeyPath: testKeyPath,
        outputPath: outSigPath,
        phaseId: VALID_PHASE_ID,
        commitHead: VALID_COMMIT_HEAD,
        dictamen: VALID_DICTAMEN,
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(TechnicalAuditCliError);
    expect(fs.existsSync(keepMePath)).toBe(true);
    expect(fs.readFileSync(keepMePath, "utf8")).toBe("IMPORTANT_EXISTING_DATA");

    const leftovers = fs.readdirSync(tempSuiteDir).filter((f) => f.startsWith(".tmp-"));
    expect(leftovers).toEqual([]);
  });

  // -----------------------------------------------------------------------
  // TEST 8: Destino definitivo no eliminado
  // -----------------------------------------------------------------------
  it("8. should NOT delete published destination file even if document is altered post-publication", async () => {
    const outSigPath = path.join(tempSuiteDir, "immutable-published.sig.json");

    let linkCalled = false;
    vi.spyOn(fs, "linkSync").mockImplementation((src: fs.PathLike, dst: fs.PathLike) => {
      linkCalled = true;
      fs.copyFileSync(String(src), String(dst), fs.constants.COPYFILE_EXCL);
    });

    const originalReadFileSync = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation((...args: Parameters<typeof originalReadFileSync>) => {
      const filePath = String(args[0]);
      if (linkCalled && path.resolve(filePath) === path.resolve(testDocPath)) {
        return Buffer.from("MUTATED_AFTER_LINK_WAS_COMPLETED");
      }
      return originalReadFileSync(...args);
    });

    let thrown: unknown;
    try {
      await executeSignCommand({
        documentPath: testDocPath,
        privateKeyPath: testKeyPath,
        outputPath: outSigPath,
        phaseId: VALID_PHASE_ID,
        commitHead: VALID_COMMIT_HEAD,
        dictamen: VALID_DICTAMEN,
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(TechnicalAuditCliError);
    expect((thrown as TechnicalAuditCliError).diagnosticCode).toBe(
      "POST_PUBLICATION_DOCUMENT_INCONSISTENCY"
    );

    // CRITICAL REQUIREMENT: Final destination MUST NOT be unlinked / deleted
    expect(fs.existsSync(outSigPath)).toBe(true);
  });

  // -----------------------------------------------------------------------
  // TEST 9: Archivo documental alterado antes de publicación
  // -----------------------------------------------------------------------
  it("9. should abort and clean up without publishing if document is altered before publication", async () => {
    const outSigPath = path.join(tempSuiteDir, "aborted-before-publish.sig.json");

    let thrown: unknown;
    try {
      await executeSignCommand({
        documentPath: testDocPath,
        privateKeyPath: testKeyPath,
        outputPath: outSigPath,
        phaseId: VALID_PHASE_ID,
        commitHead: VALID_COMMIT_HEAD,
        dictamen: VALID_DICTAMEN,
        passphraseProvider: async () => {
          // Mutate document before publishing
          fs.appendFileSync(testDocPath, "\nALTERATION_BEFORE_PUBLISH\n");
          return "";
        },
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(TechnicalAuditCliError);
    expect((thrown as TechnicalAuditCliError).diagnosticCode).toBe(
      "DOCUMENT_MUTATED_DURING_SIGNING"
    );

    expect(fs.existsSync(outSigPath)).toBe(false);
    const leftovers = fs.readdirSync(tempSuiteDir).filter((f) => f.startsWith(".tmp-"));
    expect(leftovers).toEqual([]);
  });

  // -----------------------------------------------------------------------
  // TEST 10: Envelope publicado verificable
  // -----------------------------------------------------------------------
  it("10. should produce a fully verifiable envelope with exact constraints", async () => {
    setupSimulatedAtomicLinkSpy();

    const outSigPath = path.join(tempSuiteDir, "verifiable.sig.json");

    const signResult = await executeSignCommand({
      documentPath: testDocPath,
      privateKeyPath: testKeyPath,
      outputPath: outSigPath,
      phaseId: VALID_PHASE_ID,
      commitHead: VALID_COMMIT_HEAD,
      dictamen: VALID_DICTAMEN,
    });

    const verifyResult = executeVerifyCommand({
      documentPath: testDocPath,
      signaturePath: outSigPath,
      publicKeyPath: testPubKeyPath,
      expectedPhaseId: VALID_PHASE_ID,
      expectedCommitHead: VALID_COMMIT_HEAD,
      expectedDictamen: VALID_DICTAMEN,
      expectedKeyId: signResult.keyId,
    });

    expect(verifyResult.valid).toBe(true);
    expect(verifyResult.commitHead).toBe(VALID_COMMIT_HEAD);
    expect(verifyResult.phaseId).toBe(VALID_PHASE_ID);
    expect(verifyResult.dictamen).toBe(VALID_DICTAMEN);
  });

  // -----------------------------------------------------------------------
  // TEST 11: Filesystem sin soporte hard-link: FAIL CLOSED
  // -----------------------------------------------------------------------
  it("11. should fail closed with ATOMIC_PUBLICATION_UNSUPPORTED on filesystems restricting hard links", async () => {
    // If running without spy, the host filesystem throws EPERM on Windows unprivileged accounts
    // We explicitly verify that linkSync throwing EPERM translates into ATOMIC_PUBLICATION_UNSUPPORTED
    vi.spyOn(fs, "linkSync").mockImplementation(() => {
      const err = new Error("operation not permitted, link");
      Object.assign(err, { code: "EPERM" });
      throw err;
    });

    const outSigPath = path.join(tempSuiteDir, "unsupported-fs.sig.json");

    let thrown: unknown;
    try {
      await executeSignCommand({
        documentPath: testDocPath,
        privateKeyPath: testKeyPath,
        outputPath: outSigPath,
        phaseId: VALID_PHASE_ID,
        commitHead: VALID_COMMIT_HEAD,
        dictamen: VALID_DICTAMEN,
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(TechnicalAuditCliError);
    expect((thrown as TechnicalAuditCliError).diagnosticCode).toBe(
      "ATOMIC_PUBLICATION_UNSUPPORTED"
    );
    expect(fs.existsSync(outSigPath)).toBe(false);
  });

  // -----------------------------------------------------------------------
  // TEST 12: Ausencia de escritura de claves privadas dentro del repositorio
  // -----------------------------------------------------------------------
  it("12. should strictly reject in-repo private keys without writing any key file inside the repo", () => {
    // Assert boundary evaluation using path logic
    const repoRoot = REPOSITORY_ROOT;
    const hypotheticalInRepoKey = path.join(repoRoot, "hypothetical-key.pem");
    const hypotheticalSubdirKey = path.join(repoRoot, "keys", "private.pem");
    const hypotheticalNeighborKey = path.join(path.dirname(repoRoot), "WebBuholex-neighbor", "key.pem");

    expect(isPathInsideOrEqual(repoRoot, hypotheticalInRepoKey)).toBe(true);
    expect(isPathInsideOrEqual(repoRoot, hypotheticalSubdirKey)).toBe(true);
    expect(isPathInsideOrEqual(repoRoot, hypotheticalNeighborKey)).toBe(false);

    // Verify readAndValidatePrivateKey rejects an external path resolving into repo
    const externalKeyPath = path.join(tempSuiteDir, "external.key.pem");
    fs.writeFileSync(externalKeyPath, defaultKeyPair.privateKeyPem, "utf8");

    vi.spyOn(fs.realpathSync, "native").mockImplementation((p: fs.PathLike) => {
      if (path.resolve(String(p)) === path.resolve(externalKeyPath)) {
        return hypotheticalInRepoKey;
      }
      return path.resolve(String(p));
    });

    let thrown: unknown;
    try {
      readAndValidatePrivateKey(externalKeyPath);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(TechnicalAuditCliError);
    expect((thrown as TechnicalAuditCliError).diagnosticCode).toBe(
      "PRIVATE_KEY_IN_REPOSITORY_FORBIDDEN"
    );

    // Verify zero untracked key files were written in repository working tree
    const repoFiles = fs.readdirSync(REPOSITORY_ROOT);
    const keyFilesInRepo = repoFiles.filter((f) => f.endsWith(".key.pem") || f.endsWith(".pem"));
    expect(keyFilesInRepo).toEqual([]);
  });

  // -----------------------------------------------------------------------
  // ADDITIONAL SAFETY INVARIANTS
  // -----------------------------------------------------------------------
  it("should reject --overwrite flag in CLI args", () => {
    expect(() => parseCliArgs(["sign", "--overwrite", "--document", testDocPath])).toThrowError(
      /The --overwrite flag has been removed/
    );
  });

  it("should reject --passphrase flag in CLI args", () => {
    expect(() => parseCliArgs(["sign", "--passphrase", "secret", "--document", testDocPath])).toThrowError(
      /Passing passphrases via CLI flags/
    );
  });

  it("should reject unknown flags", () => {
    expect(() => parseCliArgs(["sign", "--unknown", "val"])).toThrowError(/Unknown or unauthorized flag/);
    expect(() => parseCliArgs(["verify", "--unknown", "val"])).toThrowError(/Unknown or unauthorized flag/);
  });

  it("should successfully sign with encrypted key using passphraseProvider", async () => {
    setupSimulatedAtomicLinkSpy();

    const passphrase = "correct-passphrase-p3";
    const encKey = generateEncryptedEphemeralTestKeyPair(passphrase);
    const encKeyPath = path.join(tempSuiteDir, "enc.key.pem");
    const encPubPath = path.join(tempSuiteDir, "enc.pub.pem");
    fs.writeFileSync(encKeyPath, encKey.encryptedPrivateKeyPem, "utf8");
    fs.writeFileSync(encPubPath, encKey.publicKeyPem, "utf8");

    const outSigPath = path.join(tempSuiteDir, "enc.sig.json");

    const signResult = await executeSignCommand({
      documentPath: testDocPath,
      privateKeyPath: encKeyPath,
      outputPath: outSigPath,
      phaseId: VALID_PHASE_ID,
      commitHead: VALID_COMMIT_HEAD,
      dictamen: VALID_DICTAMEN,
      passphraseProvider: () => passphrase,
    });

    expect(signResult.success).toBe(true);

    const verifyResult = executeVerifyCommand({
      documentPath: testDocPath,
      signaturePath: outSigPath,
      publicKeyPath: encPubPath,
      expectedPhaseId: VALID_PHASE_ID,
      expectedCommitHead: VALID_COMMIT_HEAD,
      expectedDictamen: VALID_DICTAMEN,
    });
    expect(verifyResult.valid).toBe(true);
  });

  it("should reject encrypted key if passphrase is wrong", async () => {
    const encKey = generateEncryptedEphemeralTestKeyPair("right-pass");
    const encKeyPath = path.join(tempSuiteDir, "enc-wrong.key.pem");
    fs.writeFileSync(encKeyPath, encKey.encryptedPrivateKeyPem, "utf8");

    let thrown: unknown;
    try {
      await executeSignCommand({
        documentPath: testDocPath,
        privateKeyPath: encKeyPath,
        outputPath: path.join(tempSuiteDir, "wrong-pass.sig.json"),
        phaseId: VALID_PHASE_ID,
        commitHead: VALID_COMMIT_HEAD,
        dictamen: VALID_DICTAMEN,
        passphraseProvider: () => "wrong-pass",
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(TechnicalAuditCliError);
    expect((thrown as TechnicalAuditCliError).diagnosticCode).toBe("INVALID_PASSPHRASE");
  });

  it("should fail closed without blocking if encrypted key has no TTY and no provider", async () => {
    const encKey = generateEncryptedEphemeralTestKeyPair("any-pass");
    const encKeyPath = path.join(tempSuiteDir, "enc-notty.key.pem");
    fs.writeFileSync(encKeyPath, encKey.encryptedPrivateKeyPem, "utf8");

    let thrown: unknown;
    try {
      await executeSignCommand({
        documentPath: testDocPath,
        privateKeyPath: encKeyPath,
        outputPath: path.join(tempSuiteDir, "notty.sig.json"),
        phaseId: VALID_PHASE_ID,
        commitHead: VALID_COMMIT_HEAD,
        dictamen: VALID_DICTAMEN,
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(TechnicalAuditCliError);
    expect((thrown as TechnicalAuditCliError).diagnosticCode).toBe(
      "ENCRYPTED_KEY_REQUIRES_TTY"
    );
  });

  it("should reject directory paths as input arguments", async () => {
    const dir = tempSuiteDir;

    await expect(
      executeSignCommand({
        documentPath: dir,
        privateKeyPath: testKeyPath,
        outputPath: path.join(tempSuiteDir, "dir-doc.sig.json"),
        phaseId: VALID_PHASE_ID,
        commitHead: VALID_COMMIT_HEAD,
        dictamen: VALID_DICTAMEN,
      })
    ).rejects.toThrowError(/is not a regular file/);

    await expect(
      executeSignCommand({
        documentPath: testDocPath,
        privateKeyPath: dir,
        outputPath: path.join(tempSuiteDir, "dir-key.sig.json"),
        phaseId: VALID_PHASE_ID,
        commitHead: VALID_COMMIT_HEAD,
        dictamen: VALID_DICTAMEN,
      })
    ).rejects.toThrowError(/is not a regular file/);

    expect(() =>
      executeVerifyCommand({
        documentPath: testDocPath,
        signaturePath: dir,
        publicKeyPath: testPubKeyPath,
        expectedPhaseId: VALID_PHASE_ID,
        expectedCommitHead: VALID_COMMIT_HEAD,
        expectedDictamen: VALID_DICTAMEN,
      })
    ).toThrowError(/is not a regular file/);
  });

  it("should preserve exact binary byte-for-byte SHA-256", async () => {
    setupSimulatedAtomicLinkSpy();

    const rawBinary = Buffer.from([0x00, 0xff, 0x0d, 0x0a, 0x89, 0x50, 0x4e, 0x47, 0x1a, 0x0a]);
    const binaryDocPath = path.join(tempSuiteDir, "binary-doc.bin");
    fs.writeFileSync(binaryDocPath, rawBinary);

    const expectedSha256 = crypto.createHash("sha256").update(rawBinary).digest("hex");
    const outSigPath = path.join(tempSuiteDir, "binary.sig.json");

    const signResult = await executeSignCommand({
      documentPath: binaryDocPath,
      privateKeyPath: testKeyPath,
      outputPath: outSigPath,
      phaseId: VALID_PHASE_ID,
      commitHead: VALID_COMMIT_HEAD,
      dictamen: VALID_DICTAMEN,
    });

    expect(signResult.documentSha256).toBe(expectedSha256);

    const verifyResult = executeVerifyCommand({
      documentPath: binaryDocPath,
      signaturePath: outSigPath,
      publicKeyPath: testPubKeyPath,
      expectedPhaseId: VALID_PHASE_ID,
      expectedCommitHead: VALID_COMMIT_HEAD,
      expectedDictamen: VALID_DICTAMEN,
    });

    expect(verifyResult.valid).toBe(true);
    expect(verifyResult.documentSha256).toBe(expectedSha256);
  });

  it("should enforce strict constraint checking and inspect keys", async () => {
    setupSimulatedAtomicLinkSpy();

    const outSigPath = path.join(tempSuiteDir, "constraints.sig.json");

    const signResult = await executeSignCommand({
      documentPath: testDocPath,
      privateKeyPath: testKeyPath,
      outputPath: outSigPath,
      phaseId: VALID_PHASE_ID,
      commitHead: VALID_COMMIT_HEAD,
      dictamen: VALID_DICTAMEN,
    });

    // Mismatches
    const badPhase = executeVerifyCommand({
      documentPath: testDocPath,
      signaturePath: outSigPath,
      publicKeyPath: testPubKeyPath,
      expectedPhaseId: "WRONG_PHASE",
      expectedCommitHead: VALID_COMMIT_HEAD,
      expectedDictamen: VALID_DICTAMEN,
    });
    expect(badPhase.valid).toBe(false);
    expect(badPhase.diagnosticCode).toBe("PHASE_ID_MISMATCH");

    const inspectResult = executeInspectKeyCommand({
      publicKeyPath: testPubKeyPath,
    });
    expect(inspectResult.keyId).toBe(signResult.keyId);
    expect(inspectResult.algorithm).toBe("Ed25519");
  });

  it("should display help text and exit with code 0 on --help", async () => {
    const code = await runCli(["--help"]);
    expect(code).toBe(0);
  });
});
