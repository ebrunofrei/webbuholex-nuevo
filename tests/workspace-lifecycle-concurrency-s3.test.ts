// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "@/database/schema";
import { withWorkspacePrivateRole, type WorkspacePrivateTransaction } from "@/database/roles";
import { withAppliedWorkspaceConversationMigrations } from "./helpers/workspace-test-harness";
import { PostgresWorkspaceProjectManagementService } from "@/lib/workspace/workspace-project-management-service";
import {
  PostgresWorkspaceConversationManagementService,
  type WorkspacePrivateRoleRunner,
} from "@/lib/workspace/workspace-conversation-management-service";
import { PostgresWorkspaceTx1Service } from "@/lib/workspace/workspace-tx1-service";
import { PostgresWorkspaceTx2Service } from "@/lib/workspace/workspace-tx2-service";
import {
  PostgresWorkspaceTx3Service,
  executeTx3FromTx2Result,
} from "@/lib/workspace/workspace-tx3-service";
import { PostgresWorkspaceConversationOrchestrator } from "@/lib/workspace/workspace-conversation-orchestrator";
import { PostgresWorkspaceCrossSchemaCoordinator } from "@/lib/workspace/workspace-cross-schema-coordinator";
import {
  PostgresHermesProviderBoundaryCoordinator,
  type HermesProviderBoundaryLimits,
} from "@/lib/hermes/control/hermes-provider-boundary-coordinator";
import { PostgresHermesQuotaCoordinator } from "@/lib/hermes/control/hermes-quota-coordinator";
import {
  WorkspaceConversationOwnershipError,
} from "@/lib/workspace/workspace-conversation-types";
import type {
  WorkspaceConversationProviderPort,
  WorkspaceConversationDispatchRequest,
  WorkspaceConversationProviderOutcome,
} from "@/lib/workspace/workspace-tx2-types";

// ============================================================================
// L1: Complete Ordered Migration Chain
// Includes 0053_workspace_project_metadata.sql before 0054 and 0055,
// ensuring projects name/description columns are physically migrated.
// ============================================================================

const S3_CONCURRENCY_MIGRATION_CHAIN_FILES = [
  "0010_optimal_doctor_strange.sql",
  "0041_hermes_control_schema.sql",
  "0042_hermes_control_lease_lock_privilege.sql",
  "0043_supabase_auth_provider_support.sql",
  "0044_operator_authorization_runtime.sql",
  "0045_workspace_private_foundation.sql",
  "0046_workspace_private_messages.sql",
  "0047_workspace_messages_operation_binding.sql",
  "0048_workspace_cross_schema_coordinator.sql",
  "0049_workspace_conversational_operations.sql",
  "0050_provider_daily_usage_workspace_conversation.sql",
  "0051_analysis_operations_dispatch_consumption.sql",
  "0052_workspace_coordinator_lease_finalization.sql",
  "0053_workspace_project_metadata.sql",
  "0054_workspace_lifecycle_states.sql",
  "0055_analysis_operations_resolution_mode.sql",
] as const;

// ============================================================================
// Coordination Primitives (Signal & Task Tracking)
// Enforces: Immediate rejection observation, unconditional signal resolution,
// comprehensive error retention, complete task draining, and hook safety.
// ============================================================================

interface ConcurrencySignal {
  readonly wait: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (reason: unknown) => void;
  readonly isSettled: () => boolean;
}

function createSignal(): ConcurrencySignal {
  let res!: () => void;
  let rej!: (reason: unknown) => void;
  let settled = false;

  const wait = new Promise<void>((r, j) => {
    res = () => {
      if (!settled) {
        settled = true;
        r();
      }
    };
    rej = (reason: unknown) => {
      if (!settled) {
        settled = true;
        j(reason);
      }
    };
  });

  return {
    wait,
    resolve: res,
    reject: rej,
    isSettled: () => settled,
  };
}

class ConcurrencyScope {
  private readonly tasks: Promise<unknown>[] = [];
  private readonly signals: ConcurrencySignal[] = [];

  createSignal(): ConcurrencySignal {
    const sig = createSignal();
    this.signals.push(sig);
    return sig;
  }

  trackTask<T>(task: Promise<T>): Promise<T> {
    task.catch(() => {});
    this.tasks.push(task);
    return task;
  }

  releaseAllSignals(): void {
    for (const sig of this.signals) {
      if (!sig.isSettled()) {
        sig.resolve();
      }
    }
  }

  async runWithCleanup<T>(fn: () => Promise<T>): Promise<T> {
    let primaryError: unknown = null;
    let hasPrimaryError = false;

    try {
      return await fn();
    } catch (err) {
      primaryError = err;
      hasPrimaryError = true;
      throw err;
    } finally {
      this.releaseAllSignals();
      const results = await Promise.allSettled(this.tasks);
      const backgroundErrors: unknown[] = [];
      for (const res of results) {
        if (res.status === "rejected") {
          if (!hasPrimaryError || res.reason !== primaryError) {
            backgroundErrors.push(res.reason);
          }
        }
      }

      if (hasPrimaryError) {
        if (backgroundErrors.length > 0) {
          const secondaryMsg = backgroundErrors
            .map((e) => (e instanceof Error ? e.message : String(e)))
            .join("; ");
          throw new AggregateError(
            [primaryError, ...backgroundErrors],
            `${primaryError instanceof Error ? primaryError.message : String(primaryError)} (Background errors during cleanup: ${secondaryMsg})`
          );
        }
      } else if (backgroundErrors.length > 0) {
        if (backgroundErrors.length === 1) {
          throw backgroundErrors[0];
        }
        throw new AggregateError(
          backgroundErrors,
          "Multiple concurrency tasks failed during execution"
        );
      }
    }
  }
}

// ============================================================================
// L3: Hook Acquisition Signal Binding Helper
// Binds an acquisition signal to an asynchronous operation that triggers a hook.
// Rejects immediately with original cause if task fails before reaching hook.
// Rejects with explicit error if task completes without invoking hook.
// ============================================================================

function bindHookAcquisitionSignal<T>(
  signal: ConcurrencySignal,
  task: Promise<T>,
  hookName: string
): Promise<T> {
  task.then(
    () => {
      if (!signal.isSettled()) {
        signal.reject(
          new Error(
            `Hook execution missed: task completed without invoking ${hookName}`
          )
        );
      }
    },
    (err: unknown) => {
      if (!signal.isSettled()) {
        signal.reject(err);
      }
    }
  );
  return task;
}

