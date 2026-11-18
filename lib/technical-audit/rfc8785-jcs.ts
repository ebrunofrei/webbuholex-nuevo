/**
 * RFC 8785 JSON CANONICALIZATION SCHEME (JCS) & STRICT JSON PARSER
 *
 * TASK: SIG-03-A10.12.7-U1-R3 — FINAL RUNTIME BOUNDARY REMEDIATION
 *
 * Standalone, pure, deterministic, and strictly-typed foundation for:
 * 1. Strict UTF-8 decoding with fail-closed bounds and validation.
 * 2. Strict JSON lexical analysis and parsing with semantic duplicate key rejection.
 * 3. Deterministic RFC 8785 JSON Canonicalization Scheme (JCS).
 * 4. Exact UTF-8 canonical byte serialization for cryptographic hash calculations.
 *
 * ARCHITECTURAL SAFETY & INTEGRITY INVARIANTS:
 * 1. ZERO EXTERNAL RUNTIME DEPENDENCIES:
 *    - Pure TypeScript and standard Node.js/ECMAScript primitives.
 *    - No npm packages, no polyfills.
 * 2. UTF-8 INTEGRITY & BYTE BOUNDARIES:
 *    - Hard ceiling of 65,536 bytes (64 KB) enforced before parsing.
 *    - Strict UTF-8 decoding without silent replacement characters (U+FFFD).
 *    - Rejection of malformed byte sequences and overlong encodings.
 * 3. NO EXECUTION / NO EVAL / NO ACCESSORS:
 *    - Handcrafted recursive descent parser. Zero use of eval() or Function().
 *    - Property descriptors are inspected before access; getters/setters on objects
 *      or arrays are strictly rejected fail-closed without execution.
 *    - Note: RFC 8785 JCS canonicalization runs within the JavaScript execution context.
 *      It defensively inspects own property descriptors to prevent invocation of getters
 *      on plain objects and arrays. However, it cannot guarantee isolation against hostile
 *      JavaScript Proxies or arbitrary hostile code already executing with unconstrained
 *      process-level privileges.
 * 4. SEMANTIC DUPLICATE KEY DETECTION:
 *    - Evaluates decoded Unicode semantic keys per object scope.
 *    - Prevents JSON.parse silent discarding of duplicate keys.
 *    - Distinguishes distinct object scopes from nested or sibling scopes.
 *    - Preserves structured duplicate key information without regex matching.
 * 5. RUNTIME VALIDATION OF CONFIGURABLE BOUNDS:
 *    - Strict runtime validation of maxBytes (<= 65536) and maxDepth (<= 64).
 *    - Rejection of NaN, Infinity, negative, fractional, or oversized bounds.
 * 6. UNICODE & NUMBER VALIDATION:
 *    - Rejects lone UTF-16 surrogates (U+D800 - U+DFFF).
 *    - Rejects NaN, Infinity, -Infinity.
 *    - Rejects unsafe integer precision loss beyond IEEE 754 float64 exact bounds.
 * 7. RFC 8785 CANONICALIZATION:
 *    - Object keys sorted strictly by UTF-16 code units.
 *    - Number serialization compliant with ECMAScript / JCS specifications.
 *    - Minimal string escaping (escapes only ", \\, and control characters 0x00-0x1F).
 *    - Rejects non-JSON types (undefined, BigInt, Symbol, functions, class instances).
 *    - Cycle detection and maximum depth enforcement prevent stack overflow.
 * 8. IMMUTABILITY & PURITY:
 *    - Pure functions, zero mutation of input objects.
 *    - Zero side effects, zero network, zero process elevation.
 * 9. STRICT TYPE SAFETY:
 *    - Zero 'as any', zero 'as unknown as', zero '@ts-ignore', zero '@ts-expect-error',
 *      zero 'eslint-disable'.
 */

// =========================================================================
// SECTION I: CONSTANTS & PROTOCOL INVARIANTS
// =========================================================================

export const MAX_JCS_PAYLOAD_BYTES = 65536; // 64 KB hard limit
export const MAX_JSON_PARSE_DEPTH = 64; // Prevents call stack exhaustion

export const JCS_PROTOCOL_PURPOSE = "TECHNICAL_AUDIT_REPORT_SIGNATURE" as const;
export const JCS_EXECUTION_AUTHORITY = "NONE_AUDIT_ONLY" as const;

// =========================================================================
// SECTION II: TYPED DIAGNOSTICS & RESULT INTERFACES
// =========================================================================

export type JcsDiagnostic =
  | "PAYLOAD_TOO_LARGE"
  | "INVALID_UTF8_ENCODING"
  | "MAX_DEPTH_EXCEEDED"
  | "SYNTAX_ERROR"
  | "DUPLICATE_KEY"
  | "INVALID_UNICODE"
  | "INVALID_NUMBER_VALUE"
  | "NUMBER_PRECISION_LOSS"
  | "UNSUPPORTED_DATA_TYPE"
  | "CIRCULAR_REFERENCE"
  | "INVALID_PARSE_OPTIONS";

export interface Utf8DecodeSuccess {
  readonly success: true;
  readonly text: string;
  readonly byteLength: number;
  readonly diagnostics: readonly [];
}

export interface Utf8DecodeFailure {
  readonly success: false;
  readonly text: null;
  readonly byteLength: number;
  readonly diagnostics: readonly [JcsDiagnostic, ...JcsDiagnostic[]];
  readonly message: string;
}

export type Utf8DecodeResult = Utf8DecodeSuccess | Utf8DecodeFailure;

export interface ParseStrictJsonSuccess {
  readonly success: true;
  readonly value: unknown;
  readonly diagnostics: readonly [];
}

