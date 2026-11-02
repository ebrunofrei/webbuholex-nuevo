-- Migration 0054: Workspace Lifecycle States & Temporal Invariants (EVII-04-PRIVACY-03-PHASE-A2.1)
-- Preparatory non-destructive schema migration for workspace_private lifecycle states:
-- 1. Expands lifecycle_status from varchar(16) to varchar(32) on projects, conversations, and messages
--    to accommodate 'deletion_requested' (18 chars).
-- 2. Adds nullable lifecycle timestamps (archived_at, deletion_requested_at, deleted_at) with timezone
--    to projects, conversations, and messages.
-- 3. Expands lifecycle_status CHECK constraints to ('active', 'archived', 'deletion_requested', 'deleted').
-- 4. Adds backward-compatible temporal CHECK constraints enforcing:
--    - 'active' requires archived_at IS NULL, deletion_requested_at IS NULL, deleted_at IS NULL.
--    - 'archived' requires deletion_requested_at IS NULL, deleted_at IS NULL (without retroactively
--      requiring archived_at on pre-existing historical archived rows).
--    - 'deletion_requested' requires deletion_requested_at IS NOT NULL and deleted_at IS NULL.
--    - 'deleted' preserves compatibility with pre-existing historical deleted rows.
-- 5. Preserves all composite FKs (ON DELETE RESTRICT), indexes, AES-256-GCM columns, and least-privilege
--    role boundaries (zero DELETE grants on workspace_private).

-- 1. Expand lifecycle_status column length from varchar(16) to varchar(32)
ALTER TABLE "workspace_private"."projects"
  ALTER COLUMN "lifecycle_status" TYPE varchar(32);
--> statement-breakpoint

ALTER TABLE "workspace_private"."conversations"
  ALTER COLUMN "lifecycle_status" TYPE varchar(32);
--> statement-breakpoint

ALTER TABLE "workspace_private"."messages"
  ALTER COLUMN "lifecycle_status" TYPE varchar(32);
--> statement-breakpoint

-- 2. Add nullable lifecycle timestamp columns (timestamptz)
ALTER TABLE "workspace_private"."projects"
  ADD COLUMN IF NOT EXISTS "archived_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "deletion_requested_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;
--> statement-breakpoint

ALTER TABLE "workspace_private"."conversations"
  ADD COLUMN IF NOT EXISTS "archived_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "deletion_requested_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;
--> statement-breakpoint

ALTER TABLE "workspace_private"."messages"
  ADD COLUMN IF NOT EXISTS "archived_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "deletion_requested_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;
--> statement-breakpoint

-- 3. Update lifecycle_status CHECK constraints to include 'deletion_requested'
DO $$ BEGIN
  ALTER TABLE "workspace_private"."projects"
    DROP CONSTRAINT IF EXISTS "projects_lifecycle_status_check";
  ALTER TABLE "workspace_private"."projects"
    ADD CONSTRAINT "projects_lifecycle_status_check"
    CHECK ("lifecycle_status" IN ('active', 'archived', 'deletion_requested', 'deleted'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "workspace_private"."conversations"
    DROP CONSTRAINT IF EXISTS "conversations_lifecycle_status_check";
  ALTER TABLE "workspace_private"."conversations"
    ADD CONSTRAINT "conversations_lifecycle_status_check"
    CHECK ("lifecycle_status" IN ('active', 'archived', 'deletion_requested', 'deleted'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "workspace_private"."messages"
    DROP CONSTRAINT IF EXISTS "messages_lifecycle_status_check";
  ALTER TABLE "workspace_private"."messages"
    ADD CONSTRAINT "messages_lifecycle_status_check"
    CHECK ("lifecycle_status" IN ('active', 'archived', 'deletion_requested', 'deleted'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

-- 4. Add backward-compatible temporal coherence CHECK constraints
DO $$ BEGIN
  ALTER TABLE "workspace_private"."projects"
    DROP CONSTRAINT IF EXISTS "projects_lifecycle_timestamps_check";
  ALTER TABLE "workspace_private"."projects"
    ADD CONSTRAINT "projects_lifecycle_timestamps_check"
    CHECK (
      ("lifecycle_status" = 'active' AND "archived_at" IS NULL AND "deletion_requested_at" IS NULL AND "deleted_at" IS NULL)
      OR
      ("lifecycle_status" = 'archived' AND "deletion_requested_at" IS NULL AND "deleted_at" IS NULL)
      OR
      ("lifecycle_status" = 'deletion_requested' AND "deletion_requested_at" IS NOT NULL AND "deleted_at" IS NULL)
      OR
      ("lifecycle_status" = 'deleted')
    );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "workspace_private"."conversations"
    DROP CONSTRAINT IF EXISTS "conversations_lifecycle_timestamps_check";
  ALTER TABLE "workspace_private"."conversations"
    ADD CONSTRAINT "conversations_lifecycle_timestamps_check"
    CHECK (
      ("lifecycle_status" = 'active' AND "archived_at" IS NULL AND "deletion_requested_at" IS NULL AND "deleted_at" IS NULL)
      OR
      ("lifecycle_status" = 'archived' AND "deletion_requested_at" IS NULL AND "deleted_at" IS NULL)
      OR
      ("lifecycle_status" = 'deletion_requested' AND "deletion_requested_at" IS NOT NULL AND "deleted_at" IS NULL)
      OR
      ("lifecycle_status" = 'deleted')
    );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "workspace_private"."messages"
    DROP CONSTRAINT IF EXISTS "messages_lifecycle_timestamps_check";
  ALTER TABLE "workspace_private"."messages"
    ADD CONSTRAINT "messages_lifecycle_timestamps_check"
    CHECK (
      ("lifecycle_status" = 'active' AND "archived_at" IS NULL AND "deletion_requested_at" IS NULL AND "deleted_at" IS NULL)
      OR
      ("lifecycle_status" = 'archived' AND "deletion_requested_at" IS NULL AND "deleted_at" IS NULL)
      OR
      ("lifecycle_status" = 'deletion_requested' AND "deletion_requested_at" IS NOT NULL AND "deleted_at" IS NULL)
      OR
      ("lifecycle_status" = 'deleted')
    );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
