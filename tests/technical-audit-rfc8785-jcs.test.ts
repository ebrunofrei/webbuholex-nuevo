/**
 * RFC 8785 JSON CANONICALIZATION SCHEME (JCS) & STRICT JSON PARSER TEST SUITE
 *
 * TASK: SIG-03-A10.12.7-U1 — STRICT JSON + RFC 8785 JCS FOUNDATION
 *
 * Tests the pure JCS canonicalization engine, UTF-8 strict decoder, and
 * recursive descent parser with semantic duplicate key detection.
 *
 * COVERAGE REQUIREMENTS:
 * 1. RFC 8785 compliance vectors (numbers, strings, literals, objects).
 * 2. UTF-16 code unit key sorting (including surrogate pair vs BMP).
 * 3. Supplementary Unicode characters and emoji handling.
 * 4. Isolated/lone UTF-16 surrogates rejection.
 * 5. Semantic equivalent key escapes duplicate detection (\u0061 vs a).
 * 6. Nested duplicates detection and path identification.
 * 7. Legitimate identical keys in distinct/sibling object scopes.
 * 8. JSON with escaped quotation marks and slashes.
 * 9. Number safe integer precision bounds and overflow rejection.
 * 10. Invalid number representations (leading zeros, +, NaN, Infinity).
 * 11. Malformed UTF-8 byte sequences.
 * 12. Payload size exceeding 65,536 bytes limit.
 * 13. Payload size exactly at 65,536 bytes limit.
 * 14. Deeply nested JSON exceeding maximum depth limit.
 * 15. Circular reference detection.
 * 16. Non-JSON JavaScript types rejection.
 * 17. Determinism and cryptographic SHA-256 byte consistency.
 * 18. Immutability and absence of input mutation.
 * 19. Fail-closed error handling with zero unhandled exceptions.
 * 20. Purity and absence of side effects.
 */

import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  MAX_JCS_PAYLOAD_BYTES,
  MAX_JSON_PARSE_DEPTH,
  canonicalizeJcs,
  canonicalizeJsonBytes,
  decodeUtf8Strict,
  detectDuplicateJsonKeys,
  isWellFormedUnicode,
  parseStrictJson,
  serializeJcsNumber,
  serializeJcsString,
  validateParseOptions,
} from "../lib/technical-audit/rfc8785-jcs";