export interface ParseStrictJsonFailure {
  readonly success: false;
  readonly value: null;
  readonly diagnostics: readonly [JcsDiagnostic, ...JcsDiagnostic[]];
  readonly message: string;
  readonly duplicateKey?: string | undefined;
  readonly objectPath?: string | undefined;
}

export type ParseStrictJsonResult =
  | ParseStrictJsonSuccess
  | ParseStrictJsonFailure;

export interface DuplicateKeyScanClean {
  readonly success: true;
  readonly hasDuplicates: false;
  readonly duplicateKey: null;
  readonly objectPath: null;
  readonly diagnostics: readonly [];
}

export interface DuplicateKeyScanDuplicate {
  readonly success: true;
  readonly hasDuplicates: true;
  readonly duplicateKey: string;
  readonly objectPath: string;
  readonly diagnostics: readonly ["DUPLICATE_KEY"];
}

export interface DuplicateKeyScanError {
  readonly success: false;
  readonly hasDuplicates: null;
  readonly duplicateKey: null;
  readonly objectPath: null;
  readonly diagnostics: readonly [JcsDiagnostic, ...JcsDiagnostic[]];
  readonly message: string;
}

export type DuplicateKeyScanResult =
  | DuplicateKeyScanClean
  | DuplicateKeyScanDuplicate
  | DuplicateKeyScanError;

export interface CanonicalizeJcsSuccess {
  readonly success: true;
  readonly canonicalJson: string;
  readonly canonicalBytes: Uint8Array;
  readonly diagnostics: readonly [];
}

export interface CanonicalizeJcsFailure {
  readonly success: false;
  readonly canonicalJson: null;
  readonly canonicalBytes: null;
  readonly diagnostics: readonly [JcsDiagnostic, ...JcsDiagnostic[]];
  readonly message: string;
}

export type CanonicalizeJcsResult =
  | CanonicalizeJcsSuccess
  | CanonicalizeJcsFailure;

export interface CanonicalizeJsonBytesSuccess {
  readonly success: true;
  readonly canonicalJson: string;
  readonly canonicalBytes: Uint8Array;
  readonly parsedValue: unknown;
  readonly diagnostics: readonly [];
}

export interface CanonicalizeJsonBytesFailure {
  readonly success: false;
  readonly canonicalJson: null;
  readonly canonicalBytes: null;
  readonly parsedValue: null;
  readonly diagnostics: readonly [JcsDiagnostic, ...JcsDiagnostic[]];
  readonly message: string;
}

export type CanonicalizeJsonBytesResult =
  | CanonicalizeJsonBytesSuccess
  | CanonicalizeJsonBytesFailure;

export interface StrictJsonParseOptions {
  readonly maxBytes?: number | undefined;
  readonly maxDepth?: number | undefined;
}

export interface JcsCanonicalizeOptions {
  readonly maxDepth?: number | undefined;
}

// =========================================================================
// SECTION III: RUNTIME BOUNDS & VALIDATION PRIMITIVES
// =========================================================================

/**
 * Validates configurable parser options at runtime fail-closed.
 * Rejects NaN, Infinity, negative, fractional, or out-of-boundary limits.
 */
export function validateParseOptions(options?: StrictJsonParseOptions):
  | {
      readonly valid: true;
      readonly maxBytes: number;
      readonly maxDepth: number;
    }
  | {
      readonly valid: false;
      readonly diagnostic: "INVALID_PARSE_OPTIONS";
      readonly message: string;
    } {
  if (options === undefined) {
    return {
      valid: true,
      maxBytes: MAX_JCS_PAYLOAD_BYTES,
      maxDepth: MAX_JSON_PARSE_DEPTH,
    };
  }

  let effectiveMaxBytes = MAX_JCS_PAYLOAD_BYTES;
  if (options.maxBytes !== undefined) {
    if (
      typeof options.maxBytes !== "number" ||
      !Number.isFinite(options.maxBytes) ||
      !Number.isInteger(options.maxBytes) ||
      options.maxBytes < 1 ||
      options.maxBytes > MAX_JCS_PAYLOAD_BYTES
    ) {
      return {
        valid: false,
        diagnostic: "INVALID_PARSE_OPTIONS",
        message: `Invalid maxBytes: must be a safe positive integer between 1 and ${MAX_JCS_PAYLOAD_BYTES}`,
      };
    }
    effectiveMaxBytes = options.maxBytes;
  }

  let effectiveMaxDepth = MAX_JSON_PARSE_DEPTH;
  if (options.maxDepth !== undefined) {
    if (
      typeof options.maxDepth !== "number" ||
      !Number.isFinite(options.maxDepth) ||
      !Number.isInteger(options.maxDepth) ||
      options.maxDepth < 1 ||
      options.maxDepth > MAX_JSON_PARSE_DEPTH
    ) {
      return {
        valid: false,
        diagnostic: "INVALID_PARSE_OPTIONS",
        message: `Invalid maxDepth: must be a safe positive integer between 1 and ${MAX_JSON_PARSE_DEPTH}`,
      };
    }
    effectiveMaxDepth = options.maxDepth;
  }

  return {
    valid: true,
    maxBytes: effectiveMaxBytes,
    maxDepth: effectiveMaxDepth,
  };
}

/**
 * Validates whether a JavaScript string is well-formed Unicode.
 * Rejects isolated (unpaired) UTF-16 surrogate code units (0xD800 - 0xDFFF).
 */
