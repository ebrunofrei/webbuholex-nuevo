/**
 * PROCESS BOOT IDENTITY & WORKER RUNTIME FOUNDATION
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I2-P1-R1
 *
 * Scoped, pure Node.js in-memory identity foundation for the future durable
 * Evidence Bridge process runtime. Establishes an immutable, module-instance
 * boot identity (ownerBootId) and validated worker identity resolver (workerId).
 *
 * ARCHITECTURAL INVARIANTS:
 * 1. PURE LOCAL IN-MEMORY IDENTITY: Zero external I/O, filesystem writes,
 *    network requests, PostgreSQL connections, Docker invocations, or OpenAI calls.
 * 2. MODULE-INSTANCE BOOT SINGLETON: One cryptographically random UUIDv4 is generated
 *    once per loaded module instance via `node:crypto.randomUUID()`.
 *    Repeated calls within that loaded module instance return the identical boot identity.
 *    No public setter, mutable exported state, or ability to replace/override it exists.
 *    Module-loading semantics: Singleton stability is bound to the Node.js module instance.
 *    Duplicate module evaluations (e.g. across multiple bundle entries, isolated worker
 *    threads, or vm contexts) generate independent identities. Future runtime composition
 *    must consume from a single canonical module resolution path. No globalThis registries
 *    are used to conceal module loading ambiguity.
 * 3. NO ENVIRONMENTAL OR PUBLIC HTTP DERIVATION: The boot ID is never derived from or
 *    overridden by environment variables, request payloads, Docker daemon IDs,
 *    database session IDs, hostname, or PID alone.
 * 4. FULL BOOT UUID IN CONSTRUCTED WORKER IDENTITY: Constructed worker identities
 *    incorporate the full 36-character UUIDv4 representation (never truncated),
 *    respecting physical varchar(128). UUIDv4 provides cryptographically strong
 *    probabilistic collision resistance, not mathematical impossibility of collision.
 *    Oversized identifiers (>128 chars) are strictly rejected without silent truncation.
 * 5. TRUSTED PROVENANCE & INTERNAL BOUNDARY: The resolver performs strict data shape
 *    validation. It does not and cannot prove caller identity or cryptographic provenance
 *    from payload property inspection. The calling runtime host is responsible for
 *    ensuring worker configuration originates from authorized internal orchestration,
 *    never forwarded directly from untrusted public HTTP input. No public HTTP adapter
 *    is exposed in this library module.
 * 6. SEPARATION OF CONCERNS & NO EXECUTION AUTHORITY: The exposed process identity
 *    bundle contains ONLY identity descriptors (`ownerBootId`, `workerId`, and minimal
 *    process metadata). It never contains `sessionId`, `daemonServerId`, operator grants,
 *    dispatch tokens, database credentials, or Docker endpoints, and confers ZERO
 *    execution authority. Durable ownership requires separate database registration
 *    and post-commit read-back verification (C2-I1).
 * 7. SERVERLESS SAFETY: The Evidence Bridge is designed for persistent worker processes,
 *    not ephemeral serverless handlers. Boot IDs are bound to the module instance lifetime
 *    and never survive restart. Automatic cross-process ownership transfer is prohibited.
 * 8. STRICT TYPE DISCIPLINE: Zero type assertions (as any, as unknown as, as never),
 *    compiler directives (@ts-ignore, @ts-expect-error), or linter suppressions.
 */

import crypto from "node:crypto";
import { z } from "zod";

export const PROCESS_RUNTIME_CONTRACT_VERSION = "P3-I2-C2-I2-P1-R3" as const;

export const WORKER_ID_MIN_LENGTH = 1 as const;
export const WORKER_ID_MAX_LENGTH = 128 as const;
export const DEFAULT_WORKER_PREFIX = "evidence-worker" as const;

/**
 * Canonical encoding structural segment separators and presence markers.
 * Used to ensure structured configuration tuples (prefix, bootId, slot?, token?)
 * map injectively to workerId strings without encoding ambiguity or segment impersonation.
 */
export const WORKER_IDENTITY_SEGMENT_BOOT = "b=" as const;
export const WORKER_IDENTITY_SEGMENT_SLOT = "s=" as const;
export const WORKER_IDENTITY_SEGMENT_TOKEN = "t=" as const;
export const WORKER_IDENTITY_SLOT_ABSENT = "noslot" as const;
export const WORKER_IDENTITY_SLOT_PRESENT_PREFIX = "slot:" as const;
export const WORKER_IDENTITY_TOKEN_ABSENT = "notok" as const;
export const WORKER_IDENTITY_TOKEN_PRESENT_PREFIX = "tok:" as const;

/**
 * Module-private immutable boot UUID generated once per loaded module instance.
 * Cryptographically random RFC 4122 version 4 UUID.
 */