// ============================================================================
// L4: Deterministic PostgreSQL Blocker Attribution
// Verifies that targetPid is physically waiting for expectedBlockerPid in pg_blocking_pids.
// Fails explicitly if lock contention is not attributed to expectedBlockerPid.
// ============================================================================

async function assertPostgresBlocker(
  adminSql: postgres.Sql,
  targetPid: number,
  expectedBlockerPid: number,
  maxAttempts = 50,
  intervalMs = 25
): Promise<void> {
  let lastObservedBlockers: number[] = [];
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const blockingStat = await adminSql<{ blockers: number[] | null }[]>`
      SELECT pg_blocking_pids(${targetPid}) AS blockers
    `;
    const blockers = blockingStat[0]?.blockers;
    if (Array.isArray(blockers) && blockers.includes(expectedBlockerPid)) {
      return;
    }
    if (Array.isArray(blockers)) {
      lastObservedBlockers = blockers;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `Lock contention attribution failure: backend PID ${targetPid} was not blocked by expected holder PID ${expectedBlockerPid} (observed blockers: [${lastObservedBlockers.join(", ")}])`
  );
}

// Helper to safely extract numeric PID without casts
function getNumericPid(val: unknown): number | null {
  if (typeof val === "object" && val !== null && "pid" in val) {
    const p = Reflect.get(val, "pid");
    if (typeof p === "number") {
      return p;
    }
  }
  return null;
}

// ============================================================================
// L3: Non-Physical Negative Tests for Hook Signal Safety
// ============================================================================

describe("EVII-04-PRIVACY-03-PHASE-A2.3-S3-L3: Hook Acquisition Signal Safety", () => {
  it("rechaza la señal de adquisición si la tarea falla antes de alcanzar el hook", async () => {
    const scope = new ConcurrencyScope();
    let caughtError: unknown = null;
    try {
      await scope.runWithCleanup(async () => {
        const lockAcquired = scope.createSignal();
        const failingTask = scope.trackTask(
          (async () => {
            throw new Error("pre_hook_task_failure");
          })()
        );
        bindHookAcquisitionSignal(lockAcquired, failingTask, "testHook");

        // Verify acquisition signal rejects immediately with the cause
        await expect(lockAcquired.wait).rejects.toThrow("pre_hook_task_failure");

        // Propagate task settlement as primary error
        await failingTask;
      });
    } catch (err) {
      caughtError = err;
    }
    expect(caughtError).toBeInstanceOf(Error);
    expect((caughtError as Error).message).toBe("pre_hook_task_failure");
  });

  it("rechaza la señal de adquisición si la tarea termina normalmente sin alcanzar el hook", async () => {
    const scope = new ConcurrencyScope();
    await scope.runWithCleanup(async () => {
      const lockAcquired = scope.createSignal();
      const prematureTask = scope.trackTask(
        (async () => {
          return "done_without_hook";
        })()
      );
      bindHookAcquisitionSignal(lockAcquired, prematureTask, "testHook");

      await expect(lockAcquired.wait).rejects.toThrow(
        "Hook execution missed: task completed without invoking testHook"
      );
    });
  });
});

// ============================================================================
// Main Physical Concurrency Suite (PostgreSQL 17)
// ============================================================================