export function isWellFormedUnicode(str: string): boolean {
  if (typeof str.isWellFormed === "function" && !str.isWellFormed()) {
    return false;
  }
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      // High surrogate: must be followed by low surrogate
      if (i + 1 >= str.length) {
        return false;
      }
      const next = str.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        return false;
      }
      i++; // Skip low surrogate
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      // Low surrogate without preceding high surrogate
      return false;
    }
  }
  return true;
}

/**
 * Decodes raw bytes to a UTF-8 string with strict error reporting.
 * Rejects payloads exceeding maxBytes and any malformed byte sequences.
 */
export function decodeUtf8Strict(
  bytes: Uint8Array,
  maxBytes: number = MAX_JCS_PAYLOAD_BYTES,
): Utf8DecodeResult {
  if (
    typeof maxBytes !== "number" ||
    !Number.isFinite(maxBytes) ||
    !Number.isInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > MAX_JCS_PAYLOAD_BYTES
  ) {
    return {
      success: false,
      text: null,
      byteLength: bytes.byteLength,
      diagnostics: ["INVALID_PARSE_OPTIONS"],
      message: `Invalid maxBytes limit: must be a safe positive integer between 1 and ${MAX_JCS_PAYLOAD_BYTES}`,
    };
  }

  if (bytes.byteLength > maxBytes) {
    return {
      success: false,
      text: null,
      byteLength: bytes.byteLength,
      diagnostics: ["PAYLOAD_TOO_LARGE"],
      message: `Payload size (${bytes.byteLength} bytes) exceeds limit of ${maxBytes} bytes`,
    };
  }

  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const text = decoder.decode(bytes);

    if (!isWellFormedUnicode(text)) {
      return {
        success: false,
        text: null,
        byteLength: bytes.byteLength,
        diagnostics: ["INVALID_UNICODE"],
        message: "Decoded text contains ill-formed Unicode surrogate sequences",
      };
    }

    return {
      success: true,
      text,
      byteLength: bytes.byteLength,
      diagnostics: [],
    };
  } catch (error) {
    const errMessage =
      error instanceof Error ? error.message : "Malformed UTF-8 encoding";
    return {
      success: false,
      text: null,
      byteLength: bytes.byteLength,
      diagnostics: ["INVALID_UTF8_ENCODING"],
      message: `UTF-8 decoding failed: ${errMessage}`,
    };
  }
}

// =========================================================================
// SECTION IV: RFC 8785 SERIALIZATION PRIMITIVES
// =========================================================================

/**
 * Serializes a string according to RFC 8785 Section 3.2.2.2.
 * Escapes only quotation mark ("), reverse solidus (\\), and control characters (0x00-0x1F).
 * Solidus (/) and valid Unicode characters (including U+0080 and above) are NOT escaped.
 */
export function serializeJcsString(str: string): string {
  let result = '"';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code === 0x22) {
      result += '\\"';
    } else if (code === 0x5c) {
      result += "\\\\";
    } else if (code === 0x08) {
      result += "\\b";
    } else if (code === 0x09) {
      result += "\\t";
    } else if (code === 0x0a) {
      result += "\\n";
    } else if (code === 0x0c) {
      result += "\\f";
    } else if (code === 0x0d) {
      result += "\\r";
    } else if (code < 0x20) {
      result += "\\u" + code.toString(16).padStart(4, "0");
    } else {
      const char = str[i];
      if (char !== undefined) {
        result += char;
      }
    }
  }
  result += '"';
  return result;
}

/**
 * Serializes a number according to RFC 8785 Section 3.2.2.3.
 * - Negative zero (-0) and positive zero are serialized as "0".
 * - Serialized according to ECMAScript 6+ standard (Number.prototype.toString()).
 * - Positive exponents preserve '+' as mandated by ECMAScript specification (e.g. 1e+21, 1e+30).
 * - Exponent letter is lowercase 'e'.
 * - NaN and Infinity are strictly forbidden in RFC 8785 JCS.
 */
export function serializeJcsNumber(num: number): string {
  if (!Number.isFinite(num)) {
    throw new Error("Invalid number: NaN and Infinity are forbidden in JCS");
  }
  if (Object.is(num, -0) || num === 0) {
    return "0";
  }
  return num.toString().toLowerCase();
}

// =========================================================================
// SECTION V: STRICT JSON PARSER & DUPLICATE KEY DETECTOR
// =========================================================================

interface ParserState {
  readonly input: string;
  pos: number;
  depth: number;
  readonly maxDepth: number;
  duplicateInfo: { duplicateKey: string; objectPath: string } | null;
  readonly currentPath: string[];
}

type InternalParseSuccess<T = unknown> = {
  readonly success: true;
  readonly value: T;
};

type InternalParseFailure = {
  readonly success: false;
  readonly diagnostic: JcsDiagnostic;
  readonly message: string;
  readonly duplicateKey?: string;
  readonly objectPath?: string;
};

type InternalParseResult<T = unknown> =
  | InternalParseSuccess<T>
  | InternalParseFailure;

function isHexDigit(char: string | undefined): boolean {
  if (char === undefined) return false;
  const code = char.charCodeAt(0);
  return (
    (code >= 0x30 && code <= 0x39) || // 0-9
    (code >= 0x61 && code <= 0x66) || // a-f
    (code >= 0x41 && code <= 0x46) // A-F
  );
}

function isDigitChar(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9";
}

function skipJsonWhitespace(state: ParserState): InternalParseFailure | null {
  while (state.pos < state.input.length) {
    const ch = state.input[state.pos];
    if (ch === undefined) break;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      state.pos++;
    } else {
      const code = ch.charCodeAt(0);
      if (code < 0x20) {
        return {
          success: false,
          diagnostic: "SYNTAX_ERROR",
          message: `Illegal control character 0x${code.toString(16)} outside string at position ${state.pos}`,
        };
      }
      break;
    }
  }
  return null;
}

