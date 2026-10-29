-- Migration 0047: Workspace Messages Operational Binding & Idempotent Identity
-- Adds UNIQUE(id, subject_id) on hermes_control.analysis_operations,
-- adds operation_id column to workspace_private.messages with composite FK (operation_id, subject_id),
-- and establishes partial unique index on (operation_id, message_role) for turn-level replay idempotency (EVII-01B.2).
--
-- Security & Operational Invariants:
-- 1. Subject Ownership:
--    - Composite FK (operation_id, subject_id) REFERENCES hermes_control.analysis_operations(id, subject_id)
--      ON DELETE RESTRICT physically prevents cross-user operation association at the database engine level.
-- 2. Nullability Policy:
--    - operation_id IS NULL is permitted for non-operational messages (historical, system, conversational-only turns).
--    - operation_id IS NOT NULL requires referential integrity against an existing operation owned by the same subject.
-- 3. Idempotent Replay & Single Association:
--    - Partial UNIQUE INDEX on (operation_id, message_role) WHERE operation_id IS NOT NULL ensures at most one user
--      message and at most one assistant message can link to an operation, preventing duplicate message creation
--      on retry or replay.
-- 4. Zero Permission Escalation:
--    - hermes_control_runtime receives ZERO additional permissions on workspace_private.
--    - workspace_private_runtime retains least-privilege SELECT, INSERT, UPDATE (NO DELETE).

-- 1. Composite UNIQUE on hermes_control.analysis_operations(id, subject_id)
DO $$ BEGIN
  ALTER TABLE "hermes_control"."analysis_operations"
    ADD CONSTRAINT "analysis_operations_id_subject_id_uniq" UNIQUE ("id", "subject_id");
EXCEPTION
  WHEN duplicate_object THEN null;
  WHEN duplicate_table THEN null;
END $$;
--> statement-breakpoint

-- 2. Add operation_id column to workspace_private.messages
DO $$ BEGIN
  ALTER TABLE "workspace_private"."messages"
    ADD COLUMN "operation_id" uuid;
EXCEPTION
  WHEN duplicate_column THEN null;
END $$;
--> statement-breakpoint

-- 3. Composite Foreign Key from workspace_private.messages to hermes_control.analysis_operations
DO $$ BEGIN
  ALTER TABLE "workspace_private"."messages"
    ADD CONSTRAINT "messages_operation_subject_fk"
    FOREIGN KEY ("operation_id", "subject_id")
    REFERENCES "hermes_control"."analysis_operations"("id", "subject_id")
    ON DELETE restrict
    ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

-- 4. Composite index on (operation_id, subject_id)
CREATE INDEX IF NOT EXISTS "messages_operation_subject_idx"
  ON "workspace_private"."messages" USING btree ("operation_id", "subject_id");
--> statement-breakpoint

-- 5. Partial UNIQUE index on (operation_id, message_role) WHERE operation_id IS NOT NULL
CREATE UNIQUE INDEX IF NOT EXISTS "messages_operation_role_uniq"
  ON "workspace_private"."messages" USING btree ("operation_id", "message_role")
  WHERE "operation_id" IS NOT NULL;
