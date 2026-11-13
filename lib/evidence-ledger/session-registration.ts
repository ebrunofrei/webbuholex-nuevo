/**
 * DURABLE SESSION OWNERSHIP REGISTRATION ADAPTER
 *
 * TASK: EVII-04-EVIDENCE-BRIDGE-P3-I2-C2-I1-R2
 *
 * Production adapter for registering durable session ownership in the isolated
 * PostgreSQL schema "evidence_dispatch_ledger".
 *
 * ARCHITECTURAL INVARIANTS:
 * 1. Single-connection transactional lifecycle via withEvidenceLedgerRuntimeRole.
 * 2. Dedicated NOLOGIN role demotion: SET LOCAL ROLE evidence_ledger_runtime.
 * 3. Strict canonical lock order:
 *      DAEMON anchor -> SESSION ownership -> (optional) CLAIM -> RELATED_RECORDS.
 * 4. Lock daemon anchor BEFORE session ownership insert to eliminate foreign-key
 *    FOR KEY SHARE -> FOR UPDATE deadlocks under concurrent same-daemon load.
 * 5. Fail-closed existing row validation: only a proven empty result permits new
 *    registration; malformed or multiple rows fail closed unconditionally.
 * 6. Observed INSERT proof: uses RETURNING to establish whether this transaction
 *    performed the insert vs hit an idempotent conflict.
 * 7. Public error redaction: no raw driver error objects or database credentials
 *    are ever exposed in returned results or nested causes.
 * 8. Two-stage verification: post-commit read-back verification outside the write
 *    transaction is mandatory before conferring execution authority eligibility.
 * 9. Authority separation: successful registration confers execution eligibility only;
 *    it does NOT authorize Docker execution, LLM message dispatch, or settlement.
 * 10. Fail-closed safety latch validation: latch query must return a proven zero-row
 *     result to establish absence; malformed shapes, unexpected multiple rows, or
 *     invalid row values fail closed and abort the transaction.
 */

import { sql } from "drizzle-orm";
import { z } from "zod";
import {
  withEvidenceLedgerRuntimeRole,
  type EvidenceLedgerRoleDatabaseScope,
  type EvidenceLedgerRoleTransactionScope,
} from "./client";
import {
  EVIDENCE_LEDGER_ISO_OFFSET_TIMESTAMP_REGEX,
} from "@/database/evidence-ledger/schema";
import {
  evaluateInitialSessionOwnershipRegistration,
  verifyInitialSessionOwnershipReadBack,
  type DurableHistoricalSessionOwnership,
  type DurableInitialOwnershipReadBackDecision,
  type DurableLockAcquisitionStep,
  type DurableSessionOwnershipRecord,
  type DurableSessionOwnershipRejectionCode,
} from "./contracts/durable-coordination-contract";

export const registerDurableEvidenceSessionInputSchema = z
  .object({
    daemonServerId: z
      .string()
      .min(8)
      .max(128)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{7,127}$/, "Invalid daemonServerId format"),
    sessionId: z.string().uuid("Invalid sessionId UUID"),
    ownerBootId: z.string().uuid("Invalid ownerBootId UUID"),
    workerId: z
      .string()
      .min(1)
      .max(128)
      .regex(/\S/, "workerId must be non-blank and at most 128 characters"),
    registeredAt: z
      .string()
      .regex(
        new RegExp(EVIDENCE_LEDGER_ISO_OFFSET_TIMESTAMP_REGEX),
        "registeredAt must be valid ISO-8601 with offset"
      )
      .optional(),
    registeredAtIso: z
      .string()
      .regex(
        new RegExp(EVIDENCE_LEDGER_ISO_OFFSET_TIMESTAMP_REGEX),
        "registeredAtIso must be valid ISO-8601 with offset"
      )
      .optional(),
  })
  .strict();

export type RegisterDurableEvidenceSessionInput = z.infer<
  typeof registerDurableEvidenceSessionInputSchema
>;

export type DurableSessionRegistrationOutcome =
  | "NEW_REGISTRATION_VERIFIED"
  | "IDEMPOTENT_EXISTING_VERIFIED"
  | "REJECTED_CONFLICT"
  | "REJECTED_LATCHED"
  | "UNKNOWN_OUTCOME";