function parseStringToken(state: ParserState): InternalParseResult<string> {
  state.pos++; // Consume opening quote
  let out = "";

  while (state.pos < state.input.length) {
    const ch = state.input[state.pos];
    if (ch === undefined) break;
    state.pos++;

    if (ch === '"') {
      return { success: true, value: out };
    }

    if (ch === "\\") {
      if (state.pos >= state.input.length) {
        return {
          success: false,
          diagnostic: "SYNTAX_ERROR",
          message: "Unterminated string escape sequence",
        };
      }
      const esc = state.input[state.pos];
      state.pos++;

      if (esc === '"') {
        out += '"';
      } else if (esc === "\\") {
        out += "\\";
      } else if (esc === "/") {
        out += "/";
      } else if (esc === "b") {
        out += "\b";
      } else if (esc === "f") {
        out += "\f";
      } else if (esc === "n") {
        out += "\n";
      } else if (esc === "r") {
        out += "\r";
      } else if (esc === "t") {
        out += "\t";
      } else if (esc === "u") {
        if (state.pos + 4 > state.input.length) {
          return {
            success: false,
            diagnostic: "SYNTAX_ERROR",
            message: "Incomplete \\u hex escape in string",
          };
        }
        const hex4 = state.input.slice(state.pos, state.pos + 4);
        state.pos += 4;

        for (let j = 0; j < 4; j++) {
          if (!isHexDigit(hex4[j])) {
            return {
              success: false,
              diagnostic: "SYNTAX_ERROR",
              message: `Invalid hex digit in \\u${hex4}`,
            };
          }
        }

        const codeUnit = Number.parseInt(hex4, 16);

        if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
          // High surrogate: must be immediately followed by \uDC00-\uDFFF
          if (
            state.pos + 6 <= state.input.length &&
            state.input[state.pos] === "\\" &&
            state.input[state.pos + 1] === "u"
          ) {
            const nextHex4 = state.input.slice(state.pos + 2, state.pos + 6);
            let validLowHex = true;
            for (let k = 0; k < 4; k++) {
              if (!isHexDigit(nextHex4[k])) {
                validLowHex = false;
                break;
              }
            }
            if (validLowHex) {
              const lowCodeUnit = Number.parseInt(nextHex4, 16);
              if (lowCodeUnit >= 0xdc00 && lowCodeUnit <= 0xdfff) {
                state.pos += 6; // Consume \uXXXX low surrogate
                const combined =
                  0x10000 +
                  ((codeUnit - 0xd800) << 10) +
                  (lowCodeUnit - 0xdc00);
                out += String.fromCodePoint(combined);
                continue;
              }
            }
          }
          return {
            success: false,
            diagnostic: "INVALID_UNICODE",
            message: `Isolated high surrogate \\u${hex4} in string at position ${state.pos - 6}`,
          };
        } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
          return {
            success: false,
            diagnostic: "INVALID_UNICODE",
            message: `Isolated low surrogate \\u${hex4} in string at position ${state.pos - 6}`,
          };
        } else {
          out += String.fromCharCode(codeUnit);
        }
      } else {
        return {
          success: false,
          diagnostic: "SYNTAX_ERROR",
          message: `Invalid escape character '\\${String(esc)}' in string`,
        };
      }
    } else {
      const code = ch.charCodeAt(0);
      if (code < 0x20) {
        return {
          success: false,
          diagnostic: "SYNTAX_ERROR",
          message: `Unescaped control character 0x${code.toString(16)} in string`,
        };
      }
      if (code >= 0xd800 && code <= 0xdfff) {
        // High or low surrogate directly embedded in input string
        if (code <= 0xdbff && state.pos < state.input.length) {
          const nextCode = state.input.charCodeAt(state.pos);
          if (nextCode >= 0xdc00 && nextCode <= 0xdfff) {
            state.pos++;
            const combined =
              0x10000 + ((code - 0xd800) << 10) + (nextCode - 0xdc00);
            out += String.fromCodePoint(combined);
            continue;
          }
        }
        return {
          success: false,
          diagnostic: "INVALID_UNICODE",
          message: `Unpaired surrogate code unit 0x${code.toString(16)} in string`,
        };
      }
      out += ch;
    }
  }

  return {
    success: false,
    diagnostic: "SYNTAX_ERROR",
    message: "Unterminated string literal",
  };
}

