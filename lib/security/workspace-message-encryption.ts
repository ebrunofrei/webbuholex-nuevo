import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "crypto";
import type {
  WorkspaceMessageRole,
  WorkspaceMessageEncryptedEnvelope,
} from "@/database/schema/workspace-private";
import { workspaceMessageEncryptedEnvelopeSchema } from "@/database/schema/workspace-private";

export const WORKSPACE_MESSAGE_KEY_BYTES = 32 as const;
export const WORKSPACE_MESSAGE_NONCE_BYTES = 12 as const;
export const WORKSPACE_MESSAGE_AUTH_TAG_BYTES = 16 as const;

export type WorkspaceEncryptionErrorCode =
  | "KEY_INVALID"
  | "NONCE_INVALID"
  | "AUTH_TAG_INVALID"
  | "PAYLOAD_INVALID"
  | "ALGORITHM_UNSUPPORTED"
  | "DECRYPTION_FAILED";

export class WorkspaceEncryptionError extends Error {
  readonly code: WorkspaceEncryptionErrorCode;

  constructor(code: WorkspaceEncryptionErrorCode, message: string) {
    super(message);
    this.name = "WorkspaceEncryptionError";
    this.code = code;
  }
}

export interface WorkspaceMessageContextualAadInput {
  readonly subjectId: string;
  readonly conversationId: string;
  readonly turnSequence: number;
  readonly messageRole: WorkspaceMessageRole;
}

export function formatWorkspaceMessageContextualAad(
  input: WorkspaceMessageContextualAadInput
): string {
  if (
    !input.subjectId.trim() ||
    !input.conversationId.trim() ||
    input.turnSequence <= 0 ||
    (input.messageRole !== "user" && input.messageRole !== "assistant")
  ) {
    throw new WorkspaceEncryptionError(
      "PAYLOAD_INVALID",
      "Invalid contextual AAD parameters"
    );
  }
  return `buholex:workspace_private:messages:v1:${input.subjectId}:${input.conversationId}:${input.turnSequence}:${input.messageRole}`;
}

export interface EncryptWorkspaceMessageParams {
  readonly plaintext: string;
  readonly key: Buffer;
  readonly keyVersion: string;
  readonly aad: WorkspaceMessageContextualAadInput;
}

export function encryptWorkspaceMessagePayload(
  params: EncryptWorkspaceMessageParams
): WorkspaceMessageEncryptedEnvelope {
  if (params.key.length !== WORKSPACE_MESSAGE_KEY_BYTES) {
    throw new WorkspaceEncryptionError(
      "KEY_INVALID",
      `Encryption key must be exactly ${WORKSPACE_MESSAGE_KEY_BYTES} bytes`
    );
  }

  if (!params.keyVersion || params.keyVersion.trim().length === 0) {
    throw new WorkspaceEncryptionError(
      "KEY_INVALID",
      "Encryption key version must be a non-empty string"
    );
  }

  if (typeof params.plaintext !== "string" || params.plaintext.length === 0) {
    throw new WorkspaceEncryptionError(
      "PAYLOAD_INVALID",
      "Plaintext payload must be a non-empty string"
    );
  }

  const aadString = formatWorkspaceMessageContextualAad(params.aad);
  const aadBuffer = Buffer.from(aadString, "utf8");

  // Nonce MUST be unique per cryptographic operation
  const nonceBuffer = randomBytes(WORKSPACE_MESSAGE_NONCE_BYTES);

  try {
    const cipher = createCipheriv("aes-256-gcm", params.key, nonceBuffer, {
      authTagLength: WORKSPACE_MESSAGE_AUTH_TAG_BYTES,
    });

    cipher.setAAD(aadBuffer);

    const ciphertextBuffer = Buffer.concat([
      cipher.update(params.plaintext, "utf8"),
      cipher.final(),
    ]);

    const authTagBuffer = cipher.getAuthTag();

    const envelope: WorkspaceMessageEncryptedEnvelope = {
      keyVersion: params.keyVersion,
      algorithm: "aes-256-gcm",
      nonce: nonceBuffer.toString("base64"),
      ciphertext: ciphertextBuffer.toString("base64"),
      authTag: authTagBuffer.toString("base64"),
    };

    return envelope;
  } catch (err) {
    if (err instanceof WorkspaceEncryptionError) {
      throw err;
    }
    throw new WorkspaceEncryptionError(
      "PAYLOAD_INVALID",
      "Failed to encrypt workspace message payload"
    );
  }
}

export interface DecryptWorkspaceMessageParams {
  readonly envelope: WorkspaceMessageEncryptedEnvelope;
  readonly key: Buffer;
  readonly aad: WorkspaceMessageContextualAadInput;
}

export function decryptWorkspaceMessagePayload(
  params: DecryptWorkspaceMessageParams
): string {
  if (params.key.length !== WORKSPACE_MESSAGE_KEY_BYTES) {
    throw new WorkspaceEncryptionError(
      "KEY_INVALID",
      `Decryption key must be exactly ${WORKSPACE_MESSAGE_KEY_BYTES} bytes`
    );
  }

  const envelopeParse = workspaceMessageEncryptedEnvelopeSchema.safeParse(
    params.envelope
  );
  if (!envelopeParse.success) {
    throw new WorkspaceEncryptionError(
      "PAYLOAD_INVALID",
      "Malformed encrypted envelope structure"
    );
  }

  if (params.envelope.algorithm !== "aes-256-gcm") {
    throw new WorkspaceEncryptionError(
      "ALGORITHM_UNSUPPORTED",
      `Unsupported encryption algorithm: ${String(params.envelope.algorithm)}`
    );
  }

  const nonceBuffer = Buffer.from(params.envelope.nonce, "base64");
  if (nonceBuffer.length !== WORKSPACE_MESSAGE_NONCE_BYTES) {
    throw new WorkspaceEncryptionError(
      "NONCE_INVALID",
      `Invalid nonce length: expected ${WORKSPACE_MESSAGE_NONCE_BYTES} bytes`
    );
  }

  const authTagBuffer = Buffer.from(params.envelope.authTag, "base64");
  if (authTagBuffer.length !== WORKSPACE_MESSAGE_AUTH_TAG_BYTES) {
    throw new WorkspaceEncryptionError(
      "AUTH_TAG_INVALID",
      `Invalid auth tag length: expected ${WORKSPACE_MESSAGE_AUTH_TAG_BYTES} bytes`
    );
  }

  const ciphertextBuffer = Buffer.from(params.envelope.ciphertext, "base64");
  if (ciphertextBuffer.length === 0) {
    throw new WorkspaceEncryptionError(
      "PAYLOAD_INVALID",
      "Ciphertext buffer cannot be empty"
    );
  }

  const aadString = formatWorkspaceMessageContextualAad(params.aad);
  const aadBuffer = Buffer.from(aadString, "utf8");

  try {
    const decipher = createDecipheriv("aes-256-gcm", params.key, nonceBuffer, {
      authTagLength: WORKSPACE_MESSAGE_AUTH_TAG_BYTES,
    });

    decipher.setAuthTag(authTagBuffer);
    decipher.setAAD(aadBuffer);

    const plaintextBuffer = Buffer.concat([
      decipher.update(ciphertextBuffer),
      decipher.final(),
    ]);

    return plaintextBuffer.toString("utf8");
  } catch {
    // Fail closed: Never return partial text, never log ciphertext or keys
    throw new WorkspaceEncryptionError(
      "DECRYPTION_FAILED",
      "Authenticated decryption failed (authentication tag mismatch or corrupted ciphertext)"
    );
  }
}
