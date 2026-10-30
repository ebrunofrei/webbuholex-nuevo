/**
 * Workspace Request Fingerprint Utility
 * Governing: EVII-01B.3B
 *
 * Implements server-side versioned HMAC request fingerprinting to prevent
 * dictionary attacks on confidential legal user text while providing
 * collision-resistant idempotency payload verification.
 */

import { createHmac } from "node:crypto";
import { WorkspaceConversationValidationError } from "./workspace-conversation-types";

export const MIN_FINGERPRINT_SECRET_LENGTH = 32 as const;
export const FINGERPRINT_DOMAIN_PREFIX = "buholex:workspace:conversation_tx1:v1:" as const;

export interface ComputeWorkspaceRequestFingerprintInput {
  readonly subjectId: string;
  readonly conversationId: string;
  readonly messageText: string;
  readonly secret: string;
}

export function computeWorkspaceRequestFingerprint(
  input: ComputeWorkspaceRequestFingerprintInput
): string {
  const { subjectId, conversationId, messageText, secret } = input;

  if (!secret || typeof secret !== "string" || secret.length < MIN_FINGERPRINT_SECRET_LENGTH) {
    throw new WorkspaceConversationValidationError(
      `Fingerprint secret must be at least ${MIN_FINGERPRINT_SECRET_LENGTH} characters`
    );
  }

  if (!subjectId || typeof subjectId !== "string" || subjectId.trim().length === 0) {
    throw new WorkspaceConversationValidationError("subject_id_invalid");
  }

  if (!conversationId || typeof conversationId !== "string" || conversationId.trim().length === 0) {
    throw new WorkspaceConversationValidationError("conversation_id_invalid");
  }

  if (!messageText || typeof messageText !== "string" || messageText.length === 0) {
    throw new WorkspaceConversationValidationError("message_text_empty");
  }

  const textByteLength = Buffer.byteLength(messageText, "utf8");
  const canonicalPayload = `${FINGERPRINT_DOMAIN_PREFIX}${subjectId}:${conversationId}:${textByteLength}:${messageText}`;

  const hmac = createHmac("sha256", secret);
  hmac.update(canonicalPayload, "utf8");
  const digest = hmac.digest("hex").toLowerCase();

  return `v1:${digest}`;
}
