/**
 * TEST HARNESS & TEST KEY GENERATION HELPERS FOR TECHNICAL AUDIT SIGNER
 *
 * TASK: SIG-03-A10.12.7-U3-A1 — MECHANICAL RELOCATION OF TECHNICAL AUDIT SIGNER CORE
 *
 * Provides synthetic, ephemeral in-memory test keypair generation and re-exports
 * the relocated cryptographic engine from lib/technical-audit/technical-audit-signer
 * for backward compatibility across existing test suites.
 *
 * ALL FUNCTIONS IN THIS MODULE ARE EXCLUSIVELY FOR TEST ENVIRONMENTS.
 * NEVER USE IN PRODUCTION OPERATIONS.
 */

import crypto from "node:crypto";
import {
  derivePublicKeyId,
} from "../../lib/technical-audit/technical-audit-signer";

export * from "../../lib/technical-audit/technical-audit-signer";

// =========================================================================
// TEST KEY GENERATION HELPER (EPHEMERAL / SYNTHETIC ONLY)
// =========================================================================

export interface EphemeralTestKeyPair {
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
  readonly publicKey: crypto.KeyObject;
  readonly privateKey: crypto.KeyObject;
}

/**
 * Generates an ephemeral in-memory Ed25519 keypair for automated unit and security tests.
 *
 * WARNING:
 * STRICTLY FOR TESTING PURPOSES. NEVER USE FOR REAL PRODUCTION AUDIT SIGNING.
 * REAL OPERATOR PRIVATE KEYS MUST REMAIN EXTERNAL AND BE SUPPLIED INTERACTIVELY.
 */
export function generateEphemeralTestKeyPair(): EphemeralTestKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicPem = publicKey.export({ type: "spki", format: "pem" });
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });

  const publicKeyPem = typeof publicPem === "string" ? publicPem : publicPem.toString("utf8");
  const privateKeyPem = typeof privatePem === "string" ? privatePem : privatePem.toString("utf8");

  const keyId = derivePublicKeyId(publicKey);

  return {
    keyId,
    publicKeyPem,
    privateKeyPem,
    publicKey,
    privateKey,
  };
}