function parseNumberToken(state: ParserState): InternalParseResult<number> {
  const startPos = state.pos;

  if (state.input[state.pos] === "-") {
    state.pos++;
  }

  if (state.pos >= state.input.length) {
    return {
      success: false,
      diagnostic: "SYNTAX_ERROR",
      message: "Unexpected end of input after minus sign",
    };
  }

  const firstDigit = state.input[state.pos];
  if (firstDigit === "0") {
    state.pos++;
    if (isDigitChar(state.input[state.pos])) {
      return {
        success: false,
        diagnostic: "SYNTAX_ERROR",
        message: "Leading zeros are forbidden in JSON numbers",
      };
    }
  } else if (
    firstDigit !== undefined &&
    firstDigit >= "1" &&
    firstDigit <= "9"
  ) {
    state.pos++;
    while (isDigitChar(state.input[state.pos])) {
      state.pos++;
    }
  } else {
    return {
      success: false,
      diagnostic: "SYNTAX_ERROR",
      message: `Invalid number starting with '${String(firstDigit)}'`,
    };
  }

  let hasFraction = false;
  if (state.input[state.pos] === ".") {
    hasFraction = true;
    state.pos++;
    if (!isDigitChar(state.input[state.pos])) {
      return {
        success: false,
        diagnostic: "SYNTAX_ERROR",
        message: "Decimal point must be followed by at least one digit",
      };
    }
    while (isDigitChar(state.input[state.pos])) {
      state.pos++;
    }
  }

  let hasExponent = false;
  const expChar = state.input[state.pos];
  if (expChar === "e" || expChar === "E") {
    hasExponent = true;
    state.pos++;
    const signChar = state.input[state.pos];
    if (signChar === "+" || signChar === "-") {
      state.pos++;
    }
    if (!isDigitChar(state.input[state.pos])) {
      return {
        success: false,
        diagnostic: "SYNTAX_ERROR",
        message: "Exponent marker must be followed by at least one digit",
      };
    }
    while (isDigitChar(state.input[state.pos])) {
      state.pos++;
    }
  }

  const rawNumStr = state.input.slice(startPos, state.pos);
  const num = Number(rawNumStr);

  if (!Number.isFinite(num)) {
    return {
      success: false,
      diagnostic: "INVALID_NUMBER_VALUE",
      message: `Number '${rawNumStr}' evaluates to non-finite value`,
    };
  }

  // Integer precision loss check: detects if parsed float64 diverges from exact integer value
  if (!hasFraction && !hasExponent) {
    try {
      const bigintFromRaw = BigInt(rawNumStr);
      const bigintFromNum = BigInt(num);
      if (bigintFromRaw !== bigintFromNum) {
        return {
          success: false,
          diagnostic: "NUMBER_PRECISION_LOSS",
          message: `Integer '${rawNumStr}' loses precision in IEEE 754 double precision representation`,
        };
      }
    } catch {
      return {
        success: false,
        diagnostic: "NUMBER_PRECISION_LOSS",
        message: `Integer '${rawNumStr}' cannot be safely represented without loss of precision`,
      };
    }
  }

  return { success: true, value: num };
}

function parseStrictValue(state: ParserState): InternalParseResult {
  const wsError = skipJsonWhitespace(state);
  if (wsError) return wsError;

  if (state.pos >= state.input.length) {
    return {
      success: false,
      diagnostic: "SYNTAX_ERROR",
      message: "Unexpected end of JSON input",
    };
  }

  if (state.depth > state.maxDepth) {
    return {
      success: false,
      diagnostic: "MAX_DEPTH_EXCEEDED",
      message: `JSON nesting depth exceeds maximum authorized depth of ${state.maxDepth}`,
    };
  }

  const ch = state.input[state.pos];
  if (ch === undefined) {
    return {
      success: false,
      diagnostic: "SYNTAX_ERROR",
      message: "Unexpected end of JSON input",
    };
  }

  if (ch === "{") {
    return parseStrictObject(state);
  }
  if (ch === "[") {
    return parseStrictArray(state);
  }
  if (ch === '"') {
    return parseStringToken(state);
  }
  if (ch === "-" || isDigitChar(ch)) {
    return parseNumberToken(state);
  }
  if (ch === "t") {
    if (state.input.startsWith("true", state.pos)) {
      state.pos += 4;
      return { success: true, value: true };
    }
    return {
      success: false,
      diagnostic: "SYNTAX_ERROR",
      message: "Unrecognized literal token starting with 't'",
    };
  }
  if (ch === "f") {
    if (state.input.startsWith("false", state.pos)) {
      state.pos += 5;
      return { success: true, value: false };
    }
    return {
      success: false,
      diagnostic: "SYNTAX_ERROR",
      message: "Unrecognized literal token starting with 'f'",
    };
  }
  if (ch === "n") {
    if (state.input.startsWith("null", state.pos)) {
      state.pos += 4;
      return { success: true, value: null };
    }
    return {
      success: false,
      diagnostic: "SYNTAX_ERROR",
      message: "Unrecognized literal token starting with 'n'",
    };
  }

  return {
    success: false,
    diagnostic: "SYNTAX_ERROR",
    message: `Unexpected character '${ch}' at position ${state.pos}`,
  };
}

function parseStrictObject(
  state: ParserState,
): InternalParseResult<Record<string, unknown>> {
  state.pos++; // Consume '{'
  state.depth++;

  const record: Record<string, unknown> = Object.create(null);
  const seenKeys = new Set<string>();

  const ws1 = skipJsonWhitespace(state);
  if (ws1) return ws1;

  if (state.input[state.pos] === "}") {
    state.pos++; // Consume '}'
    state.depth--;
    return { success: true, value: record };
  }

  while (state.pos < state.input.length) {
    const ws2 = skipJsonWhitespace(state);
    if (ws2) return ws2;

    if (state.input[state.pos] !== '"') {
      return {
        success: false,
        diagnostic: "SYNTAX_ERROR",
        message: `Expected string key in object at position ${state.pos}`,
      };
    }

    const keyResult = parseStringToken(state);
    if (!keyResult.success) {
      return keyResult;
    }
    const key = keyResult.value;

    if (seenKeys.has(key)) {
      const currentObjPath =
        state.currentPath.length > 0 ? state.currentPath.join(".") : "$";
      state.duplicateInfo = { duplicateKey: key, objectPath: currentObjPath };
      return {
        success: false,
        diagnostic: "DUPLICATE_KEY",
        message: `Duplicate key '${key}' detected at path '${currentObjPath}'`,
        duplicateKey: key,
        objectPath: currentObjPath,
      };
    }
    seenKeys.add(key);

    const ws3 = skipJsonWhitespace(state);
    if (ws3) return ws3;

    if (state.input[state.pos] !== ":") {
      return {
        success: false,
        diagnostic: "SYNTAX_ERROR",
        message: `Expected ':' after key '${key}' at position ${state.pos}`,
      };
    }
    state.pos++; // Consume ':'

    state.currentPath.push(key);
    const valueResult = parseStrictValue(state);
    state.currentPath.pop();

    if (!valueResult.success) {
      return valueResult;
    }
    record[key] = valueResult.value;

    const ws4 = skipJsonWhitespace(state);
    if (ws4) return ws4;

    if (state.pos >= state.input.length) {
      return {
        success: false,
        diagnostic: "SYNTAX_ERROR",
        message: "Unterminated object: unexpected end of input",
      };
    }

    const nextCh = state.input[state.pos];
    if (nextCh === ",") {
      state.pos++;
      const ws5 = skipJsonWhitespace(state);
      if (ws5) return ws5;
      if (state.input[state.pos] === "}") {
        return {
          success: false,
          diagnostic: "SYNTAX_ERROR",
          message: "Trailing commas are strictly forbidden in JSON objects",
        };
      }
    } else if (nextCh === "}") {
      state.pos++;
      state.depth--;
      return { success: true, value: record };
    } else {
      return {
        success: false,
        diagnostic: "SYNTAX_ERROR",
        message: `Expected ',' or '}' in object, found '${String(nextCh)}' at position ${state.pos}`,
      };
    }
  }

  return {
    success: false,
    diagnostic: "SYNTAX_ERROR",
    message: "Unterminated object literal",
  };
}

