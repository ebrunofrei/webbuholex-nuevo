-- Migration 0049: Workspace Conversational Operations Schema & Constraint Harmonization
-- Adds feature discriminator and request_fingerprint columns to hermes_control.analysis_operations,
-- relaxes record_id and record_version nullability for workspace_conversation operations,
-- and replaces record_version check with conditional feature-scoped check constraints (EVII-01B.3B).
--
-- Security & Operational Invariants:
-- 1. Additive & Strictly Backward Compatible:
--    - feature defaults to 'jurisprudence_interpretation' for all historical and jurisprudence records.
--    - jurisprudence_interpretation operations MUST have record_id NOT NULL and record_version NOT NULL and record_version > 0.
--    - workspace_conversation operations MUST have record_id IS NULL and record_version IS NULL (no artificial/fake IDs).
-- 2. Idempotent Fingerprint Protection:
--    - request_fingerprint stores versioned HMAC digest (v1:<hex>) computed from server-side secrets,
--      preventing dictionary reversal of confidential user input while enabling reliable payload collision detection.
-- 3. Least Privilege Invariants:
--    - Zero grant escalation. Existing hermes_control_runtime, workspace_private_runtime, and
--      workspace_coordinator_runtime retain their exact boundaries.

-- 1. Add feature column with default 'jurisprudence_interpretation'
DO $$ BEGIN
  ALTER TABLE "hermes_control"."analysis_operations"
    ADD COLUMN "feature" varchar(32) DEFAULT 'jurisprudence_interpretation' NOT NULL;
EXCEPTION
  WHEN duplicate_column THEN null;
END $$;
--> statement-breakpoint

-- 2. Add feature check constraint
DO $$ BEGIN
  ALTER TABLE "hermes_control"."analysis_operations"
    ADD CONSTRAINT "analysis_operations_feature_check"
    CHECK ("feature" IN ('jurisprudence_interpretation', 'workspace_conversation'));
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

-- 3. Add request_fingerprint column
DO $$ BEGIN
  ALTER TABLE "hermes_control"."analysis_operations"
    ADD COLUMN "request_fingerprint" varchar(128);
EXCEPTION
  WHEN duplicate_column THEN null;
END $$;
--> statement-breakpoint

-- 4. Relax NOT NULL constraints on record_id and record_version
ALTER TABLE "hermes_control"."analysis_operations"
  ALTER COLUMN "record_id" DROP NOT NULL;
--> statement-breakpoint

ALTER TABLE "hermes_control"."analysis_operations"
  ALTER COLUMN "record_version" DROP NOT NULL;
--> statement-breakpoint

-- 5. Drop unconditional record_version check constraint
DO $$ BEGIN
  ALTER TABLE "hermes_control"."analysis_operations"
    DROP CONSTRAINT "analysis_operations_record_version_check";
EXCEPTION
  WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint

-- 6. Add conditional feature-scoped check constraint
DO $$ BEGIN
  ALTER TABLE "hermes_control"."analysis_operations"
    ADD CONSTRAINT "analysis_operations_feature_record_check"
    CHECK (
      ("feature" = 'jurisprudence_interpretation' AND "record_id" IS NOT NULL AND "record_version" IS NOT NULL AND "record_version" > 0)
      OR
      ("feature" = 'workspace_conversation' AND "record_id" IS NULL AND "record_version" IS NULL)
    );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
