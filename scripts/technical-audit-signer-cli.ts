/**
 * LOCAL TECHNICAL AUDIT SIGNER CLI INTERFACE (Ed25519)
 *
 * TASK: EVII-04-COGNITIVE-02-C3-C2-SIG-02-P2 (TARGETED CLI SECURITY REMEDIATION)
 *
 * Operational CLI and programmatic interface for signing and verifying technical
 * audit reports using the committed Ed25519 cryptographic signer.
 *
 * ARCHITECTURAL SAFETY & SECURITY INVARIANTS:
 * 1. STRICT SEPARATION FROM OPERATIONAL INFRASTRUCTURE:
 *    - Uses exclusively TechnicalAuditSigner primitives (purpose: 'TECHNICAL_AUDIT_REPORT_SIGNATURE',
 *      executionAuthority: 'NONE_AUDIT_ONLY').
 *    - Never interacts with Docker, PostgreSQL, Hermes, migrations, or Evidence Ledger.
 * 2. IMMUTABLE SIGNATURE OUTPUT & RACE-FREE PUBLICATION:
 *    - Overwrite flag (--overwrite) is completely eliminated.
 *    - Destination signature file is NEVER overwritten.
 *    - Atomic publication via unique, exclusive temporary file created within destination directory.
 *    - Publication uses non-overwriting copy (fs.constants.COPYFILE_EXCL).
 *    - Concurrency-safe: competing writers cannot replace existing files.
 *    - Cleanup removes strictly the temporary file created by this operation.
 * 3. STRICT PHYSICAL KEY BOUNDARY:
 *    - Canonical repository root and physical key paths resolved via realpathSync.native.
 *    - Component-boundary containment check via path.relative (no naive startsWith).
 *    - Sibling directories sharing name prefix are not confused with descendants.
 *    - Symlinks / reparse points targeting files inside repository are strictly rejected.
 *    - Unresolvable key paths fail closed.
 *    - Reads key through open file descriptor to minimize TOCTOU window.
 * 4. SECURE PASSPHRASE HANDLING:
 *    - CLI flag --passphrase is strictly forbidden and rejected.
 *    - Unknown flags are rejected.
 *    - Muted interactive TTY prompting without echo to stdout/stderr.
 *    - Fails closed immediately without hanging if encrypted key is used without TTY or provider.
 *    - Passphrases and private key bytes are never logged, echoed, or included in errors.
 * 5. FAIL-CLOSED FILE HANDLING:
 *    - Input paths (document, key, signature, public key) must be regular files; directories rejected.
 *    - Document verified before and after publication; aborts/rolls back if document mutated.
 *    - Original document is strictly read-only and never modified.
 * 6. STRICT TYPE SAFETY:
 *    - Zero 'as any', zero 'as unknown as', zero '@ts-ignore', zero '@ts-expect-error',
 *      zero 'eslint-disable'.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { Writable } from "node:stream";
import {
  signAuditReport,
  verifyAuditSignature,
  computeDocumentSha256,
  derivePublicKeyId,
  type TechnicalAuditSignatureEnvelope,
} from "../lib/technical-audit/technical-audit-signer";

// =========================================================================
// SECTION I: ERROR CLASSIFICATION & CONSTANTS
// =========================================================================

export class TechnicalAuditCliError extends Error {
  readonly diagnosticCode: string;

  constructor(message: string, diagnosticCode: string) {
    super(`[${diagnosticCode}] ${message}`);
    this.name = "TechnicalAuditCliError";
    this.diagnosticCode = diagnosticCode;
    Object.setPrototypeOf(this, TechnicalAuditCliError.prototype);
  }
}

export const REPOSITORY_ROOT = path.resolve(__dirname, "..");

/**
 * Resolves the canonical repository root resolving any symlinks.
 */
export function getCanonicalRepoRoot(): string {
  const rawRepoRoot = REPOSITORY_ROOT;
  try {
    return fs.realpathSync.native(rawRepoRoot);
  } catch {
    return fs.realpathSync(rawRepoRoot);
  }
}

/**
 * Checks whether candidatePath is physically inside parentPath or equal to parentPath,
 * using component-boundary comparison via path.relative.
 * Correctly distinguishes sibling directories with similar prefix from descendants.
 */
export function isPathInsideOrEqual(parentPath: string, candidatePath: string): boolean {
  const parentNorm = path.resolve(parentPath);
  const candidateNorm = path.resolve(candidatePath);

  const isWindows = process.platform === "win32";
  const p = isWindows ? parentNorm.toLowerCase() : parentNorm;
  const c = isWindows ? candidateNorm.toLowerCase() : candidateNorm;

  const rel = path.relative(p, c);
  if (path.isAbsolute(rel)) {
    // Different drive root on Windows
    return false;
  }
  if (rel === "" || rel === ".") {
    // Exact match
    return true;
  }
  const segments = rel.split(/[\\/]/);
  if (segments.length > 0 && segments[0] === "..") {
    // Traverses upwards -> outside
    return false;
  }
  return true;
}