export interface SafeSanitizedDiagnostic {
  readonly name: string;
  readonly message: string;
  readonly code?: string | undefined;
}

export type RegisterDurableEvidenceSessionResult =
  | {
      readonly outcome: "NEW_REGISTRATION_VERIFIED";
      readonly verifiedOwnership: DurableSessionOwnershipRecord;
      readonly readBackDecision: DurableInitialOwnershipReadBackDecision & {
        readonly status: "OWNERSHIP_COMMIT_READ_BACK_VERIFIED";
      };
      readonly executionAuthorityEligible: true;
    }
  | {
      readonly outcome: "IDEMPOTENT_EXISTING_VERIFIED";
      readonly verifiedOwnership: DurableSessionOwnershipRecord;
      readonly readBackDecision: DurableInitialOwnershipReadBackDecision & {
        readonly status: "OWNERSHIP_COMMIT_READ_BACK_VERIFIED";
      };
      readonly executionAuthorityEligible: true;
    }
  | {
      readonly outcome: "REJECTED_CONFLICT";
      readonly code: DurableSessionOwnershipRejectionCode;
      readonly detail: string;
      readonly executionAuthorityEligible: false;
      readonly historicalOwnership: DurableHistoricalSessionOwnership | null;
    }
  | {
      readonly outcome: "REJECTED_LATCHED";
      readonly code: "SESSION_LATCHED";
      readonly detail: string;
      readonly executionAuthorityEligible: false;
      readonly historicalOwnership: null;
    }
  | {
      readonly outcome: "UNKNOWN_OUTCOME";
      readonly code:
        | "OWNERSHIP_READ_BACK_UNAVAILABLE_OR_UNKNOWN"
        | "TRANSACTION_TRANSPORT_UNCERTAIN";
      readonly detail: string;
      readonly executionAuthorityEligible: false;
      readonly historicalOwnership: null;
      readonly cause?: SafeSanitizedDiagnostic | undefined;
    };

const sessionOwnershipRowSchema = z.object({
  session_id: z.string().uuid(),
  daemon_server_id: z.string().min(8).max(128),
  owner_boot_id: z.string().uuid(),
  worker_id: z.string().min(1).max(128),
  registered_at: z.union([z.date(), z.string()]),
  registered_at_iso: z.string(),
});

function sanitizeErrorMessage(msg: string): string {
  return msg
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[REDACTED_DATABASE_URL]")
    .replace(/(?:password|passwd|pwd)\s*=\s*[^\s,;&]+/gi, "password=[REDACTED]")
    .replace(/:\/\/([^:\s]+):([^@\s]+)@/g, "://$1:[REDACTED]@");
}

function sanitizeErrorDiagnostic(err: unknown): SafeSanitizedDiagnostic | undefined {
  if (err === null || err === undefined) {
    return undefined;
  }
  const name =
    err instanceof Error && typeof err.name === "string"
      ? sanitizeErrorMessage(err.name)
      : "Error";
  const rawMsg = err instanceof Error ? err.message : String(err);
  const message = sanitizeErrorMessage(rawMsg);
  const rawCode =
    err !== null && typeof err === "object" && "code" in err
      ? Reflect.get(err, "code")
      : undefined;
  const code =
    typeof rawCode === "string" || typeof rawCode === "number"
      ? sanitizeErrorMessage(String(rawCode))
      : undefined;

  return {
    name,
    message,
    ...(code !== undefined ? { code } : {}),
  };
}

function extractRows(result: unknown): readonly unknown[] | null {
  if (Array.isArray(result)) {
    return result;
  }
  if (result !== null && typeof result === "object" && "rows" in result) {
    const candidate = Reflect.get(result, "rows");
    if (Array.isArray(candidate)) {
      return candidate;
    }
  }
  return null;
}

class RegistrationAbortError extends Error {
  readonly rejection:
    | {
        readonly outcome: "REJECTED_CONFLICT";
        readonly code: DurableSessionOwnershipRejectionCode;
        readonly detail: string;
        readonly executionAuthorityEligible: false;
        readonly historicalOwnership: DurableHistoricalSessionOwnership | null;
      }
    | {
        readonly outcome: "REJECTED_LATCHED";
        readonly code: "SESSION_LATCHED";
        readonly detail: string;
        readonly executionAuthorityEligible: false;
        readonly historicalOwnership: null;
      };

