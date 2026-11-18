/**
 * TECHNICAL AUDIT REPORT SIGNATURE & VERIFICATION TEST SUITE (SIG-01-R2)
 *
 * TASK: EVII-04-COGNITIVE-02-C3-C2-SIG-01-R2
 *
 * Comprehensive regression test suite validating the 23 mandatory security and trust boundary areas
 * for offline Ed25519 technical audit report signing and verification.
 *
 * ZERO UNSAFE TYPE CASTS (ZERO 'as any', ZERO 'as unknown as').
 * ZERO TS-IGNORE / TS-EXPECT-ERROR.
 * ZERO ESLINT SUPPRESSIONS.
 */

import crypto from "node:crypto";
import { describe, it, expect } from "vitest";
import {
  generateEphemeralTestKeyPair,
} from "./helpers/technical-audit-signer";
import {
  signAuditReport,
  verifyAuditSignature,
  assertValidAuditSignature,
  computeDocumentSha256,
  canonicalizeAuditPayload,
  derivePublicKeyId,
  TechnicalAuditSignerError,
  AUDIT_SIGNATURE_SCHEMA_VERSION,
  AUDIT_SIGNATURE_ALGORITHM,
  AUDIT_DIGEST_ALGORITHM,
  AUDIT_SIGNATURE_PURPOSE,
  AUDIT_EXECUTION_AUTHORITY,
  AUDIT_KEY_ID_PREFIX,
  type TechnicalAuditDocument,
  type TechnicalAuditSignatureEnvelope,
  type CanonicalAuditSignaturePayload,
} from "../lib/technical-audit/technical-audit-signer";
import {
  OperatorAuthorizer,
  type OperatorTrustStore,
} from "./helpers/jurisprudence-evidence-operator-authorizer";

const SAMPLE_CANONICAL_HEAD = "9d964cc230ca62100be1604d464f28781dbbce90";
const SAMPLE_PHASE_ID = "EVII-04-COGNITIVE-02-C3-C2-A0";
const SAMPLE_AUDIT_NAME = "PHYSICAL LAB PREREQUISITE & ARCHITECTURE AUDIT";
const SAMPLE_DICTAMEN = "STATIC_PREREQUISITES_MAPPED";
const SAMPLE_DOCUMENT_CONTENT = `# REPORTE DE AUDITORÍA ESTÁTICA Y PRERREQUISITOS DE ARQUITECTURA
MISIÓN: EVII-04-COGNITIVE-02-C3-C2-A0
HEAD: 9d964cc230ca62100be1604d464f28781dbbce90
DICTAMEN: STATIC_PREREQUISITES_MAPPED
CONTENIDO: Los prerrequisitos están completamente mapeados.`;

function createSampleDocument(overrides?: Partial<TechnicalAuditDocument>): TechnicalAuditDocument {
  return {
    phaseId: SAMPLE_PHASE_ID,
    auditName: SAMPLE_AUDIT_NAME,
    dictamen: SAMPLE_DICTAMEN,
    commitHead: SAMPLE_CANONICAL_HEAD,
    issuedAt: "2026-11-16T18:00:00.000Z",
    documentContent: SAMPLE_DOCUMENT_CONTENT,
    ...overrides,
  };
}

