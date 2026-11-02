import {
  pgSchema,
  uuid,
  varchar,
  text,
  integer,
  timestamp,
  unique,
  uniqueIndex,
  index,
  foreignKey,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { subjectIdentities, analysisOperations } from "./hermes-control";

export const workspacePrivateSchema = pgSchema("workspace_private");

export const WORKSPACE_LIFECYCLE_STATUSES = [
  "active",
  "archived",
  "deletion_requested",
  "deleted",
] as const;

export type WorkspaceLifecycleStatus =
  (typeof WORKSPACE_LIFECYCLE_STATUSES)[number];

export function isWorkspaceLifecycleStatus(
  value: unknown
): value is WorkspaceLifecycleStatus {
  return (
    value === "active" ||
    value === "archived" ||
    value === "deletion_requested" ||
    value === "deleted"
  );
}

export const WORKSPACE_CONVERSATION_SCOPE_KINDS = [
  "general",
  "project",
] as const;

export type WorkspaceConversationScopeKind =
  (typeof WORKSPACE_CONVERSATION_SCOPE_KINDS)[number];

export function isWorkspaceConversationScopeKind(
  value: unknown
): value is WorkspaceConversationScopeKind {
  return value === "general" || value === "project";
}

/**
 * Discriminated union enforcing the structural invariant between conversation
 * scope_kind and project_id:
 * - 'general' conversations must have projectId = null
 * - 'project' conversations must have a non-empty projectId string
 */
export type WorkspaceConversationScopeContract =
  | {
      readonly scopeKind: "general";
      readonly projectId: null;
    }
  | {
      readonly scopeKind: "project";
      readonly projectId: string;
    };

export function isValidWorkspaceConversationScope(input: {
  readonly scopeKind: WorkspaceConversationScopeKind;
  readonly projectId: string | null;
}): input is WorkspaceConversationScopeContract {
  if (input.scopeKind === "general") {
    return input.projectId === null;
  }
  if (input.scopeKind === "project") {
    return typeof input.projectId === "string" && input.projectId.trim().length > 0;
  }
  return false;
}

export function assertValidWorkspaceConversationScope(input: {
  readonly scopeKind: WorkspaceConversationScopeKind;
  readonly projectId: string | null;
}): asserts input is WorkspaceConversationScopeContract {
  if (!isValidWorkspaceConversationScope(input)) {
    throw new Error(
      `Invalid workspace conversation scope combination: scope_kind=${input.scopeKind}, project_id=${String(input.projectId)}`
    );
  }
}

/**
 * Workspace Projects: User-owned private containers in workspace_private.
 *
 * Ownership anchor:
 * - subject_id references hermes_control.subject_identities(id) ON DELETE RESTRICT.
 * - UNIQUE(id, subject_id) enables composite foreign keys from child entities
 *   (such as conversations) so PostgreSQL physically rejects cross-subject links.
 *
 * Note on confidential fields:
 * - Encrypted project metadata and document links are deferred to the authorized
 *   encryption/document phase (EVII-01B / EVII-02) so EVII-01A introduces zero
 *   unencrypted confidential columns or partially functional tables.
 */
export const workspaceProjects = workspacePrivateSchema.table(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subjectId: uuid("subject_id")
      .notNull()
      .references(() => subjectIdentities.id, { onDelete: "restrict" }),
    name: varchar("name", { length: 255 })
      .notNull()
      .default("Proyecto sin título"),
    description: text("description"),
    lifecycleStatus: varchar("lifecycle_status", {
      length: 32,
      enum: WORKSPACE_LIFECYCLE_STATUSES,
    })
      .notNull()
      .default("active"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    deletionRequestedAt: timestamp("deletion_requested_at", {
      withTimezone: true,
    }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("projects_id_subject_id_uniq").on(table.id, table.subjectId),
    check(
      "projects_lifecycle_status_check",
      sql`${table.lifecycleStatus} IN ('active', 'archived', 'deletion_requested', 'deleted')`
    ),
    check(
      "projects_lifecycle_timestamps_check",
      sql`(${table.lifecycleStatus} = 'active' AND ${table.archivedAt} IS NULL AND ${table.deletionRequestedAt} IS NULL AND ${table.deletedAt} IS NULL) OR (${table.lifecycleStatus} = 'archived' AND ${table.deletionRequestedAt} IS NULL AND ${table.deletedAt} IS NULL) OR (${table.lifecycleStatus} = 'deletion_requested' AND ${table.deletionRequestedAt} IS NOT NULL AND ${table.deletedAt} IS NULL) OR (${table.lifecycleStatus} = 'deleted')`
    ),
    index("projects_subject_lifecycle_updated_idx").on(
      table.subjectId,
      table.lifecycleStatus,
      table.updatedAt
    ),
  ]
);

/**
 * Workspace Conversations: User-owned conversational threads in workspace_private.
 *
 * Invariants enforced at the PostgreSQL constraint layer:
 * 1. Ownership anchor: subject_id -> hermes_control.subject_identities(id) ON DELETE RESTRICT.
 * 2. Composite identity: UNIQUE(id, subject_id) to anchor future child entities
 *    (messages, conversation_document_links) with same-subject composite FKs.
 * 3. Scope separation:
 *    - scope_kind = 'general' requires project_id IS NULL.
 *    - scope_kind = 'project' requires project_id IS NOT NULL.
 * 4. Cross-subject isolation:
 *    - FOREIGN KEY (project_id, subject_id) REFERENCES workspace_private.projects(id, subject_id)
 *      prevents associating a conversation owned by subject A with a project owned by subject B.
 */
export const workspaceConversations = workspacePrivateSchema.table(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subjectId: uuid("subject_id")
      .notNull()
      .references(() => subjectIdentities.id, { onDelete: "restrict" }),
    scopeKind: varchar("scope_kind", {
      length: 16,
      enum: WORKSPACE_CONVERSATION_SCOPE_KINDS,
    }).notNull(),
    projectId: uuid("project_id"),
    lastTurnSequence: integer("last_turn_sequence").notNull().default(0),
    lifecycleStatus: varchar("lifecycle_status", {
      length: 32,
      enum: WORKSPACE_LIFECYCLE_STATUSES,
    })
      .notNull()
      .default("active"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    deletionRequestedAt: timestamp("deletion_requested_at", {
      withTimezone: true,
    }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("conversations_id_subject_id_uniq").on(table.id, table.subjectId),
    foreignKey({
      name: "conversations_project_subject_fk",
      columns: [table.projectId, table.subjectId],
      foreignColumns: [workspaceProjects.id, workspaceProjects.subjectId],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    check(
      "conversations_scope_kind_check",
      sql`${table.scopeKind} IN ('general', 'project')`
    ),
    check(
      "conversations_scope_project_check",
      sql`(${table.scopeKind} = 'general' AND ${table.projectId} IS NULL) OR (${table.scopeKind} = 'project' AND ${table.projectId} IS NOT NULL)`
    ),
    check(
      "conversations_last_turn_sequence_check",
      sql`${table.lastTurnSequence} >= 0`
    ),
    check(
      "conversations_lifecycle_status_check",
      sql`${table.lifecycleStatus} IN ('active', 'archived', 'deletion_requested', 'deleted')`
    ),
    check(
      "conversations_lifecycle_timestamps_check",
      sql`(${table.lifecycleStatus} = 'active' AND ${table.archivedAt} IS NULL AND ${table.deletionRequestedAt} IS NULL AND ${table.deletedAt} IS NULL) OR (${table.lifecycleStatus} = 'archived' AND ${table.deletionRequestedAt} IS NULL AND ${table.deletedAt} IS NULL) OR (${table.lifecycleStatus} = 'deletion_requested' AND ${table.deletionRequestedAt} IS NOT NULL AND ${table.deletedAt} IS NULL) OR (${table.lifecycleStatus} = 'deleted')`
    ),
    index("conversations_subject_scope_updated_idx").on(
      table.subjectId,
      table.scopeKind,
      table.lifecycleStatus,
      table.updatedAt
    ),
    index("conversations_project_subject_idx").on(
      table.projectId,
      table.subjectId
    ),
  ]
);

export const WORKSPACE_MESSAGE_ROLES = ["user", "assistant"] as const;

export type WorkspaceMessageRole = (typeof WORKSPACE_MESSAGE_ROLES)[number];

export function isWorkspaceMessageRole(
  value: unknown
): value is WorkspaceMessageRole {
  return value === "user" || value === "assistant";
}

export const WORKSPACE_MESSAGE_LIFECYCLE_STATUSES = [
  "active",
  "archived",
  "deletion_requested",
  "deleted",
] as const;

export type WorkspaceMessageLifecycleStatus =
  (typeof WORKSPACE_MESSAGE_LIFECYCLE_STATUSES)[number];

export function isWorkspaceMessageLifecycleStatus(
  value: unknown
): value is WorkspaceMessageLifecycleStatus {
  return (
    value === "active" ||
    value === "archived" ||
    value === "deletion_requested" ||
    value === "deleted"
  );
}

export const WORKSPACE_MESSAGE_ENCRYPTION_ALGORITHMS = [
  "aes-256-gcm",
] as const;

export type WorkspaceMessageEncryptionAlgorithm =
  (typeof WORKSPACE_MESSAGE_ENCRYPTION_ALGORITHMS)[number];

export function isWorkspaceMessageEncryptionAlgorithm(
  value: unknown
): value is WorkspaceMessageEncryptionAlgorithm {
  return value === "aes-256-gcm";
}

/**
 * Workspace Messages: User- and Assistant-owned private conversational turns in workspace_private.
 *
 * Invariants enforced at the PostgreSQL constraint layer:
 * 1. Ownership & cross-user isolation:
 *    - FOREIGN KEY (conversation_id, subject_id) REFERENCES workspace_private.conversations(id, subject_id)
 *      ON DELETE RESTRICT physically prevents associating a message with a conversation owned by a different subject.
 *    - subject_id -> hermes_control.subject_identities(id) ON DELETE RESTRICT.
 * 2. Uniqueness & order:
 *    - UNIQUE(conversation_id, turn_sequence) ensures deterministic sequential message ordering.
 *    - CHECK (turn_sequence > 0) guarantees 1-based strictly positive sequencing.
 *    - UNIQUE(id, subject_id) enables composite foreign keys from future child entities.
 * 3. Closed roles & lifecycle:
 *    - message_role IN ('user', 'assistant')
 *    - lifecycle_status IN ('active', 'archived', 'deleted')
 * 4. Authenticated Encryption at Rest (AES-256-GCM):
 *    - Zero plaintext columns (no text/plain, no plaintext_body, no content_text).
 *    - Encrypted envelope stored in key_version, algorithm, nonce, ciphertext, auth_tag.
 *    - Direct FK linkage to hermes_control.analysis_operations is deferred to full TX1/TX3 orchestration.
 */
export const workspaceMessages = workspacePrivateSchema.table(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subjectId: uuid("subject_id")
      .notNull()
      .references(() => subjectIdentities.id, { onDelete: "restrict" }),
    conversationId: uuid("conversation_id").notNull(),
    turnSequence: integer("turn_sequence").notNull(),
    messageRole: varchar("message_role", {
      length: 16,
      enum: WORKSPACE_MESSAGE_ROLES,
    }).notNull(),
    lifecycleStatus: varchar("lifecycle_status", {
      length: 32,
      enum: WORKSPACE_MESSAGE_LIFECYCLE_STATUSES,
    })
      .notNull()
      .default("active"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    deletionRequestedAt: timestamp("deletion_requested_at", {
      withTimezone: true,
    }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    keyVersion: varchar("key_version", { length: 32 }).notNull(),
    algorithm: varchar("algorithm", {
      length: 32,
      enum: WORKSPACE_MESSAGE_ENCRYPTION_ALGORITHMS,
    })
      .notNull()
      .default("aes-256-gcm"),
    nonce: varchar("nonce", { length: 64 }).notNull(),
    ciphertext: text("ciphertext").notNull(),
    authTag: varchar("auth_tag", { length: 64 }).notNull(),
    operationId: uuid("operation_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("messages_id_subject_id_uniq").on(table.id, table.subjectId),
    unique("messages_conversation_turn_uniq").on(
      table.conversationId,
      table.turnSequence
    ),
    foreignKey({
      name: "messages_conversation_subject_fk",
      columns: [table.conversationId, table.subjectId],
      foreignColumns: [
        workspaceConversations.id,
        workspaceConversations.subjectId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    foreignKey({
      name: "messages_operation_subject_fk",
      columns: [table.operationId, table.subjectId],
      foreignColumns: [
        analysisOperations.id,
        analysisOperations.subjectId,
      ],
    })
      .onDelete("restrict")
      .onUpdate("no action"),
    check("messages_turn_sequence_check", sql`${table.turnSequence} > 0`),
    check(
      "messages_message_role_check",
      sql`${table.messageRole} IN ('user', 'assistant')`
    ),
    check(
      "messages_lifecycle_status_check",
      sql`${table.lifecycleStatus} IN ('active', 'archived', 'deletion_requested', 'deleted')`
    ),
    check(
      "messages_lifecycle_timestamps_check",
      sql`(${table.lifecycleStatus} = 'active' AND ${table.archivedAt} IS NULL AND ${table.deletionRequestedAt} IS NULL AND ${table.deletedAt} IS NULL) OR (${table.lifecycleStatus} = 'archived' AND ${table.deletionRequestedAt} IS NULL AND ${table.deletedAt} IS NULL) OR (${table.lifecycleStatus} = 'deletion_requested' AND ${table.deletionRequestedAt} IS NOT NULL AND ${table.deletedAt} IS NULL) OR (${table.lifecycleStatus} = 'deleted')`
    ),
    check(
      "messages_algorithm_check",
      sql`${table.algorithm} IN ('aes-256-gcm')`
    ),
    check(
      "messages_key_version_not_empty",
      sql`length(${table.keyVersion}) > 0`
    ),
    check("messages_nonce_not_empty", sql`length(${table.nonce}) > 0`),
    check("messages_ciphertext_not_empty", sql`length(${table.ciphertext}) > 0`),
    check("messages_auth_tag_not_empty", sql`length(${table.authTag}) > 0`),
    index("messages_conversation_lifecycle_turn_idx").on(
      table.conversationId,
      table.lifecycleStatus,
      table.turnSequence
    ),
    index("messages_subject_lifecycle_created_idx").on(
      table.subjectId,
      table.lifecycleStatus,
      table.createdAt
    ),
    index("messages_operation_subject_idx").on(
      table.operationId,
      table.subjectId
    ),
    uniqueIndex("messages_operation_role_uniq")
      .on(table.operationId, table.messageRole)
      .where(sql`${table.operationId} IS NOT NULL`),
  ]
);

export type WorkspaceMessageSelect = typeof workspaceMessages.$inferSelect;
export type WorkspaceMessageInsert = typeof workspaceMessages.$inferInsert;

export interface WorkspaceMessageIdentityContract {
  readonly id: string;
  readonly subjectId: string;
  readonly conversationId: string;
  readonly turnSequence: number;
  readonly operationId?: string | null | undefined;
}

export const workspaceMessageIdentitySchema = z.object({
  id: z.string().uuid(),
  subjectId: z.string().uuid(),
  conversationId: z.string().uuid(),
  turnSequence: z.number().int().positive(),
  operationId: z.string().uuid().nullable().optional(),
});

export function parseWorkspaceMessageIdentity(
  input: unknown
): WorkspaceMessageIdentityContract {
  const result = workspaceMessageIdentitySchema.safeParse(input);
  if (!result.success) {
    throw new Error(
      `Invalid workspace message identity: ${result.error.message}`
    );
  }
  return result.data;
}

export function isValidWorkspaceMessageIdentity(
  input: unknown
): input is WorkspaceMessageIdentityContract {
  return workspaceMessageIdentitySchema.safeParse(input).success;
}

/**
 * Closed operational binding contracts for workspace messages (EVII-01B.2):
 * - Unlinked: message has no associated hermes_control operation (operationId: null).
 * - Linked: message is strictly bound to an operation owned by the same subject.
 */
export interface WorkspaceMessageUnlinkedBinding {
  readonly hasOperation: false;
  readonly operationId: null;
}

export interface WorkspaceMessageLinkedBinding {
  readonly hasOperation: true;
  readonly operationId: string;
  readonly subjectId: string;
  readonly messageRole: WorkspaceMessageRole;
}

export type WorkspaceMessageOperationalBinding =
  | WorkspaceMessageUnlinkedBinding
  | WorkspaceMessageLinkedBinding;

export const workspaceMessageOperationalBindingSchema = z.discriminatedUnion(
  "hasOperation",
  [
    z.object({
      hasOperation: z.literal(false),
      operationId: z.null(),
    }),
    z.object({
      hasOperation: z.literal(true),
      operationId: z.string().uuid(),
      subjectId: z.string().uuid(),
      messageRole: z.enum(WORKSPACE_MESSAGE_ROLES),
    }),
  ]
);

export function isWorkspaceMessageOperationalBinding(
  value: unknown
): value is WorkspaceMessageOperationalBinding {
  return workspaceMessageOperationalBindingSchema.safeParse(value).success;
}

export function parseWorkspaceMessageOperationalBinding(
  input: unknown
): WorkspaceMessageOperationalBinding {
  const result = workspaceMessageOperationalBindingSchema.safeParse(input);
  if (!result.success) {
    throw new Error(
      `Invalid workspace message operational binding: ${result.error.message}`
    );
  }
  return result.data;
}

/**
 * Validates consistent operational binding between message and operation:
 * 1. If operationId is null -> must be unlinked.
 * 2. If operationId is set -> must match operation.id and message.subjectId must match operation.subjectId.
 */
export function validateMessageOperationBinding(input: {
  readonly messageSubjectId: string;
  readonly operationId: string | null;
  readonly operation: {
    readonly id: string;
    readonly subjectId: string;
  } | null;
}): { readonly isBound: boolean; readonly operationId: string | null } {
  if (input.operationId === null) {
    if (input.operation !== null) {
      throw new Error(
        "Invalid message operational binding: operation object provided for null operationId"
      );
    }
    return { isBound: false, operationId: null };
  }

  if (input.operation === null) {
    throw new Error(
      "Invalid message operational binding: missing operation object for non-null operationId"
    );
  }

  if (input.operation.id !== input.operationId) {
    throw new Error(
      `Invalid message operational binding: operationId mismatch (expected ${input.operationId}, got ${input.operation.id})`
    );
  }

  if (input.operation.subjectId !== input.messageSubjectId) {
    throw new Error(
      `Cross-user operational binding prohibited: operation subject (${input.operation.subjectId}) does not match message subject (${input.messageSubjectId})`
    );
  }

  return { isBound: true, operationId: input.operationId };
}

export const workspaceMessageRoleSchema = z.enum(WORKSPACE_MESSAGE_ROLES);
export const workspaceMessageLifecycleStatusSchema = z.enum(
  WORKSPACE_MESSAGE_LIFECYCLE_STATUSES
);
export const workspaceMessageEncryptionAlgorithmSchema = z.enum(
  WORKSPACE_MESSAGE_ENCRYPTION_ALGORITHMS
);

export interface WorkspaceMessageEncryptedEnvelope {
  readonly keyVersion: string;
  readonly algorithm: WorkspaceMessageEncryptionAlgorithm;
  readonly nonce: string;
  readonly ciphertext: string;
  readonly authTag: string;
}

export const workspaceMessageEncryptedEnvelopeSchema = z.object({
  keyVersion: z.string().min(1).max(32),
  algorithm: z.literal("aes-256-gcm"),
  nonce: z.string().min(1).max(64),
  ciphertext: z.string().min(1),
  authTag: z.string().min(1).max(64),
});

/**
 * Structural TX1 Insertion Order Contract (EVII-01A Mandatory Correction):
 *
 * When a child entity in workspace_private (such as future workspace_private.messages)
 * declares an immediate composite foreign key:
 *   FOREIGN KEY (operation_id, subject_id)
 *   REFERENCES hermes_control.analysis_operations(id, subject_id)
 *   ON DELETE RESTRICT
 *
 * PostgreSQL evaluates immediate foreign keys at each INSERT statement.
 * Therefore, inserting the referencing message BEFORE inserting the parent
 * analysis_operations row would violate the FK constraint (SQLSTATE 23503).
 *
 * Note on deferred FK activation:
 * - Physical creation of workspace_private.messages and the composite UNIQUE(id, subject_id)
 *   extension on hermes_control.analysis_operations is deferred until the conversational
 *   and AES-256-GCM encryption phase (EVII-01B / EVII-02), preserving 100% of current
 *   hermes_control jurisprudence runtime contracts in EVII-01A.
 * - Any future TX1 implementation MUST follow WORKSPACE_TX1_EXECUTION_STEPS in exact order.
 */
export const WORKSPACE_TX1_EXECUTION_STEPS = [
  "generate_server_side_ids",
  "insert_operation_first",
  "insert_referencing_record_second",
  "reserve_capacity_in_transaction",
  "commit_transaction",
] as const;

export type WorkspaceTx1ExecutionStep =
  (typeof WORKSPACE_TX1_EXECUTION_STEPS)[number];

export interface WorkspaceTx1GeneratedIds {
  readonly subjectId: string;
  readonly conversationId: string;
  readonly operationId: string;
  readonly referencingRecordId: string;
}

export interface WorkspaceTx1InsertedOperation {
  readonly operationId: string;
  readonly subjectId: string;
}

export interface WorkspaceTx1InsertedReferencingRecord {
  readonly recordId: string;
  readonly operationId: string;
  readonly subjectId: string;
  readonly conversationId: string;
}

export interface WorkspaceTx1CapacityReservation {
  readonly operationId: string;
  readonly subjectId: string;
  readonly reservedUnits: number;
}

export interface WorkspaceTx1StepHandlers {
  generateIds(): Promise<WorkspaceTx1GeneratedIds> | WorkspaceTx1GeneratedIds;
  insertOperationFirst(
    ids: WorkspaceTx1GeneratedIds
  ): Promise<WorkspaceTx1InsertedOperation>;
  insertReferencingRecordSecond(
    ids: WorkspaceTx1GeneratedIds,
    operation: WorkspaceTx1InsertedOperation
  ): Promise<WorkspaceTx1InsertedReferencingRecord>;
  reserveCapacityInTransaction(
    ids: WorkspaceTx1GeneratedIds,
    operation: WorkspaceTx1InsertedOperation,
    referencingRecord: WorkspaceTx1InsertedReferencingRecord
  ): Promise<WorkspaceTx1CapacityReservation>;
}

export interface WorkspaceTx1ExecutionReceipt {
  readonly executedSteps: readonly WorkspaceTx1ExecutionStep[];
  readonly ids: WorkspaceTx1GeneratedIds;
  readonly operation: WorkspaceTx1InsertedOperation;
  readonly referencingRecord: WorkspaceTx1InsertedReferencingRecord;
  readonly capacityReservation: WorkspaceTx1CapacityReservation;
}

/**
 * Executes and verifies the structural TX1 sequence within a caller-supplied
 * atomic transaction scope:
 * 1. Generate server-side IDs upfront.
 * 2. Insert the parent operation FIRST so (operation_id, subject_id) exists.
 * 3. Insert the referencing message/turn record SECOND using the persisted (operation_id, subject_id).
 * 4. Reserve quota/commercial capacity in the SAME transaction when applicable.
 * 5. Commit all steps together, or roll back atomically on any failure.
 *
 * Strict TX1 / TX2 Separation:
 * - TX1 NEVER acquires a concurrency lease or dispatches to an external provider.
 * - TX2 (separate pre-dispatch transaction, not implemented in EVII-01A) is solely
 *   responsible for: operation claim/CAS (reserved -> provider_dispatch_started),
 *   acquiring the concurrency lease, daily provider usage control, and committing
 *   before external provider dispatch.
 * - TX1_TX3_CROSS_SCHEMA_RUNTIME: DESIGN_PENDING / NOT_PHYSICALLY_VERIFIED.
 */
export async function executeWorkspaceTx1AtomicSequence(
  runInTransaction: <T>(work: () => Promise<T>) => Promise<T>,
  handlers: WorkspaceTx1StepHandlers
): Promise<WorkspaceTx1ExecutionReceipt> {
  return await runInTransaction(async () => {
    const executedSteps: WorkspaceTx1ExecutionStep[] = [];

    const ids = await handlers.generateIds();
    if (
      !ids.subjectId.trim() ||
      !ids.conversationId.trim() ||
      !ids.operationId.trim() ||
      !ids.referencingRecordId.trim()
    ) {
      throw new Error("workspace_tx1_invalid_server_side_ids");
    }
    executedSteps.push("generate_server_side_ids");

    const operation = await handlers.insertOperationFirst(ids);
    if (
      operation.operationId !== ids.operationId ||
      operation.subjectId !== ids.subjectId
    ) {
      throw new Error("workspace_tx1_operation_identity_mismatch");
    }
    executedSteps.push("insert_operation_first");

    const referencingRecord = await handlers.insertReferencingRecordSecond(
      ids,
      operation
    );
    if (
      referencingRecord.recordId !== ids.referencingRecordId ||
      referencingRecord.operationId !== operation.operationId ||
      referencingRecord.subjectId !== operation.subjectId ||
      referencingRecord.conversationId !== ids.conversationId
    ) {
      throw new Error("workspace_tx1_referencing_record_fk_mismatch");
    }
    executedSteps.push("insert_referencing_record_second");

    const capacityReservation = await handlers.reserveCapacityInTransaction(
      ids,
      operation,
      referencingRecord
    );
    if (
      capacityReservation.operationId !== operation.operationId ||
      capacityReservation.subjectId !== operation.subjectId ||
      capacityReservation.reservedUnits < 1
    ) {
      throw new Error("workspace_tx1_invalid_capacity_reservation");
    }
    executedSteps.push("reserve_capacity_in_transaction");

    executedSteps.push("commit_transaction");

    return {
      executedSteps,
      ids,
      operation,
      referencingRecord,
      capacityReservation,
    };
  });
}