  constructor(rejection: RegistrationAbortError["rejection"]) {
    super(rejection.detail);
    this.name = "RegistrationAbortError";
    this.rejection = rejection;
  }
}

const sessionSafetyLatchRowSchema = z.object({
  session_id: z.string().uuid(),
  triggering_claim_id: z.string().uuid().nullable().optional(),
  reason: z.string().min(1).max(64),
  latched_at: z.union([z.date(), z.string()]),
  latched_at_iso: z.string(),
  permanent: z.literal(true),
});

/**
 * Validates session safety latch absence with strict fail-closed semantics.
 * - Zero rows: Latch absence established for transaction snapshot.
 * - One valid row: Rejects with REJECTED_LATCHED / SESSION_LATCHED.
 * - Non-array or malformed shape: Fails closed with REJECTED_CONFLICT / MALFORMED_OWNERSHIP_RECORD.
 * - Unexpected multiple rows: Fails closed with REJECTED_CONFLICT / SESSION_OWNERSHIP_CONFLICT.
 * - One row with invalid values: Fails closed with REJECTED_CONFLICT / MALFORMED_OWNERSHIP_RECORD.
 */
async function assertSessionSafetyLatchAbsent(
  tx: EvidenceLedgerRoleTransactionScope,
  sessionId: string
): Promise<void> {
  const latchRaw = await tx.execute(sql`
    SELECT
      "session_id",
      "triggering_claim_id",
      "reason",
      "latched_at",
      "latched_at_iso",
      "permanent"
    FROM "evidence_dispatch_ledger"."evidence_session_safety_latches"
    WHERE "session_id" = ${sessionId}::uuid
  `);

  const latchRows = extractRows(latchRaw);
  if (latchRows === null) {
    throw new RegistrationAbortError({
      outcome: "REJECTED_CONFLICT",
      code: "MALFORMED_OWNERSHIP_RECORD",
      detail: `Session safety latch query for session ${sessionId} returned unrecognized result shape`,
      executionAuthorityEligible: false,
      historicalOwnership: null,
    });
  }

  if (latchRows.length > 1) {
    throw new RegistrationAbortError({
      outcome: "REJECTED_CONFLICT",
      code: "SESSION_OWNERSHIP_CONFLICT",
      detail: `Unexpected multiple safety latch rows (${latchRows.length}) returned for session ${sessionId}`,
      executionAuthorityEligible: false,
      historicalOwnership: null,
    });
  }

  if (latchRows.length === 1) {
    const parseResult = sessionSafetyLatchRowSchema.safeParse(latchRows[0]);
    if (!parseResult.success) {
      throw new RegistrationAbortError({
        outcome: "REJECTED_CONFLICT",
        code: "MALFORMED_OWNERSHIP_RECORD",
        detail: `Session safety latch row for session ${sessionId} failed schema validation: ${parseResult.error.issues.map((i) => i.message).join(", ")}`,
        executionAuthorityEligible: false,
        historicalOwnership: null,
      });
    }

    if (parseResult.data.session_id !== sessionId) {
      throw new RegistrationAbortError({
        outcome: "REJECTED_CONFLICT",
        code: "MALFORMED_OWNERSHIP_RECORD",
        detail: `Session safety latch row returned session_id ${parseResult.data.session_id} differing from requested ${sessionId}`,
        executionAuthorityEligible: false,
        historicalOwnership: null,
      });
    }

    throw new RegistrationAbortError({
      outcome: "REJECTED_LATCHED",
      code: "SESSION_LATCHED",
      detail: `Session ${sessionId} is permanently latched`,
      executionAuthorityEligible: false,
      historicalOwnership: null,
    });
  }

  // Exactly zero rows: latch absence established for this transaction snapshot
}

/**
 * Registers durable evidence session ownership in PostgreSQL with strict
 * idempotency, conflict detection, lock ordering, insert outcome proof,
 * and post-commit read-back.
 */
export async function registerDurableEvidenceSession<
  TTx extends EvidenceLedgerRoleTransactionScope = EvidenceLedgerRoleTransactionScope,