describe("EVII-04-PRIVACY-03-PHASE-A2.3-S3: Concurrencia Transaccional entre Ciclo de Vida y Hermes", () => {
  const isTestDbConfigured =
    Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL) &&
    Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL) &&
    process.env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER === "true";

  it.skipIf(!isTestDbConfigured)(
    "ejecuta las 17 pruebas de concurrencia física sobre PostgreSQL 17",
    async () => {
      await withAppliedWorkspaceConversationMigrations(
        async (adminSql, runnerSql) => {
          const subjectA = "11111111-1111-4111-8111-111111111111";
          const subjectTx3 = "33333333-3333-4333-8333-333333333333";
          const subjectReplay = "44444444-4444-4444-8444-444444444444";
          const subjectMulti = "55555555-5555-4555-8555-555555555555";
          const now = new Date("2026-11-05T12:00:00.000Z");

          // Seed identities and entitlements for each isolated test group
          const testSubjects = [
            { id: subjectA, providerSub: "auth0|user_concurrency_a" },
            { id: subjectTx3, providerSub: "auth0|user_concurrency_tx3" },
            { id: subjectReplay, providerSub: "auth0|user_concurrency_replay" },
            { id: subjectMulti, providerSub: "auth0|user_concurrency_multi" },
          ];

          for (const sub of testSubjects) {
            await adminSql`
              INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
              VALUES (${sub.id}, 'auth0', ${sub.providerSub})
            `;

            await adminSql`
              INSERT INTO hermes_control.subject_entitlements (
                subject_id, plan_tier, status, monthly_quota, period_start, period_end
              ) VALUES (
                ${sub.id}, 'pro', 'active', 500,
                ${new Date("2026-11-01T00:00:00.000Z")},
                ${new Date("2026-12-01T00:00:00.000Z")}
              )
            `;
          }

          const runnerDb = drizzle(runnerSql, { schema });
          const crossSchemaCoordinator = new PostgresWorkspaceCrossSchemaCoordinator(runnerDb);

          const testKey = Buffer.from(
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            "hex"
          );
          const testKeyVersion = "key_v1";
          const testFingerprintSecret = "test_super_secret_fingerprint_key_at_least_32_bytes";
          const testTokenSecret = "test_super_secret_token_key_at_least_32_bytes_length";

          const projectService = new PostgresWorkspaceProjectManagementService({ db: runnerDb });
          const convService = new PostgresWorkspaceConversationManagementService({
            db: runnerDb,
            config: {
              encryptionKey: testKey,
              encryptionKeyVersion: testKeyVersion,
            },
          });

          const tx1Service = new PostgresWorkspaceTx1Service({
            coordinator: crossSchemaCoordinator,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            fingerprintSecret: testFingerprintSecret,
            now: () => now,
          });

          const boundaryCoordinator = new PostgresHermesProviderBoundaryCoordinator({
            db: runnerDb,
            now: () => now,
          });

          const quotaCoordinator = new PostgresHermesQuotaCoordinator({
            db: runnerDb,
            now: () => now,
          });

          const fakeProviderPort: WorkspaceConversationProviderPort = {
            dispatchWorkspaceConversation: vi.fn(
              async (req: WorkspaceConversationDispatchRequest): Promise<WorkspaceConversationProviderOutcome> => {
                return {
                  ok: true,
                  rawResponse: {
                    assistantText: `Respuesta a op ${req.operationId}`,
                    providerModel: { provider: "mock-llm", model: "hermes-pro-1" },
                    usage: { promptTokens: 25, completionTokens: 15, totalTokens: 40 },
                  },
                };
              }
            ),
          };

          const limits: HermesProviderBoundaryLimits = {
            concurrencyLimit: 10,
            dailyProviderCallLimit: 100,
            leaseTtlSeconds: 90,
          };

          const tx2Service = new PostgresWorkspaceTx2Service({
            db: runnerDb,
            boundaryCoordinator,
            quotaCoordinator,
            providerPort: fakeProviderPort,
            limits,
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          const tx3Service = new PostgresWorkspaceTx3Service({
            coordinator: crossSchemaCoordinator,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            tokenSecret: testTokenSecret,
            now: () => now,
          });

          const orchestrator = new PostgresWorkspaceConversationOrchestrator({
            tx1Service,
            tx2Service,
            tx3Service,
            coordinator: crossSchemaCoordinator,
            encryptionKey: testKey,
            encryptionKeyVersion: testKeyVersion,
            now: () => now,
          });

          // =========================================================================
          // GRUPO S3-TX1
          // =========================================================================

          // S3-TX1-01 — Secuencial con comprobación física: Proyecto archivado antes de TX1
          const pTx101 = await projectService.createProject(subjectA, { name: "P S3-TX1-01" });
          const pTx101Id = pTx101.project.id;
          const cTx101 = await convService.createConversation(subjectA, {
            scopeKind: "project",
            projectId: pTx101Id,
          });
          if (cTx101.kind !== "success") throw new Error("Failed create cTx101");
          const cTx101Id = cTx101.conversation.id;

          await projectService.archiveProject(subjectA, pTx101Id);

          let tx101Error: unknown = null;
          try {
            await tx1Service.executeTx1(subjectA, {
              conversationId: cTx101Id,
              messageText: "Mensaje sobre proyecto archivado",
              idempotencyKey: "tx1_01_idem",
            });
          } catch (err) {
            tx101Error = err;
          }
          expect(tx101Error).toBeInstanceOf(WorkspaceConversationOwnershipError);
          expect((tx101Error as Error).message).toBe("conversation_inactive");

          // Assert physical rollback in DB
          const msgs101 = await adminSql<{ count: string }[]>`
            SELECT count(*) AS count FROM workspace_private.messages WHERE conversation_id = ${cTx101Id}
          `;
          expect(Number(msgs101[0]?.count)).toBe(0);

          const ops101 = await adminSql<{ count: string }[]>`
            SELECT count(*) AS count FROM hermes_control.analysis_operations WHERE idempotency_key = 'tx1_01_idem'
          `;
          expect(Number(ops101[0]?.count)).toBe(0);

          // S3-TX1-02 — Secuencial con comprobación física: TX1 completa en recurso activo y archivado posterior no aplica cascada física
          const pTx102 = await projectService.createProject(subjectA, { name: "P S3-TX1-02" });
          const pTx102Id = pTx102.project.id;
          const cTx102 = await convService.createConversation(subjectA, {
            scopeKind: "project",
            projectId: pTx102Id,
          });
          if (cTx102.kind !== "success") throw new Error("Failed create cTx102");
          const cTx102Id = cTx102.conversation.id;

          const scopeTx102 = new ConcurrencyScope();
          await scopeTx102.runWithCleanup(async () => {
            const tx102Res = await tx1Service.executeTx1(subjectA, {
              conversationId: cTx102Id,
              messageText: "TX1 primero antes de archivar proyecto",
              idempotencyKey: "tx1_02_idem",
            });
            expect(tx102Res.kind).toBe("persisted");

            const archRes = await projectService.archiveProject(subjectA, pTx102Id);
            expect(archRes.kind).toBe("success");
          });

          // Verify physical effects: user message preserved, conversation row active (no physical cascade update)
          const [conv102Row] = await adminSql<{ lifecycle_status: string }[]>`
            SELECT lifecycle_status FROM workspace_private.conversations WHERE id = ${cTx102Id}
          `;
          expect(conv102Row?.lifecycle_status).toBe("active");

          const [msg102Row] = await adminSql<{ lifecycle_status: string; turn_sequence: number }[]>`
            SELECT lifecycle_status, turn_sequence FROM workspace_private.messages WHERE conversation_id = ${cTx102Id}
          `;
          expect(msg102Row?.lifecycle_status).toBe("active");
          expect(msg102Row?.turn_sequence).toBe(1);

          // S3-TX1-03 — Secuencial con comprobación física: Conversación archivada antes de TX1
          const pTx103 = await projectService.createProject(subjectA, { name: "P S3-TX1-03" });
          const pTx103Id = pTx103.project.id;
          const cTx103 = await convService.createConversation(subjectA, {
            scopeKind: "project",
            projectId: pTx103Id,
          });
          if (cTx103.kind !== "success") throw new Error("Failed create cTx103");
          const cTx103Id = cTx103.conversation.id;

          await convService.archiveConversation(subjectA, cTx103Id);

          let tx103Error: unknown = null;
          try {
            await tx1Service.executeTx1(subjectA, {
              conversationId: cTx103Id,
              messageText: "Mensaje sobre conversación archivada",
              idempotencyKey: "tx1_03_idem",
            });
          } catch (err) {
            tx103Error = err;
          }
          expect(tx103Error).toBeInstanceOf(WorkspaceConversationOwnershipError);
          expect((tx103Error as Error).message).toBe("conversation_inactive");

          const msgs103 = await adminSql<{ count: string }[]>`
            SELECT count(*) AS count FROM workspace_private.messages WHERE conversation_id = ${cTx103Id}
          `;
          expect(Number(msgs103[0]?.count)).toBe(0);

          // S3-TX1-04 — Concurrente con intercalación observable: Bloqueo auxiliar que retiene la conversación FOR UPDATE
          // frente a archivado concurrente de conversación, verificado mediante pg_blocking_pids
          const pTx104 = await projectService.createProject(subjectA, { name: "P S3-TX1-04" });
          const pTx104Id = pTx104.project.id;
          const cTx104 = await convService.createConversation(subjectA, {
            scopeKind: "project",
            projectId: pTx104Id,
          });
          if (cTx104.kind !== "success") throw new Error("Failed create cTx104");
          const cTx104Id = cTx104.conversation.id;

          const scopeTx104 = new ConcurrencyScope();
          await scopeTx104.runWithCleanup(async () => {
            const holderLockAcquired = scopeTx104.createSignal();
            const releaseHolderLock = scopeTx104.createSignal();
            let holderPid: number | null = null;

            // Transacción 1: Bloqueo auxiliar que retiene la conversación FOR UPDATE
            const holderTask = scopeTx104.trackTask(
              runnerSql.begin(async (tx) => {
                await tx`SET LOCAL ROLE workspace_private_runtime`;
                const pidRes = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
                holderPid = pidRes[0]?.pid ?? null;
                await tx`SELECT id FROM workspace_private.conversations WHERE id = ${cTx104Id} FOR UPDATE`;
                holderLockAcquired.resolve();
                await releaseHolderLock.wait;
              })
            );
            holderTask.catch((err) => holderLockAcquired.reject(err));

            await holderLockAcquired.wait;
            expect(holderPid).not.toBeNull();

            // Capturar PID del observador adminSql para garantizar exclusión inequívoca
            const [observerPidRow] = await adminSql<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            const observerPid = observerPidRow?.pid ?? 0;

            // Transacción 2: Servicio competidor con roleRunner instrumentado para capturar su backend PID exacto
            let competitorPid: number | null = null;
            const competitorRoleRunner: WorkspacePrivateRoleRunner = async <T>(
              callback: (tx: WorkspacePrivateTransaction) => Promise<T>
            ): Promise<T> => {
              return await withWorkspacePrivateRole(runnerDb, async (tx) => {
                const pidRows = await tx.execute(sql`SELECT pg_backend_pid() AS pid`);
                if (Array.isArray(pidRows) && pidRows.length > 0) {
                  competitorPid = getNumericPid(pidRows[0]);
                }
                return await callback(tx);
              });
            };

            const competitorConvService = new PostgresWorkspaceConversationManagementService({
              roleRunner: competitorRoleRunner,
              config: {
                encryptionKey: testKey,
                encryptionKeyVersion: testKeyVersion,
              },
            });

            // Iniciar archivado en la sesión competidora (adquiere P, luego bloquea esperando C)
            const archiveTask = scopeTx104.trackTask(
              competitorConvService.archiveConversation(subjectA, cTx104Id)
            );

            // Esperar que la sesión competidora inicie y registre su backend PID
            for (let attempt = 0; attempt < 50; attempt++) {
              if (competitorPid !== null) break;
              await new Promise((r) => setTimeout(r, 20));
            }

            expect(competitorPid).not.toBeNull();
            expect(competitorPid).not.toBe(holderPid);
            expect(competitorPid).not.toBe(observerPid);

            // Verificar deterministamente en PostgreSQL que competitorPid está bloqueado por holderPid
            await assertPostgresBlocker(adminSql, competitorPid!, holderPid!);

            // Liberar titular del bloqueo
            releaseHolderLock.resolve();
            await holderTask;

            // Archivador se desbloquea y completa exitosamente
            const archRes = await archiveTask;
            expect(archRes.kind).toBe("success");
          });

          // Verificar que la conversación quedó archivada
          const [conv104Row] = await adminSql<{ lifecycle_status: string }[]>`
            SELECT lifecycle_status FROM workspace_private.conversations WHERE id = ${cTx104Id}
          `;
          expect(conv104Row?.lifecycle_status).toBe("archived");

          // =========================================================================
          // GRUPO S3-TX2
          // =========================================================================

          // S3-TX2-01 — Secuencial con comprobación física: Proyecto archivado entre autorización y consumo (L2: cuota restaurada al agregado previo)
          const pTx201 = await projectService.createProject(subjectA, { name: "P S3-TX2-01" });
          const pTx201Id = pTx201.project.id;
          const cTx201 = await convService.createConversation(subjectA, {
            scopeKind: "project",
            projectId: pTx201Id,
          });
          if (cTx201.kind !== "success") throw new Error("Failed create cTx201");
          const cTx201Id = cTx201.conversation.id;

          // L2: Capturar el estado agregado de cuota antes de ejecutar TX2-01
          const [quotaBefore201] = await adminSql<{ reserved_units: number; committed_units: number }[]>`
            SELECT reserved_units, committed_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
          `;
          const priorReserved201 = quotaBefore201?.reserved_units ?? 0;
          const priorCommitted201 = quotaBefore201?.committed_units ?? 0;

          const tx1Res201 = await tx1Service.executeTx1(subjectA, {
            conversationId: cTx201Id,
            messageText: "Pregunta TX2-01",
            idempotencyKey: "tx2_01_idem",
          });
          expect(tx1Res201.kind).toBe("persisted");

          const authRes201 = await tx2Service.authorizeDispatch({
            subjectId: subjectA,
            operationId: tx1Res201.operationId,
          });
          expect(authRes201.kind).toBe("authorized");
          if (authRes201.kind !== "authorized") throw new Error("Expected authorized");

          // Archivar el proyecto antes de TX2.B
          await projectService.archiveProject(subjectA, pTx201Id);

          const dispatchRes201 = await tx2Service.dispatchWithToken(
            authRes201.executionToken,
            {
              operationId: authRes201.operationId,
              subjectId: authRes201.subjectId,
            }
          );
          expect(dispatchRes201.kind).toBe("dispatch_rejected");
          if (dispatchRes201.kind === "dispatch_rejected") {
            expect(dispatchRes201.code).toBe("conversation_inactive");
          }

          // Physical verification: operation released, reserved units restored to prior aggregate, lease deleted
          const [op201Row] = await adminSql<{ status: string; user_quota_status: string }[]>`
            SELECT status, user_quota_status FROM hermes_control.analysis_operations WHERE id = ${tx1Res201.operationId}
          `;
          expect(op201Row?.status).toBe("released");
          expect(op201Row?.user_quota_status).toBe("released");

          // L2: La cuota debe restaurarse al agregado previo exacto (no asume 0 absoluto)
          const [quotaAfter201] = await adminSql<{ reserved_units: number; committed_units: number }[]>`
            SELECT reserved_units, committed_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
          `;
          expect(quotaAfter201?.reserved_units).toBe(priorReserved201);
          expect(quotaAfter201?.committed_units).toBe(priorCommitted201);

          const leases201 = await adminSql<{ count: string }[]>`
            SELECT count(*) AS count FROM hermes_control.concurrency_leases WHERE operation_id = ${tx1Res201.operationId}
          `;
          expect(Number(leases201[0]?.count)).toBe(0);

          // S3-TX2-02 — Secuencial con comprobación física: Conversación archivada antes del consumo (L2: cuota restaurada al agregado previo)
          const pTx202 = await projectService.createProject(subjectA, { name: "P S3-TX2-02" });
          const pTx202Id = pTx202.project.id;
          const cTx202 = await convService.createConversation(subjectA, {
            scopeKind: "project",
            projectId: pTx202Id,
          });
          if (cTx202.kind !== "success") throw new Error("Failed create cTx202");
          const cTx202Id = cTx202.conversation.id;

          const [quotaBefore202] = await adminSql<{ reserved_units: number; committed_units: number }[]>`
            SELECT reserved_units, committed_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
          `;
          const priorReserved202 = quotaBefore202?.reserved_units ?? 0;
          const priorCommitted202 = quotaBefore202?.committed_units ?? 0;

          const tx1Res202 = await tx1Service.executeTx1(subjectA, {
            conversationId: cTx202Id,
            messageText: "Pregunta TX2-02",
            idempotencyKey: "tx2_02_idem",
          });
          expect(tx1Res202.kind).toBe("persisted");

          const authRes202 = await tx2Service.authorizeDispatch({
            subjectId: subjectA,
            operationId: tx1Res202.operationId,
          });
          expect(authRes202.kind).toBe("authorized");
          if (authRes202.kind !== "authorized") throw new Error("Expected authorized");

          // Archivar conversación antes del consumo
          await convService.archiveConversation(subjectA, cTx202Id);

          const dispatchRes202 = await tx2Service.dispatchWithToken(
            authRes202.executionToken,
            {
              operationId: authRes202.operationId,
              subjectId: authRes202.subjectId,
            }
          );
          expect(dispatchRes202.kind).toBe("dispatch_rejected");
          if (dispatchRes202.kind === "dispatch_rejected") {
            expect(dispatchRes202.code).toBe("conversation_inactive");
          }

          const [op202Row] = await adminSql<{ status: string; user_quota_status: string }[]>`
            SELECT status, user_quota_status FROM hermes_control.analysis_operations WHERE id = ${tx1Res202.operationId}
          `;
          expect(op202Row?.status).toBe("released");
          expect(op202Row?.user_quota_status).toBe("released");

          const [quotaAfter202] = await adminSql<{ reserved_units: number; committed_units: number }[]>`
            SELECT reserved_units, committed_units FROM hermes_control.subject_quota_usage WHERE subject_id = ${subjectA}
          `;
          expect(quotaAfter202?.reserved_units).toBe(priorReserved202);
          expect(quotaAfter202?.committed_units).toBe(priorCommitted202);

          // S3-TX2-03 — Secuencial con comprobación física: TX2.B consume autorización antes del archivado de proyecto, conservando lease durable
          const pTx203 = await projectService.createProject(subjectA, { name: "P S3-TX2-03" });
          const pTx203Id = pTx203.project.id;
          const cTx203 = await convService.createConversation(subjectA, {
            scopeKind: "project",
            projectId: pTx203Id,
          });
          if (cTx203.kind !== "success") throw new Error("Failed create cTx203");
          const cTx203Id = cTx203.conversation.id;

          const tx1Res203 = await tx1Service.executeTx1(subjectA, {
            conversationId: cTx203Id,
            messageText: "Pregunta TX2-03",
            idempotencyKey: "tx2_03_idem",
          });
          expect(tx1Res203.kind).toBe("persisted");

          // Execute TX2 end-to-end while active
          const dispatchRes203 = await tx2Service.executeTx2({
            subjectId: subjectA,
            operationId: tx1Res203.operationId,
          });
          expect(dispatchRes203.kind).toBe("dispatch_completed");

          // Archive project subsequently
          await projectService.archiveProject(subjectA, pTx203Id);

          const [op203Row] = await adminSql<{ dispatch_consumed_at: Date | null }[]>`
            SELECT dispatch_consumed_at FROM hermes_control.analysis_operations WHERE id = ${tx1Res203.operationId}
          `;
          expect(op203Row?.dispatch_consumed_at).not.toBeNull();

          // =========================================================================
          // GRUPO S3-TX3
          // =========================================================================

          // S3-TX3-01 — Secuencial con comprobación física: Archivado de proyecto antes de finalización activa Drain/Discard
          const pTx301 = await projectService.createProject(subjectTx3, { name: "P S3-TX3-01" });
          const pTx301Id = pTx301.project.id;
          const cTx301 = await convService.createConversation(subjectTx3, {
            scopeKind: "project",
            projectId: pTx301Id,
          });
          if (cTx301.kind !== "success") throw new Error("Failed create cTx301");
          const cTx301Id = cTx301.conversation.id;

          const tx1Res301 = await tx1Service.executeTx1(subjectTx3, {
            conversationId: cTx301Id,
            messageText: "Pregunta TX3-01",
            idempotencyKey: "tx3_01_idem",
          });
          const tx2Res301 = await tx2Service.executeTx2({
            subjectId: subjectTx3,
            operationId: tx1Res301.operationId,
          });
          expect(tx2Res301.kind).toBe("dispatch_completed");
          if (tx2Res301.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          // Archivar el proyecto mediante S1 antes de TX3
          await projectService.archiveProject(subjectTx3, pTx301Id);

          const tx3Res301 = await executeTx3FromTx2Result(tx3Service, tx2Res301, {
            subjectId: subjectTx3,
            conversationId: cTx301Id,
          });
          expect(tx3Res301.kind).toBe("discarded_inactive");
          if (tx3Res301.kind === "discarded_inactive") {
            expect(tx3Res301.status).toBe("completed_success");
            expect(tx3Res301.resolutionMode).toBe("discarded_inactive");
            expect(tx3Res301.userQuotaStatus).toBe("committed");
            expect(tx3Res301.leaseReleased).toBe(true);
          }

          // Verify physical database state
          const [op301Row] = await adminSql<{ resolution_mode: string; status: string }[]>`
            SELECT resolution_mode, status FROM hermes_control.analysis_operations WHERE id = ${tx1Res301.operationId}
          `;
          expect(op301Row?.resolution_mode).toBe("discarded_inactive");
          expect(op301Row?.status).toBe("completed_success");

          const msgs301 = await adminSql<{ count: string }[]>`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${cTx301Id} AND message_role = 'assistant'
          `;
          expect(Number(msgs301[0]?.count)).toBe(0);

          const [conv301Row] = await adminSql<{ last_turn_sequence: number }[]>`
            SELECT last_turn_sequence FROM workspace_private.conversations WHERE id = ${cTx301Id}
          `;
          expect(conv301Row?.last_turn_sequence).toBe(1);

          // S3-TX3-02 — Secuencial con comprobación física: Solicitud de eliminación de proyecto antes de finalización
          const pTx302 = await projectService.createProject(subjectTx3, { name: "P S3-TX3-02" });
          const pTx302Id = pTx302.project.id;
          const cTx302 = await convService.createConversation(subjectTx3, {
            scopeKind: "project",
            projectId: pTx302Id,
          });
          if (cTx302.kind !== "success") throw new Error("Failed create cTx302");
          const cTx302Id = cTx302.conversation.id;

          const tx1Res302 = await tx1Service.executeTx1(subjectTx3, {
            conversationId: cTx302Id,
            messageText: "Pregunta TX3-02",
            idempotencyKey: "tx3_02_idem",
          });
          const tx2Res302 = await tx2Service.executeTx2({
            subjectId: subjectTx3,
            operationId: tx1Res302.operationId,
          });
          expect(tx2Res302.kind).toBe("dispatch_completed");
          if (tx2Res302.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          // Solicitar eliminación de proyecto
          await projectService.requestProjectDeletion(subjectTx3, pTx302Id);

          const tx3Res302 = await executeTx3FromTx2Result(tx3Service, tx2Res302, {
            subjectId: subjectTx3,
            conversationId: cTx302Id,
          });
          expect(tx3Res302.kind).toBe("discarded_inactive");
          if (tx3Res302.kind === "discarded_inactive") {
            expect(tx3Res302.resolutionMode).toBe("discarded_inactive");
          }

          const msgs302 = await adminSql<{ count: string }[]>`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${cTx302Id} AND message_role = 'assistant'
          `;
          expect(Number(msgs302[0]?.count)).toBe(0);

          // S3-TX3-03 — Concurrente con intercalación observable: Archivado de conversación concurrente con TX3 (L3: signal enlazada)
          const pTx303 = await projectService.createProject(subjectTx3, { name: "P S3-TX3-03" });
          const pTx303Id = pTx303.project.id;
          const cTx303 = await convService.createConversation(subjectTx3, {
            scopeKind: "project",
            projectId: pTx303Id,
          });
          if (cTx303.kind !== "success") throw new Error("Failed create cTx303");
          const cTx303Id = cTx303.conversation.id;

          const tx1Res303 = await tx1Service.executeTx1(subjectTx3, {
            conversationId: cTx303Id,
            messageText: "Pregunta TX3-03",
            idempotencyKey: "tx3_03_idem",
          });
          const tx2Res303 = await tx2Service.executeTx2({
            subjectId: subjectTx3,
            operationId: tx1Res303.operationId,
          });
          if (tx2Res303.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          // Intercalación: TX3 adquiere lock primero mediante hook onConversationLocked
          const scopeTx303 = new ConcurrencyScope();
          await scopeTx303.runWithCleanup(async () => {
            const tx3LockAcquired = scopeTx303.createSignal();
            const allowTx3ToFinish = scopeTx303.createSignal();

            const hookedTx3Service = new PostgresWorkspaceTx3Service({
              coordinator: crossSchemaCoordinator,
              encryptionKey: testKey,
              encryptionKeyVersion: testKeyVersion,
              tokenSecret: testTokenSecret,
              now: () => now,
              onConversationLocked: async () => {
                tx3LockAcquired.resolve();
                await allowTx3ToFinish.wait;
              },
            });

            const tx3Task = scopeTx303.trackTask(
              executeTx3FromTx2Result(hookedTx3Service, tx2Res303, {
                subjectId: subjectTx3,
                conversationId: cTx303Id,
              })
            );

            // L3: Enlazar señal de adquisición a la tarea ejecutora del hook
            bindHookAcquisitionSignal(tx3LockAcquired, tx3Task, "onConversationLocked");

            await tx3LockAcquired.wait;

            // Concurrent archive attempted while TX3 holds lock
            const archiveTask = scopeTx303.trackTask(
              convService.archiveConversation(subjectTx3, cTx303Id)
            );

            // Allow TX3 to commit
            allowTx3ToFinish.resolve();

            const tx3Res = await tx3Task;
            expect(tx3Res.kind).toBe("finalized");

            const archRes = await archiveTask;
            expect(archRes.kind).toBe("success");
          });

          // Verify assistant message persisted and conversation subsequently archived
          const msgs303 = await adminSql<{ count: string }[]>`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${cTx303Id} AND message_role = 'assistant'
          `;
          expect(Number(msgs303[0]?.count)).toBe(1);

          const [conv303Row] = await adminSql<{ lifecycle_status: string }[]>`
            SELECT lifecycle_status FROM workspace_private.conversations WHERE id = ${cTx303Id}
          `;
          expect(conv303Row?.lifecycle_status).toBe("archived");

          // S3-TX3-04 — Secuencial con comprobación física: Solicitud de eliminación de conversación antes de finalización
          const pTx304 = await projectService.createProject(subjectTx3, { name: "P S3-TX3-04" });
          const pTx304Id = pTx304.project.id;
          const cTx304 = await convService.createConversation(subjectTx3, {
            scopeKind: "project",
            projectId: pTx304Id,
          });
          if (cTx304.kind !== "success") throw new Error("Failed create cTx304");
          const cTx304Id = cTx304.conversation.id;

          const tx1Res304 = await tx1Service.executeTx1(subjectTx3, {
            conversationId: cTx304Id,
            messageText: "Pregunta TX3-04",
            idempotencyKey: "tx3_04_idem",
          });
          const tx2Res304 = await tx2Service.executeTx2({
            subjectId: subjectTx3,
            operationId: tx1Res304.operationId,
          });
          if (tx2Res304.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          await convService.requestConversationDeletion(subjectTx3, cTx304Id);

          const tx3Res304 = await executeTx3FromTx2Result(tx3Service, tx2Res304, {
            subjectId: subjectTx3,
            conversationId: cTx304Id,
          });
          expect(tx3Res304.kind).toBe("discarded_inactive");

          const msgs304 = await adminSql<{ count: string }[]>`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${cTx304Id} AND message_role = 'assistant'
          `;
          expect(Number(msgs304[0]?.count)).toBe(0);

          // User message is preserved
          const userMsgs304 = await adminSql<{ count: string }[]>`
            SELECT count(*) AS count FROM workspace_private.messages
            WHERE conversation_id = ${cTx304Id} AND message_role = 'user'
          `;
          expect(Number(userMsgs304[0]?.count)).toBe(1);

          // =========================================================================
          // GRUPO S3-REPLAY
          // =========================================================================

          // S3-REPLAY-01 — Secuencial con comprobación física: Proyecto archivado antes de Replay
          const pRep01 = await projectService.createProject(subjectReplay, { name: "P S3-REPLAY-01" });
          const pRep01Id = pRep01.project.id;
          const cRep01 = await convService.createConversation(subjectReplay, {
            scopeKind: "project",
            projectId: pRep01Id,
          });
          if (cRep01.kind !== "success") throw new Error("Failed create cRep01");
          const cRep01Id = cRep01.conversation.id;

          const initialTurn01 = await orchestrator.processConversationMessage(subjectReplay, {
            conversationId: cRep01Id,
            messageText: "Pregunta Replay 01",
            idempotencyKey: "rep_01_idem",
          });
          expect(initialTurn01.kind).toBe("completed_success");

          // Archivar el proyecto padre
          await projectService.archiveProject(subjectReplay, pRep01Id);

          // Intentar Replay: detecta padre inactivo bajo lock jerárquico y retorna conversation_inactive
          const replay01 = await orchestrator.processConversationMessage(subjectReplay, {
            conversationId: cRep01Id,
            messageText: "Pregunta Replay 01",
            idempotencyKey: "rep_01_idem",
          });
          expect(replay01.kind).toBe("conversation_inactive");
          expect("response" in replay01).toBe(false);

          // S3-REPLAY-02 — Concurrente con intercalación observable: Replay adquiere primero los locks frente a archivado concurrente (L3: signal enlazada)
          const pRep02 = await projectService.createProject(subjectReplay, { name: "P S3-REPLAY-02" });
          const pRep02Id = pRep02.project.id;
          const cRep02 = await convService.createConversation(subjectReplay, {
            scopeKind: "project",
            projectId: pRep02Id,
          });
          if (cRep02.kind !== "success") throw new Error("Failed create cRep02");
          const cRep02Id = cRep02.conversation.id;

          const initialTurn02 = await orchestrator.processConversationMessage(subjectReplay, {
            conversationId: cRep02Id,
            messageText: "Pregunta Replay 02",
            idempotencyKey: "rep_02_idem",
          });
          expect(initialTurn02.kind).toBe("completed_success");

          const scopeRep02 = new ConcurrencyScope();
          await scopeRep02.runWithCleanup(async () => {
            const replayLockAcquired = scopeRep02.createSignal();
            const allowReplayToFinish = scopeRep02.createSignal();

            const hookedOrchestrator = new PostgresWorkspaceConversationOrchestrator({
              tx1Service,
              tx2Service,
              tx3Service,
              coordinator: crossSchemaCoordinator,
              encryptionKey: testKey,
              encryptionKeyVersion: testKeyVersion,
              now: () => now,
              onReplayLocked: async () => {
                replayLockAcquired.resolve();
                await allowReplayToFinish.wait;
              },
            });

            const replayTask = scopeRep02.trackTask(
              hookedOrchestrator.processConversationMessage(subjectReplay, {
                conversationId: cRep02Id,
                messageText: "Pregunta Replay 02",
                idempotencyKey: "rep_02_idem",
              })
            );

            // L3: Enlazar señal de adquisición a la tarea de Replay
            bindHookAcquisitionSignal(replayLockAcquired, replayTask, "onReplayLocked");

            await replayLockAcquired.wait;

            // Attempt to archive project while Replay holds locks
            const archiveTask = scopeRep02.trackTask(
              projectService.archiveProject(subjectReplay, pRep02Id)
            );

            allowReplayToFinish.resolve();

            const repRes = await replayTask;
            expect(repRes.kind).toBe("completed_success");
            if (repRes.kind === "completed_success") {
              expect(repRes.isReplay).toBe(true);
            }

            const archRes = await archiveTask;
            expect(archRes.kind).toBe("success");
          });

          // Subsequent replay must fail closed
          const subsequentReplay02 = await orchestrator.processConversationMessage(subjectReplay, {
            conversationId: cRep02Id,
            messageText: "Pregunta Replay 02",
            idempotencyKey: "rep_02_idem",
          });
          expect(subsequentReplay02.kind).toBe("conversation_inactive");

          // S3-REPLAY-03 — Secuencial con comprobación física: Archivado antes de adquirir los locks de Replay
          const pRep03 = await projectService.createProject(subjectReplay, { name: "P S3-REPLAY-03" });
          const pRep03Id = pRep03.project.id;
          const cRep03 = await convService.createConversation(subjectReplay, {
            scopeKind: "project",
            projectId: pRep03Id,
          });
          if (cRep03.kind !== "success") throw new Error("Failed create cRep03");
          const cRep03Id = cRep03.conversation.id;

          const initialTurn03 = await orchestrator.processConversationMessage(subjectReplay, {
            conversationId: cRep03Id,
            messageText: "Pregunta Replay 03",
            idempotencyKey: "rep_03_idem",
          });
          expect(initialTurn03.kind).toBe("completed_success");

          // Archivar conversación antes de Replay
          await convService.archiveConversation(subjectReplay, cRep03Id);

          const replay03 = await orchestrator.processConversationMessage(subjectReplay, {
            conversationId: cRep03Id,
            messageText: "Pregunta Replay 03",
            idempotencyKey: "rep_03_idem",
          });
          expect(replay03.kind).toBe("conversation_inactive");
          expect("response" in replay03).toBe(false);

          // S3-REPLAY-04 — Secuencial con comprobación física: Resultado descartado por inactividad
          const pRep04 = await projectService.createProject(subjectReplay, { name: "P S3-REPLAY-04" });
          const pRep04Id = pRep04.project.id;
          const cRep04 = await convService.createConversation(subjectReplay, {
            scopeKind: "project",
            projectId: pRep04Id,
          });
          if (cRep04.kind !== "success") throw new Error("Failed create cRep04");
          const cRep04Id = cRep04.conversation.id;

          const tx1Res04 = await tx1Service.executeTx1(subjectReplay, {
            conversationId: cRep04Id,
            messageText: "Pregunta Replay 04 Drain",
            idempotencyKey: "rep_04_idem",
          });
          const tx2Res04 = await tx2Service.executeTx2({
            subjectId: subjectReplay,
            operationId: tx1Res04.operationId,
          });
          if (tx2Res04.kind !== "dispatch_completed") throw new Error("Expected dispatch_completed");

          // Archivar conversación para inducir Drain/Discard
          await convService.archiveConversation(subjectReplay, cRep04Id);

          const tx3Res04 = await executeTx3FromTx2Result(tx3Service, tx2Res04, {
            subjectId: subjectReplay,
            conversationId: cRep04Id,
          });
          expect(tx3Res04.kind).toBe("discarded_inactive");

          // Replay on discarded_inactive operation
          const replay04 = await orchestrator.processConversationMessage(subjectReplay, {
            conversationId: cRep04Id,
            messageText: "Pregunta Replay 04 Drain",
            idempotencyKey: "rep_04_idem",
          });
          expect(replay04.kind).toBe("conversation_inactive");
          expect("response" in replay04).toBe(false);

          // =========================================================================
          // GRUPO S3-MULTICONVERSACIÓN
          // =========================================================================

          // S3-MULTI-01 — Concurrente con orden no determinado: Dos conversaciones de un mismo proyecto serializadas sobre el padre
          const pMulti01 = await projectService.createProject(subjectMulti, { name: "P S3-MULTI-01" });
          const pMulti01Id = pMulti01.project.id;

          const cMulti01A = await convService.createConversation(subjectMulti, {
            scopeKind: "project",
            projectId: pMulti01Id,
          });
          const cMulti01B = await convService.createConversation(subjectMulti, {
            scopeKind: "project",
            projectId: pMulti01Id,
          });
          if (cMulti01A.kind !== "success" || cMulti01B.kind !== "success") {
            throw new Error("Failed create multi conversations");
          }

          const scopeMulti01 = new ConcurrencyScope();
          await scopeMulti01.runWithCleanup(async () => {
            const [resA, resB] = await Promise.all([
              scopeMulti01.trackTask(convService.archiveConversation(subjectMulti, cMulti01A.conversation.id)),
              scopeMulti01.trackTask(convService.requestConversationDeletion(subjectMulti, cMulti01B.conversation.id)),
            ]);
            expect(resA.kind).toBe("success");
            expect(resB.kind).toBe("success");
          });

          const [rowA] = await adminSql<{ lifecycle_status: string }[]>`
            SELECT lifecycle_status FROM workspace_private.conversations WHERE id = ${cMulti01A.conversation.id}
          `;
          const [rowB] = await adminSql<{ lifecycle_status: string }[]>`
            SELECT lifecycle_status FROM workspace_private.conversations WHERE id = ${cMulti01B.conversation.id}
          `;
          expect(rowA?.lifecycle_status).toBe("archived");
          expect(rowB?.lifecycle_status).toBe("deletion_requested");

          // S3-MULTI-02 — Secuencial con comprobación física: Archivado de proyecto invalida lógicamente ambas conversaciones hijas sin mutación cascada en sus filas
          const pMulti02 = await projectService.createProject(subjectMulti, { name: "P S3-MULTI-02" });
          const pMulti02Id = pMulti02.project.id;

          const cMulti02A = await convService.createConversation(subjectMulti, {
            scopeKind: "project",
            projectId: pMulti02Id,
          });
          const cMulti02B = await convService.createConversation(subjectMulti, {
            scopeKind: "project",
            projectId: pMulti02Id,
          });
          if (cMulti02A.kind !== "success" || cMulti02B.kind !== "success") {
            throw new Error("Failed create multi conversations");
          }
          const cMulti02AId = cMulti02A.conversation.id;
          const cMulti02BId = cMulti02B.conversation.id;

          // Archivar el proyecto padre
          await projectService.archiveProject(subjectMulti, pMulti02Id);

          // TX1 sobre ambas conversaciones hijas debe fallar
          let multiTx1AError: unknown = null;
          try {
            await tx1Service.executeTx1(subjectMulti, {
              conversationId: cMulti02AId,
              messageText: "Test hija A",
              idempotencyKey: "multi_tx1_a",
            });
          } catch (err) {
            multiTx1AError = err;
          }
          expect(multiTx1AError).toBeInstanceOf(WorkspaceConversationOwnershipError);

          let multiTx1BError: unknown = null;
          try {
            await tx1Service.executeTx1(subjectMulti, {
              conversationId: cMulti02BId,
              messageText: "Test hija B",
              idempotencyKey: "multi_tx1_b",
            });
          } catch (err) {
            multiTx1BError = err;
          }
          expect(multiTx1BError).toBeInstanceOf(WorkspaceConversationOwnershipError);

          // Mutación S1 sobre hija debe retornar conversation_not_found
          const archiveHijaRes = await convService.archiveConversation(subjectMulti, cMulti02AId);
          expect(archiveHijaRes.kind).toBe("conversation_not_found");

          // Verificar en DB que las filas hijas conservan su estado original (no hay UPDATE cascada)
          const [dbHijaA] = await adminSql<{ lifecycle_status: string }[]>`
            SELECT lifecycle_status FROM workspace_private.conversations WHERE id = ${cMulti02AId}
          `;
          const [dbHijaB] = await adminSql<{ lifecycle_status: string }[]>`
            SELECT lifecycle_status FROM workspace_private.conversations WHERE id = ${cMulti02BId}
          `;
          expect(dbHijaA?.lifecycle_status).toBe("active");
          expect(dbHijaB?.lifecycle_status).toBe("active");
        },
        {
          migrationFiles: S3_CONCURRENCY_MIGRATION_CHAIN_FILES,
        }
      );
    }
  );
});