const PROCESS_BOOT_ID: string = crypto.randomUUID();

/**
 * Module-private immutable ISO-8601 timestamp recorded at module initialization.
 */
const PROCESS_BOOT_TIMESTAMP_ISO: string = new Date().toISOString();

// Fail-early sanity check: verify internal invariant at module load time
if (!z.string().uuid().safeParse(PROCESS_BOOT_ID).success) {
  throw new Error("Internal invariant violation: PROCESS_BOOT_ID is not a valid UUID");
}

/**
 * Custom error class for process runtime identity validation and resolution failures.
 */
export class ProcessRuntimeIdentityError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`[${code}] ${message}`);
    this.name = "ProcessRuntimeIdentityError";
    this.code = code;
  }
}

/**
 * Strict schema for process boot identity (ownerBootId).
 * Enforces valid RFC 4122 version 4 UUID semantics.
 */
export const processBootIdSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    "bootId must be a valid RFC 4122 version 4 UUID"
  );

/**
 * Canonical schema for worker identity (workerId).
 * Enforces:
 * - String type
 * - Physical length between 1 and 128 characters (PostgreSQL varchar(128))
 * - Must contain at least one non-whitespace character
 * - No leading or trailing whitespace
 * - No ASCII control characters
 */
export const workerIdSchema = z
  .string()
  .min(WORKER_ID_MIN_LENGTH, "workerId must not be empty")
  .max(
    WORKER_ID_MAX_LENGTH,
    `workerId must not exceed ${WORKER_ID_MAX_LENGTH} characters`
  )
  .regex(/\S/, "workerId must contain non-whitespace characters")
  .refine((val) => val.trim() === val, {
    message: "workerId must not contain leading or trailing whitespace",
  })
  .refine((val) => !/[\u0000-\u001f\u007f]/.test(val), {
    message: "workerId must not contain control characters",
  });

/**
 * Strict canonical schema for worker prefix segment.
 * Prohibits colons and equals to eliminate delimiter collisions.
 */
export const workerPrefixSchema = z
  .string()
  .min(1, "workerPrefix must not be empty")
  .max(64, "workerPrefix must not exceed 64 characters")
  .regex(/^[a-zA-Z0-9_-]+$/, "workerPrefix contains invalid characters");

/**
 * Strict canonical schema for worker slot segment.
 * Enforces a finite, non-negative, safe integer (rejects NaN, Infinity, fractions, negative).
 */
export const workerSlotSchema = z
  .number()
  .int("workerSlot must be an integer")
  .nonnegative("workerSlot must be non-negative")
  .refine((n) => Number.isFinite(n) && Number.isSafeInteger(n), {
    message: "workerSlot must be a finite safe integer",
  });

/**
 * Strict canonical schema for worker instance token segment.
 * Prohibits colons and equals to eliminate delimiter collisions.
 */
export const instanceTokenSchema = z
  .string()
  .min(1, "instanceToken must not be empty")
  .max(64, "instanceToken must not exceed 64 characters")
  .regex(/^[a-zA-Z0-9_-]+$/, "instanceToken contains invalid characters");

/**
 * Strict schema for canonical worker identity components.
 * Validates each structured input component at the public encoder boundary.
 */
export const canonicalWorkerIdentityComponentsSchema = z
  .object({
    prefix: workerPrefixSchema,
    bootId: processBootIdSchema,
    workerSlot: workerSlotSchema.optional(),
    instanceToken: instanceTokenSchema.optional(),
  })
  .strict();

export type CanonicalWorkerIdentityComponents = z.infer<
  typeof canonicalWorkerIdentityComponentsSchema
>;

/**
 * Strict schema for trusted internal worker runtime configuration.
 * Validates structural data shape only; does not prove caller identity or authority.
 * Public external HTTP inputs must never be forwarded directly into this schema.
 */
export const trustedWorkerRuntimeConfigSchema = z
  .object({
    explicitWorkerId: workerIdSchema.optional(),
    workerPrefix: workerPrefixSchema.optional(),
    workerSlot: workerSlotSchema.optional(),
    instanceToken: instanceTokenSchema.optional(),
  })
  .strict();

export type TrustedWorkerRuntimeConfig = z.infer<
  typeof trustedWorkerRuntimeConfigSchema
>;

/**
 * Process identity metadata capturing non-authority process attributes.
 */
export interface ProcessIdentityMetadata {
  readonly pid: number;
  readonly platform: NodeJS.Platform;
  readonly nodeVersion: string;
  readonly bootTimestampIso: string;
}

/**
 * Minimal readonly public process identity bundle.
 * Conveys process and worker identity without bearing execution authority.
 */