function parseStrictArray(
  state: ParserState,
): InternalParseResult<unknown[]> {
  state.pos++; // Consume '['
  state.depth++;

  const list: unknown[] = [];

  const ws1 = skipJsonWhitespace(state);
  if (ws1) return ws1;

  if (state.input[state.pos] === "]") {
    state.pos++; // Consume ']'
    state.depth--;
    return { success: true, value: list };
  }

  let index = 0;
  while (state.pos < state.input.length) {
    state.currentPath.push(`[${index}]`);
    const elemResult = parseStrictValue(state);
    state.currentPath.pop();

    if (!elemResult.success) {
      return elemResult;
    }
    list.push(elemResult.value);
    index++;

    const ws2 = skipJsonWhitespace(state);
    if (ws2) return ws2;

    if (state.pos >= state.input.length) {
      return {
        success: false,
        diagnostic: "SYNTAX_ERROR",
        message: "Unterminated array: unexpected end of input",
      };
    }

    const nextCh = state.input[state.pos];
    if (nextCh === ",") {
      state.pos++;
      const ws3 = skipJsonWhitespace(state);
      if (ws3) return ws3;
      if (state.input[state.pos] === "]") {
        return {
          success: false,
          diagnostic: "SYNTAX_ERROR",
          message: "Trailing commas are strictly forbidden in JSON arrays",
        };
      }
    } else if (nextCh === "]") {
      state.pos++;
      state.depth--;
      return { success: true, value: list };
    } else {
      return {
        success: false,
        diagnostic: "SYNTAX_ERROR",
        message: `Expected ',' or ']' in array, found '${String(nextCh)}' at position ${state.pos}`,
      };
    }
  }

  return {
    success: false,
    diagnostic: "SYNTAX_ERROR",
    message: "Unterminated array literal",
  };
}

/**
 * Parses raw JSON string or bytes with strict validation:
 * - Detects duplicate keys within any object scope.
 * - Rejects malformed UTF-8, lone surrogates, and syntax errors.
 * - Enforces max depth and max byte limits at runtime fail-closed.
 * - Enforces IEEE 754 safe integer bounds.
 */
export function parseStrictJson(
  input: string | Uint8Array,
  options?: StrictJsonParseOptions,
): ParseStrictJsonResult {
  const optRes = validateParseOptions(options);
  if (!optRes.valid) {
    return {
      success: false,
      value: null,
      diagnostics: [optRes.diagnostic],
      message: optRes.message,
    };
  }

  const maxBytes = optRes.maxBytes;
  const maxDepth = optRes.maxDepth;

  let jsonStr: string;

  if (typeof input === "string") {
    const encoded = new TextEncoder().encode(input);
    if (encoded.byteLength > maxBytes) {
      return {
        success: false,
        value: null,
        diagnostics: ["PAYLOAD_TOO_LARGE"],
        message: `Input size (${encoded.byteLength} bytes) exceeds limit of ${maxBytes} bytes`,
      };
    }
    if (!isWellFormedUnicode(input)) {
      return {
        success: false,
        value: null,
        diagnostics: ["INVALID_UNICODE"],
        message: "Input string contains ill-formed Unicode surrogate sequences",
      };
    }
    jsonStr = input;
  } else {
    const decodeRes = decodeUtf8Strict(input, maxBytes);
    if (!decodeRes.success) {
      return {
        success: false,
        value: null,
        diagnostics: decodeRes.diagnostics,
        message: decodeRes.message,
      };
    }
    jsonStr = decodeRes.text;
  }

  const state: ParserState = {
    input: jsonStr,
    pos: 0,
    depth: 0,
    maxDepth,
    duplicateInfo: null,
    currentPath: [],
  };

  const parseRes = parseStrictValue(state);
  if (!parseRes.success) {
    return {
      success: false,
      value: null,
      diagnostics: [parseRes.diagnostic],
      message: parseRes.message,
      duplicateKey: parseRes.duplicateKey ?? state.duplicateInfo?.duplicateKey,
      objectPath: parseRes.objectPath ?? state.duplicateInfo?.objectPath,
    };
  }

  const trailingWs = skipJsonWhitespace(state);
  if (trailingWs !== null) {
    return {
      success: false,
      value: null,
      diagnostics: [trailingWs.diagnostic],
      message: trailingWs.message,
    };
  }

  if (state.pos < state.input.length) {
    return {
      success: false,
      value: null,
      diagnostics: ["SYNTAX_ERROR"],
      message: `Extraneous non-whitespace characters after valid JSON at position ${state.pos}`,
    };
  }

  return {
    success: true,
    value: parseRes.value,
    diagnostics: [],
  };
}