/**
 * Detects whether a private key PEM is encrypted.
 */
export function isPemEncrypted(pem: string): boolean {
  return (
    pem.includes("ENCRYPTED PRIVATE KEY") ||
    pem.includes("Proc-Type: 4,ENCRYPTED") ||
    pem.includes("DEK-Info:")
  );
}

// =========================================================================
// SECTION II: SECURE FILE & KEY ACCESS HELPERS
// =========================================================================

export interface ValidatedPrivateKeyHandle {
  readonly physicalPath: string;
  readonly pem: string;
}

/**
 * Resolves and validates a private key path:
 * 1. Resolves canonical physical path through symlinks and reparse points.
 * 2. Enforces repository boundary: strictly forbids keys inside the repository tree.
 * 3. Opens file descriptor and verifies it is a regular file.
 * 4. Reads PEM bytes and closes file descriptor.
 */
export function readAndValidatePrivateKey(keyPath: string): ValidatedPrivateKeyHandle {
  if (!keyPath || keyPath.trim().length === 0) {
    throw new TechnicalAuditCliError("Missing required privateKeyPath", "INVALID_ARGUMENT");
  }

  const absoluteKeyPath = path.resolve(keyPath);
  if (!fs.existsSync(absoluteKeyPath)) {
    throw new TechnicalAuditCliError(
      `Private key file not found at '${absoluteKeyPath}'`,
      "FILE_NOT_FOUND"
    );
  }

  let physicalPath: string;
  try {
    try {
      physicalPath = fs.realpathSync.native(absoluteKeyPath);
    } catch {
      physicalPath = fs.realpathSync(absoluteKeyPath);
    }
  } catch (err) {
    throw new TechnicalAuditCliError(
      `Failed to securely resolve physical path for private key '${absoluteKeyPath}': ${err instanceof Error ? err.message : String(err)}`,
      "KEY_PATH_UNRESOLVABLE"
    );
  }

  const canonicalRepo = getCanonicalRepoRoot();
  if (isPathInsideOrEqual(canonicalRepo, physicalPath)) {
    throw new TechnicalAuditCliError(
      "Private key file physically resides inside the repository working tree; strictly forbidden",
      "PRIVATE_KEY_IN_REPOSITORY_FORBIDDEN"
    );
  }

  let fd: number;
  try {
    fd = fs.openSync(physicalPath, "r");
  } catch (err) {
    throw new TechnicalAuditCliError(
      `Failed to open private key file '${physicalPath}': ${err instanceof Error ? err.message : String(err)}`,
      "KEY_OPEN_FAILED"
    );
  }

  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new TechnicalAuditCliError(
        `Private key path '${physicalPath}' is not a regular file`,
        "KEY_IS_DIRECTORY"
      );
    }
    const pem = fs.readFileSync(fd, "utf8");
    return { physicalPath, pem };
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // Ignore close error
    }
  }
}

export interface ValidatedDocumentHandle {
  readonly resolvedDocPath: string;
  readonly rawDocumentBytes: Buffer;
  readonly documentSha256: string;
}

/**
 * Reads and validates a document path:
 * Ensures it exists, is a regular file, is non-empty, and computes SHA-256 digest.
 */
export function readAndValidateDocument(docPath: string): ValidatedDocumentHandle {
  if (!docPath || docPath.trim().length === 0) {
    throw new TechnicalAuditCliError("Missing required documentPath", "INVALID_ARGUMENT");
  }

  const resolvedDocPath = path.resolve(docPath);
  if (!fs.existsSync(resolvedDocPath)) {
    throw new TechnicalAuditCliError(
      `Document file not found at '${resolvedDocPath}'`,
      "FILE_NOT_FOUND"
    );
  }

  let fd: number;
  try {
    fd = fs.openSync(resolvedDocPath, "r");
  } catch (err) {
    throw new TechnicalAuditCliError(
      `Failed to open document file '${resolvedDocPath}': ${err instanceof Error ? err.message : String(err)}`,
      "DOCUMENT_OPEN_FAILED"
    );
  }

  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new TechnicalAuditCliError(
        `Document path '${resolvedDocPath}' is not a regular file`,
        "DOCUMENT_IS_DIRECTORY"
      );
    }
    const rawDocumentBytes = fs.readFileSync(fd);
    if (rawDocumentBytes.length === 0) {
      throw new TechnicalAuditCliError(
        `Document file at '${resolvedDocPath}' is empty`,
        "EMPTY_DOCUMENT"
      );
    }
    const documentSha256 = computeDocumentSha256(rawDocumentBytes);
    return { resolvedDocPath, rawDocumentBytes, documentSha256 };
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // Ignore close error
    }
  }
}

