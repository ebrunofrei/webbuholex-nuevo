/**
 * Capa de persistencia, verificación y teardown seguro en PostgreSQL para Hermes E2E.
 *
 * Controles de Seguridad Obligatorios (EVII-01B.3J-F-REVIEW-01):
 * 1. Verificación fail-closed de que PostgreSQL corresponde a un clúster local desechable.
 * 2. Rechazo inmediato ante hosts no locales (127.0.0.1 / localhost) o bases remotas.
 * 3. Restricción estricta de borrado: solo IDs registrados durante la ejecución actual.
 * 4. Validación de formato UUID canónico en subject_id antes de ejecutar cualquier DELETE.
 * 5. Prohibición absoluta de TRUNCATE, DROP o borrados masivos desprovistos de WHERE.
 * 6. Limpieza segura y resiliente por sujeto individual.
 */

import postgres from "postgres";
import type {
  ConversationDbRecord,
  MessageDbRecord,
  OperationDbRecord,
  ProjectDbRecord,
} from "./types";

const CANONICAL_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ALLOWED_DISPOSABLE_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

/**
 * Valida fail-closed que la cadena de conexión pertenezca físicamente a un entorno
 * de pruebas desechable local autorizado. Lanza error ante cualquier host desconocido o remoto.
 */
export function assertDisposableDatabaseTarget(connectionString: string): void {
  if (!connectionString || connectionString.trim() === "") {
    throw new Error("SEGURIDAD DISPOSABLE CLUSTER: Cadena de conexión vacía o indefinida.");
  }

  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch (err) {
    throw new Error(`SEGURIDAD DISPOSABLE CLUSTER: URL de conexión PostgreSQL malformada: ${String(err)}`);
  }

  // 1. Verificación de protocolo
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`SEGURIDAD DISPOSABLE CLUSTER: Protocolo no autorizado: '${parsed.protocol}'. Se exige postgres:/postgresql:`);
  }

  // 2. Verificación estricta de Host (solo loopback local permitido)
  const hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_DISPOSABLE_HOSTS.has(hostname)) {
    throw new Error(
      `SEGURIDAD DISPOSABLE CLUSTER: Rechazo fail-closed ante host no local: '${parsed.hostname}'. ` +
      "Las pruebas E2E solo están autorizadas contra entornos locales desechables (127.0.0.1 / localhost)."
    );
  }

  // 3. Verificación de nombre de base de datos (debe ser explícitamente de pruebas)
  const dbName = parsed.pathname.replace(/^\//, "").toLowerCase();
  if (dbName !== "hermes_test" && !dbName.endsWith("_test")) {
    throw new Error(
      `SEGURIDAD DISPOSABLE CLUSTER: Rechazo fail-closed ante base de datos no de prueba: '${dbName}'. ` +
      "Se exige una base de datos terminada en '_test' o explícitamente 'hermes_test'."
    );
  }
}

export interface HermesE2EDatabase {
  registerAuthorizedTestSubject(subjectId: string): void;
  findProjectByName(name: string): Promise<ProjectDbRecord | null>;
  findConversationByProjectId(projectId: string): Promise<ConversationDbRecord | null>;
  findMessagesByConversationId(conversationId: string): Promise<readonly MessageDbRecord[]>;
  findOperationById(operationId: string): Promise<OperationDbRecord | null>;
  grantProEntitlement(subjectId: string): Promise<void>;
  revokeEntitlement(subjectId: string): Promise<void>;
  cleanupSubjectData(subjectId: string): Promise<void>;
  verifyPhysicalDisposableTarget(): Promise<void>;
  close(): Promise<void>;
}