describe("RFC 8785 JCS & Strict JSON Foundation (SIG-03-A10.12.7-U1)", () => {
  // =========================================================================
  // 1. RFC 8785 COMPLIANCE VECTORS
  // =========================================================================
  describe("1. RFC 8785 Compliance Vectors", () => {
    it("canonicalizes empty structures and primitives exactly", () => {
      expect(canonicalizeJcs({})).toEqual({
        success: true,
        canonicalJson: "{}",
        canonicalBytes: new TextEncoder().encode("{}"),
        diagnostics: [],
      });
      expect(canonicalizeJcs([])).toEqual({
        success: true,
        canonicalJson: "[]",
        canonicalBytes: new TextEncoder().encode("[]"),
        diagnostics: [],
      });
      expect(canonicalizeJcs(null)).toEqual({
        success: true,
        canonicalJson: "null",
        canonicalBytes: new TextEncoder().encode("null"),
        diagnostics: [],
      });
      expect(canonicalizeJcs(true)).toEqual({
        success: true,
        canonicalJson: "true",
        canonicalBytes: new TextEncoder().encode("true"),
        diagnostics: [],
      });
      expect(canonicalizeJcs(false)).toEqual({
        success: true,
        canonicalJson: "false",
        canonicalBytes: new TextEncoder().encode("false"),
        diagnostics: [],
      });
    });

    it("canonicalizes RFC 8785 official test vector (mixed values)", () => {
      // Input object representing parsed JSON from RFC 8785:
      // "string": "\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"\/",
      const input = {
        numbers: [
          333333333.3333333,
          1e30,
          4.5,
          0.002,
          1e-32,
        ],
        string: "\u20ac$\u000f\nA'B\"\\\\\"/",
        literals: [null, true, false],
      };

      const expectedJson =
        '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-32],"string":"€$\\u000f\\nA\'B\\"' +
        "\\\\" +
        "\\\\" +
        '\\"/"}';

      const res = canonicalizeJcs(input);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.canonicalJson).toBe(expectedJson);
        expect(res.canonicalBytes).toEqual(
          new TextEncoder().encode(expectedJson),
        );
      }
    });

    it("canonicalizes RFC 8785 character escape vector", () => {
      const input = {
        "\u20ac": "Euro Sign",
        "\r": "Carriage Return",
        "\n": "Newline",
        "1": "One",
        "\u0080": "Control",
        "\u007f": "Delete",
      };

      // UTF-16 code units: \n (0x0A) < \r (0x0D) < 1 (0x31) < \u007f (0x7F) < \u0080 (0x80) < € (0x20AC)
      // Note: per RFC 8785 Section 3.2.2.2, only U+0000 to U+001F are escaped as \u00xx.
      // U+007F and U+0080 are NOT in U+0000..U+001F, so they are emitted unescaped.
      const expectedJson =
        '{"\\n":"Newline","\\r":"Carriage Return","1":"One","' +
        String.fromCharCode(0x7f) +
        '":"Delete","\u0080":"Control","€":"Euro Sign"}';

      const res = canonicalizeJcs(input);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.canonicalJson).toBe(expectedJson);
      }
    });
  });

  // =========================================================================
  // 2. UTF-16 CODE UNIT PROPERTY SORTING
  // =========================================================================
  describe("2. UTF-16 Code Unit Key Sorting", () => {
    it("sorts object keys strictly by UTF-16 code unit values", () => {
      const obj = {
        z: 1,
        a: 2,
        A: 3,
        B: 4,
        b: 5,
        "1": 6,
        "2": 7,
      };
      // Expected order: '1', '2', 'A', 'B', 'a', 'b', 'z'
      const res = canonicalizeJcs(obj);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.canonicalJson).toBe('{"1":6,"2":7,"A":3,"B":4,"a":2,"b":5,"z":1}');
      }
    });

    it("sorts surrogate pair keys before U+FFFF per UTF-16 code unit specification", () => {
      // U+10000 in UTF-16 is 0xD800 0xDC00.
      // 0xD800 < 0xFFFF, so U+10000 must sort BEFORE U+FFFF!
      const obj = {
        "\uffff": "highest BMP",
        "\ud800\udc00": "linear B syllable",
      };
      const res = canonicalizeJcs(obj);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.canonicalJson).toBe(
          '{"\ud800\udc00":"linear B syllable","\uffff":"highest BMP"}',
        );
      }
    });
  });

  // =========================================================================
  // 3. SUPPLEMENTARY UNICODE CHARACTERS & EMOJIS
  // =========================================================================
  describe("3. Supplementary Unicode Characters", () => {
    it("handles emojis and multi-byte UTF-8 without escaping", () => {
      const input = {
        greeting: "¡Hola Mundo! 🌐 ⚖️",
        actor: "BúhoLex Auditor 🦉",
      };
      const res = canonicalizeJcs(input);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.canonicalJson).toBe(
          '{"actor":"BúhoLex Auditor 🦉","greeting":"¡Hola Mundo! 🌐 ⚖️"}',
        );
        // Validates byte conversion roundtrip
        const decoded = new TextDecoder("utf-8").decode(res.canonicalBytes);
        expect(decoded).toBe(res.canonicalJson);
      }
    });
  });

  // =========================================================================
  // 4. ISOLATED / LONE UTF-16 SURROGATES REJECTION
  // =========================================================================
  describe("4. Lone UTF-16 Surrogates Rejection", () => {
    it("detects and rejects lone high surrogates in JavaScript string", () => {
      expect(isWellFormedUnicode("\ud800")).toBe(false);
      expect(isWellFormedUnicode("hello\ud800world")).toBe(false);

      const res = canonicalizeJcs({ badKey: "val\ud800" });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("INVALID_UNICODE");
      }
    });

    it("detects and rejects lone low surrogates in JavaScript string", () => {
      expect(isWellFormedUnicode("\udc00")).toBe(false);
      const res = canonicalizeJcs({ badKey: "\udc00tail" });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("INVALID_UNICODE");
      }
    });

    it("rejects lone high surrogate escape in JSON parser", () => {
      const json = '{"key": "test\\ud800end"}';
      const res = parseStrictJson(json);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("INVALID_UNICODE");
      }
    });

    it("rejects lone low surrogate escape in JSON parser", () => {
      const json = '{"key": "test\\udc00end"}';
      const res = parseStrictJson(json);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("INVALID_UNICODE");
      }
    });
  });

  // =========================================================================
  // 5. SEMANTIC EQUIVALENT ESCAPES DUPLICATE DETECTION
  // =========================================================================
  describe("5. Semantic Equivalent Escapes Duplicate Detection", () => {
    it("rejects duplicate keys having different escape representations in same object", () => {
      // "a" and "\u0061" decode to the identical semantic property "a"
      const json = '{"a": 1, "\\u0061": 2}';
      const res = parseStrictJson(json);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("DUPLICATE_KEY");
      }

      const dupScan = detectDuplicateJsonKeys(json);
      expect(dupScan.hasDuplicates).toBe(true);
      if (dupScan.hasDuplicates) {
        expect(dupScan.duplicateKey).toBe("a");
        expect(dupScan.diagnostics).toContain("DUPLICATE_KEY");
      }
    });

    it("rejects surrogate pair escape vs literal emoji duplicate", () => {
      // \uD83E\uDD89 is the owl emoji 🦉 (U+1F989)
      const json = '{"🦉": "literal", "\\uD83E\\uDD89": "escaped"}';
      const res = parseStrictJson(json);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("DUPLICATE_KEY");
      }
    });
  });

  // =========================================================================
  // 6. NESTED DUPLICATES DETECTION
  // =========================================================================
  describe("6. Nested Duplicates Detection", () => {
    it("detects duplicate keys inside deep nested objects and reports path", () => {
      const json = JSON.stringify({
        level1: {
          level2: {
            validKey: 1,
          },
        },
      }).replace('"validKey":1', '"dup":1,"dup":2');

      const res = parseStrictJson(json);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("DUPLICATE_KEY");
        expect(res.message).toContain("level1.level2");
      }
    });
  });

  // =========================================================================
  // 7. IDENTICAL KEYS IN DISTINCT OBJECT SCOPES (PERMITTED)
  // =========================================================================
  describe("7. Identical Keys in Distinct Object Scopes", () => {
    it("permits same key name across independent sibling objects", () => {
      const json = '{"item1": {"id": 1, "name": "A"}, "item2": {"id": 2, "name": "B"}}';
      const res = parseStrictJson(json);
      expect(res.success).toBe(true);
      if (res.success) {
        const val = res.value as Record<string, { id: number; name: string }>;
        expect(val["item1"]?.id).toBe(1);
        expect(val["item2"]?.id).toBe(2);
      }
      expect(detectDuplicateJsonKeys(json).hasDuplicates).toBe(false);
    });

    it("permits same key in array objects", () => {
      const json = '[{"type": "A"}, {"type": "B"}, {"type": "C"}]';
      const res = parseStrictJson(json);
      expect(res.success).toBe(true);
      expect(detectDuplicateJsonKeys(json).hasDuplicates).toBe(false);
    });
  });

  // =========================================================================
  // 8. ESCAPED QUOTATION MARKS AND DELIMITERS
  // =========================================================================
  describe("8. Escaped Quotation Marks and Delimiters", () => {
    it("correctly parses and canonicalizes strings containing escaped quotes", () => {
      const json = '{"quote": "He said: \\"Hello, world!\\""}';
      const res = parseStrictJson(json);
      expect(res.success).toBe(true);
      if (res.success) {
        const canon = canonicalizeJcs(res.value);
        expect(canon.success).toBe(true);
        if (canon.success) {
          expect(canon.canonicalJson).toBe('{"quote":"He said: \\"Hello, world!\\""}');
        }
      }
    });

    it("preserves unescaped forward slashes per RFC 8785", () => {
      const json = '{"url": "https:\\/\\/buholex.com\\/audit"}';
      const res = parseStrictJson(json);
      expect(res.success).toBe(true);
      if (res.success) {
        const canon = canonicalizeJcs(res.value);
        expect(canon.success).toBe(true);
        if (canon.success) {
          expect(canon.canonicalJson).toBe('{"url":"https://buholex.com/audit"}');
        }
      }
    });

    it("escapes only RFC 8785 mandated characters via serializeJcsString", () => {
      expect(serializeJcsString('hello "world" \n \t \\ / €')).toBe(
        '"hello \\"world\\" \\n \\t \\\\ / €"',
      );
    });
  });

  // =========================================================================
  // 9. NUMBER PRECISION BOUNDARIES & OVERFLOW
  // =========================================================================
  describe("9. Number Precision Boundaries", () => {
    it("accepts integers up to Number.MAX_SAFE_INTEGER", () => {
      const safeMax = Number.MAX_SAFE_INTEGER; // 9007199254740991
      const json = `{"maxSafe": ${safeMax}}`;
      const res = parseStrictJson(json);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(canonicalizeJcs(res.value).success).toBe(true);
      }
    });

    it("rejects integers exceeding Number.MAX_SAFE_INTEGER due to precision loss", () => {
      const unsafe = "9007199254740993"; // Loses precision in double float
      const json = `{"unsafe": ${unsafe}}`;
      const res = parseStrictJson(json);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("NUMBER_PRECISION_LOSS");
      }
    });

    it("normalizes negative zero to zero in canonicalization", () => {
      expect(serializeJcsNumber(-0)).toBe("0");
      expect(serializeJcsNumber(0)).toBe("0");

      const res = canonicalizeJcs({ value: -0 });
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.canonicalJson).toBe('{"value":0}');
      }
    });

    it("preserves plus sign in positive scientific notation per RFC 8785 & ECMAScript", () => {
      // Normative RFC 8785 §3.2.2.3: ECMAScript Number.prototype.toString() format
      expect(serializeJcsNumber(1e21)).toBe("1e+21");
      expect(serializeJcsNumber(1e20)).toBe("100000000000000000000");
      expect(serializeJcsNumber(1e-7)).toBe("1e-7");
      expect(serializeJcsNumber(1e-6)).toBe("0.000001");
      expect(serializeJcsNumber(-0)).toBe("0");
      expect(serializeJcsNumber(0)).toBe("0");

      expect(serializeJcsNumber(-1e21)).toBe("-1e+21");
      expect(serializeJcsNumber(-1e20)).toBe("-100000000000000000000");
      expect(serializeJcsNumber(-1e-7)).toBe("-1e-7");
      expect(serializeJcsNumber(-1e-6)).toBe("-0.000001");
    });

    it("handles decimal-to-exponential notation transitions strictly at ECMAScript boundaries", () => {
      // Upper transition boundary: 10^20 is decimal (21 digits), 10^21 is exponential with 'e+'
      expect(serializeJcsNumber(1e20)).toBe("100000000000000000000");
      expect(serializeJcsNumber(1e21)).toBe("1e+21");

      // Lower transition boundary: 10^-6 is decimal, 10^-7 is exponential with 'e-'
      expect(serializeJcsNumber(1e-6)).toBe("0.000001");
      expect(serializeJcsNumber(1e-7)).toBe("1e-7");

      // Intermediate numbers within decimal range
      expect(serializeJcsNumber(0.002)).toBe("0.002");
      expect(serializeJcsNumber(4.5)).toBe("4.5");
      expect(serializeJcsNumber(333333333.3333333)).toBe("333333333.3333333");
    });

    it("handles IEEE 754 floating point extremes and rounding accurately", () => {
      // Smallest positive subnormal IEEE 754 double
      expect(serializeJcsNumber(5e-324)).toBe("5e-324");

      // Largest finite IEEE 754 double
      expect(serializeJcsNumber(Number.MAX_VALUE)).toBe("1.7976931348623157e+308");

      // Classic IEEE 754 rounding artifact
      expect(serializeJcsNumber(0.1 + 0.2)).toBe("0.30000000000000004");
    });
  });

  // =========================================================================
  // 10. INVALID NUMBER REPRESENTATIONS
  // =========================================================================
  describe("10. Invalid Number Representations", () => {
    it("rejects leading zeros in integer part", () => {
      const res = parseStrictJson('{"num": 01}');
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("SYNTAX_ERROR");
      }
    });

    it("rejects leading plus sign in numbers", () => {
      const res = parseStrictJson('{"num": +5}');
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("SYNTAX_ERROR");
      }
    });

    it("rejects numbers starting with decimal point", () => {
      const res = parseStrictJson('{"num": .5}');
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("SYNTAX_ERROR");
      }
    });

    it("rejects numbers ending with decimal point", () => {
      const res = parseStrictJson('{"num": 5.}');
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("SYNTAX_ERROR");
      }
    });

    it("rejects NaN and Infinity in canonicalization", () => {
      expect(canonicalizeJcs(NaN).success).toBe(false);
      expect(canonicalizeJcs(Infinity).success).toBe(false);
      expect(canonicalizeJcs(-Infinity).success).toBe(false);
    });
  });

  // =========================================================================
  // 11. MALFORMED UTF-8 SEQUENCES
  // =========================================================================
  describe("11. Malformed UTF-8 Handling", () => {
    it("rejects invalid continuation bytes fail-closed", () => {
      // 0xC3 followed by 0x28 (not a valid continuation byte 0x80-0xBF)
      const invalidUtf8 = new Uint8Array([0xc3, 0x28]);
      const res = decodeUtf8Strict(invalidUtf8);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("INVALID_UTF8_ENCODING");
      }
    });

    it("rejects truncated multi-byte UTF-8 sequence", () => {
      // 0xE2 0x82 alone (3-byte sequence missing third byte)
      const truncated = new Uint8Array([0xe2, 0x82]);
      const res = decodeUtf8Strict(truncated);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("INVALID_UTF8_ENCODING");
      }
    });

    it("rejects overlong encodings", () => {
      // Overlong ASCII 'A' (0xC0 0xAF)
      const overlong = new Uint8Array([0xc0, 0xaf]);
      const res = decodeUtf8Strict(overlong);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("INVALID_UTF8_ENCODING");
      }
    });
  });

  // =========================================================================
  // 12. PAYLOAD SIZE EXCEEDING LIMIT (64 KB)
  // =========================================================================
  describe("12. Payload Size Exceeding Limit", () => {
    it("rejects input exceeding 65,536 bytes with PAYLOAD_TOO_LARGE", () => {
      const largeBytes = new Uint8Array(MAX_JCS_PAYLOAD_BYTES + 1);
      largeBytes.fill(0x20); // spaces

      const res = decodeUtf8Strict(largeBytes);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("PAYLOAD_TOO_LARGE");
      }

      const parseRes = parseStrictJson(largeBytes);
      expect(parseRes.success).toBe(false);
      if (!parseRes.success) {
        expect(parseRes.diagnostics).toContain("PAYLOAD_TOO_LARGE");
      }
    });
  });

  // =========================================================================
  // 13. PAYLOAD SIZE EXACTLY AT LIMIT (64 KB)
  // =========================================================================
  describe("13. Payload Size Exactly at Limit", () => {
    it("accepts valid JSON payload of exactly 65,536 bytes", () => {
      // Construct a valid JSON string of exact byte length 65,536:
      // '{"data":"' + 'a'.repeat(N) + '"}'
      const prefix = '{"data":"';
      const suffix = '"}';
      const fillLength = MAX_JCS_PAYLOAD_BYTES - (prefix.length + suffix.length);
      const jsonStr = prefix + "a".repeat(fillLength) + suffix;
      const bytes = new TextEncoder().encode(jsonStr);

      expect(bytes.byteLength).toBe(MAX_JCS_PAYLOAD_BYTES);

      const res = parseStrictJson(bytes);
      expect(res.success).toBe(true);
      if (res.success) {
        const canon = canonicalizeJcs(res.value);
        expect(canon.success).toBe(true);
      }
    });
  });

  // =========================================================================
  // 14. EXCESSIVE NESTING DEPTH
  // =========================================================================
  describe("14. Excessive Nesting Depth", () => {
    it("rejects JSON exceeding maximum depth of 64 levels", () => {
      // Build 66 levels of nested objects
      let nested = '{"val": 1}';
      for (let i = 0; i < MAX_JSON_PARSE_DEPTH + 2; i++) {
        nested = `{"nest": ${nested}}`;
      }

      const res = parseStrictJson(nested);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("MAX_DEPTH_EXCEEDED");
      }
    });
  });

  // =========================================================================
  // 15. CIRCULAR REFERENCES
  // =========================================================================
  describe("15. Circular Reference Detection", () => {
    it("rejects circular object structures fail-closed", () => {
      const obj: Record<string, unknown> = { name: "loop" };
      obj.self = obj;

      const res = canonicalizeJcs(obj);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("CIRCULAR_REFERENCE");
      }
    });

    it("rejects circular array structures fail-closed", () => {
      const arr: unknown[] = [1, 2];
      arr.push(arr);

      const res = canonicalizeJcs(arr);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("CIRCULAR_REFERENCE");
      }
    });
  });

  // =========================================================================
  // 16. NON-JSON JAVASCRIPT TYPES
  // =========================================================================
  describe("16. Non-JSON JavaScript Types Rejection", () => {
    it("rejects undefined, BigInt, Symbol, and functions", () => {
      expect(canonicalizeJcs(undefined).success).toBe(false);
      expect(canonicalizeJcs(BigInt(100)).success).toBe(false);
      expect(canonicalizeJcs(Symbol("test")).success).toBe(false);
      expect(canonicalizeJcs(() => 42).success).toBe(false);

      expect(canonicalizeJcs({ fn: () => {} }).success).toBe(false);
      expect(canonicalizeJcs({ sym: Symbol("x") }).success).toBe(false);
      expect(canonicalizeJcs({ undef: undefined }).success).toBe(false);
    });

    it("rejects class instances (Date, RegExp, Map, Set, custom classes)", () => {
      expect(canonicalizeJcs(new Date()).success).toBe(false);
      expect(canonicalizeJcs(/regex/i).success).toBe(false);
      expect(canonicalizeJcs(new Map()).success).toBe(false);
      expect(canonicalizeJcs(new Set()).success).toBe(false);

      class CustomPayload {
        id = 1;
      }
      expect(canonicalizeJcs(new CustomPayload()).success).toBe(false);
    });
  });

  // =========================================================================
  // 17. DETERMINISM & SHA-256 CONSISTENCY
  // =========================================================================
  describe("17. Determinism and Cryptographic Hashing", () => {
    it("produces identical byte output and SHA-256 across arbitrary property permutations", () => {
      const perm1 = {
        issuerKeyId: "ed25519-spki-sha256:aaa",
        sequenceNumber: 42,
        identities: [
          { keyId: "id1", state: "ACTIVE" },
          { keyId: "id2", state: "RETIRED" },
        ],
        issuedAtUtc: "2026-11-17T00:00:00Z",
      };

      const perm2 = {
        issuedAtUtc: "2026-11-17T00:00:00Z",
        identities: [
          { state: "ACTIVE", keyId: "id1" },
          { state: "RETIRED", keyId: "id2" },
        ],
        issuerKeyId: "ed25519-spki-sha256:aaa",
        sequenceNumber: 42,
      };

      const res1 = canonicalizeJcs(perm1);
      const res2 = canonicalizeJcs(perm2);

      expect(res1.success).toBe(true);
      expect(res2.success).toBe(true);

      if (res1.success && res2.success) {
        expect(res1.canonicalJson).toBe(res2.canonicalJson);
        expect(res1.canonicalBytes).toEqual(res2.canonicalBytes);

        const hash1 = crypto
          .createHash("sha256")
          .update(res1.canonicalBytes)
          .digest("hex");
        const hash2 = crypto
          .createHash("sha256")
          .update(res2.canonicalBytes)
          .digest("hex");

        expect(hash1).toBe(hash2);
      }
    });

    it("verifies end-to-end canonicalizeJsonBytes pipeline consistency", () => {
      const rawJson = '  {\n  "z": 1, \n  "a": "test" \n}  ';
      const rawBytes = new TextEncoder().encode(rawJson);

      const res = canonicalizeJsonBytes(rawBytes);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.canonicalJson).toBe('{"a":"test","z":1}');
        expect(res.canonicalBytes).toEqual(
          new TextEncoder().encode('{"a":"test","z":1}'),
        );
      }
    });

    it("canonicalizes a composite independent vector with numbers, Unicode, and escapes", () => {
      const independentObj = {
        bigExp: 1e21,
        boundaryDecimal: 1e20,
        búho: "🦉",
        negZero: -0,
        quote: 'audit "quote" \\ \n',
        smallDecimal: 1e-6,
        smallExp: 1e-7,
      };

      const res = canonicalizeJcs(independentObj);
      expect(res.success).toBe(true);
      if (res.success) {
        // UTF-16 code unit sort order:
        // 'bigExp' (0x62) < 'boundaryDecimal' (0x62) < 'búho' (0x62) < 'negZero' (0x6E) < 'quote' (0x71) < 'smallDecimal' (0x73) < 'smallExp' (0x73)
        // Checking: 'bigExp' ('i') < 'boundaryDecimal' ('o') < 'búho' ('ú' 0xFA)
        const expectedLiteral =
          '{"bigExp":1e+21,"boundaryDecimal":100000000000000000000,"búho":"🦉","negZero":0,"quote":"audit \\"quote\\" \\\\ \\n","smallDecimal":0.000001,"smallExp":1e-7}';
        expect(res.canonicalJson).toBe(expectedLiteral);

        const expectedBytes = new TextEncoder().encode(expectedLiteral);
        expect(res.canonicalBytes).toEqual(expectedBytes);

        // Verify end-to-end byte pipeline produces the exact identical canonical bytes
        const bytePipelineRes = canonicalizeJsonBytes(expectedBytes);
        expect(bytePipelineRes.success).toBe(true);
        if (bytePipelineRes.success) {
          expect(bytePipelineRes.canonicalJson).toBe(expectedLiteral);
          expect(bytePipelineRes.canonicalBytes).toEqual(expectedBytes);
        }
      }
    });
  });

  // =========================================================================
  // 18. ABSENCE OF INPUT MUTATION
  // =========================================================================
  describe("18. Absence of Input Mutation", () => {
    it("never mutates input objects or arrays during parsing or canonicalization", () => {
      const innerObj = { nestedKey: "value" };
      const outerObj = {
        list: [1, 2, innerObj],
        active: true,
      };

      Object.freeze(innerObj);
      Object.freeze(outerObj.list);
      Object.freeze(outerObj);

      // Must execute without throwing TypeError on frozen objects
      const res = canonicalizeJcs(outerObj);
      expect(res.success).toBe(true);
      expect(outerObj.active).toBe(true);
      expect(innerObj.nestedKey).toBe("value");
    });
  });

  // =========================================================================
  // 19. FAIL-CLOSED REJECTION WITHOUT UNHANDLED EXCEPTIONS
  // =========================================================================
  describe("19. Fail-Closed Error Handling", () => {
    it("handles syntactically malformed JSON inputs safely returning typed diagnostics", () => {
      const malformedCases = [
        "", // empty
        "   ", // whitespace only
        "{", // unclosed
        "}", // unopened
        '{"a": 1,}', // trailing comma in object
        "[1, 2,]", // trailing comma in array
        '{"a": }', // missing value
        '{:"val"}', // missing key
        "{'single': 1}", // single quotes
        '{"unquoted": value}', // unquoted identifier
        '{"a": 1} {"b": 2}', // multiple root tokens
        "undefined",
        "NaN",
      ];

      for (const badJson of malformedCases) {
        const res = parseStrictJson(badJson);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.diagnostics.length).toBeGreaterThan(0);
          expect(typeof res.message).toBe("string");
        }
      }
    });
  });

  // =========================================================================
  // 20. PURITY & ABSENCE OF SIDE EFFECTS
  // =========================================================================
  describe("20. Purity and Isolation", () => {
    it("runs identically in concurrent or repeated executions", () => {
      const payload = { test: 123, array: ["a", "b", "c"] };

      const run1 = canonicalizeJcs(payload);
      const run2 = canonicalizeJcs(payload);
      const run3 = canonicalizeJcs(payload);

      expect(run1).toEqual(run2);
      expect(run2).toEqual(run3);
    });
  });

  // =========================================================================
  // 21. RUNTIME BOUNDARY HARDENING (SIG-03-A10.12.7-U1-R3 REMEDIATION)
  // =========================================================================
  describe("21. Runtime Boundary Hardening (H1, H2, H3 Remediation)", () => {
    // --- H1: detectDuplicateJsonKeys fail-closed discrimination ---
    it("H1.1: returns inconclusive error when input has syntax errors rather than false", () => {
      const res = detectDuplicateJsonKeys('{"unclosed": 123');
      expect(res.success).toBe(false);
      expect(res.hasDuplicates).toBeNull();
      expect(res.duplicateKey).toBeNull();
      expect(res.objectPath).toBeNull();
      if (!res.success) {
        expect(res.diagnostics).toContain("SYNTAX_ERROR");
        expect(res.message).toBeDefined();
      }
    });

    it("H1.2: returns inconclusive error when input has invalid UTF-8 bytes", () => {
      const badUtf8 = new Uint8Array([0xff, 0xfe]);
      const res = detectDuplicateJsonKeys(badUtf8);
      expect(res.success).toBe(false);
      expect(res.hasDuplicates).toBeNull();
      if (!res.success) {
        expect(res.diagnostics).toContain("INVALID_UTF8_ENCODING");
      }
    });

    it("H1.3: returns inconclusive error when input exceeds maximum size", () => {
      const oversized = new Uint8Array(MAX_JCS_PAYLOAD_BYTES + 10);
      const res = detectDuplicateJsonKeys(oversized);
      expect(res.success).toBe(false);
      expect(res.hasDuplicates).toBeNull();
      if (!res.success) {
        expect(res.diagnostics).toContain("PAYLOAD_TOO_LARGE");
      }
    });

    it("H1.4: preserves structured duplicateKey and objectPath without regex extraction", () => {
      const json = '{"parent": {"child": {"dup": 1, "dup": 2}}}';
      const res = detectDuplicateJsonKeys(json);
      expect(res.success).toBe(true);
      expect(res.hasDuplicates).toBe(true);
      expect(res.duplicateKey).toBe("dup");
      expect(res.objectPath).toBe("parent.child");
      if (res.hasDuplicates) {
        expect(res.diagnostics).toEqual(["DUPLICATE_KEY"]);
      }
    });

    // --- H2: Configurable limits runtime validation ---
    it("H2.0: validateParseOptions validates limits directly", () => {
      expect(validateParseOptions().valid).toBe(true);
      expect(validateParseOptions({ maxBytes: 100, maxDepth: 10 }).valid).toBe(true);
      expect(validateParseOptions({ maxBytes: 0 }).valid).toBe(false);
      expect(validateParseOptions({ maxDepth: 65 }).valid).toBe(false);
    });

    it("H2.1: rejects maxBytes = Infinity fail-closed", () => {
      const res = parseStrictJson('{"a": 1}', { maxBytes: Infinity });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("INVALID_PARSE_OPTIONS");
      }
    });

    it("H2.2: rejects maxDepth = Infinity fail-closed", () => {
      const res = parseStrictJson('{"a": 1}', { maxDepth: Infinity });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("INVALID_PARSE_OPTIONS");
      }
    });

    it("H2.3: rejects negative options fail-closed", () => {
      const res1 = parseStrictJson('{"a": 1}', { maxBytes: -1 });
      expect(res1.success).toBe(false);
      if (!res1.success) {
        expect(res1.diagnostics).toContain("INVALID_PARSE_OPTIONS");
      }

      const res2 = parseStrictJson('{"a": 1}', { maxDepth: -5 });
      expect(res2.success).toBe(false);
      if (!res2.success) {
        expect(res2.diagnostics).toContain("INVALID_PARSE_OPTIONS");
      }
    });

    it("H2.4: rejects fractional options fail-closed", () => {
      const res1 = parseStrictJson('{"a": 1}', { maxBytes: 100.5 });
      expect(res1.success).toBe(false);
      if (!res1.success) {
        expect(res1.diagnostics).toContain("INVALID_PARSE_OPTIONS");
      }

      const res2 = parseStrictJson('{"a": 1}', { maxDepth: 4.2 });
      expect(res2.success).toBe(false);
      if (!res2.success) {
        expect(res2.diagnostics).toContain("INVALID_PARSE_OPTIONS");
      }
    });

    it("H2.5: rejects options exceeding project ceiling (maxBytes > 65536, maxDepth > 64)", () => {
      const res1 = parseStrictJson('{"a": 1}', { maxBytes: 70000 });
      expect(res1.success).toBe(false);
      if (!res1.success) {
        expect(res1.diagnostics).toContain("INVALID_PARSE_OPTIONS");
      }

      const res2 = parseStrictJson('{"a": 1}', { maxDepth: 128 });
      expect(res2.success).toBe(false);
      if (!res2.success) {
        expect(res2.diagnostics).toContain("INVALID_PARSE_OPTIONS");
      }
    });

    it("H2.6: enforces valid custom lower limits effectively", () => {
      // Custom maxBytes = 20
      const shortJson = '{"a": 1}'; // 8 bytes -> ok
      const okRes = parseStrictJson(shortJson, { maxBytes: 20 });
      expect(okRes.success).toBe(true);

      const longerJson = '{"longerPropertyKey": 12345}'; // 29 bytes -> exceeds 20
      const errRes = parseStrictJson(longerJson, { maxBytes: 20 });
      expect(errRes.success).toBe(false);
      if (!errRes.success) {
        expect(errRes.diagnostics).toContain("PAYLOAD_TOO_LARGE");
      }

      // Custom maxDepth = 2
      const shallowJson = '{"a": {"b": 1}}'; // depth 2 -> ok
      expect(parseStrictJson(shallowJson, { maxDepth: 2 }).success).toBe(true);

      const deepJson = '{"a": {"b": {"c": 1}}}'; // depth 3 -> exceeds 2
      const depthErr = parseStrictJson(deepJson, { maxDepth: 2 });
      expect(depthErr.success).toBe(false);
      if (!depthErr.success) {
        expect(depthErr.diagnostics).toContain("MAX_DEPTH_EXCEEDED");
      }
    });

    // --- H3: canonicalizeJcs runtime hardening (getters, depth, non-ordinary arrays) ---
    it("H3.1: rejects excessively nested JS objects in canonicalizeJcs with MAX_DEPTH_EXCEEDED", () => {
      let nestedObj: Record<string, unknown> = { val: 1 };
      for (let i = 0; i < MAX_JSON_PARSE_DEPTH + 5; i++) {
        nestedObj = { next: nestedObj };
      }

      const res = canonicalizeJcs(nestedObj);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("MAX_DEPTH_EXCEEDED");
      }
    });

    it("H3.2: rejects objects with throwing getters fail-closed without invoking the getter", () => {
      const hostileObj: Record<string, unknown> = {};
      Object.defineProperty(hostileObj, "bomb", {
        get: () => {
          throw new Error("HOSTILE GETTER BOMBED");
        },
        enumerable: true,
      });

      // Must NOT throw unhandled error, must reject cleanly with UNSUPPORTED_DATA_TYPE
      const res = canonicalizeJcs(hostileObj);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("UNSUPPORTED_DATA_TYPE");
        expect(res.message).toContain("Accessor properties");
      }
    });

    it("H3.3: rejects objects with side-effect getters without triggering side effect", () => {
      let sideEffectRan = false;
      const hostileObj: Record<string, unknown> = {};
      Object.defineProperty(hostileObj, "sneaky", {
        get: () => {
          sideEffectRan = true;
          return "spoofed";
        },
        enumerable: true,
      });

      const res = canonicalizeJcs(hostileObj);
      expect(res.success).toBe(false);
      expect(sideEffectRan).toBe(false); // Getter was NEVER executed!
      if (!res.success) {
        expect(res.diagnostics).toContain("UNSUPPORTED_DATA_TYPE");
      }
    });

    it("H3.4: rejects arrays with accessor properties without executing them", () => {
      let arrayGetterRan = false;
      const hostileArr = [1, 2];
      Object.defineProperty(hostileArr, "0", {
        get: () => {
          arrayGetterRan = true;
          return 999;
        },
        enumerable: true,
      });

      const res = canonicalizeJcs(hostileArr);
      expect(res.success).toBe(false);
      expect(arrayGetterRan).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("UNSUPPORTED_DATA_TYPE");
      }
    });

    it("H3.5: rejects arrays with non-index custom properties and sparse arrays", () => {
      const arrWithExtra: unknown[] = [1, 2];
      Object.assign(arrWithExtra, { extra: "evil" });

      const res = canonicalizeJcs(arrWithExtra);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("UNSUPPORTED_DATA_TYPE");
      }

      const sparseArr: unknown[] = [1];
      sparseArr[3] = 4; // sparse with holes at index 1 and 2
      const sparseRes = canonicalizeJcs(sparseArr);
      expect(sparseRes.success).toBe(false);
      if (!sparseRes.success) {
        expect(sparseRes.diagnostics).toContain("UNSUPPORTED_DATA_TYPE");
      }
    });

    it("H3.6: validates custom maxDepth in canonicalizeJcs fail-closed", () => {
      const invalidOptRes = canonicalizeJcs({ a: 1 }, { maxDepth: -1 });
      expect(invalidOptRes.success).toBe(false);
      if (!invalidOptRes.success) {
        expect(invalidOptRes.diagnostics).toContain("INVALID_PARSE_OPTIONS");
      }

      const shallowObj = { a: { b: { c: 1 } } }; // depth 3
      const shallowRes = canonicalizeJcs(shallowObj, { maxDepth: 2 });
      expect(shallowRes.success).toBe(false);
      if (!shallowRes.success) {
        expect(shallowRes.diagnostics).toContain("MAX_DEPTH_EXCEEDED");
      }
    });
  });

  // =========================================================================
  // 22. OWN-PROPERTY BOUNDARY REMEDIATION (SIG-03-A10.12.7-U1-R5)
  // =========================================================================
  describe("22. Own-Property Boundary Remediation (R5 Findings)", () => {
    it("R5.1: rejects objects with non-enumerable getter without invoking getter", () => {
      let getterRan = false;
      const obj = { normal: 1 };
      Object.defineProperty(obj, "hiddenGetter", {
        get: () => {
          getterRan = true;
          return "surprise";
        },
        enumerable: false,
        configurable: true,
      });

      const res = canonicalizeJcs(obj);
      expect(res.success).toBe(false);
      expect(getterRan).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("UNSUPPORTED_DATA_TYPE");
        expect(res.message).toContain("Accessor properties");
      }
    });

    it("R5.2: rejects objects with non-enumerable data property without silent omission", () => {
      const obj = { visible: "data" };
      Object.defineProperty(obj, "hiddenData", {
        value: "secret",
        enumerable: false,
        writable: true,
        configurable: true,
      });

      const res = canonicalizeJcs(obj);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("UNSUPPORTED_DATA_TYPE");
        expect(res.message).toContain("Non-enumerable own properties");
      }
    });

    it("R5.3: rejects objects with non-enumerable setter in controlled fail-closed manner", () => {
      let setterRan = false;
      const obj = { visible: "data" };
      Object.defineProperty(obj, "hiddenSetter", {
        set: (val: unknown) => {
          if (val !== undefined) {
            setterRan = true;
          }
        },
        enumerable: false,
        configurable: true,
      });

      const res = canonicalizeJcs(obj);
      expect(res.success).toBe(false);
      expect(setterRan).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("UNSUPPORTED_DATA_TYPE");
        expect(res.message).toContain("Accessor properties");
      }
    });

    it("R5.4: rejects arrays with additional non-enumerable property", () => {
      const arr = [10, 20, 30];
      Object.defineProperty(arr, "hiddenProp", {
        value: "sneaky",
        enumerable: false,
        configurable: true,
      });

      const res = canonicalizeJcs(arr);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("UNSUPPORTED_DATA_TYPE");
        expect(res.message).toContain("additional properties");
      }
    });

    it("R5.5: canonicalizes ordinary arrays correctly and deterministically", () => {
      const normalArr = ["alpha", 42, null, true];
      const res = canonicalizeJcs(normalArr);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.canonicalJson).toBe('["alpha",42,null,true]');
        expect(res.canonicalBytes).toEqual(
          new TextEncoder().encode('["alpha",42,null,true]'),
        );
      }
    });

    it("R5.6: canonicalizes null-prototype objects correctly and deterministically", () => {
      const nullProtoObj: Record<string, unknown> = Object.create(null);
      nullProtoObj["b"] = 2;
      nullProtoObj["a"] = 1;

      expect(Object.getPrototypeOf(nullProtoObj)).toBeNull();

      const res = canonicalizeJcs(nullProtoObj);
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.canonicalJson).toBe('{"a":1,"b":2}');
      }
    });

    it("R5.7: rejects non-plain instance with inherited constructor getter without invoking getter", () => {
      let constructorGetterRan = false;
      const customProto = {};
      Object.defineProperty(customProto, "constructor", {
        get: () => {
          constructorGetterRan = true;
          return function MaliciousConstructor() {};
        },
        enumerable: true,
        configurable: true,
      });

      const nonPlainInstance = Object.create(customProto);
      const res = canonicalizeJcs(nonPlainInstance);

      expect(res.success).toBe(false);
      expect(constructorGetterRan).toBe(false);
      if (!res.success) {
        expect(res.diagnostics).toContain("UNSUPPORTED_DATA_TYPE");
        expect(res.message).toBe("Unsupported non-plain object or class instance");
      }
    });
  });
});