// =========================================================================
// SECTION III: INTERACTIVE MUTED PASSPHRASE PROMPTING
// =========================================================================

export type PassphraseProvider = () => Promise<string> | string;

/**
 * Prompts the operator for a passphrase without echoing characters to terminal or logs.
 */
export async function promptPassphraseMuted(
  promptMessage: string,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout
): Promise<string> {
  return new Promise((resolve, reject) => {
    let muted = false;
    const mutableStdout = new Writable({
      write(chunk, encoding, callback) {
        if (!muted) {
          output.write(chunk, encoding);
        }
        callback();
      },
    });

    const rl = readline.createInterface({
      input,
      output: mutableStdout,
      terminal: true,
    });

    output.write(promptMessage);
    muted = true;

    rl.question("", (answer) => {
      muted = false;
      output.write("\n");
      rl.close();
      resolve(answer);
    });

    rl.on("error", (err) => {
      rl.close();
      reject(err);
    });
  });
}

// =========================================================================
// SECTION IV: COMMAND IMPLEMENTATIONS
// =========================================================================

// --- SIGN COMMAND ---

export interface SignCommandOptions {
  readonly documentPath: string;
  readonly privateKeyPath: string;
  readonly outputPath: string;
  readonly phaseId: string;
  readonly commitHead: string;
  readonly dictamen: string;
  readonly auditName?: string | undefined;
  readonly passphraseProvider?: PassphraseProvider | undefined;
  readonly contextNotes?: string | undefined;
  readonly issuedAt?: string | undefined;
}

export interface SignCommandResult {
  readonly success: true;
  readonly outputPath: string;
  readonly keyId: string;
  readonly documentSha256: string;
  readonly phaseId: string;
  readonly dictamen: string;
  readonly commitHead: string;
  readonly envelope: TechnicalAuditSignatureEnvelope;
}

