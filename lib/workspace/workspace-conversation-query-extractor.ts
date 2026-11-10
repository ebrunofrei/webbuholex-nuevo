/**
 * Deterministic lexical query extractor for workspace jurisprudence evidence retrieval.
 *
 * Requirements:
 * - Pure lexical heuristic: zero LLM calls, zero network requests, zero logging.
 * - Privacy: prompt content is never logged or leaked.
 * - Bounded: output is null or a sanitized string between 2 and 160 characters.
 * - Prioritizes substantive legal questions (typically at the end of the prompt)
 *   over preliminary factual narrative and greetings.
 * - Discards generic greetings and non-legal conversational courtesies.
 * - Handles Spanish inverted question marks (¿) and standard question marks (?).
 * - Preserves words cleanly without partial leading word fragments.
 * - Fails safe (returns null) for ambiguous, non-legal, short unstructured, or single-token overflow input.
 */

const MAX_QUERY_LENGTH = 160;
const MIN_QUERY_LENGTH = 3;

const COURTESY_WORDS = new Set([
  "hola", "buen", "bueno", "buenos", "buenas", "dia", "dias", "tarde", "tardes", "noche", "noches",
  "estimado", "estimada", "estimados", "estimadas", "senor", "senora", "doctor", "doctora", "abogado", "abogada",
  "saludo", "saludos", "cordial", "cordiales",
  "gracia", "gracias", "muchas", "muchisimas",
  "por", "favor",
  "adios", "hasta", "luego", "pronto",
  "ok", "okay", "entendido", "de", "acuerdo", "perfecto", "si", "no",
  "hello", "hi", "good", "morning", "afternoon", "evening", "thanks", "thank", "you"
]);

/**
 * Recognizes standalone generic greetings, salutations, closings and conversational courtesies.
 */
function isGenericNonLegalPhrase(text: string): boolean {
  const normalized = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) {
    return true;
  }

  const tokens = normalized.split(" ").filter((t) => t.length > 0);
  if (tokens.length === 0) {
    return true;
  }

  // If every token in the phrase is a known greeting/courtesy word, classify as non-legal
  return tokens.every((token) => COURTESY_WORDS.has(token));
}

/**
 * Extracts a candidate legal search query from a user prompt.
 *
 * @param prompt Raw user input from conversation turn.
 * @returns Cleaned query string (3-160 chars) or null if non-extractable.
 */
export function extractEvidenceSearchQuery(prompt: string | null | undefined): string | null {
  if (!prompt || typeof prompt !== "string") {
    return null;
  }

  // Normalize all whitespace and strip C0 control codes & DEL
  const clean = prompt
    .replace(/[\x00-\x1F\x7F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (clean.length < MIN_QUERY_LENGTH) {
    return null;
  }

  // Must contain at least one substantive Unicode word of 3+ letters
  if (!/\p{L}{3,}/u.test(clean)) {
    return null;
  }

  // Fast check: If the entire input is merely a generic greeting or courtesy, discard immediately
  if (isGenericNonLegalPhrase(clean)) {
    return null;
  }

  let candidate: string | null = null;

  // 1. Look for questions ending with '?'
  const lastQuestionMarkIndex = clean.lastIndexOf("?");
  if (lastQuestionMarkIndex !== -1) {
    const beforeMark = clean.slice(0, lastQuestionMarkIndex);
    const invertedIndex = beforeMark.lastIndexOf("¿");

    if (invertedIndex !== -1) {
      // Question enclosed by ¿ ... ?
      candidate = clean.slice(invertedIndex + 1, lastQuestionMarkIndex).trim();
    } else {
      // Question ending with ? without inverted mark: look back to last sentence boundary
      const boundaryMatch = beforeMark.match(/.*[.!\n;]\s*(.*)$/);
      candidate = (boundaryMatch ? boundaryMatch[1] : beforeMark)?.trim() ?? null;
    }
  }

  // 2. If no question found or candidate is too short, use the last sentence or clause
  if (!candidate || candidate.length < MIN_QUERY_LENGTH) {
    const sentences = clean
      .split(/[.;\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= MIN_QUERY_LENGTH);

    if (sentences.length > 0) {
      candidate = sentences[sentences.length - 1] ?? null;
    }
  }

  if (!candidate) {
    return null;
  }

  // Strip leading and trailing punctuation, quotes, brackets, and marks
  candidate = candidate
    .replace(/^[\s¿¡"'(«<[{}\]\-_:;,]+/, "")
    .replace(/[\s?!"')»>\]{}\-_:;,]+$/, "")
    .trim();

  // Candidate must have substantive letters and not be a generic greeting
  if (!/\p{L}{3,}/u.test(candidate) || isGenericNonLegalPhrase(candidate)) {
    return null;
  }

  // 3. Bounding to <= 160 characters while preserving words without leading fragment
  if (candidate.length > MAX_QUERY_LENGTH) {
    // If the candidate contains no spaces, a token > 160 chars cannot be safely searched
    if (!candidate.includes(" ")) {
      return null;
    }

    const startIndex = candidate.length - MAX_QUERY_LENGTH;
    let sliced = candidate.slice(-MAX_QUERY_LENGTH).trim();

    // If sliced began mid-word (neither boundary was a space), advance to next word boundary
    const wasMidWord =
      startIndex > 0 &&
      candidate[startIndex - 1] !== " " &&
      candidate[startIndex] !== " ";

    if (wasMidWord) {
      const firstSpace = sliced.indexOf(" ");
      if (firstSpace === -1) {
        // No space remaining in slice
        return null;
      }
      sliced = sliced.slice(firstSpace + 1).trim();
    }
    candidate = sliced;
  }

  // Final collapse and length bounds verification
  const normalizedCandidate = candidate.replace(/\s+/g, " ").trim();
  if (
    normalizedCandidate.length < MIN_QUERY_LENGTH ||
    normalizedCandidate.length > MAX_QUERY_LENGTH
  ) {
    return null;
  }

  if (!/\p{L}{3,}/u.test(normalizedCandidate) || isGenericNonLegalPhrase(normalizedCandidate)) {
    return null;
  }

  // A standalone single token without spaces must have at least 5 characters to avoid arbitrary noise ("xyz", "ok")
  if (!normalizedCandidate.includes(" ") && normalizedCandidate.length < 5) {
    return null;
  }

  return normalizedCandidate;
}
