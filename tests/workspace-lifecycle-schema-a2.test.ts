// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@/database/schema";
import {
  workspaceProjects,
  workspaceConversations,
  workspaceMessages,
  WORKSPACE_LIFECYCLE_STATUSES,
  WORKSPACE_MESSAGE_LIFECYCLE_STATUSES,
  isWorkspaceLifecycleStatus,
  isWorkspaceMessageLifecycleStatus,
  workspaceMessageLifecycleStatusSchema,
} from "@/database/schema/workspace-private";
import {
  withWorkspacePrivateRole,
  withWorkspaceCoordinatorRole,
} from "@/database/roles";
import {
  encryptWorkspaceMessagePayload,
  WORKSPACE_MESSAGE_KEY_BYTES,
} from "@/lib/security/workspace-message-encryption";
import { PostgresWorkspaceProjectManagementService } from "@/lib/workspace/workspace-project-management-service";
import { PostgresWorkspaceConversationManagementService } from "@/lib/workspace/workspace-conversation-management-service";
import {
  inspectColumns,
  inspectForeignKeys,
  requireDefined,
  requireStringField,
  validateTestDatabaseUrl,
  validateAdminDatabaseUrl,
  JurisprudenceMigrationTestHarnessError,
} from "./helpers/jurisprudence-migration-harness";

const MAX_POSTGRES_ERROR_CAUSE_DEPTH = 5 as const;

function getPostgresErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (
    let depth = 0;
    depth <= MAX_POSTGRES_ERROR_CAUSE_DEPTH &&
    typeof current === "object" &&
    current !== null;
    depth += 1
  ) {
    if (
      "code" in current &&
      typeof current.code === "string" &&
      current.code.length > 0
    ) {
      return current.code;
    }
    if ("cause" in current) {
      current = current.cause;
    } else {
      break;
    }
  }
  return undefined;
}

const journalSchema = z.object({
  version: z.string(),
  dialect: z.string(),
  entries: z.array(
    z.object({
      idx: z.number(),
      version: z.string(),
      when: z.number(),
      tag: z.string(),
      breakpoints: z.boolean(),
    })
  ),
});

const WORKSPACE_A2_MIGRATION_CHAIN_PRE_0054 = [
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
] as const;

const MIGRATION_0054_FILE = "0054_workspace_lifecycle_states.sql" as const;

const WORKSPACE_CANONICAL_LOCK_NAMESPACE = "jurisprudence_harness" as const;
const WORKSPACE_CANONICAL_LOCK_KEYS = [
  "authorization",
  "hermes_control",
  "workspace_cluster_roles",
  "workspace_private",
] as const;