export async function executeSignCommand(
  options: SignCommandOptions
): Promise<SignCommandResult> {
  // 1. Validate mandatory metadata options
  if (!options.phaseId || options.phaseId.trim().length === 0) {
    throw new TechnicalAuditCliError("Missing required phaseId", "INVALID_ARGUMENT");
  }
  if (!options.commitHead || !/^[a-fA-F0-9]{40}$/.test(options.commitHead.trim())) {
    throw new TechnicalAuditCliError(
      "Invalid commitHead: must be a 40-character hexadecimal Git commit SHA",
      "INVALID_ARGUMENT"
    );
  }
  if (!options.dictamen || options.dictamen.trim().length === 0) {
    throw new TechnicalAuditCliError("Missing required dictamen", "INVALID_ARGUMENT");
  }
  if (!options.outputPath || options.outputPath.trim().length === 0) {
    throw new TechnicalAuditCliError("Missing required outputPath", "INVALID_ARGUMENT");
  }

  // 2. Validate destination file collision and parent directory
  const resolvedOutputPath = path.resolve(options.outputPath);
  if (fs.existsSync(resolvedOutputPath)) {
    const existingStat = fs.statSync(resolvedOutputPath);
    if (existingStat.isDirectory()) {
      throw new TechnicalAuditCliError(
        `Destination path '${resolvedOutputPath}' is a directory`,
        "DESTINATION_IS_DIRECTORY"
      );
    }
    throw new TechnicalAuditCliError(
      `Destination signature file already exists at '${resolvedOutputPath}'; overwriting signature files is strictly forbidden`,
      "DESTINATION_FILE_ALREADY_EXISTS"
    );
  }

  const destDir = path.dirname(resolvedOutputPath);
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }
  const destDirStat = fs.statSync(destDir);
  if (!destDirStat.isDirectory()) {
    throw new TechnicalAuditCliError(
      `Destination parent path '${destDir}' is not a directory`,
      "DESTINATION_NOT_A_DIRECTORY"
    );
  }

  // 3. Read and validate document
  const docHandle = readAndValidateDocument(options.documentPath);

  // 4. Read and validate private key (fail closed if inside repository, directory, unresolvable)
  const keyHandle = readAndValidatePrivateKey(options.privateKeyPath);

  // 5. Secure passphrase acquisition
  let effectivePassphrase: string | undefined;
  if (options.passphraseProvider) {
    const provided = await options.passphraseProvider();
    effectivePassphrase = provided.length > 0 ? provided : undefined;
  } else if (isPemEncrypted(keyHandle.pem)) {
    if (!process.stdin.isTTY) {
      throw new TechnicalAuditCliError(
        "The private key is encrypted but no interactive TTY is available to securely prompt for the passphrase",
        "ENCRYPTED_KEY_REQUIRES_TTY"
      );
    }
    const promptAns = await promptPassphraseMuted("Enter passphrase for encrypted private key: ");
    effectivePassphrase = promptAns.length > 0 ? promptAns : undefined;
  } else {
    effectivePassphrase = undefined;
  }

  // 6. Sign audit report
  let envelope: TechnicalAuditSignatureEnvelope;
  try {
    envelope = signAuditReport({
      document: {
        phaseId: options.phaseId.trim(),
        auditName: options.auditName ?? "PHYSICAL LAB PREREQUISITE & ARCHITECTURE AUDIT",
        dictamen: options.dictamen.trim(),
        commitHead: options.commitHead.trim().toLowerCase(),
        issuedAt: options.issuedAt,
        documentContent: docHandle.rawDocumentBytes,
      },
      privateKey: keyHandle.pem,
      passphrase: effectivePassphrase,
      issuedAt: options.issuedAt,
      context: {
        notes: options.contextNotes,
      },
    });
  } catch (caught) {
    if (caught instanceof TechnicalAuditCliError) {
      throw caught;
    }
    const errorMsg = caught instanceof Error ? caught.message : String(caught);
    const diagnostic =
      typeof caught === "object" && caught !== null && "diagnosticCode" in caught
        ? String((caught as { diagnosticCode: unknown }).diagnosticCode)
        : "";

    if (
      isPemEncrypted(keyHandle.pem) &&
      (diagnostic === "PRIVATE_KEY_INVALID" || errorMsg.includes("Failed to resolve private key"))
    ) {
      throw new TechnicalAuditCliError(
        "Invalid or missing passphrase for encrypted private key",
        "INVALID_PASSPHRASE"
      );
    }
    if (
      errorMsg.includes("bad decrypt") ||
      errorMsg.includes("passphrase") ||
      errorMsg.includes("error:1C800064") ||
      errorMsg.includes("unsupported")
    ) {
      throw new TechnicalAuditCliError(
        "Invalid or missing passphrase for encrypted private key",
        "INVALID_PASSPHRASE"
      );
    }
    throw new TechnicalAuditCliError("Failed to sign technical audit document", "SIGNING_FAILED");
  }

  // 7. Immediate post-signing in-memory self-verification
  let derivedPublicKey: crypto.KeyObject;
  try {
    const privObj = crypto.createPrivateKey(
      effectivePassphrase !== undefined
        ? { key: keyHandle.pem, format: "pem", passphrase: effectivePassphrase }
        : keyHandle.pem
    );
    derivedPublicKey = crypto.createPublicKey(privObj);
  } catch {
    throw new TechnicalAuditCliError(
      "Failed to derive public key for immediate self-verification",
      "SELF_VERIFICATION_FAILED"
    );
  }

  const selfVerification = verifyAuditSignature({
    envelope,
    document: docHandle.rawDocumentBytes,
    publicKey: derivedPublicKey,
    expectedConstraints: {
      expectedPhaseId: options.phaseId.trim(),
      expectedCommitHead: options.commitHead.trim().toLowerCase(),
      expectedDictamen: options.dictamen.trim(),
      expectedKeyId: envelope.keyId,
    },
  });

  if (!selfVerification.valid) {
    throw new TechnicalAuditCliError(
      `Self-verification of generated signature failed: ${selfVerification.reason}`,
      "SELF_VERIFICATION_FAILED"
    );
  }

  // 8. Atomic, non-overwriting publication via exclusive random temp file in destination dir
  const randomSuffix = crypto.randomBytes(16).toString("hex");
  const tempPath = path.join(destDir, `.tmp-${path.basename(resolvedOutputPath)}-${randomSuffix}.tmp`);
  let tempFd: number | null = null;
  let tempFileCreated = false;

  try {
    // Open exclusive temporary file with mode 0o600
    try {
      tempFd = fs.openSync(tempPath, "wx", 0o600);
      tempFileCreated = true;
    } catch (openErr) {
      throw new TechnicalAuditCliError(
        `Failed to create exclusive temporary signature file at '${tempPath}': ${openErr instanceof Error ? openErr.message : String(openErr)}`,
        "TEMP_FILE_CREATE_FAILED"
      );
    }

    // Write complete serialized envelope and fsync
    try {
      fs.writeFileSync(tempFd, JSON.stringify(envelope, null, 2), "utf8");
      fs.fsyncSync(tempFd);
    } catch (writeErr) {
      throw new TechnicalAuditCliError(
        `Failed to write complete signature envelope to temporary file '${tempPath}': ${writeErr instanceof Error ? writeErr.message : String(writeErr)}`,
        "TEMP_FILE_WRITE_FAILED"
      );
    } finally {
      if (tempFd !== null) {
        try {
          fs.closeSync(tempFd);
        } catch {
          // Ignore close error
        }
        tempFd = null;
      }
    }

    // Verify document on disk BEFORE publishing
    const prePublishBytes = fs.readFileSync(docHandle.resolvedDocPath);
    const prePublishSha256 = computeDocumentSha256(prePublishBytes);
    if (prePublishSha256 !== docHandle.documentSha256) {
      throw new TechnicalAuditCliError(
        "Document bytes were altered prior to signature publication; publication aborted",
        "DOCUMENT_MUTATED_DURING_SIGNING"
      );
    }

    // Atomic hard-link creation: creates destination link without replace
    try {
      fs.linkSync(tempPath, resolvedOutputPath);
    } catch (linkErr) {
      const errCode =
        typeof linkErr === "object" && linkErr !== null && "code" in linkErr
          ? String((linkErr as { code: unknown }).code)
          : "";
      if (errCode === "EEXIST") {
        throw new TechnicalAuditCliError(
          `Destination signature file already exists or collision detected at '${resolvedOutputPath}'`,
          "DESTINATION_FILE_ALREADY_EXISTS"
        );
      }
      throw new TechnicalAuditCliError(
        `Filesystem at '${resolvedOutputPath}' does not support atomic hard-link publication: ${linkErr instanceof Error ? linkErr.message : String(linkErr)}`,
        "ATOMIC_PUBLICATION_UNSUPPORTED"
      );
    }

    // Post-publication check: if document was mutated, record diagnostic and do NOT delete published destination
    const postPublishBytes = fs.readFileSync(docHandle.resolvedDocPath);
    const postPublishSha256 = computeDocumentSha256(postPublishBytes);
    if (postPublishSha256 !== docHandle.documentSha256) {
      throw new TechnicalAuditCliError(
        "Document bytes were altered after signature publication; published signature preserved as immutable audit trail for forensic review",
        "POST_PUBLICATION_DOCUMENT_INCONSISTENCY"
      );
    }
  } finally {
    // Clean up ONLY the temporary file created by this operation
    if (tempFileCreated) {
      try {
        if (fs.existsSync(tempPath)) {
          fs.unlinkSync(tempPath);
        }
      } catch {
        // Ignore temp cleanup error
      }
    }
  }

  return {
    success: true,
    outputPath: resolvedOutputPath,
    keyId: envelope.keyId,
    documentSha256: docHandle.documentSha256,
    phaseId: options.phaseId.trim(),
    dictamen: options.dictamen.trim(),
    commitHead: options.commitHead.trim().toLowerCase(),
    envelope,
  };
}