/**
 * Specifically scans an input document for duplicate JSON keys before parsing.
 * Fail-closed: returns error if input is malformed or invalid rather than false.
 */
export function detectDuplicateJsonKeys(
  input: string | Uint8Array,
  options?: StrictJsonParseOptions,
): DuplicateKeyScanResult {
  const parseRes = parseStrictJson(input, options);
  if (!parseRes.success) {
    if (parseRes.diagnostics[0] === "DUPLICATE_KEY") {
      return {
        success: true,
        hasDuplicates: true,
        duplicateKey: parseRes.duplicateKey ?? "unknown",
        objectPath: parseRes.objectPath ?? "$",
        diagnostics: ["DUPLICATE_KEY"],
      };
    }
    return {
      success: false,
      hasDuplicates: null,
      duplicateKey: null,
      objectPath: null,
      diagnostics: parseRes.diagnostics,
      message: parseRes.message,
    };
  }
  return {
    success: true,
    hasDuplicates: false,
    duplicateKey: null,
    objectPath: null,
    diagnostics: [],
  };
}

// =========================================================================
// SECTION VI: RFC 8785 CANONICALIZATION ENGINE
// =========================================================================

function canonicalizeValueInternal(
  val: unknown,
  visited: Set<object>,
  depth: number,
  maxDepth: number,
):
  | { readonly success: true; readonly json: string }
  | {
      readonly success: false;
      readonly diagnostic: JcsDiagnostic;
      readonly message: string;
    } {
  if (depth > maxDepth) {
    return {
      success: false,
      diagnostic: "MAX_DEPTH_EXCEEDED",
      message: `Object hierarchy exceeds maximum authorized depth of ${maxDepth}`,
    };
  }

  if (val === null) {
    return { success: true, json: "null" };
  }

  if (typeof val === "boolean") {
    return { success: true, json: val ? "true" : "false" };
  }

  if (typeof val === "number") {
    if (!Number.isFinite(val)) {
      return {
        success: false,
        diagnostic: "INVALID_NUMBER_VALUE",
        message: "NaN and Infinity are forbidden in RFC 8785 canonical JSON",
      };
    }
    return { success: true, json: serializeJcsNumber(val) };
  }

  if (typeof val === "string") {
    if (!isWellFormedUnicode(val)) {
      return {
        success: false,
        diagnostic: "INVALID_UNICODE",
        message:
          "String contains ill-formed Unicode surrogate code units (U+D800 - U+DFFF)",
      };
    }
    return { success: true, json: serializeJcsString(val) };
  }

  if (typeof val === "object") {
    if (visited.has(val)) {
      return {
        success: false,
        diagnostic: "CIRCULAR_REFERENCE",
        message: "Circular data structures are forbidden in RFC 8785 canonical JSON",
      };
    }

    if (Array.isArray(val)) {
      if (Object.getOwnPropertySymbols(val).length > 0) {
        return {
          success: false,
          diagnostic: "UNSUPPORTED_DATA_TYPE",
          message: "Array symbol properties are forbidden in RFC 8785 canonical JSON",
        };
      }

      // Ensure array is a dense ordinary array without extra own properties
      const ownNames = Object.getOwnPropertyNames(val);
      if (ownNames.length !== val.length + 1) {
        return {
          success: false,
          diagnostic: "UNSUPPORTED_DATA_TYPE",
          message:
            "Arrays with additional properties (enumerable or non-enumerable) or sparse elements are strictly forbidden",
        };
      }

      // Validate standard length property descriptor
      const lenDesc = Object.getOwnPropertyDescriptor(val, "length");
      if (
        lenDesc === undefined ||
        lenDesc.get !== undefined ||
        lenDesc.set !== undefined
      ) {
        return {
          success: false,
          diagnostic: "UNSUPPORTED_DATA_TYPE",
          message: "Array length property descriptor is invalid or has been modified",
        };
      }

      visited.add(val);
      const parts: string[] = [];
      for (let i = 0; i < val.length; i++) {
        const desc = Object.getOwnPropertyDescriptor(val, String(i));
        if (
          desc === undefined ||
          !desc.enumerable ||
          desc.get !== undefined ||
          desc.set !== undefined
        ) {
          visited.delete(val);
          return {
            success: false,
            diagnostic: "UNSUPPORTED_DATA_TYPE",
            message: `Array index ${i} contains an accessor or invalid descriptor`,
          };
        }

        const itemRes = canonicalizeValueInternal(
          desc.value,
          visited,
          depth + 1,
          maxDepth,
        );
        if (!itemRes.success) {
          visited.delete(val);
          return itemRes;
        }
        parts.push(itemRes.json);
      }
      visited.delete(val);
      return { success: true, json: "[" + parts.join(",") + "]" };
    }

    // Must be a plain object (either Object.prototype or null prototype)
    const proto = Object.getPrototypeOf(val);
    if (proto !== null && proto !== Object.prototype) {
      return {
        success: false,
        diagnostic: "UNSUPPORTED_DATA_TYPE",
        message: "Unsupported non-plain object or class instance",
      };
    }

    if (Object.getOwnPropertySymbols(val).length > 0) {
      return {
        success: false,
        diagnostic: "UNSUPPORTED_DATA_TYPE",
        message: "Symbol properties are forbidden in RFC 8785 canonical JSON",
      };
    }

    visited.add(val);
    const record = val as Record<string, unknown>;
    const allPropNames = Object.getOwnPropertyNames(record);

    // Inspect every own property descriptor defensively
    for (const propName of allPropNames) {
      const desc = Object.getOwnPropertyDescriptor(record, propName);
      if (desc === undefined) {
        visited.delete(val);
        return {
          success: false,
          diagnostic: "UNSUPPORTED_DATA_TYPE",
          message: `Property '${propName}' has no accessible property descriptor`,
        };
      }
      if (desc.get !== undefined || desc.set !== undefined) {
        visited.delete(val);
        return {
          success: false,
          diagnostic: "UNSUPPORTED_DATA_TYPE",
          message: `Accessor properties (getters/setters) are strictly forbidden: property '${propName}'`,
        };
      }
      if (!desc.enumerable) {
        visited.delete(val);
        return {
          success: false,
          diagnostic: "UNSUPPORTED_DATA_TYPE",
          message: `Non-enumerable own properties are strictly forbidden: property '${propName}'`,
        };
      }
    }

    // Sort keys strictly by UTF-16 code units (RFC 8785 Section 3.2.3)
    allPropNames.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const parts: string[] = [];
    for (const key of allPropNames) {
      if (!isWellFormedUnicode(key)) {
        visited.delete(val);
        return {
          success: false,
          diagnostic: "INVALID_UNICODE",
          message: `Object property key '${key}' contains ill-formed Unicode surrogates`,
        };
      }

      const desc = Object.getOwnPropertyDescriptor(record, key);
      if (desc === undefined) {
        visited.delete(val);
        return {
          success: false,
          diagnostic: "UNSUPPORTED_DATA_TYPE",
          message: `Property '${key}' has no accessible property descriptor`,
        };
      }

      const propVal = desc.value;
      if (
        propVal === undefined ||
        typeof propVal === "function" ||
        typeof propVal === "symbol"
      ) {
        visited.delete(val);
        return {
          success: false,
          diagnostic: "UNSUPPORTED_DATA_TYPE",
          message: `Property '${key}' has unsupported value type ${typeof propVal}`,
        };
      }

      const valRes = canonicalizeValueInternal(
        propVal,
        visited,
        depth + 1,
        maxDepth,
      );
      if (!valRes.success) {
        visited.delete(val);
        return valRes;
      }
      parts.push(serializeJcsString(key) + ":" + valRes.json);
    }

    visited.delete(val);
    return { success: true, json: "{" + parts.join(",") + "}" };
  }

  return {
    success: false,
    diagnostic: "UNSUPPORTED_DATA_TYPE",
    message: `Data type '${typeof val}' is not permitted in RFC 8785 canonical JSON`,
  };
}