export interface ProcessIdentityBundle {
  readonly ownerBootId: string;
  readonly workerId: string;
  readonly processMetadata: Readonly<ProcessIdentityMetadata>;
}

/**
 * Returns the immutable process boot identity (ownerBootId) for this loaded module instance.
 *
 * Guarantees:
 * - One unique UUIDv4 per loaded module instance.
 * - Repeated calls return the identical string reference.
 * - Cannot be replaced, mutated, or configured via environment/input.
 * - Module-instance scope: stable across calls within the same module evaluation.
 *   Separate processes or independent module evaluations will generate distinct boot IDs.
 */
export function getProcessBootId(): string {
  return PROCESS_BOOT_ID;
}

/**
 * Validates a candidate worker identifier against canonical constraints.
 * Throws ProcessRuntimeIdentityError if invalid. Never silently truncates.
 */
export function validateWorkerId(candidate: unknown): string {
  const result = workerIdSchema.safeParse(candidate);
  if (!result.success) {
    const detail = result.error.issues.map((i) => i.message).join("; ");
    throw new ProcessRuntimeIdentityError(
      "INVALID_WORKER_ID",
      `Worker identifier validation failed: ${detail}`
    );
  }
  return result.data;
}

/**
 * Safe validation result for worker identity.
 */
export type SafeWorkerValidationResult =
  | { readonly success: true; readonly data: string }
  | { readonly success: false; readonly error: ProcessRuntimeIdentityError };

/**
 * Safe validator for worker identifiers.
 */
export function safeValidateWorkerId(
  candidate: unknown
): SafeWorkerValidationResult {
  const result = workerIdSchema.safeParse(candidate);
  if (!result.success) {
    const detail = result.error.issues.map((i) => i.message).join("; ");
    return {
      success: false,
      error: new ProcessRuntimeIdentityError(
        "INVALID_WORKER_ID",
        `Worker identifier validation failed: ${detail}`
      ),
    };
  }
  return {
    success: true,
    data: result.data,
  };
}

/**
 * Encodes structured identity components into an unambiguous canonical workerId string.
 *
 * Public Input Boundary Validation:
 * - Validates all structured input components at its own boundary against canonical schemas:
 *   - `prefix`: must match canonical workerPrefix schema (1-64 chars, /^[a-zA-Z0-9_-]+$/)
 *   - `bootId`: must be a valid RFC 4122 version 4 UUID
 *   - `workerSlot`: when present, must be a finite, non-negative, safe integer (rejects NaN, Infinity, fractions, negative, unsafe)
 *   - `instanceToken`: when present, must match canonical instanceToken constraints (1-64 chars, /^[a-zA-Z0-9_-]+$/)
 * - Rejects non-object inputs, missing required fields, or unknown properties.
 *
 * Encoding format:
 *   `${prefix}:b=${bootId}:s=${slotSegment}:t=${tokenSegment}`
 * where:
 *   - prefix: alphanumeric identifier segment ([a-zA-Z0-9_-]+, strictly validated)
 *   - bootId: complete 36-character RFC 4122 UUIDv4
 *   - slotSegment: 'slot:<slot>' when present, 'noslot' when absent
 *   - tokenSegment: 'tok:<token>' when present, 'notok' when absent
 *
 * Unambiguous Encoding Guarantees:
 * - Injective: distinct structured configuration tuples (prefix, bootId, slot?, token?)
 *   cannot collapse into the same constructed identity string.
 * - Non-impersonation: tokens cannot impersonate slot components ('tok:...' vs 'slot:...').
 * - Presence distinction: absent slot ('noslot') is distinct from slot 0 ('slot:0');
 *   absent token ('notok') is distinct from token 'notok' ('tok:notok').
 * - Preserves complete UUIDv4 without truncation.
 * - Respects physical varchar(128) boundary; oversized combinations are strictly rejected.
 */
export function encodeCanonicalWorkerIdentity(
  components: unknown
): string {
  const parseResult = canonicalWorkerIdentityComponentsSchema.safeParse(components);
  if (!parseResult.success) {
    const detail = parseResult.error.issues.map((i) => i.message).join("; ");
    throw new ProcessRuntimeIdentityError(
      "INVALID_CANONICAL_COMPONENTS",
      `Canonical worker identity components failed validation: ${detail}`
    );
  }
  const validComponents = parseResult.data;

  const slotSegment =
    validComponents.workerSlot !== undefined
      ? `${WORKER_IDENTITY_SLOT_PRESENT_PREFIX}${validComponents.workerSlot}`
      : WORKER_IDENTITY_SLOT_ABSENT;

  const tokenSegment =
    validComponents.instanceToken !== undefined
      ? `${WORKER_IDENTITY_TOKEN_PRESENT_PREFIX}${validComponents.instanceToken}`
      : WORKER_IDENTITY_TOKEN_ABSENT;

  const candidate = `${validComponents.prefix}:${WORKER_IDENTITY_SEGMENT_BOOT}${validComponents.bootId}:${WORKER_IDENTITY_SEGMENT_SLOT}${slotSegment}:${WORKER_IDENTITY_SEGMENT_TOKEN}${tokenSegment}`;

  if (candidate.length > WORKER_ID_MAX_LENGTH) {
    throw new ProcessRuntimeIdentityError(
      "OVERSIZED_WORKER_ID",
      `Constructed workerId length (${candidate.length}) exceeds physical varchar(${WORKER_ID_MAX_LENGTH}) limit without silent truncation`
    );
  }

  return validateWorkerId(candidate);
}