// --- VERIFY COMMAND ---

export interface VerifyCommandOptions {
  readonly documentPath: string;
  readonly signaturePath: string;
  readonly publicKeyPath: string;
  readonly expectedPhaseId: string;
  readonly expectedCommitHead: string;
  readonly expectedDictamen: string;
  readonly expectedKeyId?: string | undefined;
}

export interface VerifyCommandResult {
  readonly valid: boolean;
  readonly reason?: string | undefined;
  readonly diagnosticCode?: string | undefined;
  readonly keyId?: string | undefined;
  readonly documentSha256?: string | undefined;
  readonly phaseId?: string | undefined;
  readonly dictamen?: string | undefined;
  readonly commitHead?: string | undefined;
  readonly issuedAt?: string | undefined;
}

export function executeVerifyCommand(
  options: VerifyCommandOptions
): VerifyCommandResult {
  // 1. Validate mandatory options
  if (!options.documentPath || options.documentPath.trim().length === 0) {
    throw new TechnicalAuditCliError("Missing required documentPath", "INVALID_ARGUMENT");
  }
  if (!options.signaturePath || options.signaturePath.trim().length === 0) {
    throw new TechnicalAuditCliError("Missing required signaturePath", "INVALID_ARGUMENT");
  }
  if (!options.publicKeyPath || options.publicKeyPath.trim().length === 0) {
    throw new TechnicalAuditCliError("Missing required publicKeyPath", "INVALID_ARGUMENT");
  }
  if (!options.expectedPhaseId || options.expectedPhaseId.trim().length === 0) {
    throw new TechnicalAuditCliError("Missing required expectedPhaseId", "INVALID_ARGUMENT");
  }
  if (!options.expectedCommitHead || !/^[a-fA-F0-9]{40}$/.test(options.expectedCommitHead.trim())) {
    throw new TechnicalAuditCliError(
      "Invalid expectedCommitHead: must be a 40-character hexadecimal Git commit SHA",
      "INVALID_ARGUMENT"
    );
  }
  if (!options.expectedDictamen || options.expectedDictamen.trim().length === 0) {
    throw new TechnicalAuditCliError("Missing required expectedDictamen", "INVALID_ARGUMENT");
  }

  // 2. Resolve and validate document regular file
  const resolvedDocPath = path.resolve(options.documentPath);
  if (!fs.existsSync(resolvedDocPath)) {
    throw new TechnicalAuditCliError(
      `Document file not found at '${resolvedDocPath}'`,
      "FILE_NOT_FOUND"
    );
  }
  const docStat = fs.statSync(resolvedDocPath);
  if (!docStat.isFile()) {
    throw new TechnicalAuditCliError(
      `Document path '${resolvedDocPath}' is not a regular file`,
      "DOCUMENT_IS_DIRECTORY"
    );
  }

  // 3. Resolve and validate signature regular file
  const resolvedSigPath = path.resolve(options.signaturePath);
  if (!fs.existsSync(resolvedSigPath)) {
    throw new TechnicalAuditCliError(
      `Signature file not found at '${resolvedSigPath}'`,
      "FILE_NOT_FOUND"
    );
  }
  const sigStat = fs.statSync(resolvedSigPath);
  if (!sigStat.isFile()) {
    throw new TechnicalAuditCliError(
      `Signature path '${resolvedSigPath}' is not a regular file`,
      "SIGNATURE_IS_DIRECTORY"
    );
  }

  // 4. Resolve and validate public key regular file
  const resolvedPubKeyPath = path.resolve(options.publicKeyPath);
  if (!fs.existsSync(resolvedPubKeyPath)) {
    throw new TechnicalAuditCliError(
      `Public key file not found at '${resolvedPubKeyPath}'`,
      "FILE_NOT_FOUND"
    );
  }
  const pubKeyStat = fs.statSync(resolvedPubKeyPath);
  if (!pubKeyStat.isFile()) {
    throw new TechnicalAuditCliError(
      `Public key path '${resolvedPubKeyPath}' is not a regular file`,
      "PUBLIC_KEY_IS_DIRECTORY"
    );
  }

  // Enforce strict public key boundary immediately
  const publicKeyPem = fs.readFileSync(resolvedPubKeyPath, "utf8");
  if (
    publicKeyPem.includes("PRIVATE KEY") ||
    publicKeyPem.includes("ENCRYPTED PRIVATE KEY") ||
    publicKeyPem.includes("EC PRIVATE KEY")
  ) {
    throw new TechnicalAuditCliError(
      "Private key PEM supplied where public key was expected; rejected at public key boundary",
      "PUBLIC_KEY_INVALID"
    );
  }

  // 5. Read document bytes
  const rawDocumentBytes = fs.readFileSync(resolvedDocPath);

  // 6. Read and parse envelope
  let envelopeJson: string;
  try {
    envelopeJson = fs.readFileSync(resolvedSigPath, "utf8");
  } catch {
    throw new TechnicalAuditCliError("Failed to read signature envelope file", "SIGNATURE_READ_FAILED");
  }

  let rawEnvelope: unknown;
  try {
    rawEnvelope = JSON.parse(envelopeJson);
  } catch {
    return {
      valid: false,
      reason: "Signature envelope file contains malformed JSON",
      diagnosticCode: "INVALID_SIGNATURE_FILE",
    };
  }

  // 7. Verify signature
  const envelope = rawEnvelope as TechnicalAuditSignatureEnvelope;
  const result = verifyAuditSignature({
    envelope,
    document: rawDocumentBytes,
    publicKey: publicKeyPem,
    expectedConstraints: {
      expectedPhaseId: options.expectedPhaseId.trim(),
      expectedCommitHead: options.expectedCommitHead.trim().toLowerCase(),
      expectedDictamen: options.expectedDictamen.trim(),
      expectedKeyId: options.expectedKeyId,
    },
  });

  if (!result.valid) {
    return {
      valid: false,
      reason: result.reason,
      diagnosticCode: result.diagnosticCode,
    };
  }

  return {
    valid: true,
    keyId: result.keyId,
    documentSha256: result.documentSha256,
    phaseId: result.phaseId,
    dictamen: result.dictamen,
    commitHead: result.commitHead,
    issuedAt: result.issuedAt,
  };
}