describe("Technical Audit Signer & Verifier - Remediation Suite (SIG-01-R2)", () => {
  // -------------------------------------------------------------------------
  // 1. Firma y verificación Ed25519 válidas
  // -------------------------------------------------------------------------
  it("Test 1: successfully signs and verifies a valid technical audit document", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument();

    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    expect(envelope.schemaVersion).toBe(AUDIT_SIGNATURE_SCHEMA_VERSION);
    expect(envelope.algorithm).toBe(AUDIT_SIGNATURE_ALGORITHM);
    expect(envelope.digestAlgorithm).toBe(AUDIT_DIGEST_ALGORITHM);
    expect(envelope.keyId).toBe(keyPair.keyId);
    expect(envelope.signatureHex).toMatch(/^[a-fA-F0-9]{128}$/);

    const verification = verifyAuditSignature({
      envelope,
      document: doc,
      publicKey: keyPair.publicKey,
      expectedConstraints: {
        expectedPhaseId: SAMPLE_PHASE_ID,
        expectedCommitHead: SAMPLE_CANONICAL_HEAD,
        expectedDictamen: SAMPLE_DICTAMEN,
        expectedKeyId: keyPair.keyId,
      },
    });

    expect(verification.valid).toBe(true);
    if (verification.valid) {
      expect(verification.phaseId).toBe(SAMPLE_PHASE_ID);
      expect(verification.dictamen).toBe(SAMPLE_DICTAMEN);
      expect(verification.commitHead).toBe(SAMPLE_CANONICAL_HEAD);
      expect(verification.keyId).toBe(keyPair.keyId);
      expect(verification.documentSha256).toBe(computeDocumentSha256(doc.documentContent));
    }
  });

  // -------------------------------------------------------------------------
  // 2. keyId derivado correctamente desde SPKI DER
  // -------------------------------------------------------------------------
  it("Test 2: keyId is derived deterministically from SHA-256 fingerprint of SPKI DER", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const spkiDer = keyPair.publicKey.export({ type: "spki", format: "der" });
    const expectedDigest = crypto.createHash("sha256").update(spkiDer).digest("hex");
    const expectedKeyId = `${AUDIT_KEY_ID_PREFIX}${expectedDigest}`;

    expect(keyPair.keyId).toBe(expectedKeyId);
    expect(derivePublicKeyId(keyPair.publicKey)).toBe(expectedKeyId);

    const doc = createSampleDocument();
    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    const parsedPayload = JSON.parse(envelope.canonicalPayloadJson) as CanonicalAuditSignaturePayload;
    expect(parsedPayload.keyId).toBe(expectedKeyId);
    expect(envelope.keyId).toBe(expectedKeyId);
  });

  // -------------------------------------------------------------------------
  // 3. keyId alterado en envelope: REJECTED
  // -------------------------------------------------------------------------
  it("Test 3: rejects verification if envelope keyId is altered or substituted", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const fakeKeyId = `${AUDIT_KEY_ID_PREFIX}0000000000000000000000000000000000000000000000000000000000000000`;
    const doc = createSampleDocument();

    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    const tamperedEnvelope: TechnicalAuditSignatureEnvelope = {
      ...envelope,
      keyId: fakeKeyId,
    };

    const verification = verifyAuditSignature({
      envelope: tamperedEnvelope,
      document: doc,
      publicKey: keyPair.publicKey,
    });

    expect(verification.valid).toBe(false);
    if (!verification.valid) {
      expect(verification.diagnosticCode).toBe("KEY_ID_MISMATCH");
    }
  });

  // -------------------------------------------------------------------------
  // 4. keyId firmado discordante: REJECTED
  // -------------------------------------------------------------------------
  it("Test 4: rejects verification if keyId inside canonical payload does not match envelope or public key", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const otherKeyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument();

    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    // Tamper payload JSON to have other keyId
    const parsed = JSON.parse(envelope.canonicalPayloadJson) as CanonicalAuditSignaturePayload;
    const tamperedPayload: CanonicalAuditSignaturePayload = {
      ...parsed,
      keyId: otherKeyPair.keyId,
    };
    const tamperedJson = canonicalizeAuditPayload(tamperedPayload);

    const tamperedEnvelope: TechnicalAuditSignatureEnvelope = {
      ...envelope,
      canonicalPayloadJson: tamperedJson,
    };

    const verification = verifyAuditSignature({
      envelope: tamperedEnvelope,
      document: doc,
      publicKey: keyPair.publicKey,
    });

    expect(verification.valid).toBe(false);
    if (!verification.valid) {
      expect(verification.diagnosticCode).toBe("KEY_ID_MISMATCH");
    }
  });

  // -------------------------------------------------------------------------
  // 5. Clave pública distinta: REJECTED
  // -------------------------------------------------------------------------
  it("Test 5: rejects verification when verifying with a different valid Ed25519 public key", () => {
    const signerKeyPair = generateEphemeralTestKeyPair();
    const otherKeyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument();

    const envelope = signAuditReport({
      document: doc,
      privateKey: signerKeyPair.privateKey,
    });

    const verification = verifyAuditSignature({
      envelope,
      document: doc,
      publicKey: otherKeyPair.publicKey,
    });

    expect(verification.valid).toBe(false);
    if (!verification.valid) {
      expect(verification.diagnosticCode).toBe("KEY_ID_MISMATCH");
    }
  });

  // -------------------------------------------------------------------------
  // 6. expectedKeyId falso: REJECTED
  // -------------------------------------------------------------------------
  it("Test 6: rejects verification when expectedKeyId constraint is not satisfied", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const otherKeyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument();

    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    const verification = verifyAuditSignature({
      envelope,
      document: doc,
      publicKey: keyPair.publicKey,
      expectedConstraints: {
        expectedKeyId: otherKeyPair.keyId,
      },
    });

    expect(verification.valid).toBe(false);
    if (!verification.valid) {
      expect(verification.diagnosticCode).toBe("KEY_ID_MISMATCH");
    }
  });

  // -------------------------------------------------------------------------
  // 7. issuedAt inválido: SIGNING REJECTED
  // -------------------------------------------------------------------------
  it("Test 7: signing rejects invalid issuedAt date format fail-closed before signing", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument({ issuedAt: undefined });

    expect(() =>
      signAuditReport({
        document: doc,
        privateKey: keyPair.privateKey,
        issuedAt: "not-a-valid-iso-date",
      })
    ).toThrowError(/INVALID_PAYLOAD_STRUCTURE/);
  });

  // -------------------------------------------------------------------------
  // 8. Contexto inválido: SIGNING REJECTED
  // -------------------------------------------------------------------------
  it("Test 8: signing rejects invalid context values fail-closed before signing", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument();

    expect(() =>
      signAuditReport({
        document: doc,
        privateKey: keyPair.privateKey,
        context: {
          branch: "", // Invalid empty branch
        },
      })
    ).toThrowError(/INVALID_PAYLOAD_STRUCTURE/);
  });

  // -------------------------------------------------------------------------
  // 9. Envelope con campo adicional: REJECTED (.strict())
  // -------------------------------------------------------------------------
  it("Test 9: rejects envelope with unrecognized extra properties (.strict())", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument();

    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    const envelopeWithExtra: Record<string, unknown> = {
      ...envelope,
      maliciousExtraProperty: "exploit_attempt",
    };

    const verification = verifyAuditSignature({
      envelope: envelopeWithExtra,
      document: doc,
      publicKey: keyPair.publicKey,
    });

    expect(verification.valid).toBe(false);
    if (!verification.valid) {
      expect(verification.diagnosticCode).toBe("ENVELOPE_SCHEMA_INVALID");
    }
  });

  // -------------------------------------------------------------------------
  // 10. Payload con campo adicional: REJECTED (.strict())
  // -------------------------------------------------------------------------
  it("Test 10: rejects payload with unrecognized extra properties (.strict())", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument();

    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    const parsed = JSON.parse(envelope.canonicalPayloadJson) as Record<string, unknown>;
    parsed.smuggledCapability = "CREATE_VOLUME";
    const tamperedJson = JSON.stringify(parsed);

    const tamperedEnvelope: TechnicalAuditSignatureEnvelope = {
      ...envelope,
      canonicalPayloadJson: tamperedJson,
    };

    const verification = verifyAuditSignature({
      envelope: tamperedEnvelope,
      document: doc,
      publicKey: keyPair.publicKey,
    });

    expect(verification.valid).toBe(false);
    if (!verification.valid) {
      expect(verification.diagnosticCode).toBe("CANONICAL_PAYLOAD_INVALID");
    }
  });

  // -------------------------------------------------------------------------
  // 11. Contexto con campo adicional: REJECTED (.strict())
  // -------------------------------------------------------------------------
  it("Test 11: rejects context with unrecognized extra properties (.strict())", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument();

    const extraContext: Record<string, unknown> = {
      repositoryCanonical: "C:\\Projects\\Buholex-rev\\WebBuholex",
      branch: "main",
      signerRole: "TECHNICAL_AUDITOR",
      extraContextField: "not_allowed",
    };

    expect(() =>
      signAuditReport({
        document: doc,
        privateKey: keyPair.privateKey,
        context: extraContext,
      })
    ).toThrowError(/INVALID_PAYLOAD_STRUCTURE/);
  });

  // -------------------------------------------------------------------------
  // 12. PEM privado utilizado como clave pública: REJECTED
  // -------------------------------------------------------------------------
  it("Test 12: rejects private key PEM presented at public key verification boundary", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument();

    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    // Provide private key PEM string where public key is expected
    const verification = verifyAuditSignature({
      envelope,
      document: doc,
      publicKey: keyPair.privateKeyPem,
    });

    expect(verification.valid).toBe(false);
    if (!verification.valid) {
      expect(verification.diagnosticCode).toBe("PUBLIC_KEY_INVALID");
      expect(verification.reason).toContain("Private key PEM supplied where public key was expected");
    }
  });

  // -------------------------------------------------------------------------
  // 13. document null: TYPED FAILURE
  // -------------------------------------------------------------------------
  it("Test 13: document null fails closed returning a typed error without unhandled TypeError", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument();

    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    const nullDocument: unknown = null;
    const verification = verifyAuditSignature({
      envelope,
      document: nullDocument,
      publicKey: keyPair.publicKey,
    });

    expect(verification.valid).toBe(false);
    if (!verification.valid) {
      expect(verification.diagnosticCode).toBe("INVALID_DOCUMENT_INPUT");
      expect(verification.reason).toContain("cannot be null or undefined");
    }
  });

  // -------------------------------------------------------------------------
  // 14. Documento estructurado con HEAD o fase discordante: REJECTED
  // -------------------------------------------------------------------------
  it("Test 14: rejects structured document with conflicting metadata fields against signed payload", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument();

    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    // Structured doc with mismatched phaseId
    const mismatchedPhaseDoc: TechnicalAuditDocument = {
      ...doc,
      phaseId: "EVII-04-COGNITIVE-99-MISMATCH",
    };

    const res1 = verifyAuditSignature({
      envelope,
      document: mismatchedPhaseDoc,
      publicKey: keyPair.publicKey,
    });
    expect(res1.valid).toBe(false);
    if (!res1.valid) {
      expect(res1.diagnosticCode).toBe("PHASE_ID_MISMATCH");
    }

    // Structured doc with mismatched commitHead
    const mismatchedHeadDoc: TechnicalAuditDocument = {
      ...doc,
      commitHead: "0000000000000000000000000000000000000000",
    };

    const res2 = verifyAuditSignature({
      envelope,
      document: mismatchedHeadDoc,
      publicKey: keyPair.publicKey,
    });
    expect(res2.valid).toBe(false);
    if (!res2.valid) {
      expect(res2.diagnosticCode).toBe("COMMIT_HEAD_MISMATCH");
    }
  });

  // -------------------------------------------------------------------------
  // 15. LF / CRLF: cambios detectados
  // -------------------------------------------------------------------------
  it("Test 15: detects LF vs CRLF line ending alteration without permissive normalization", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const textLF = "Line 1\nLine 2\nLine 3";
    const textCRLF = "Line 1\r\nLine 2\r\nLine 3";

    expect(computeDocumentSha256(textLF)).not.toBe(computeDocumentSha256(textCRLF));

    const docLF = createSampleDocument({ documentContent: textLF });
    const envelope = signAuditReport({
      document: docLF,
      privateKey: keyPair.privateKey,
    });

    // Verifying with CRLF text must fail
    const verification = verifyAuditSignature({
      envelope,
      document: textCRLF,
      publicKey: keyPair.publicKey,
    });

    expect(verification.valid).toBe(false);
    if (!verification.valid) {
      expect(verification.diagnosticCode).toBe("DOCUMENT_DIGEST_MISMATCH");
    }
  });

  // -------------------------------------------------------------------------
  // 16. BOM: cambios detectados
  // -------------------------------------------------------------------------
  it("Test 16: detects presence or absence of UTF-8 Byte Order Mark (BOM)", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const plainText = "Technical audit content";
    const bomText = "\uFEFF" + plainText;

    expect(computeDocumentSha256(plainText)).not.toBe(computeDocumentSha256(bomText));

    const doc = createSampleDocument({ documentContent: plainText });
    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    const verification = verifyAuditSignature({
      envelope,
      document: bomText,
      publicKey: keyPair.publicKey,
    });

    expect(verification.valid).toBe(false);
    if (!verification.valid) {
      expect(verification.diagnosticCode).toBe("DOCUMENT_DIGEST_MISMATCH");
    }
  });

  // -------------------------------------------------------------------------
  // 17. Unicode NFC / NFD: cambios detectados
  // -------------------------------------------------------------------------
  it("Test 17: detects canonical vs decomposed Unicode forms (NFC vs NFD) without permissive normalization", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const textNFC = "Búholex Auditoría";
    const textNFD = textNFC.normalize("NFD");

    expect(computeDocumentSha256(textNFC)).not.toBe(computeDocumentSha256(textNFD));

    const doc = createSampleDocument({ documentContent: textNFC });
    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    const verification = verifyAuditSignature({
      envelope,
      document: textNFD,
      publicKey: keyPair.publicKey,
    });

    expect(verification.valid).toBe(false);
    if (!verification.valid) {
      expect(verification.diagnosticCode).toBe("DOCUMENT_DIGEST_MISMATCH");
    }
  });

  // -------------------------------------------------------------------------
  // 18. UTF-8 inválido: sin aceptación por conversión permisiva
  // -------------------------------------------------------------------------
  it("Test 18: raw binary with invalid UTF-8 bytes signs and verifies exactly without replacement characters", () => {
    const keyPair = generateEphemeralTestKeyPair();
    // Raw binary sequence that is invalid UTF-8
    const invalidUtf8Bytes = Buffer.from([0xff, 0xfe, 0xc0, 0xaf, 0x80, 0x81]);

    const doc = createSampleDocument({ documentContent: invalidUtf8Bytes });
    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    // Verification with exact binary matches
    const verification = verifyAuditSignature({
      envelope,
      document: invalidUtf8Bytes,
      publicKey: keyPair.publicKey,
    });
    expect(verification.valid).toBe(true);

    // Permissive string conversion would distort bytes into replacement characters (U+FFFD), failing match
    const stringified = invalidUtf8Bytes.toString("utf8");
    const resString = verifyAuditSignature({
      envelope,
      document: stringified,
      publicKey: keyPair.publicKey,
    });
    // In node, invalid bytes become replacement characters producing a different hash
    expect(resString.valid).toBe(false);
  });

  // -------------------------------------------------------------------------
  // 19. Documento binario original: SHA-256 exacto
  // -------------------------------------------------------------------------
  it("Test 19: binary Uint8Array content digests directly and matches expected SHA-256", () => {
    const binaryData = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0xaa, 0xbb, 0xcc]);
    const expectedSha256 = crypto.createHash("sha256").update(binaryData).digest("hex");

    expect(computeDocumentSha256(binaryData)).toBe(expectedSha256);

    const keyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument({ documentContent: binaryData });
    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    const result = assertValidAuditSignature({
      envelope,
      document: binaryData,
      publicKey: keyPair.publicKey,
    });

    expect(result.valid).toBe(true);
    expect(result.documentSha256).toBe(expectedSha256);
  });

  // -------------------------------------------------------------------------
  // 20. Firma de auditoría presentada a OperatorAuthorizer: REJECTED
  // -------------------------------------------------------------------------
  it("Test 20: audit signature envelope strictly rejected by operational OperatorAuthorizer", async () => {
    const keyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument();

    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    const trustStore: OperatorTrustStore = {
      getPublicKey: () => keyPair.publicKeyPem,
    };
    const authorizer = new OperatorAuthorizer({ trustStore });

    await expect(
      authorizer.verifySessionGrant({
        payloadJson: envelope.canonicalPayloadJson,
        keyId: envelope.keyId,
        signatureHex: envelope.signatureHex,
      })
    ).rejects.toThrow();

    const parsedAuditPayload = JSON.parse(envelope.canonicalPayloadJson) as CanonicalAuditSignaturePayload;
    expect(parsedAuditPayload.purpose).toBe(AUDIT_SIGNATURE_PURPOSE);
    expect(parsedAuditPayload.executionAuthority).toBe(AUDIT_EXECUTION_AUTHORITY);
    expect(parsedAuditPayload).not.toHaveProperty("permittedOperations");
  });

  // -------------------------------------------------------------------------
  // 21. Rechazo de claves de algoritmo distinto de Ed25519
  // -------------------------------------------------------------------------
  it("Test 21: rejects non-Ed25519 keys (e.g. RSA) during signing and verification", () => {
    const rsaKeyPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const doc = createSampleDocument();

    expect(() =>
      signAuditReport({
        document: doc,
        privateKey: rsaKeyPair.privateKey,
      })
    ).toThrowError(/ALGORITHM_UNSUPPORTED/);

    const edKeyPair = generateEphemeralTestKeyPair();
    const envelope = signAuditReport({
      document: doc,
      privateKey: edKeyPair.privateKey,
    });

    const rsaVerifyResult = verifyAuditSignature({
      envelope,
      document: doc,
      publicKey: rsaKeyPair.publicKey,
    });

    expect(rsaVerifyResult.valid).toBe(false);
    if (!rsaVerifyResult.valid) {
      expect(rsaVerifyResult.diagnosticCode).toBe("ALGORITHM_MISMATCH");
    }
  });

  // -------------------------------------------------------------------------
  // 22. Rechazo de material criptográfico malformado
  // -------------------------------------------------------------------------
  it("Test 22: rejects malformed signature hex strings and corrupted keys", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument();

    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    // Short signature
    const shortSigEnvelope: Record<string, unknown> = {
      ...envelope,
      signatureHex: "abcdef1234",
    };
    const res1 = verifyAuditSignature({
      envelope: shortSigEnvelope,
      document: doc,
      publicKey: keyPair.publicKey,
    });
    expect(res1.valid).toBe(false);
    if (!res1.valid) {
      expect(res1.diagnosticCode).toBe("ENVELOPE_SCHEMA_INVALID");
    }

    // Corrupted public key string
    const res2 = verifyAuditSignature({
      envelope,
      document: doc,
      publicKey: "-----BEGIN PUBLIC KEY-----\nMALFORMED_DATA\n-----END PUBLIC KEY-----",
    });
    expect(res2.valid).toBe(false);
    if (!res2.valid) {
      expect(res2.diagnosticCode).toBe("PUBLIC_KEY_INVALID");
    }
  });

  // -------------------------------------------------------------------------
  // 23. Errores sin exposición de claves privadas ni passphrases
  // -------------------------------------------------------------------------
  it("Test 23: sensitive passphrases and private key bytes are never leaked in error messages", () => {
    const doc = createSampleDocument();
    const sensitivePassphrase = "SUPER_SECRET_OPERATOR_PASSPHRASE_NEVER_LEAK_12345";
    const corruptedPem = "-----BEGIN ENCRYPTED PRIVATE KEY-----\nMIIB...bogus...data\n-----END ENCRYPTED PRIVATE KEY-----";

    try {
      signAuditReport({
        document: doc,
        privateKey: corruptedPem,
        passphrase: sensitivePassphrase,
      });
      expect.unreachable("Signer should have thrown an error on corrupted PEM");
    } catch (caught) {
      expect(caught).toBeInstanceOf(TechnicalAuditSignerError);
      const err = caught as TechnicalAuditSignerError;
      expect(err.message).not.toContain(sensitivePassphrase);
      expect(err.message).not.toContain("MIIB");
      expect(err.diagnosticCode).toBe("PRIVATE_KEY_INVALID");
    }
  });

  // -------------------------------------------------------------------------
  // 24. issuedAt: Fechas coincidentes al firmar
  // -------------------------------------------------------------------------
  it("Test 24: Fechas coincidentes: signing with matching document.issuedAt and options.issuedAt succeeds and verifies", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const commonDate = "2026-11-16T18:00:00.000Z";
    const doc = createSampleDocument({ issuedAt: commonDate });

    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
      issuedAt: commonDate,
    });

    const parsedPayload = JSON.parse(envelope.canonicalPayloadJson) as CanonicalAuditSignaturePayload;
    expect(parsedPayload.issuedAt).toBe(commonDate);

    const verification = verifyAuditSignature({
      envelope,
      document: doc,
      publicKey: keyPair.publicKey,
      expectedConstraints: {
        expectedIssuedAt: commonDate,
      },
    });

    expect(verification.valid).toBe(true);
  });

  // -------------------------------------------------------------------------
  // 25. issuedAt: Fechas discordantes al firmar
  // -------------------------------------------------------------------------
  it("Test 25: Fechas discordantes al firmar: signing rejects when document.issuedAt and options.issuedAt conflict", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const doc = createSampleDocument({ issuedAt: "2026-11-16T18:00:00.000Z" });

    try {
      signAuditReport({
        document: doc,
        privateKey: keyPair.privateKey,
        issuedAt: "2026-11-16T19:00:00.000Z",
      });
      expect.unreachable("Signer should have thrown on conflicting issuedAt");
    } catch (caught) {
      expect(caught).toBeInstanceOf(TechnicalAuditSignerError);
      const err = caught as TechnicalAuditSignerError;
      expect(err.diagnosticCode).toBe("ISSUED_AT_MISMATCH");
      expect(err.message).toContain("does not match options.issuedAt");
    }
  });

  // -------------------------------------------------------------------------
  // 26. issuedAt: Fecha discordante al verificar
  // -------------------------------------------------------------------------
  it("Test 26: Fecha discordante al verificar: verification rejects structured document with conflicting issuedAt against payload", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const signedDate = "2026-11-16T18:00:00.000Z";
    const doc = createSampleDocument({ issuedAt: signedDate });

    const envelope = signAuditReport({
      document: doc,
      privateKey: keyPair.privateKey,
    });

    // Verification with structured document declaring a different issuedAt
    const conflictingDoc: TechnicalAuditDocument = {
      ...doc,
      issuedAt: "2026-11-16T22:00:00.000Z",
    };

    const verification = verifyAuditSignature({
      envelope,
      document: conflictingDoc,
      publicKey: keyPair.publicKey,
    });

    expect(verification.valid).toBe(false);
    if (!verification.valid) {
      expect(verification.diagnosticCode).toBe("ISSUED_AT_MISMATCH");
      expect(verification.reason).toContain("does not match signed payload issuedAt");
    }
  });

  // -------------------------------------------------------------------------
  // 27. issuedAt: Fecha opcional ausente
  // -------------------------------------------------------------------------
  it("Test 27: Fecha opcional ausente: document without issuedAt derives from options.issuedAt or defaults to valid ISO timestamp", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const docWithoutIssuedAt: TechnicalAuditDocument = {
      phaseId: SAMPLE_PHASE_ID,
      auditName: SAMPLE_AUDIT_NAME,
      dictamen: SAMPLE_DICTAMEN,
      commitHead: SAMPLE_CANONICAL_HEAD,
      documentContent: SAMPLE_DOCUMENT_CONTENT,
    };

    // Case 27a: options.issuedAt is supplied
    const explicitDate = "2026-11-16T15:30:00.000Z";
    const envelopeExplicit = signAuditReport({
      document: docWithoutIssuedAt,
      privateKey: keyPair.privateKey,
      issuedAt: explicitDate,
    });
    const parsedExplicit = JSON.parse(envelopeExplicit.canonicalPayloadJson) as CanonicalAuditSignaturePayload;
    expect(parsedExplicit.issuedAt).toBe(explicitDate);

    const verifyExplicit = verifyAuditSignature({
      envelope: envelopeExplicit,
      document: docWithoutIssuedAt,
      publicKey: keyPair.publicKey,
    });
    expect(verifyExplicit.valid).toBe(true);

    // Case 27b: neither document nor options provides issuedAt -> auto-generated ISO string
    const beforeIso = new Date().toISOString();
    const envelopeAuto = signAuditReport({
      document: docWithoutIssuedAt,
      privateKey: keyPair.privateKey,
    });
    const parsedAuto = JSON.parse(envelopeAuto.canonicalPayloadJson) as CanonicalAuditSignaturePayload;
    expect(new Date(parsedAuto.issuedAt).getTime()).toBeGreaterThanOrEqual(new Date(beforeIso).getTime());

    const verifyAuto = verifyAuditSignature({
      envelope: envelopeAuto,
      document: docWithoutIssuedAt,
      publicKey: keyPair.publicKey,
    });
    expect(verifyAuto.valid).toBe(true);
  });

  // -------------------------------------------------------------------------
  // 28. issuedAt: Fecha inválida
  // -------------------------------------------------------------------------
  it("Test 28: Fecha inválida: rejects malformed date string in document.issuedAt with DOCUMENT_VALIDATION_FAILED", () => {
    const keyPair = generateEphemeralTestKeyPair();
    const docWithBadDate = {
      phaseId: SAMPLE_PHASE_ID,
      auditName: SAMPLE_AUDIT_NAME,
      dictamen: SAMPLE_DICTAMEN,
      commitHead: SAMPLE_CANONICAL_HEAD,
      issuedAt: "not-a-valid-iso-date",
      documentContent: SAMPLE_DOCUMENT_CONTENT,
    };

    expect(() =>
      signAuditReport({
        document: docWithBadDate,
        privateKey: keyPair.privateKey,
      })
    ).toThrowError(/DOCUMENT_VALIDATION_FAILED/);
  });

  // -------------------------------------------------------------------------
  // 29. Vector Determinista 1: Documento ASCII y normalización (U3-A1)
  // -------------------------------------------------------------------------
  it("Test 29: Vector Determinista 1: reproduces exact bit-level canonical payload and Ed25519 signature for ASCII document", () => {
    const DETERMINISTIC_PUB_PEM =
      "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtabc3upzSVxgp1eFixylwAlOWPGPgCWT0vTpQ0NHk6s=\n-----END PUBLIC KEY-----\n";
    const DETERMINISTIC_PRIV_PEM =
      "-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEICVsGnFARu9JLNvlW3cHljHpTk7yv7qv8z+D1EeHFKWf\n-----END PRIVATE KEY-----\n";
    const EXPECTED_KEY_ID =
      "ed25519-spki-sha256:3f2d96e255f7d7ddc60cdfe0e3cf678eb7d76266e83c748de4e5c15222989445";
    const EXPECTED_DOC_SHA256 =
      "08226efe81cb9e6d58dd0dd4166212b4b5d8dfd082b464188d21eb272814c359";
    const EXPECTED_CANONICAL_PAYLOAD =
      '{"auditName":"ASCII DETERMINISTIC VECTOR TEST","commitHead":"a85622736e817be920d3088b1da189b61a71a40e","context":{"branch":"main","repositoryCanonical":"C:\\\\Projects\\\\Buholex-rev\\\\WebBuholex","signerRole":"TECHNICAL_AUDITOR"},"dictamen":"DETERMINISTIC_VECTOR_VERIFIED","documentSha256":"08226efe81cb9e6d58dd0dd4166212b4b5d8dfd082b464188d21eb272814c359","executionAuthority":"NONE_AUDIT_ONLY","issuedAt":"2026-11-18T12:00:00.000Z","keyId":"ed25519-spki-sha256:3f2d96e255f7d7ddc60cdfe0e3cf678eb7d76266e83c748de4e5c15222989445","phaseId":"SIG-03-A10.12.7-U3-A1-VECTOR-1","purpose":"TECHNICAL_AUDIT_REPORT_SIGNATURE","schemaVersion":"buholex-audit-sig-v1.1"}';
    const EXPECTED_SIG_HEX =
      "f99da5c175565606fafe9386d64b55a68e9331f22416d4fbfdeedfd31f2ba7a5b702337cb1d58a804ca837f5164eb384f6683bb6668d436afcf40b6251b61c0d";

    const doc: TechnicalAuditDocument = {
      phaseId: "SIG-03-A10.12.7-U3-A1-VECTOR-1",
      auditName: "ASCII DETERMINISTIC VECTOR TEST",
      dictamen: "DETERMINISTIC_VECTOR_VERIFIED",
      commitHead: "A85622736E817BE920D3088B1DA189B61A71A40E", // uppercase in source to test normalization
      issuedAt: "2026-11-18T12:00:00.000Z",
      documentContent: "ASCII Document Content for Deterministic Test Vector 1",
    };

    // 1. Independent keyId check
    const pubKeyObj = crypto.createPublicKey(DETERMINISTIC_PUB_PEM);
    const derivedKeyId = derivePublicKeyId(pubKeyObj);
    expect(derivedKeyId).toBe(EXPECTED_KEY_ID);

    // 2. Independent document digest check
    const docSha256 = computeDocumentSha256(doc.documentContent);
    expect(docSha256).toBe(EXPECTED_DOC_SHA256);

    // 3. Signing produces exact static canonical payload and signature
    const envelope = signAuditReport({
      document: doc,
      privateKey: DETERMINISTIC_PRIV_PEM,
      context: {
        repositoryCanonical: "C:\\Projects\\Buholex-rev\\WebBuholex",
        branch: "main",
        signerRole: "TECHNICAL_AUDITOR",
      },
    });

    expect(envelope.keyId).toBe(EXPECTED_KEY_ID);
    expect(envelope.canonicalPayloadJson).toBe(EXPECTED_CANONICAL_PAYLOAD);
    expect(envelope.signatureHex).toBe(EXPECTED_SIG_HEX);

    // 4. Verification succeeds
    const verification = verifyAuditSignature({
      envelope,
      document: doc,
      publicKey: DETERMINISTIC_PUB_PEM,
    });
    expect(verification.valid).toBe(true);
  });

  // -------------------------------------------------------------------------
  // 30. Vector Determinista 2: Documento UTF-8 Unicode y notas opcionales (U3-A1)
  // -------------------------------------------------------------------------
  it("Test 30: Vector Determinista 2: reproduces exact bit-level canonical payload and Ed25519 signature for UTF-8 Unicode document", () => {
    const DETERMINISTIC_PUB_PEM =
      "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtabc3upzSVxgp1eFixylwAlOWPGPgCWT0vTpQ0NHk6s=\n-----END PUBLIC KEY-----\n";
    const DETERMINISTIC_PRIV_PEM =
      "-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEICVsGnFARu9JLNvlW3cHljHpTk7yv7qv8z+D1EeHFKWf\n-----END PRIVATE KEY-----\n";
    const EXPECTED_KEY_ID =
      "ed25519-spki-sha256:3f2d96e255f7d7ddc60cdfe0e3cf678eb7d76266e83c748de4e5c15222989445";
    const EXPECTED_DOC_SHA256 =
      "f2da78da6e34b58e145fc3141881cc2189776b3ddc9ea7954c23c61c108b5f9b";
    const EXPECTED_CANONICAL_PAYLOAD =
      '{"auditName":"REPORTE DETERMINISTA: VERIFICACIÓN Y CANONICALIZACIÓN","commitHead":"a85622736e817be920d3088b1da189b61a71a40e","context":{"branch":"main","notes":"Nota con puntuación: comprobación de inmutabilidad estricta.","repositoryCanonical":"C:\\\\Projects\\\\Buholex-rev\\\\WebBuholex","signerRole":"AUDITOR_TECNICO"},"dictamen":"DICTAMEN_UNICODE_VALIDADO","documentSha256":"f2da78da6e34b58e145fc3141881cc2189776b3ddc9ea7954c23c61c108b5f9b","executionAuthority":"NONE_AUDIT_ONLY","issuedAt":"2026-11-18T12:30:00.000Z","keyId":"ed25519-spki-sha256:3f2d96e255f7d7ddc60cdfe0e3cf678eb7d76266e83c748de4e5c15222989445","phaseId":"SIG-03-A10.12.7-U3-A1-VECTOR-2","purpose":"TECHNICAL_AUDIT_REPORT_SIGNATURE","schemaVersion":"buholex-audit-sig-v1.1"}';
    const EXPECTED_SIG_HEX =
      "68ae3eeb1f175cd67e5907b7bae312eabd04cef641f6bce5c3cd078a86e821330b7152f427d9fce42e05b2e6e2a17f868042af7ae1497c8cbd6f60eafc1bfe0b";

    const doc: TechnicalAuditDocument = {
      phaseId: "SIG-03-A10.12.7-U3-A1-VECTOR-2",
      auditName: "REPORTE DETERMINISTA: VERIFICACIÓN Y CANONICALIZACIÓN",
      dictamen: "DICTAMEN_UNICODE_VALIDADO",
      commitHead: "a85622736e817be920d3088b1da189b61a71a40e",
      issuedAt: "2026-11-18T12:30:00.000Z",
      documentContent: "Documento UTF-8 con tildes (áéíóú), eñes (ñ, Ñ) y caracteres especiales: ¡¿§¶•—",
    };

    const docSha256 = computeDocumentSha256(doc.documentContent);
    expect(docSha256).toBe(EXPECTED_DOC_SHA256);

    const envelope = signAuditReport({
      document: doc,
      privateKey: DETERMINISTIC_PRIV_PEM,
      context: {
        repositoryCanonical: "C:\\Projects\\Buholex-rev\\WebBuholex",
        branch: "main",
        signerRole: "AUDITOR_TECNICO",
        notes: "Nota con puntuación: comprobación de inmutabilidad estricta.",
      },
    });

    expect(envelope.keyId).toBe(EXPECTED_KEY_ID);
    expect(envelope.canonicalPayloadJson).toBe(EXPECTED_CANONICAL_PAYLOAD);
    expect(envelope.signatureHex).toBe(EXPECTED_SIG_HEX);

    const verification = verifyAuditSignature({
      envelope,
      document: doc,
      publicKey: DETERMINISTIC_PUB_PEM,
    });
    expect(verification.valid).toBe(true);
  });

  // -------------------------------------------------------------------------
  // 31. Matriz de Tampering y Regresión contra Vectores Deterministas (U3-A1)
  // -------------------------------------------------------------------------
  it("Test 31: Matriz de Tampering: rejects all modifications fail-closed against deterministic vector", () => {
    const DETERMINISTIC_PUB_PEM =
      "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtabc3upzSVxgp1eFixylwAlOWPGPgCWT0vTpQ0NHk6s=\n-----END PUBLIC KEY-----\n";
    const EXPECTED_KEY_ID =
      "ed25519-spki-sha256:3f2d96e255f7d7ddc60cdfe0e3cf678eb7d76266e83c748de4e5c15222989445";
    const EXPECTED_CANONICAL_PAYLOAD =
      '{"auditName":"ASCII DETERMINISTIC VECTOR TEST","commitHead":"a85622736e817be920d3088b1da189b61a71a40e","context":{"branch":"main","repositoryCanonical":"C:\\\\Projects\\\\Buholex-rev\\\\WebBuholex","signerRole":"TECHNICAL_AUDITOR"},"dictamen":"DETERMINISTIC_VECTOR_VERIFIED","documentSha256":"08226efe81cb9e6d58dd0dd4166212b4b5d8dfd082b464188d21eb272814c359","executionAuthority":"NONE_AUDIT_ONLY","issuedAt":"2026-11-18T12:00:00.000Z","keyId":"ed25519-spki-sha256:3f2d96e255f7d7ddc60cdfe0e3cf678eb7d76266e83c748de4e5c15222989445","phaseId":"SIG-03-A10.12.7-U3-A1-VECTOR-1","purpose":"TECHNICAL_AUDIT_REPORT_SIGNATURE","schemaVersion":"buholex-audit-sig-v1.1"}';
    const EXPECTED_SIG_HEX =
      "f99da5c175565606fafe9386d64b55a68e9331f22416d4fbfdeedfd31f2ba7a5b702337cb1d58a804ca837f5164eb384f6683bb6668d436afcf40b6251b61c0d";

    const validEnvelope: TechnicalAuditSignatureEnvelope = {
      schemaVersion: "buholex-audit-sig-v1.1",
      purpose: "TECHNICAL_AUDIT_REPORT_SIGNATURE",
      executionAuthority: "NONE_AUDIT_ONLY",
      algorithm: "Ed25519",
      digestAlgorithm: "SHA-256",
      keyId: EXPECTED_KEY_ID,
      canonicalPayloadJson: EXPECTED_CANONICAL_PAYLOAD,
      signatureHex: EXPECTED_SIG_HEX,
    };

    const validDoc: TechnicalAuditDocument = {
      phaseId: "SIG-03-A10.12.7-U3-A1-VECTOR-1",
      auditName: "ASCII DETERMINISTIC VECTOR TEST",
      dictamen: "DETERMINISTIC_VECTOR_VERIFIED",
      commitHead: "a85622736e817be920d3088b1da189b61a71a40e",
      issuedAt: "2026-11-18T12:00:00.000Z",
      documentContent: "ASCII Document Content for Deterministic Test Vector 1",
    };

    // 1. Alteración de contenido de documento -> DOCUMENT_DIGEST_MISMATCH
    const tamperedDoc = { ...validDoc, documentContent: "Altered document content" };
    const resDocTamper = verifyAuditSignature({
      envelope: validEnvelope,
      document: tamperedDoc,
      publicKey: DETERMINISTIC_PUB_PEM,
    });
    expect(resDocTamper.valid).toBe(false);
    if (!resDocTamper.valid) {
      expect(resDocTamper.diagnosticCode).toBe("DOCUMENT_DIGEST_MISMATCH");
    }

    // 2. Alteración de firma -> SIGNATURE_VERIFICATION_FAILED
    const tamperedSig = "0".repeat(128);
    const resSigTamper = verifyAuditSignature({
      envelope: { ...validEnvelope, signatureHex: tamperedSig },
      document: validDoc,
      publicKey: DETERMINISTIC_PUB_PEM,
    });
    expect(resSigTamper.valid).toBe(false);
    if (!resSigTamper.valid) {
      expect(resSigTamper.diagnosticCode).toBe("SIGNATURE_VERIFICATION_FAILED");
    }

    // 3. keyId incorrecto en envelope -> KEY_ID_MISMATCH
    const otherKeyId = "ed25519-spki-sha256:0000000000000000000000000000000000000000000000000000000000000000";
    const resKeyMismatch = verifyAuditSignature({
      envelope: { ...validEnvelope, keyId: otherKeyId },
      document: validDoc,
      publicKey: DETERMINISTIC_PUB_PEM,
    });
    expect(resKeyMismatch.valid).toBe(false);
    if (!resKeyMismatch.valid) {
      expect(resKeyMismatch.diagnosticCode).toBe("KEY_ID_MISMATCH");
    }

    // 4. Alteración de schemaVersion en payload -> CANONICAL_PAYLOAD_INVALID
    const badVersionPayload = EXPECTED_CANONICAL_PAYLOAD.replace("buholex-audit-sig-v1.1", "buholex-audit-sig-v2.0");
    const resBadVer = verifyAuditSignature({
      envelope: { ...validEnvelope, canonicalPayloadJson: badVersionPayload },
      document: validDoc,
      publicKey: DETERMINISTIC_PUB_PEM,
    });
    expect(resBadVer.valid).toBe(false);
    if (!resBadVer.valid) {
      expect(resBadVer.diagnosticCode).toBe("CANONICAL_PAYLOAD_INVALID");
    }

    // 5. Alteración de executionAuthority en payload -> CANONICAL_PAYLOAD_INVALID
    const badAuthPayload = EXPECTED_CANONICAL_PAYLOAD.replace("NONE_AUDIT_ONLY", "FULL_OPERATOR");
    const resBadAuth = verifyAuditSignature({
      envelope: { ...validEnvelope, canonicalPayloadJson: badAuthPayload },
      document: validDoc,
      publicKey: DETERMINISTIC_PUB_PEM,
    });
    expect(resBadAuth.valid).toBe(false);
    if (!resBadAuth.valid) {
      expect(resBadAuth.diagnosticCode).toBe("CANONICAL_PAYLOAD_INVALID");
    }

    // 6. Alteración de purpose en payload -> CANONICAL_PAYLOAD_INVALID
    const badPurposePayload = EXPECTED_CANONICAL_PAYLOAD.replace("TECHNICAL_AUDIT_REPORT_SIGNATURE", "OPERATIONAL_SIGNATURE");
    const resBadPurpose = verifyAuditSignature({
      envelope: { ...validEnvelope, canonicalPayloadJson: badPurposePayload },
      document: validDoc,
      publicKey: DETERMINISTIC_PUB_PEM,
    });
    expect(resBadPurpose.valid).toBe(false);
    if (!resBadPurpose.valid) {
      expect(resBadPurpose.diagnosticCode).toBe("CANONICAL_PAYLOAD_INVALID");
    }

    // 7. Alteración de espaciado en payload canónico -> CANONICAL_SERIALIZATION_MISMATCH
    const spacedPayload = EXPECTED_CANONICAL_PAYLOAD.replace('{"auditName":', '{ "auditName": ');
    const resSpaced = verifyAuditSignature({
      envelope: { ...validEnvelope, canonicalPayloadJson: spacedPayload },
      document: validDoc,
      publicKey: DETERMINISTIC_PUB_PEM,
    });
    expect(resSpaced.valid).toBe(false);
    if (!resSpaced.valid) {
      expect(resSpaced.diagnosticCode).toBe("CANONICAL_SERIALIZATION_MISMATCH");
    }

    // 8. Reordenamiento de claves en payload canónico -> CANONICAL_SERIALIZATION_MISMATCH
    const parsedObj = JSON.parse(EXPECTED_CANONICAL_PAYLOAD) as Record<string, unknown>;
    // Put schemaVersion first instead of auditName
    const reordered: Record<string, unknown> = {
      schemaVersion: parsedObj.schemaVersion,
      ...parsedObj,
    };
    const reorderedJson = JSON.stringify(reordered);
    const resReordered = verifyAuditSignature({
      envelope: { ...validEnvelope, canonicalPayloadJson: reorderedJson },
      document: validDoc,
      publicKey: DETERMINISTIC_PUB_PEM,
    });
    expect(resReordered.valid).toBe(false);
    if (!resReordered.valid) {
      expect(resReordered.diagnosticCode).toBe("CANONICAL_SERIALIZATION_MISMATCH");
    }
  });
});
