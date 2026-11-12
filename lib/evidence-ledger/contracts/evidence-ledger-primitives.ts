/**
 * PURE EVIDENCE LEDGER PRIMITIVES
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-C1
 *
 * Production-safe, zero-I/O pure constants, schemas, types, and deterministic
 * state-machine/hashing helpers shared by the durable evidence ledger contracts
 * and test helpers without any dependency on test harnesses, filesystem,
 * network, PostgreSQL, or Docker execution.
 */

import crypto from "node:crypto";
import { z } from "zod";

export const EXPECTED_DOCKER_CONTEXT = "desktop-linux" as const;
export const EXPECTED_DOCKER_ENDPOINT = "npipe:////./pipe/dockerDesktopLinuxEngine" as const;

export const AUTHORIZATION_SCHEMA_VERSION = "2.0" as const;

export const AUTHORIZED_OPERATION_TYPES = [
  "CREATE_VOLUME",
  "RUN_CONTAINER",
  "STOP_CONTAINER",
  "REMOVE_CONTAINER",
  "REMOVE_VOLUME",
  "PURGE_SECRETS",
] as const;

export type AuthorizedOperationType = (typeof AUTHORIZED_OPERATION_TYPES)[number];

export const DISPATCH_CLAIM_STATUSES = [
  "UNCLAIMED",
  "CLAIMED",
  "DISPATCH_BOUNDARY_ENTERED",
  "OUTCOME_UNKNOWN",
  "SUCCEEDED",
  "FAILED_CONFIRMED",
  "BLOCKED",
] as const;

export type DispatchClaimStatus = (typeof DISPATCH_CLAIM_STATUSES)[number];

export interface AuthorizationSessionGrantPayload {
  readonly schemaVersion: typeof AUTHORIZATION_SCHEMA_VERSION;
  readonly ticketId: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly operatorIdentity: string;
  readonly targetDaemonServerId: string;
  readonly targetDockerContext: typeof EXPECTED_DOCKER_CONTEXT;
  readonly targetDockerEndpoint: typeof EXPECTED_DOCKER_ENDPOINT;
  readonly targetImmutableImageDigest: string;
  readonly targetHostIp: "127.0.0.1";
  readonly targetHostPort: 5433;
  readonly targetDatabaseName: "buholex_evidence_disposable_test";
  readonly permittedOperations: readonly AuthorizedOperationType[];
  readonly issuedAt: string;
  readonly provisioningExpiresAt: string;
  readonly cleanupGracePeriodExpiresAt: string;
  readonly sessionNonce: string;
}

export const authorizationSessionGrantPayloadSchema: z.ZodType<AuthorizationSessionGrantPayload> = z
  .object({
    schemaVersion: z.literal(AUTHORIZATION_SCHEMA_VERSION),
    ticketId: z.string().uuid(),
    sessionId: z.string().uuid(),
    runId: z
      .string()
      .regex(
        /^[a-z0-9][a-z0-9_-]{7,63}$/i,
        "runId must be 8-64 alphanumeric characters (hyphens and underscores allowed)"
      ),
    operatorIdentity: z
      .string()
      .min(3)
      .max(128)
      .regex(/^[a-zA-Z0-9_.:@-]+$/, "operatorIdentity contains invalid characters"),
    targetDaemonServerId: z
      .string()
      .min(8)
      .max(128)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{7,127}$/, "targetDaemonServerId format invalid"),
    targetDockerContext: z.literal(EXPECTED_DOCKER_CONTEXT),
    targetDockerEndpoint: z.literal(EXPECTED_DOCKER_ENDPOINT),
    targetImmutableImageDigest: z
      .string()
      .regex(/^sha256:[a-fA-F0-9]{64}$/, "targetImmutableImageDigest must be sha256:<64-hex>"),
    targetHostIp: z.literal("127.0.0.1"),
    targetHostPort: z.literal(5433),
    targetDatabaseName: z.literal("buholex_evidence_disposable_test"),
    permittedOperations: z
      .array(z.enum(AUTHORIZED_OPERATION_TYPES))
      .min(1)
      .refine(
        (ops) => new Set(ops).size === ops.length,
        "Duplicate operation types in permittedOperations are rejected"
      ),
    issuedAt: z.string().datetime({ offset: true }),
    provisioningExpiresAt: z.string().datetime({ offset: true }),
    cleanupGracePeriodExpiresAt: z.string().datetime({ offset: true }),
    sessionNonce: z
      .string()
      .min(32)
      .max(128)
      .regex(/^[a-fA-F0-9]+$/, "sessionNonce must be hex string (min 32 chars)"),
  })
  .strict();

export const signedAuthorizationSessionGrantSchema = z
  .object({
    payloadJson: z.string().min(1),
    keyId: z.string().min(8).max(128).regex(/^[a-zA-Z0-9_-]+$/),
    signatureHex: z
      .string()
      .length(128, "signatureHex must be exactly 128 hex characters (64 bytes for Ed25519)")
      .regex(/^[a-fA-F0-9]{128}$/, "signatureHex must be valid hex"),
  })
  .strict();

export type SignedAuthorizationSessionGrant = z.infer<
  typeof signedAuthorizationSessionGrantSchema
>;

export interface VerifiedAuthorizationSession {
  readonly grant: Readonly<AuthorizationSessionGrantPayload>;
  readonly keyId: string;
  readonly verifiedAt: string;
  readonly isProvisioningValid: boolean;
  readonly isCleanupValid: boolean;
  readonly isRevoked: boolean;
}

export function computeIdempotencyKey(
  sessionId: string,
  operationType: AuthorizedOperationType,
  resourceGeneration: number,
  targetResourceIdentity: string
): string {
  const input = `${sessionId}:${operationType}:${resourceGeneration}:${targetResourceIdentity}`;
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

const VALID_CLAIM_TRANSITIONS: Readonly<
  Record<DispatchClaimStatus, readonly DispatchClaimStatus[]>
> = {
  UNCLAIMED: ["CLAIMED"],
  CLAIMED: ["DISPATCH_BOUNDARY_ENTERED", "FAILED_CONFIRMED", "BLOCKED"],
  DISPATCH_BOUNDARY_ENTERED: [
    "SUCCEEDED",
    "FAILED_CONFIRMED",
    "OUTCOME_UNKNOWN",
    "BLOCKED",
  ],
  OUTCOME_UNKNOWN: ["BLOCKED"], // Critical safety: unknown outcome can ONLY transition to BLOCKED!
  SUCCEEDED: [], // Terminal success for this individual claim
  FAILED_CONFIRMED: [], // Terminal failure for this individual claim
  BLOCKED: [], // Terminal safety latch
};

export function canTransitionClaimStatus(
  fromStatus: DispatchClaimStatus,
  toStatus: DispatchClaimStatus
): boolean {
  const allowed = VALID_CLAIM_TRANSITIONS[fromStatus];
  return allowed.includes(toStatus);
}