>(
  db: EvidenceLedgerRoleDatabaseScope<TTx>,
  input: RegisterDurableEvidenceSessionInput
): Promise<RegisterDurableEvidenceSessionResult> {
  // 1. Validate caller input against strict schema
  const parsedInput = registerDurableEvidenceSessionInputSchema.safeParse(input);
  if (!parsedInput.success) {
    return {
      outcome: "REJECTED_CONFLICT",
      code: "MALFORMED_OWNERSHIP_RECORD",
      detail: sanitizeErrorMessage(
        `Session registration input failed strict schema validation: ${parsedInput.error.message}`
      ),
      executionAuthorityEligible: false,
      historicalOwnership: null,
    };
  }

  const validatedInput = parsedInput.data;

  // Resolve ISO timestamp fidelity
  let resolvedIso = validatedInput.registeredAtIso ?? validatedInput.registeredAt;
  if (
    validatedInput.registeredAt !== undefined &&
    validatedInput.registeredAtIso !== undefined &&
    validatedInput.registeredAt !== validatedInput.registeredAtIso
  ) {
    return {
      outcome: "REJECTED_CONFLICT",
      code: "MALFORMED_OWNERSHIP_RECORD",
      detail: "registeredAt and registeredAtIso timestamps conflict",
      executionAuthorityEligible: false,
      historicalOwnership: null,
    };
  }
  if (resolvedIso === undefined) {
    resolvedIso = new Date().toISOString();
  }

  // 2. Transactional Write Phase via withEvidenceLedgerRuntimeRole
  let writePhaseResult:
    | {
        readonly kind: "SUCCESS";
        readonly protocol: "NEW" | "IDEMPOTENT";
        readonly pendingRecord: DurableSessionOwnershipRecord;
      }
    | {
        readonly kind: "REJECTED";
        readonly rejection:
          | {
              readonly outcome: "REJECTED_CONFLICT";
              readonly code: DurableSessionOwnershipRejectionCode;
              readonly detail: string;
              readonly executionAuthorityEligible: false;
              readonly historicalOwnership: DurableHistoricalSessionOwnership | null;
            }
          | {
              readonly outcome: "REJECTED_LATCHED";
              readonly code: "SESSION_LATCHED";
              readonly detail: string;
              readonly executionAuthorityEligible: false;
              readonly historicalOwnership: null;
            };
      }
    | {
        readonly kind: "TRANSPORT_ERROR";
        readonly error: unknown;
      };

  try {
    const txSuccess = await withEvidenceLedgerRuntimeRole(db, async (tx) => {
      // Step 2a: Ensure daemon coordination anchor exists (idempotent insert)
      const anchorDate = new Date();
      const anchorIso = anchorDate.toISOString();
      await tx.execute(sql`
        INSERT INTO "evidence_dispatch_ledger"."evidence_daemon_anchors" (
          "daemon_server_id",
          "created_at",
          "created_at_iso"
        ) VALUES (
          ${validatedInput.daemonServerId}::varchar(128),
          ${anchorDate},
          ${anchorIso}
        ) ON CONFLICT ("daemon_server_id") DO NOTHING
      `);

      // Step 2b: Acquire restricted daemon registration lock BEFORE session insertion
      // (Enforces FOR UPDATE on anchor to prevent FK FOR KEY SHARE -> FOR UPDATE deadlock)
      await tx.execute(sql`
        SELECT "evidence_dispatch_ledger"."lock_daemon_anchor_for_session_registration"(
          ${validatedInput.daemonServerId}::varchar(128)
        )
      `);

      // Step 2c: Inspect existing session ownership row under daemon lock
      const existingRaw = await tx.execute(sql`
        SELECT
          "session_id",
          "daemon_server_id",
          "owner_boot_id",
          "worker_id",
          "registered_at",
          "registered_at_iso"
        FROM "evidence_dispatch_ledger"."evidence_session_ownership"
        WHERE "session_id" = ${validatedInput.sessionId}::uuid
      `);

      const existingRows = extractRows(existingRaw);
      if (existingRows === null) {
        // State E: SQL result shape is invalid or cannot be interpreted -> MUST fail closed!
        throw new RegistrationAbortError({
          outcome: "REJECTED_CONFLICT",
          code: "MALFORMED_OWNERSHIP_RECORD",
          detail: `SQL result shape for session ${validatedInput.sessionId} is invalid or cannot be interpreted`,
          executionAuthorityEligible: false,
          historicalOwnership: null,
        });
      }

      // Fail-closed validation of existing rows:
      // State D: Unexpected multiple rows
      if (existingRows.length > 1) {
        throw new RegistrationAbortError({
          outcome: "REJECTED_CONFLICT",
          code: "SESSION_OWNERSHIP_CONFLICT",
          detail: `Unexpected multiple session ownership rows found for session ${validatedInput.sessionId}`,
          executionAuthorityEligible: false,
          historicalOwnership: null,
        });
      }

      // State B & C: Row exists
      if (existingRows.length === 1) {
        const rawRow = existingRows[0];
        const parsedExisting = sessionOwnershipRowSchema.safeParse(rawRow);
        if (!parsedExisting.success) {
          // State C: Row exists but is malformed -> MUST fail closed!
          throw new RegistrationAbortError({
            outcome: "REJECTED_CONFLICT",
            code: "MALFORMED_OWNERSHIP_RECORD",
            detail: `Existing session ownership row for ${validatedInput.sessionId} is malformed`,
            executionAuthorityEligible: false,
            historicalOwnership: null,
          });
        }

        // State B: Exactly one valid row -> evaluate immutable invariants
        const existing = parsedExisting.data;

        // Verify daemon binding
        if (existing.daemon_server_id !== validatedInput.daemonServerId) {
          throw new RegistrationAbortError({
            outcome: "REJECTED_CONFLICT",
            code: "SESSION_OWNERSHIP_CONFLICT",
            detail: `Session ${validatedInput.sessionId} already registered under a different daemon (${existing.daemon_server_id})`,
            executionAuthorityEligible: false,
            historicalOwnership: null,
          });
        }

        // Verify owner boot binding
        if (existing.owner_boot_id !== validatedInput.ownerBootId) {
          const historical: DurableHistoricalSessionOwnership = {
            sessionId: existing.session_id,
            daemonServerId: existing.daemon_server_id,
            historicalOwnerBootId: existing.owner_boot_id,
            currentProcessBootId: validatedInput.ownerBootId,
            registeredAt: existing.registered_at_iso,
            authorityMode: "RECOVERY_AND_AUDIT_ONLY",
            executionAuthorityPermitted: false,
            automaticReacquisitionPermitted: false,
          };
          throw new RegistrationAbortError({
            outcome: "REJECTED_CONFLICT",
            code: "OWNERSHIP_TRANSFER_PROHIBITED",
            detail: `Session ${validatedInput.sessionId} is immutably owned by boot ${existing.owner_boot_id}; transfer to boot ${validatedInput.ownerBootId} is prohibited`,
            executionAuthorityEligible: false,
            historicalOwnership: historical,
          });
        }

        // Verify worker binding
        if (existing.worker_id !== validatedInput.workerId) {
          throw new RegistrationAbortError({
            outcome: "REJECTED_CONFLICT",
            code: "SESSION_OWNERSHIP_CONFLICT",
            detail: `Session ${validatedInput.sessionId} registered for the same boot with a different worker (${existing.worker_id} vs ${validatedInput.workerId})`,
            executionAuthorityEligible: false,
            historicalOwnership: null,
          });
        }

        // Exact idempotent retry: lock and verify canonical daemon and session binding
        await tx.execute(sql`
          SELECT "evidence_dispatch_ledger"."lock_daemon_and_session"(
            ${validatedInput.daemonServerId}::varchar(128),
            ${validatedInput.sessionId}::uuid,
            ${validatedInput.ownerBootId}::uuid
          )
        `);

        // Check safety latch (fail-closed)
        await assertSessionSafetyLatchAbsent(tx, validatedInput.sessionId);

        // Preserve original timestamps without mutation
        const existingRecord: DurableSessionOwnershipRecord = {
          sessionId: existing.session_id,
          daemonServerId: existing.daemon_server_id,
          ownerBootId: existing.owner_boot_id,
          workerId: existing.worker_id,
          registeredAt: existing.registered_at_iso,
          commitVerification: "COMMIT_UNVERIFIED",
          immutableOwnership: true,
          implicitTransferPermitted: false,
        };

        return {
          protocol: "IDEMPOTENT" as const,
          pendingRecord: existingRecord,
        };
      }

      // State A: existingRows.length === 0 -> Only this path permits new registration!
      const lockSteps: readonly DurableLockAcquisitionStep[] = [
        {
          level: "DAEMON",
          targetIdentity: validatedInput.daemonServerId,
        },
        {
          level: "SESSION",
          targetIdentity: validatedInput.sessionId,
          sessionAnchorKind:
            "INITIAL_SESSION_OWNERSHIP_UNIQUE_INSERT_UNDER_DAEMON_ANCHOR",
        },
      ];

      const stageDecision = evaluateInitialSessionOwnershipRegistration({
        sessionId: validatedInput.sessionId,
        daemonServerId: validatedInput.daemonServerId,
        ownerBootId: validatedInput.ownerBootId,
        workerId: validatedInput.workerId,
        registeredAt: resolvedIso,
        existingOwnershipUnderDaemonLock: null,
        sessionLatch: null,
        lockSteps,
      });

      if (!stageDecision.accepted) {
        throw new RegistrationAbortError({
          outcome: "REJECTED_CONFLICT",
          code: stageDecision.code,
          detail: stageDecision.detail,
          executionAuthorityEligible: false,
          historicalOwnership: stageDecision.historicalOwnership,
        });
      }

      // Step 2d: Insert immutable session ownership row with RETURNING proof
      const sessionDate = new Date(resolvedIso);
      const insertRaw = await tx.execute(sql`
        INSERT INTO "evidence_dispatch_ledger"."evidence_session_ownership" (
          "session_id",
          "daemon_server_id",
          "owner_boot_id",
          "worker_id",
          "registered_at",
          "registered_at_iso"
        ) VALUES (
          ${validatedInput.sessionId}::uuid,
          ${validatedInput.daemonServerId}::varchar(128),
          ${validatedInput.ownerBootId}::uuid,
          ${validatedInput.workerId}::varchar(128),
          ${sessionDate},
          ${resolvedIso}
        ) ON CONFLICT ("session_id") DO NOTHING
        RETURNING
          "session_id",
          "daemon_server_id",
          "owner_boot_id",
          "worker_id",
          "registered_at",
          "registered_at_iso"
      `);

      const insertedRows = extractRows(insertRaw);
      if (insertedRows === null) {
        throw new RegistrationAbortError({
          outcome: "REJECTED_CONFLICT",
          code: "MALFORMED_OWNERSHIP_RECORD",
          detail: `SQL result shape for session ${validatedInput.sessionId} insert is invalid`,
          executionAuthorityEligible: false,
          historicalOwnership: null,
        });
      }

      if (insertedRows.length === 1) {
        // Current transaction actually performed the INSERT!
        const parsedInserted = sessionOwnershipRowSchema.safeParse(insertedRows[0]);
        if (!parsedInserted.success) {
          throw new RegistrationAbortError({
            outcome: "REJECTED_CONFLICT",
            code: "MALFORMED_OWNERSHIP_RECORD",
            detail: `Inserted session ownership row returned malformed data`,
            executionAuthorityEligible: false,
            historicalOwnership: null,
          });
        }

        // Acquire canonical daemon and session lock
        await tx.execute(sql`
          SELECT "evidence_dispatch_ledger"."lock_daemon_and_session"(
            ${validatedInput.daemonServerId}::varchar(128),
            ${validatedInput.sessionId}::uuid,
            ${validatedInput.ownerBootId}::uuid
          )
        `);

        // Check session safety latch (fail-closed)
        await assertSessionSafetyLatchAbsent(tx, validatedInput.sessionId);

        return {
          protocol: "NEW" as const,
          pendingRecord: stageDecision.pendingRecordToInsert,
        };
      }

      if (insertedRows.length === 0) {
        // Conflict on insert: another transaction registered this session concurrently!
        // Read actual durable ownership under canonical lock protocol
        await tx.execute(sql`
          SELECT "evidence_dispatch_ledger"."lock_daemon_and_session"(
            ${validatedInput.daemonServerId}::varchar(128),
            ${validatedInput.sessionId}::uuid,
            ${validatedInput.ownerBootId}::uuid
          )
        `);

        const conflictRaw = await tx.execute(sql`
          SELECT
            "session_id",
            "daemon_server_id",
            "owner_boot_id",
            "worker_id",
            "registered_at",
            "registered_at_iso"
          FROM "evidence_dispatch_ledger"."evidence_session_ownership"
          WHERE "session_id" = ${validatedInput.sessionId}::uuid
        `);
        const conflictRows = extractRows(conflictRaw);
        if (conflictRows === null || conflictRows.length !== 1) {
          throw new RegistrationAbortError({
            outcome: "REJECTED_CONFLICT",
            code: "SESSION_OWNERSHIP_CONFLICT",
            detail: `Session ${validatedInput.sessionId} concurrent conflict could not read existing ownership`,
            executionAuthorityEligible: false,
            historicalOwnership: null,
          });
        }

        const parsedConflict = sessionOwnershipRowSchema.safeParse(conflictRows[0]);
        if (!parsedConflict.success) {
          throw new RegistrationAbortError({
            outcome: "REJECTED_CONFLICT",
            code: "MALFORMED_OWNERSHIP_RECORD",
            detail: `Session ${validatedInput.sessionId} existing ownership row is malformed`,
            executionAuthorityEligible: false,
            historicalOwnership: null,
          });
        }

        const existing = parsedConflict.data;
        if (
          existing.daemon_server_id !== validatedInput.daemonServerId ||
          existing.owner_boot_id !== validatedInput.ownerBootId ||
          existing.worker_id !== validatedInput.workerId
        ) {
          throw new RegistrationAbortError({
            outcome: "REJECTED_CONFLICT",
            code: "SESSION_OWNERSHIP_CONFLICT",
            detail: `Session ${validatedInput.sessionId} concurrent conflict with mismatched identity`,
            executionAuthorityEligible: false,
            historicalOwnership: null,
          });
        }

        // Check latch (fail-closed)
        await assertSessionSafetyLatchAbsent(tx, validatedInput.sessionId);

        const pendingRecord: DurableSessionOwnershipRecord = {
          sessionId: existing.session_id,
          daemonServerId: existing.daemon_server_id,
          ownerBootId: existing.owner_boot_id,
          workerId: existing.worker_id,
          registeredAt: existing.registered_at_iso,
          commitVerification: "COMMIT_UNVERIFIED",
          immutableOwnership: true,
          implicitTransferPermitted: false,
        };
        return {
          protocol: "IDEMPOTENT" as const,
          pendingRecord,
        };
      }

      // Unexpected row count (> 1)
      throw new RegistrationAbortError({
        outcome: "REJECTED_CONFLICT",
        code: "SESSION_OWNERSHIP_CONFLICT",
        detail: `Unexpected row count (${insertedRows.length}) returned from session ownership insert`,
        executionAuthorityEligible: false,
        historicalOwnership: null,
      });
    });

    writePhaseResult = {
      kind: "SUCCESS",
      protocol: txSuccess.protocol,
      pendingRecord: txSuccess.pendingRecord,
    };
  } catch (err: unknown) {
    if (err instanceof RegistrationAbortError) {
      writePhaseResult = {
        kind: "REJECTED",
        rejection: err.rejection,
      };
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("ownership binding mismatch")) {
        writePhaseResult = {
          kind: "REJECTED",
          rejection: {
            outcome: "REJECTED_CONFLICT",
            code: "SESSION_OWNERSHIP_CONFLICT",
            detail: sanitizeErrorMessage(msg),
            executionAuthorityEligible: false,
            historicalOwnership: null,
          },
        };
      } else if (msg.includes("Daemon anchor ") && msg.includes("not found")) {
        writePhaseResult = {
          kind: "REJECTED",
          rejection: {
            outcome: "REJECTED_CONFLICT",
            code: "DAEMON_IDENTITY_MISMATCH",
            detail: sanitizeErrorMessage(msg),
            executionAuthorityEligible: false,
            historicalOwnership: null,
          },
        };
      } else {
        writePhaseResult = {
          kind: "TRANSPORT_ERROR",
          error: err,
        };
      }
    }
  }

  // Handle immediate rejection or transport uncertainty
  if (writePhaseResult.kind === "REJECTED") {
    return writePhaseResult.rejection;
  }

  if (writePhaseResult.kind === "TRANSPORT_ERROR") {
    const causeDiag = sanitizeErrorDiagnostic(writePhaseResult.error);
    return {
      outcome: "UNKNOWN_OUTCOME",
      code: "TRANSACTION_TRANSPORT_UNCERTAIN",
      detail: sanitizeErrorMessage(
        writeResultErrorMessage(writePhaseResult.error)
      ),
      executionAuthorityEligible: false,
      historicalOwnership: null,
      ...(causeDiag !== undefined ? { cause: causeDiag } : {}),
    };
  }

  // 3. Post-Commit Read-Back Phase outside write transaction
  let readBackResult: DurableSessionOwnershipRecord | null = null;
  let readBackTransportError: unknown = null;

  try {
    const readRaw = await withEvidenceLedgerRuntimeRole(db, async (readTx) => {
      return await readTx.execute(sql`
        SELECT
          "session_id",
          "daemon_server_id",
          "owner_boot_id",
          "worker_id",
          "registered_at",
          "registered_at_iso"
        FROM "evidence_dispatch_ledger"."evidence_session_ownership"
        WHERE "session_id" = ${validatedInput.sessionId}::uuid
      `);
    });

    const readRows = extractRows(readRaw);
    if (readRows === null) {
      readBackTransportError = new Error(
        `SQL result shape on read-back for session ${validatedInput.sessionId} is invalid`
      );
    } else if (readRows.length === 1) {
      const parseRes = sessionOwnershipRowSchema.safeParse(readRows[0]);
      if (parseRes.success) {
        readBackResult = {
          sessionId: parseRes.data.session_id,
          daemonServerId: parseRes.data.daemon_server_id,
          ownerBootId: parseRes.data.owner_boot_id,
          workerId: parseRes.data.worker_id,
          registeredAt: parseRes.data.registered_at_iso,
          commitVerification: "COMMITTED_AND_VERIFIED",
          immutableOwnership: true,
          implicitTransferPermitted: false,
        };
      }
    } else if (readRows.length > 1) {
      readBackTransportError = new Error(
        `Unexpected multiple ownership rows observed on read-back for session ${validatedInput.sessionId}`
      );
    }
  } catch (err: unknown) {
    readBackTransportError = err;
  }

  // 4. Verify post-commit read-back using pure coordination contract
  if (readBackTransportError !== null || readBackResult === null) {
    const unverifiedDecision = verifyInitialSessionOwnershipReadBack({
      expectedPendingRecord: writePhaseResult.pendingRecord,
      transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
      postCommitReadBack: null,
    });

    const causeDiag = sanitizeErrorDiagnostic(readBackTransportError);
    return {
      outcome: "UNKNOWN_OUTCOME",
      code: "OWNERSHIP_READ_BACK_UNAVAILABLE_OR_UNKNOWN",
      detail:
        unverifiedDecision.status === "OWNERSHIP_COMMIT_READ_BACK_VERIFIED"
          ? "Post-commit read-back verification failed"
          : unverifiedDecision.detail,
      executionAuthorityEligible: false,
      historicalOwnership: null,
      ...(causeDiag !== undefined ? { cause: causeDiag } : {}),
    };
  }

  const verifiedDecision = verifyInitialSessionOwnershipReadBack({
    expectedPendingRecord: writePhaseResult.pendingRecord,
    transportOutcome: "DRIVER_COMMIT_ACKNOWLEDGED",
    postCommitReadBack: {
      kind: "READ_OK",
      value: readBackResult,
    },
  });

  if (verifiedDecision.status === "OWNERSHIP_COMMIT_READ_BACK_VERIFIED") {
    return {
      outcome:
        writePhaseResult.protocol === "NEW"
          ? "NEW_REGISTRATION_VERIFIED"
          : "IDEMPOTENT_EXISTING_VERIFIED",
      verifiedOwnership: verifiedDecision.verifiedOwnership,
      readBackDecision: verifiedDecision,
      executionAuthorityEligible: true,
    };
  }

  if (verifiedDecision.status === "OWNERSHIP_COMMIT_CONFLICT_OBSERVED") {
    return {
      outcome: "REJECTED_CONFLICT",
      code: "SESSION_OWNERSHIP_CONFLICT",
      detail: verifiedDecision.detail,
      executionAuthorityEligible: false,
      historicalOwnership: null,
    };
  }

  return {
    outcome: "UNKNOWN_OUTCOME",
    code: "OWNERSHIP_READ_BACK_UNAVAILABLE_OR_UNKNOWN",
    detail: verifiedDecision.detail,
    executionAuthorityEligible: false,
    historicalOwnership: null,
  };
}

function writeResultErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return "Database transaction transport error during registration";
}