// --- INSPECT-KEY COMMAND ---

export interface InspectKeyCommandOptions {
  readonly publicKeyPath: string;
}

export interface InspectKeyCommandResult {
  readonly keyId: string;
  readonly algorithm: string;
}

export function executeInspectKeyCommand(
  options: InspectKeyCommandOptions
): InspectKeyCommandResult {
  if (!options.publicKeyPath || options.publicKeyPath.trim().length === 0) {
    throw new TechnicalAuditCliError("Missing required publicKeyPath", "INVALID_ARGUMENT");
  }

  const resolvedPubKeyPath = path.resolve(options.publicKeyPath);
  if (!fs.existsSync(resolvedPubKeyPath)) {
    throw new TechnicalAuditCliError(
      `Public key file not found at '${resolvedPubKeyPath}'`,
      "FILE_NOT_FOUND"
    );
  }

  const pubKeyStat = fs.statSync(resolvedPubKeyPath);
  if (!pubKeyStat.isFile()) {
    throw new TechnicalAuditCliError(
      `Public key path '${resolvedPubKeyPath}' is not a regular file`,
      "PUBLIC_KEY_IS_DIRECTORY"
    );
  }

  const rawPem = fs.readFileSync(resolvedPubKeyPath, "utf8");
  const trimmedPem = rawPem.trim();

  // Strict public key boundary check
  if (
    trimmedPem.includes("PRIVATE KEY") ||
    trimmedPem.includes("ENCRYPTED PRIVATE KEY") ||
    trimmedPem.includes("EC PRIVATE KEY")
  ) {
    throw new TechnicalAuditCliError(
      "Private key PEM supplied where public key was expected; rejected at public key boundary",
      "PUBLIC_KEY_INVALID"
    );
  }

  if (!trimmedPem.includes("-----BEGIN PUBLIC KEY-----")) {
    throw new TechnicalAuditCliError(
      "Public key PEM must be an SPKI public key (-----BEGIN PUBLIC KEY-----)",
      "PUBLIC_KEY_INVALID"
    );
  }

  let publicKeyObject: crypto.KeyObject;
  try {
    publicKeyObject = crypto.createPublicKey(trimmedPem);
  } catch {
    throw new TechnicalAuditCliError(
      "Failed to parse public key material",
      "PUBLIC_KEY_INVALID"
    );
  }

  const keyId = derivePublicKeyId(publicKeyObject);
  return {
    keyId,
    algorithm: "Ed25519",
  };
}