/**
 * Resolves a stable, validated worker identity.
 *
 * Explicit Worker ID Precedence:
 * - When `explicitWorkerId` is provided by trusted internal configuration,
 *   it acts as an explicit host-supplied override, is validated against canonical varchar(128)
 *   constraints, and is returned directly. Other fields (prefix, slot, token) do NOT participate
 *   when this override is used. Mathematical injectivity is claimed specifically for the structured
 *   canonical encoder over valid component tuples, not across configurations with explicit overrides.
 *
 * Full Boot UUID & Unambiguous Encoding:
 * - When no explicit workerId is provided, a composite worker identity is resolved
 *   via `encodeCanonicalWorkerIdentity`, incorporating the complete 36-character UUIDv4
 *   boot identifier, distinct presence markers for slot and token, and unambiguous field boundaries:
 *     `${prefix}:b=${PROCESS_BOOT_ID}:s=${slotSegment}:t=${tokenSegment}`
 *   This guarantees that distinct configurations (e.g. slot 1 vs token 'slot-1') never collide.
 * - Note on Uniqueness: RFC 4122 UUIDv4 provides cryptographically strong probabilistic
 *   collision resistance, not a mathematical impossibility of collision.
 * - Concurrent Worker Instance Allocation: The default unparameterized worker identity is
 *   a singleton baseline for this loaded module instance. Assigning distinct identities
 *   to concurrent worker instances (e.g. allocating slots or instance tokens) belongs to
 *   the future worker-host orchestration.
 * - Provenance vs Shape Validation: This function validates configuration shape strictly.
 *   Shape validation does NOT prove caller authority or provenance; callers must ensure
 *   configuration originates from an authorized internal runtime context, not unvalidated
 *   public HTTP requests.
 * - Oversized identifiers (>128 chars) are strictly rejected with an error; never truncated.
 */
export function resolveWorkerIdentity(
  config?: unknown
): string {
  if (config === undefined) {
    return encodeCanonicalWorkerIdentity({
      prefix: DEFAULT_WORKER_PREFIX,
      bootId: PROCESS_BOOT_ID,
    });
  }

  const parseResult = trustedWorkerRuntimeConfigSchema.safeParse(config);
  if (!parseResult.success) {
    const detail = parseResult.error.issues.map((i) => i.message).join("; ");
    throw new ProcessRuntimeIdentityError(
      "INVALID_WORKER_CONFIG",
      `Trusted worker runtime config failed validation: ${detail}`
    );
  }
  const validatedConfig = parseResult.data;

  if (validatedConfig.explicitWorkerId !== undefined) {
    return validateWorkerId(validatedConfig.explicitWorkerId);
  }

  const prefix = validatedConfig.workerPrefix ?? DEFAULT_WORKER_PREFIX;

  return encodeCanonicalWorkerIdentity({
    prefix,
    bootId: PROCESS_BOOT_ID,
    workerSlot: validatedConfig.workerSlot,
    instanceToken: validatedConfig.instanceToken,
  });
}

/**
 * Returns a minimal, immutable process identity bundle.
 *
 * Contains:
 * - `ownerBootId`: immutable process boot UUIDv4
 * - `workerId`: resolved and validated worker identity
 * - `processMetadata`: non-authority runtime attributes (pid, platform, nodeVersion, bootTimestampIso)
 *
 * Guarantees:
 * - The returned bundle and metadata are frozen with Object.freeze.
 * - Conveys ZERO execution authority.
 * - Contains NO session, daemon, grant, token, Docker, or database authority fields.
 */
export function getProcessIdentityBundle(
  config?: unknown
): ProcessIdentityBundle {
  const workerId = resolveWorkerIdentity(config);

  const processMetadata: ProcessIdentityMetadata = Object.freeze({
    pid: process.pid,
    platform: process.platform,
    nodeVersion: process.version,
    bootTimestampIso: PROCESS_BOOT_TIMESTAMP_ISO,
  });

  return Object.freeze({
    ownerBootId: PROCESS_BOOT_ID,
    workerId,
    processMetadata,
  });
}