/**
 * Canonicalizes any valid JSON value according to RFC 8785 (JCS).
 * Produces deterministic canonical JSON string and canonical UTF-8 bytes.
 */
export function canonicalizeJcs(
  value: unknown,
  options?: JcsCanonicalizeOptions,
): CanonicalizeJcsResult {
  let effectiveMaxDepth = MAX_JSON_PARSE_DEPTH;
  if (options?.maxDepth !== undefined) {
    if (
      typeof options.maxDepth !== "number" ||
      !Number.isFinite(options.maxDepth) ||
      !Number.isInteger(options.maxDepth) ||
      options.maxDepth < 1 ||
      options.maxDepth > MAX_JSON_PARSE_DEPTH
    ) {
      return {
        success: false,
        canonicalJson: null,
        canonicalBytes: null,
        diagnostics: ["INVALID_PARSE_OPTIONS"],
        message: `Invalid maxDepth: must be a safe positive integer between 1 and ${MAX_JSON_PARSE_DEPTH}`,
      };
    }
    effectiveMaxDepth = options.maxDepth;
  }

  const visited = new Set<object>();
  const res = canonicalizeValueInternal(value, visited, 0, effectiveMaxDepth);

  if (!res.success) {
    return {
      success: false,
      canonicalJson: null,
      canonicalBytes: null,
      diagnostics: [res.diagnostic],
      message: res.message,
    };
  }

  const canonicalBytes = new TextEncoder().encode(res.json);

  return {
    success: true,
    canonicalJson: res.json,
    canonicalBytes,
    diagnostics: [],
  };
}

/**
 * End-to-end pipeline:
 * Raw Input Bytes -> Strict UTF-8 Decode -> Strict JSON Parse -> RFC 8785 Canonicalization.
 */
export function canonicalizeJsonBytes(
  rawBytes: Uint8Array,
  options?: StrictJsonParseOptions,
): CanonicalizeJsonBytesResult {
  const parseRes = parseStrictJson(rawBytes, options);
  if (!parseRes.success) {
    return {
      success: false,
      canonicalJson: null,
      canonicalBytes: null,
      parsedValue: null,
      diagnostics: parseRes.diagnostics,
      message: parseRes.message,
    };
  }

  const canonRes = canonicalizeJcs(parseRes.value, {
    maxDepth: options?.maxDepth,
  });
  if (!canonRes.success) {
    return {
      success: false,
      canonicalJson: null,
      canonicalBytes: null,
      parsedValue: null,
      diagnostics: canonRes.diagnostics,
      message: canonRes.message,
    };
  }

  return {
    success: true,
    canonicalJson: canonRes.canonicalJson,
    canonicalBytes: canonRes.canonicalBytes,
    parsedValue: parseRes.value,
    diagnostics: [],
  };
}