export function createHermesE2EDatabase(connectionString: string): HermesE2EDatabase {
  // Validación estática previa a cualquier apertura de socket
  assertDisposableDatabaseTarget(connectionString);

  const sql = postgres(connectionString);

  // Registro en memoria de sujetos generados en la corrida actual para restringir el teardown
  const registeredSubjectsInRun = new Set<string>();

  return {
    registerAuthorizedTestSubject(subjectId: string): void {
      if (!CANONICAL_UUID_REGEX.test(subjectId)) {
        throw new Error(`TEARDOWN SEGURIDAD: subjectId con formato UUID inválido: '${subjectId}'`);
      }
      registeredSubjectsInRun.add(subjectId.toLowerCase());
    },

    async verifyPhysicalDisposableTarget(): Promise<void> {
      interface DbCurrentInfo {
        readonly current_database: string;
      }
      const rows = await sql<DbCurrentInfo[]>`SELECT current_database() as current_database`;
      const activeDb = rows[0]?.current_database.toLowerCase();
      if (!activeDb || (activeDb !== "hermes_test" && !activeDb.endsWith("_test"))) {
        throw new Error(
          `SEGURIDAD DISPOSABLE CLUSTER: Comprobación física fallida. La base activa conectada es '${activeDb}', no una base '_test'.`
        );
      }
    },

    async findProjectByName(name: string): Promise<ProjectDbRecord | null> {
      const rows = await sql<ProjectDbRecord[]>`
        SELECT p.id, p.name, p.subject_id, si.provider, si.provider_subject_id
        FROM workspace_private.projects p
        JOIN hermes_control.subject_identities si ON si.id = p.subject_id
        WHERE p.name = ${name}
        LIMIT 1
      `;
      return rows[0] ?? null;
    },

    async findConversationByProjectId(projectId: string): Promise<ConversationDbRecord | null> {
      const rows = await sql<ConversationDbRecord[]>`
        SELECT c.id, c.project_id, c.subject_id, c.last_turn_sequence
        FROM workspace_private.conversations c
        WHERE c.project_id = ${projectId}
        ORDER BY c.created_at DESC
        LIMIT 1
      `;
      return rows[0] ?? null;
    },

    async findMessagesByConversationId(conversationId: string): Promise<readonly MessageDbRecord[]> {
      const rows = await sql<MessageDbRecord[]>`
        SELECT m.id, m.turn_sequence, m.message_role, m.operation_id, m.created_at
        FROM workspace_private.messages m
        WHERE m.conversation_id = ${conversationId}
        ORDER BY m.turn_sequence ASC
      `;
      return rows;
    },

    async findOperationById(operationId: string): Promise<OperationDbRecord | null> {
      const rows = await sql<OperationDbRecord[]>`
        SELECT id, status, platform_cost_status, user_quota_status
        FROM hermes_control.analysis_operations
        WHERE id = ${operationId}
        LIMIT 1
      `;
      return rows[0] ?? null;
    },

    async grantProEntitlement(subjectId: string): Promise<void> {
      if (!CANONICAL_UUID_REGEX.test(subjectId)) {
        throw new Error(`SEGURIDAD: subjectId con formato UUID inválido: '${subjectId}'`);
      }
      const now = new Date();
      const periodStart = new Date(now.getTime() - 86400000).toISOString();
      const periodEnd = new Date(now.getTime() + 30 * 86400000).toISOString();

      await sql`
        INSERT INTO hermes_control.subject_entitlements (
          subject_id, plan_tier, status, monthly_quota, period_start, period_end
        ) VALUES (
          ${subjectId}, 'pro', 'active', 100, ${periodStart}, ${periodEnd}
        )
        ON CONFLICT (subject_id) DO UPDATE SET
          status = 'active',
          monthly_quota = 100,
          period_start = ${periodStart},
          period_end = ${periodEnd}
      `;
    },

    async revokeEntitlement(subjectId: string): Promise<void> {
      if (!CANONICAL_UUID_REGEX.test(subjectId)) {
        throw new Error(`SEGURIDAD: subjectId con formato UUID inválido: '${subjectId}'`);
      }
      await sql`
        UPDATE hermes_control.subject_entitlements
        SET status = 'suspended', monthly_quota = 0
        WHERE subject_id = ${subjectId}
      `;
    },

    async cleanupSubjectData(subjectId: string): Promise<void> {
      // 1. Verificación de formato UUID estricto
      if (!CANONICAL_UUID_REGEX.test(subjectId)) {
        throw new Error(`TEARDOWN SEGURIDAD: Rechazo de subjectId inválido o malformado: '${subjectId}'`);
      }

      // 2. Verificación de pertenencia a la ejecución actual
      if (!registeredSubjectsInRun.has(subjectId.toLowerCase())) {
        throw new Error(
          `TEARDOWN SEGURIDAD: Rechazo de limpieza de subjectId ajeno a la ejecución actual: '${subjectId}'. ` +
          "La limpieza está estrictamente confinada a IDs generados por esta sesión."
        );
      }

      // 3. Ejecución de borrado granular y estrictamente parametrizado (Cero TRUNCATE / Cero DROP)
      await sql`
        DELETE FROM workspace_private.messages
        WHERE conversation_id IN (
          SELECT id FROM workspace_private.conversations WHERE subject_id = ${subjectId}
        )
      `;

      await sql`
        DELETE FROM hermes_control.concurrency_leases
        WHERE subject_id = ${subjectId}
      `;

      await sql`
        DELETE FROM hermes_control.analysis_operations
        WHERE subject_id = ${subjectId}
      `;

      await sql`
        DELETE FROM hermes_control.subject_quota_usage
        WHERE subject_id = ${subjectId}
      `;

      await sql`
        DELETE FROM hermes_control.subject_entitlements
        WHERE subject_id = ${subjectId}
      `;

      await sql`
        DELETE FROM workspace_private.conversations
        WHERE subject_id = ${subjectId}
      `;

      await sql`
        DELETE FROM workspace_private.projects
        WHERE subject_id = ${subjectId}
      `;

      await sql`
        DELETE FROM hermes_control.subject_identities
        WHERE id = ${subjectId}
      `;
    },

    async close(): Promise<void> {
      await sql.end();
    },
  };
}