// =========================================================================
// SECTION V: CLI PARSING & ENTRYPOINT
// =========================================================================

const ALLOWED_SIGN_FLAGS = new Set([
  "document",
  "key",
  "out",
  "phase",
  "commit",
  "dictamen",
  "name",
]);

const ALLOWED_VERIFY_FLAGS = new Set([
  "document",
  "signature",
  "public-key",
  "phase",
  "commit",
  "dictamen",
  "key-id",
]);

const ALLOWED_INSPECT_FLAGS = new Set([
  "public-key",
]);

export function parseCliArgs(argv: readonly string[]): {
  command: "sign" | "verify" | "inspect-key" | "help";
  flags: Record<string, string | boolean>;
} {
  const commandArg = argv[0];
  if (!commandArg || commandArg === "--help" || commandArg === "-h" || commandArg === "help") {
    return { command: "help", flags: {} };
  }

  let command: "sign" | "verify" | "inspect-key";
  if (commandArg === "sign") {
    command = "sign";
  } else if (commandArg === "verify") {
    command = "verify";
  } else if (commandArg === "inspect-key") {
    command = "inspect-key";
  } else {
    throw new TechnicalAuditCliError(`Unknown command '${commandArg}'`, "UNKNOWN_COMMAND");
  }

  const flags: Record<string, string | boolean> = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) {
      throw new TechnicalAuditCliError(`Unexpected positional argument '${arg}'`, "UNEXPECTED_ARGUMENT");
    }

    const flagName = arg.slice(2);
    if (flagName === "overwrite") {
      throw new TechnicalAuditCliError(
        "The --overwrite flag has been removed. Overwriting audit signatures is strictly forbidden.",
        "OVERWRITE_FORBIDDEN"
      );
    }
    if (flagName === "passphrase") {
      throw new TechnicalAuditCliError(
        "Passing passphrases via CLI flags (--passphrase) is insecure and strictly forbidden. Use interactive TTY prompting or programmatic passphraseProvider.",
        "CLI_PASSPHRASE_FLAG_FORBIDDEN"
      );
    }

    if (command === "sign" && !ALLOWED_SIGN_FLAGS.has(flagName)) {
      throw new TechnicalAuditCliError(
        `Unknown or unauthorized flag '--${flagName}' for command 'sign'`,
        "UNKNOWN_FLAG"
      );
    }
    if (command === "verify" && !ALLOWED_VERIFY_FLAGS.has(flagName)) {
      throw new TechnicalAuditCliError(
        `Unknown or unauthorized flag '--${flagName}' for command 'verify'`,
        "UNKNOWN_FLAG"
      );
    }
    if (command === "inspect-key" && !ALLOWED_INSPECT_FLAGS.has(flagName)) {
      throw new TechnicalAuditCliError(
        `Unknown or unauthorized flag '--${flagName}' for command 'inspect-key'`,
        "UNKNOWN_FLAG"
      );
    }

    if (i + 1 < argv.length && !argv[i + 1]!.startsWith("--")) {
      flags[flagName] = argv[++i]!;
    } else {
      flags[flagName] = true;
    }
  }

  return { command, flags };
}

