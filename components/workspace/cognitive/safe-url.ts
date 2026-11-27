export const MAX_SAFE_URL_LENGTH = 2048;

/**
 * Pure URL Security Validation Utility
 * Governing: EVII-04 (Misharu Deliberation Room - Presentation Safety)
 *
 * Validates that a URL is strictly safe for rendering as a clickable link.
 * Strictly permits only 'http:' and 'https:' protocols.
 * Enforces a maximum length limit of 2048 characters (post-trim).
 * Disallows internal whitespace, ASCII control characters (0-32, 127),
 * protocol-relative prefixes ('//'), and dangerous schemes (javascript:, data:, file:, etc.).
 */
export function isSafeUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl || typeof rawUrl !== "string") {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SAFE_URL_LENGTH) {
    return false;
  }

  // Reject strings with whitespace or ASCII control characters (0-32, 127) without regex
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 32 || code === 127) {
      return false;
    }
  }

  // Reject protocol-relative URLs
  if (trimmed.startsWith("//")) {
    return false;
  }

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