describe("EVII-04-PRIVACY-03-PHASE-A2.1: Preparación No Destructiva del Esquema de Ciclo de Vida", () => {
  const migrationsDir = join(process.cwd(), "database", "migrations");
  const journalPath = join(migrationsDir, "meta", "_journal.json");
  const migration54Path = join(migrationsDir, MIGRATION_0054_FILE);
  const migration54Sql = readFileSync(migration54Path, "utf8");

  // ===========================================================================
  // I. VERIFICACIÓN ESTÁTICA DE MIGRACIÓN 0054, JOURNAL Y CONTRATO DRIZZLE
  // ===========================================================================
  describe("I. Contrato SQL 0054, Journal y Esquema Drizzle (UNIT_CONTRACT_TESTS)", () => {
    it("1. registra 0054_workspace_lifecycle_states en _journal.json con idx 54 consecutivo y timestamp monotónico", () => {
      const journalRaw = readFileSync(journalPath, "utf8");
      const journal = journalSchema.parse(JSON.parse(journalRaw));

      const entry53 = journal.entries.find((e) => e.idx === 53);
      const entry54 = journal.entries.find((e) => e.idx === 54);

      expect(entry53).toBeDefined();
      expect(entry53?.tag).toBe("0053_workspace_project_metadata");

      expect(entry54).toBeDefined();
      expect(entry54?.tag).toBe("0054_workspace_lifecycle_states");
      expect(entry54?.version).toBe("7");
      expect(entry54?.breakpoints).toBe(true);
      expect(entry54?.when).toBeGreaterThan(entry53?.when ?? 0);

      const files = readdirSync(migrationsDir);
      expect(files).toContain(MIGRATION_0054_FILE);
    });

    it("2. verifica que el SQL de 0054 es aditivo y no destructivo (sin DROP TABLE, DELETE, TRUNCATE ni cambios de roles)", () => {
      const upperSql = migration54Sql.toUpperCase();
      expect(upperSql).not.toContain("DROP TABLE");
      expect(upperSql).not.toContain("DELETE FROM");
      expect(upperSql).not.toContain("TRUNCATE");
      expect(upperSql).not.toContain("GRANT DELETE");
      expect(upperSql).not.toContain("CREATE ROLE");
      expect(upperSql).not.toContain("ALTER ROLE");
      expect(upperSql).not.toContain("LIFECYCLE_PURGE_EVENTS");

      expect(migration54Sql).toContain(
        'ALTER TABLE "workspace_private"."projects"\n  ALTER COLUMN "lifecycle_status" TYPE varchar(32);'
      );
      expect(migration54Sql).toContain(
        'ALTER TABLE "workspace_private"."conversations"\n  ALTER COLUMN "lifecycle_status" TYPE varchar(32);'
      );
      expect(migration54Sql).toContain(
        'ALTER TABLE "workspace_private"."messages"\n  ALTER COLUMN "lifecycle_status" TYPE varchar(32);'
      );
    });

    it("3. extiende WORKSPACE_LIFECYCLE_STATUSES y WORKSPACE_MESSAGE_LIFECYCLE_STATUSES con deletion_requested", () => {
      expect(WORKSPACE_LIFECYCLE_STATUSES).toEqual([
        "active",
        "archived",
        "deletion_requested",
        "deleted",
      ]);
      expect(WORKSPACE_MESSAGE_LIFECYCLE_STATUSES).toEqual([
        "active",
        "archived",
        "deletion_requested",
        "deleted",
      ]);

      for (const status of [
        "active",
        "archived",
        "deletion_requested",
        "deleted",
      ]) {
        expect(isWorkspaceLifecycleStatus(status)).toBe(true);
        expect(isWorkspaceMessageLifecycleStatus(status)).toBe(true);
        expect(
          workspaceMessageLifecycleStatusSchema.safeParse(status).success
        ).toBe(true);
      }

      for (const invalid of ["pending", "purged", "restored", "", null, 123]) {
        expect(isWorkspaceLifecycleStatus(invalid)).toBe(false);
        expect(isWorkspaceMessageLifecycleStatus(invalid)).toBe(false);
        expect(
          workspaceMessageLifecycleStatusSchema.safeParse(invalid).success
        ).toBe(false);
      }
    });

    it("4. alinea varchar(32), columnas archivedAt/deletionRequestedAt/deletedAt y checks en las 3 tablas Drizzle", () => {
      const tables = [
        {
          table: workspaceProjects,
          name: "projects",
          statusCheck: "projects_lifecycle_status_check",
          timestampsCheck: "projects_lifecycle_timestamps_check",
        },
        {
          table: workspaceConversations,
          name: "conversations",
          statusCheck: "conversations_lifecycle_status_check",
          timestampsCheck: "conversations_lifecycle_timestamps_check",
        },
        {
          table: workspaceMessages,
          name: "messages",
          statusCheck: "messages_lifecycle_status_check",
          timestampsCheck: "messages_lifecycle_timestamps_check",
        },
      ] as const;

      for (const item of tables) {
        const cfg = getTableConfig(item.table);
        expect(cfg.schema).toBe("workspace_private");
        expect(cfg.name).toBe(item.name);

        const lifecycleCol = cfg.columns.find(
          (c) => c.name === "lifecycle_status"
        );
        expect(lifecycleCol).toBeDefined();
        expect(lifecycleCol?.getSQLType()).toBe("varchar(32)");
        expect(lifecycleCol?.notNull).toBe(true);
        expect(lifecycleCol?.default).toBe("active");

        for (const tsColName of [
          "archived_at",
          "deletion_requested_at",
          "deleted_at",
        ]) {
          const col = cfg.columns.find((c) => c.name === tsColName);
          expect(col).toBeDefined();
          expect(col?.notNull).toBe(false);
          expect(col?.getSQLType()).toBe("timestamp with time zone");
        }

        const checkNames = cfg.checks.map((c) => c.name);
        expect(checkNames).toContain(item.statusCheck);
        expect(checkNames).toContain(item.timestampsCheck);

        for (const fk of cfg.foreignKeys) {
          expect(fk.onDelete).toBe("restrict");
        }
      }
    });
  });

  // ===========================================================================
  // II. PRUEBAS FÍSICAS SOBRE POSTGRESQL 17 LOCAL DESECHABLE (127.0.0.1:54333/hermes_test)
  // ===========================================================================
  describe("II. Pruebas Físicas PostgreSQL 17 Local Desechable (PHYSICAL_POSTGRES_TESTS)", () => {
    const isTestDbConfigured =
      Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_DATABASE_URL) &&
      Boolean(process.env.JURISPRUDENCE_MIGRATION_TEST_ADMIN_URL) &&
      process.env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER === "true";

    it.skipIf(!isTestDbConfigured)(
      "ejecuta y verifica los 10 puntos físicos de la migración 0054 en 127.0.0.1:54333/hermes_test",
      async () => {
        const runnerUrl = validateTestDatabaseUrl(process.env);
        const adminUrl = validateAdminDatabaseUrl(process.env, runnerUrl);

        if (process.env.WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER !== "true") {
          throw new JurisprudenceMigrationTestHarnessError(
            "WORKSPACE_MIGRATION_TEST_DISPOSABLE_CLUSTER=true is required"
          );
        }

        // Strict target verification: 127.0.0.1:54333/hermes_test
        expect(runnerUrl.hostname).toBe("127.0.0.1");
        expect(runnerUrl.port).toBe("54333");
        expect(runnerUrl.pathname).toBe("/hermes_test");
        expect(adminUrl.hostname).toBe("127.0.0.1");
        expect(adminUrl.port).toBe("54333");
        expect(adminUrl.pathname).toBe("/hermes_test");

        const adminReserved = postgres(adminUrl.toString(), {
          max: 1,
          idle_timeout: 20,
          connect_timeout: 10,
          onnotice: () => { },
        });
        const runnerSql = postgres(runnerUrl.toString(), {
          max: 4,
          idle_timeout: 20,
          connect_timeout: 10,
          onnotice: () => { },
        });

        try {
          for (const lockKey of WORKSPACE_CANONICAL_LOCK_KEYS) {
            await adminReserved`
              SELECT pg_advisory_lock(
                hashtext(${WORKSPACE_CANONICAL_LOCK_NAMESPACE}),
                hashtext(${lockKey})
              )
            `;
          }

          // Verify no external non-system sibling databases exist in the disposable cluster
          const siblingDbs = await adminReserved`
            SELECT datname
            FROM pg_database
            WHERE datistemplate = false
              AND datname NOT IN ('postgres', 'hermes_test')
          `;
          expect(siblingDbs).toHaveLength(0);

          // Reset disposable schemas & test roles for a deterministic run
          await adminReserved.unsafe(`
            DROP SCHEMA IF EXISTS workspace_private CASCADE;
            DROP SCHEMA IF EXISTS hermes_control CASCADE;
            DROP SCHEMA IF EXISTS "authorization" CASCADE;
          `);
          const rolesToReset = [
            "workspace_coordinator_login",
            "workspace_coordinator_runtime",
            "workspace_private_login",
            "workspace_private_runtime",
            "hermes_control_login",
            "hermes_control_runtime",
            "operator_authorization_runtime",
            "complaints_authorization_login",
            "complaints_authorization_runtime",
          ];
          for (const roleName of rolesToReset) {
            try {
              await adminReserved.unsafe(`DROP OWNED BY "${roleName}"`);
              await adminReserved.unsafe(`DROP ROLE IF EXISTS "${roleName}"`);
            } catch {
              // Best effort
            }
          }

          // -------------------------------------------------------------------
          // 1 & 7. Aplicar migraciones hasta 0053, sembrar datos históricos
          //        (active, archived, deleted sin nuevas columnas) y luego aplicar 0054
          // -------------------------------------------------------------------
          for (const fileName of WORKSPACE_A2_MIGRATION_CHAIN_PRE_0054) {
            const sqlContent = readFileSync(
              join(migrationsDir, fileName),
              "utf8"
            );
            await adminReserved.unsafe(sqlContent);
          }

          const runnerRoleName = runnerUrl.username;
          await adminReserved.unsafe(`
            GRANT workspace_coordinator_runtime TO "${runnerRoleName}" WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
            GRANT workspace_private_runtime TO "${runnerRoleName}" WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
            GRANT hermes_control_runtime TO "${runnerRoleName}" WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
          `);

          const subjectA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
          const subjectB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
          await adminReserved`
            INSERT INTO hermes_control.subject_identities (id, provider, provider_subject_id)
            VALUES
              (${subjectA}, 'auth0', 'auth0|hist_user_a'),
              (${subjectB}, 'auth0', 'auth0|hist_user_b')
          `;

          const histProjActive = "11111111-1111-4111-8111-111111111101";
          const histProjArchived = "11111111-1111-4111-8111-111111111102";
          const histProjDeleted = "11111111-1111-4111-8111-111111111103";

          await adminReserved`
            INSERT INTO workspace_private.projects (id, subject_id, name, description, lifecycle_status)
            VALUES
              (${histProjActive}, ${subjectA}, 'Proyecto Histórico Activo', 'Desc activa', 'active'),
              (${histProjArchived}, ${subjectA}, 'Proyecto Histórico Archivado', NULL, 'archived'),
              (${histProjDeleted}, ${subjectA}, 'Proyecto Histórico Eliminado', NULL, 'deleted')
          `;

          const histConvActive = "22222222-2222-4222-8222-222222222201";
          const histConvArchived = "22222222-2222-4222-8222-222222222202";
          const histConvDeleted = "22222222-2222-4222-8222-222222222203";

          await adminReserved`
            INSERT INTO workspace_private.conversations (id, subject_id, scope_kind, project_id, last_turn_sequence, lifecycle_status)
            VALUES
              (${histConvActive}, ${subjectA}, 'project', ${histProjActive}, 3, 'active'),
              (${histConvArchived}, ${subjectA}, 'general', NULL, 0, 'archived'),
              (${histConvDeleted}, ${subjectA}, 'general', NULL, 0, 'deleted')
          `;

          const testKey = randomBytes(WORKSPACE_MESSAGE_KEY_BYTES);
          const makeEncryptedMsg = (turnSequence: number, text: string) =>
            encryptWorkspaceMessagePayload({
              plaintext: text,
              key: testKey,
              keyVersion: "v1",
              aad: {
                subjectId: subjectA,
                conversationId: histConvActive,
                turnSequence,
                messageRole: "user",
              },
            });

          const env1 = makeEncryptedMsg(1, "Turno histórico activo");
          const env2 = makeEncryptedMsg(2, "Turno histórico archivado");
          const env3 = makeEncryptedMsg(3, "Turno histórico eliminado");

          const histMsgActive = "33333333-3333-4333-8333-333333333301";
          const histMsgArchived = "33333333-3333-4333-8333-333333333302";
          const histMsgDeleted = "33333333-3333-4333-8333-333333333303";

          await adminReserved`
            INSERT INTO workspace_private.messages (
              id, subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
              key_version, algorithm, nonce, ciphertext, auth_tag
            )
            VALUES
              (${histMsgActive}, ${subjectA}, ${histConvActive}, 1, 'user', 'active', ${env1.keyVersion}, ${env1.algorithm}, ${env1.nonce}, ${env1.ciphertext}, ${env1.authTag}),
              (${histMsgArchived}, ${subjectA}, ${histConvActive}, 2, 'user', 'archived', ${env2.keyVersion}, ${env2.algorithm}, ${env2.nonce}, ${env2.ciphertext}, ${env2.authTag}),
              (${histMsgDeleted}, ${subjectA}, ${histConvActive}, 3, 'user', 'deleted', ${env3.keyVersion}, ${env3.algorithm}, ${env3.nonce}, ${env3.ciphertext}, ${env3.authTag})
          `;

          // Apply Migration 0054 over populated historical tables (and re-apply to prove idempotency)
          await adminReserved.unsafe(migration54Sql);
          await adminReserved.unsafe(migration54Sql);

          // -------------------------------------------------------------------
          // 2 & 3. Verificar tipos físicos varchar(32) y nuevas columnas timestamptz
          // -------------------------------------------------------------------
          for (const tableName of ["projects", "conversations", "messages"]) {
            const cols = await inspectColumns(
              adminReserved,
              "workspace_private",
              tableName
            );

            const lifecycleCol = cols.find(
              (c) => c.column_name === "lifecycle_status"
            );
            expect(lifecycleCol).toBeDefined();
            expect(lifecycleCol?.data_type).toBe("character varying");
            expect(lifecycleCol?.is_nullable).toBe("NO");

            const lenRows = await adminReserved`
              SELECT character_maximum_length
              FROM information_schema.columns
              WHERE table_schema = 'workspace_private'
                AND table_name = ${tableName}
                AND column_name = 'lifecycle_status'
            `;
            expect(Number(lenRows[0]?.character_maximum_length)).toBe(32);

            for (const tsColName of [
              "archived_at",
              "deletion_requested_at",
              "deleted_at",
            ]) {
              const tsCol = cols.find((c) => c.column_name === tsColName);
              expect(tsCol).toBeDefined();
              expect(tsCol?.data_type).toBe("timestamp with time zone");
              expect(tsCol?.is_nullable).toBe("YES");
            }
          }

          // -------------------------------------------------------------------
          // 4. Verificar restricciones CHECK efectivas en catálogo
          // -------------------------------------------------------------------
          const checkRows = await adminReserved`
            SELECT con.conname AS constraint_name, pg_get_constraintdef(con.oid) AS definition
            FROM pg_constraint con
            JOIN pg_class rel ON rel.oid = con.conrelid
            JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
            WHERE nsp.nspname = 'workspace_private'
              AND con.contype = 'c'
            ORDER BY con.conname
          `;
          const checkNames = checkRows.map((r) =>
            requireStringField(r, "constraint_name")
          );
          expect(checkNames).toContain("projects_lifecycle_status_check");
          expect(checkNames).toContain("projects_lifecycle_timestamps_check");
          expect(checkNames).toContain("conversations_lifecycle_status_check");
          expect(checkNames).toContain(
            "conversations_lifecycle_timestamps_check"
          );
          expect(checkNames).toContain("messages_lifecycle_status_check");
          expect(checkNames).toContain("messages_lifecycle_timestamps_check");

          // -------------------------------------------------------------------
          // 5. Conservación de claves foráneas y ON DELETE RESTRICT
          // -------------------------------------------------------------------
          const projectFks = await inspectForeignKeys(
            adminReserved,
            "workspace_private",
            "projects"
          );
          expect(projectFks).toHaveLength(1);
          expect(projectFks[0]?.constraint_name).toBe("projects_subject_id_fk");
          expect(projectFks[0]?.delete_rule).toBe("RESTRICT");

          const convFks = await inspectForeignKeys(
            adminReserved,
            "workspace_private",
            "conversations"
          );
          expect(convFks.map((f) => f.constraint_name)).toEqual([
            "conversations_project_subject_fk",
            "conversations_project_subject_fk",
            "conversations_subject_id_fk",
          ]);
          for (const fk of convFks) {
            expect(fk.delete_rule).toBe("RESTRICT");
          }

          const msgFks = await inspectForeignKeys(
            adminReserved,
            "workspace_private",
            "messages"
          );
          expect(msgFks.map((f) => f.constraint_name)).toEqual([
            "messages_conversation_subject_fk",
            "messages_conversation_subject_fk",
            "messages_operation_subject_fk",
            "messages_operation_subject_fk",
            "messages_subject_id_fk",
          ]);
          for (const fk of msgFks) {
            expect(fk.delete_rule).toBe("RESTRICT");
          }

          // -------------------------------------------------------------------
          // 6. Preservación de privilegios sin DELETE para roles ordinarios
          // -------------------------------------------------------------------
          for (const roleName of [
            "workspace_private_runtime",
            "workspace_coordinator_runtime",
          ]) {
            for (const tableName of ["projects", "conversations", "messages"]) {
              const privRows = await adminReserved`
                SELECT
                  has_table_privilege(${roleName}, ${`workspace_private.${tableName}`}, 'SELECT') AS can_select,
                  has_table_privilege(${roleName}, ${`workspace_private.${tableName}`}, 'INSERT') AS can_insert,
                  has_table_privilege(${roleName}, ${`workspace_private.${tableName}`}, 'UPDATE') AS can_update,
                  has_table_privilege(${roleName}, ${`workspace_private.${tableName}`}, 'DELETE') AS can_delete
              `;
              const p = requireDefined(privRows[0], "Expected privilege row");
              expect(p.can_select).toBe(true);
              expect(p.can_insert).toBe(true);
              expect(p.can_update).toBe(true);
              expect(p.can_delete).toBe(false);
            }
          }

          const hermesPrivRows = await adminReserved`
            SELECT
              has_schema_privilege('hermes_control_runtime', 'workspace_private', 'USAGE') AS can_use_schema
          `;
          expect(hermesPrivRows[0]?.can_use_schema).toBe(false);

          const runnerDb = drizzle(runnerSql, { schema });

          // Physical DELETE attempt under workspace_private_runtime must fail with 42501
          let deleteErrPrivate: unknown;
          try {
            await withWorkspacePrivateRole(runnerDb, async (tx) => {
              await tx.execute(
                sql`DELETE FROM workspace_private.projects WHERE id = ${histProjDeleted}::uuid`
              );
            });
          } catch (err) {
            deleteErrPrivate = err;
          }
          expect(getPostgresErrorCode(deleteErrPrivate)).toBe("42501");

          // Physical DELETE attempt under workspace_coordinator_runtime must fail with 42501
          let deleteErrCoordinator: unknown;
          try {
            await withWorkspaceCoordinatorRole(runnerDb, async (tx) => {
              await tx.execute(
                sql`DELETE FROM workspace_private.conversations WHERE id = ${histConvDeleted}::uuid`
              );
            });
          } catch (err) {
            deleteErrCoordinator = err;
          }
          expect(getPostgresErrorCode(deleteErrCoordinator)).toBe("42501");

          // -------------------------------------------------------------------
          // 7. Compatibilidad de registros históricos y de INSERTs sin nuevas columnas
          // -------------------------------------------------------------------
          const survivingProjects = await adminReserved`
            SELECT id, lifecycle_status, archived_at, deletion_requested_at, deleted_at
            FROM workspace_private.projects
            WHERE subject_id = ${subjectA}
            ORDER BY id
          `;
          expect(survivingProjects).toHaveLength(3);
          for (const row of survivingProjects) {
            expect(row.archived_at).toBeNull();
            expect(row.deletion_requested_at).toBeNull();
            expect(row.deleted_at).toBeNull();
          }

          // Post-0054 INSERTs omitting the new columns continue to work for active/archived/deleted
          await withWorkspacePrivateRole(runnerDb, async (tx) => {
            await tx.execute(sql`
              INSERT INTO workspace_private.projects (subject_id, name, lifecycle_status)
              VALUES
                (${subjectA}::uuid, 'Post-0054 Active Sin Columnas', 'active'),
                (${subjectA}::uuid, 'Post-0054 Archived Histórico Sin Columnas', 'archived'),
                (${subjectA}::uuid, 'Post-0054 Deleted Histórico Sin Columnas', 'deleted')
            `);
          });

          // -------------------------------------------------------------------
          // 8. Rechazo SQLSTATE 23514 ante registros inválidos
          // -------------------------------------------------------------------
          const expectCheckViolation = async (query: Promise<unknown>) => {
            let caught: unknown;
            try {
              await query;
            } catch (err) {
              caught = err;
            }
            expect(caught).toBeDefined();
            expect(getPostgresErrorCode(caught)).toBe("23514");
          };

          // 8a. deletion_requested sin deletion_requested_at (en projects, conversations, messages)
          await expectCheckViolation(
            adminReserved`
              INSERT INTO workspace_private.projects (subject_id, name, lifecycle_status, deletion_requested_at)
              VALUES (${subjectA}, 'Inválido sin ts', 'deletion_requested', NULL)
            `
          );
          await expectCheckViolation(
            adminReserved`
              INSERT INTO workspace_private.conversations (subject_id, scope_kind, project_id, lifecycle_status, deletion_requested_at)
              VALUES (${subjectA}, 'general', NULL, 'deletion_requested', NULL)
            `
          );
          const env4 = makeEncryptedMsg(4, "Turno inválido");
          await expectCheckViolation(
            adminReserved`
              INSERT INTO workspace_private.messages (
                subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                deletion_requested_at, key_version, algorithm, nonce, ciphertext, auth_tag
              )
              VALUES (
                ${subjectA}, ${histConvActive}, 4, 'user', 'deletion_requested',
                NULL, ${env4.keyVersion}, ${env4.algorithm}, ${env4.nonce}, ${env4.ciphertext}, ${env4.authTag}
              )
            `
          );

          // 8b. deletion_requested con deleted_at no nulo
          await expectCheckViolation(
            adminReserved`
              INSERT INTO workspace_private.projects (subject_id, name, lifecycle_status, deletion_requested_at, deleted_at)
              VALUES (${subjectA}, 'Inválido con deleted_at', 'deletion_requested', now(), now())
            `
          );

          // 8c. active con timestamps residuales (archived_at, deletion_requested_at o deleted_at)
          await expectCheckViolation(
            adminReserved`
              INSERT INTO workspace_private.projects (subject_id, name, lifecycle_status, archived_at)
              VALUES (${subjectA}, 'Activo con archived_at', 'active', now())
            `
          );
          await expectCheckViolation(
            adminReserved`
              INSERT INTO workspace_private.conversations (subject_id, scope_kind, project_id, lifecycle_status, deletion_requested_at)
              VALUES (${subjectA}, 'general', NULL, 'active', now())
            `
          );
          await expectCheckViolation(
            adminReserved`
              INSERT INTO workspace_private.messages (
                subject_id, conversation_id, turn_sequence, message_role, lifecycle_status,
                deleted_at, key_version, algorithm, nonce, ciphertext, auth_tag
              )
              VALUES (
                ${subjectA}, ${histConvActive}, 4, 'user', 'active',
                now(), ${env4.keyVersion}, ${env4.algorithm}, ${env4.nonce}, ${env4.ciphertext}, ${env4.authTag}
              )
            `
          );

          // 8d. archived con deletion_requested_at o deleted_at residual
          await expectCheckViolation(
            adminReserved`
              INSERT INTO workspace_private.projects (subject_id, name, lifecycle_status, archived_at, deletion_requested_at)
              VALUES (${subjectA}, 'Archived con deletion_requested_at', 'archived', now(), now())
            `
          );

          // 8e. Estado fuera del dominio permitido
          await expectCheckViolation(
            adminReserved`
              INSERT INTO workspace_private.projects (subject_id, name, lifecycle_status)
              VALUES (${subjectA}, 'Estado fuera de dominio', 'purged')
            `
          );
          await expectCheckViolation(
            adminReserved`
              INSERT INTO workspace_private.conversations (subject_id, scope_kind, project_id, lifecycle_status)
              VALUES (${subjectA}, 'general', NULL, 'pending_deletion')
            `
          );

          // -------------------------------------------------------------------
          // 9. Inserción válida de deletion_requested exclusivamente en base desechable
          // -------------------------------------------------------------------
          const validDelReqProjId = "44444444-4444-4444-8444-444444444401";
          const validDelReqConvId = "55555555-5555-4555-8555-555555555501";
          const validDelReqMsgId = "66666666-6666-4666-8666-666666666601";

          await withWorkspacePrivateRole(runnerDb, async (tx) => {
            const insertedProj = await tx
              .insert(workspaceProjects)
              .values({
                id: validDelReqProjId,
                subjectId: subjectA,
                name: "Proyecto en Solicitud de Baja",
                lifecycleStatus: "deletion_requested",
                deletionRequestedAt: new Date("2026-11-02T15:00:00.000Z"),
              })
              .returning({
                id: workspaceProjects.id,
                lifecycleStatus: workspaceProjects.lifecycleStatus,
                archivedAt: workspaceProjects.archivedAt,
                deletionRequestedAt: workspaceProjects.deletionRequestedAt,
                deletedAt: workspaceProjects.deletedAt,
              });

            expect(insertedProj).toHaveLength(1);
            expect(insertedProj[0]?.lifecycleStatus).toBe("deletion_requested");
            expect(insertedProj[0]?.archivedAt).toBeNull();
            expect(insertedProj[0]?.deletionRequestedAt).toBeInstanceOf(Date);
            expect(insertedProj[0]?.deletedAt).toBeNull();

            const insertedConv = await tx
              .insert(workspaceConversations)
              .values({
                id: validDelReqConvId,
                subjectId: subjectA,
                scopeKind: "project",
                projectId: validDelReqProjId,
                lastTurnSequence: 1,
                lifecycleStatus: "deletion_requested",
                archivedAt: new Date("2026-11-01T10:00:00.000Z"),
                deletionRequestedAt: new Date("2026-11-02T15:00:00.000Z"),
              })
              .returning({
                id: workspaceConversations.id,
                lifecycleStatus: workspaceConversations.lifecycleStatus,
                archivedAt: workspaceConversations.archivedAt,
                deletionRequestedAt: workspaceConversations.deletionRequestedAt,
                deletedAt: workspaceConversations.deletedAt,
              });

            expect(insertedConv).toHaveLength(1);
            expect(insertedConv[0]?.lifecycleStatus).toBe("deletion_requested");
            expect(insertedConv[0]?.archivedAt).toBeInstanceOf(Date);
            expect(insertedConv[0]?.deletionRequestedAt).toBeInstanceOf(Date);
            expect(insertedConv[0]?.deletedAt).toBeNull();

            const envDelReq = encryptWorkspaceMessagePayload({
              plaintext: "Mensaje en solicitud de baja",
              key: testKey,
              keyVersion: "v1",
              aad: {
                subjectId: subjectA,
                conversationId: validDelReqConvId,
                turnSequence: 1,
                messageRole: "user",
              },
            });

            const insertedMsg = await tx
              .insert(workspaceMessages)
              .values({
                id: validDelReqMsgId,
                subjectId: subjectA,
                conversationId: validDelReqConvId,
                turnSequence: 1,
                messageRole: "user",
                lifecycleStatus: "deletion_requested",
                deletionRequestedAt: new Date("2026-11-02T15:00:00.000Z"),
                keyVersion: envDelReq.keyVersion,
                algorithm: envDelReq.algorithm,
                nonce: envDelReq.nonce,
                ciphertext: envDelReq.ciphertext,
                authTag: envDelReq.authTag,
              })
              .returning({
                id: workspaceMessages.id,
                lifecycleStatus: workspaceMessages.lifecycleStatus,
                deletionRequestedAt: workspaceMessages.deletionRequestedAt,
                deletedAt: workspaceMessages.deletedAt,
              });

            expect(insertedMsg).toHaveLength(1);
            expect(insertedMsg[0]?.lifecycleStatus).toBe("deletion_requested");
            expect(insertedMsg[0]?.deletionRequestedAt).toBeInstanceOf(Date);
            expect(insertedMsg[0]?.deletedAt).toBeNull();
          });

          // -------------------------------------------------------------------
          // 10. Ausencia de regresiones en consultas de servicios existentes
          // -------------------------------------------------------------------
          const projectService = new PostgresWorkspaceProjectManagementService({
            db: runnerDb,
          });
          const convService =
            new PostgresWorkspaceConversationManagementService({
              db: runnerDb,
              config: {
                encryptionKey: testKey,
                encryptionKeyVersion: "v1",
              },
            });

          // List projects for subjectA only returns active projects (excludes archived, deletion_requested, deleted)
          const projectsList = await projectService.listProjects(subjectA, {
            limit: 20,
          });
          expect(projectsList.kind).toBe("success");
          if (projectsList.kind === "success") {
            const ids = projectsList.items.map((p) => p.id);
            expect(ids).toContain(histProjActive);
            expect(ids).not.toContain(histProjArchived);
            expect(ids).not.toContain(histProjDeleted);
            expect(ids).not.toContain(validDelReqProjId);
          }

          // getProject on deletion_requested project returns project_not_found
          const getDelReqProj = await projectService.getProject(
            subjectA,
            validDelReqProjId
          );
          expect(getDelReqProj.kind).toBe("project_not_found");

          // getConversation on deletion_requested conversation returns conversation_not_found
          const getDelReqConv = await convService.getConversation(
            subjectA,
            validDelReqConvId
          );
          expect(getDelReqConv.kind).toBe("conversation_not_found");

          // listMessages on active conversation returns only active message (turn 1)
          const msgsList = await convService.listMessages(
            subjectA,
            histConvActive,
            {
              limit: 20,
              direction: "asc",
            }
          );
          expect(msgsList.kind).toBe("success");
          if (msgsList.kind === "success") {
            expect(msgsList.items).toHaveLength(1);
            expect(msgsList.items[0]?.id).toBe(histMsgActive);
            expect(msgsList.items[0]?.content).toBe("Turno histórico activo");
          }
        } finally {
          // Clean up disposable schemas and roles created during this test
          try {
            await adminReserved.unsafe(`
              DROP SCHEMA IF EXISTS workspace_private CASCADE;
              DROP SCHEMA IF EXISTS hermes_control CASCADE;
              DROP SCHEMA IF EXISTS "authorization" CASCADE;
            `);
            const cleanupRoles = [
              "workspace_coordinator_login",
              "workspace_coordinator_runtime",
              "workspace_private_login",
              "workspace_private_runtime",
              "hermes_control_login",
              "hermes_control_runtime",
              "operator_authorization_runtime",
              "complaints_authorization_login",
              "complaints_authorization_runtime",
            ];
            for (const roleName of cleanupRoles) {
              try {
                await adminReserved.unsafe(`DROP OWNED BY "${roleName}"`);
                await adminReserved.unsafe(`DROP ROLE IF EXISTS "${roleName}"`);
              } catch {
                // Best effort
              }
            }
          } catch {
            // Best effort
          }

          for (const lockKey of [...WORKSPACE_CANONICAL_LOCK_KEYS].reverse()) {
            try {
              await adminReserved`
                SELECT pg_advisory_unlock(
                  hashtext(${WORKSPACE_CANONICAL_LOCK_NAMESPACE}),
                  hashtext(${lockKey})
                )
              `;
            } catch {
              // Best effort
            }
          }

          await runnerSql.end({ timeout: 5 });
          await adminReserved.end({ timeout: 5 });
        }
      }
    );
  });
});