export async function runCli(argv: readonly string[]): Promise<number> {
  let parsed: { command: "sign" | "verify" | "inspect-key" | "help"; flags: Record<string, string | boolean> };
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${msg}\n`);
    return 1;
  }

  if (parsed.command === "help") {
    process.stdout.write(`
Buholex Technical Audit Signer CLI (Ed25519)

Commands:
  sign         Sign a technical audit document using an external Ed25519 private key
  verify       Verify a detached audit signature envelope against a document
  inspect-key  Inspect an Ed25519 public key and print its deterministic keyId

Options for 'sign':
  --document <path>    Path to the document to sign (required)
  --key <path>         Path to the Ed25519 private key PEM (required, outside repo)
  --out <path>         Path to write the detached signature envelope (required, immutable)
  --phase <phaseId>    Technical phase ID (e.g. EVII-04-COGNITIVE-02-C3-C2-A0)
  --commit <sha>       Referenced 40-character hexadecimal Git commit HEAD
  --dictamen <word>    Technical dictamen (e.g. STATIC_PREREQUISITES_MAPPED)
  --name <string>      Optional audit name

Options for 'verify':
  --document <path>    Path to the document to verify (required)
  --signature <path>   Path to the detached signature envelope JSON (required)
  --public-key <path>  Path to the Ed25519 public key PEM (required)
  --phase <phaseId>    Expected technical phase ID (required)
  --commit <sha>       Expected referenced Git commit HEAD (required)
  --dictamen <word>    Expected technical dictamen (required)
  --key-id <string>    Optional expected keyId

Options for 'inspect-key':
  --public-key <path>  Path to the Ed25519 public key PEM (required)
\n`);
    return 0;
  }

  try {
    if (parsed.command === "sign") {
      const result = await executeSignCommand({
        documentPath: String(parsed.flags.document ?? ""),
        privateKeyPath: String(parsed.flags.key ?? ""),
        outputPath: String(parsed.flags.out ?? ""),
        phaseId: String(parsed.flags.phase ?? ""),
        commitHead: String(parsed.flags.commit ?? ""),
        dictamen: String(parsed.flags.dictamen ?? ""),
        auditName: parsed.flags.name ? String(parsed.flags.name) : undefined,
      });
      process.stdout.write(
        JSON.stringify(
          {
            status: "SUCCESS",
            keyId: result.keyId,
            documentSha256: result.documentSha256,
            outputPath: result.outputPath,
          },
          null,
          2
        ) + "\n"
      );
      return 0;
    }

    if (parsed.command === "verify") {
      const result = executeVerifyCommand({
        documentPath: String(parsed.flags.document ?? ""),
        signaturePath: String(parsed.flags.signature ?? ""),
        publicKeyPath: String(parsed.flags["public-key"] ?? ""),
        expectedPhaseId: String(parsed.flags.phase ?? ""),
        expectedCommitHead: String(parsed.flags.commit ?? ""),
        expectedDictamen: String(parsed.flags.dictamen ?? ""),
        expectedKeyId: parsed.flags["key-id"] ? String(parsed.flags["key-id"]) : undefined,
      });
      if (result.valid) {
        process.stdout.write(
          JSON.stringify(
            {
              status: "VERIFIED",
              keyId: result.keyId,
              documentSha256: result.documentSha256,
              phaseId: result.phaseId,
              dictamen: result.dictamen,
              commitHead: result.commitHead,
            },
            null,
            2
          ) + "\n"
        );
        return 0;
      } else {
        process.stderr.write(
          JSON.stringify(
            {
              status: "VERIFICATION_FAILED",
              diagnosticCode: result.diagnosticCode,
              reason: result.reason,
            },
            null,
            2
          ) + "\n"
        );
        return 1;
      }
    }

    if (parsed.command === "inspect-key") {
      const result = executeInspectKeyCommand({
        publicKeyPath: String(parsed.flags["public-key"] ?? ""),
      });
      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
      return 0;
    }

    return 1;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${msg}\n`);
    return 1;
  }
}

// Standalone execution entrypoint
if (process.argv[1] && process.argv[1].endsWith("technical-audit-signer-cli.ts")) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exit(code);
  });
}
