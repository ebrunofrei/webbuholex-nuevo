-- Migration 0045: Workspace Private Foundation Schema, Composite FKs & Least-Privilege Grants
-- Creates workspace_private schema, projects and conversations tables, composite ownership constraints,
-- indexes, and least-privilege runtime role boundaries (EVII-01A / EVII-01A-FIX-01).
--
-- Security & Cross-Schema Note:
-- - hermes_control_runtime receives ZERO grants on workspace_private so the existing
--   jurisprudence interpretation runtime cannot read or mutate private workspace data.
-- - TX1_TX3_CROSS_SCHEMA_RUNTIME: DESIGN_PENDING / NOT_PHYSICALLY_VERIFIED (deferred to
--   future conversational phase).

CREATE SCHEMA IF NOT EXISTS "workspace_private";
--> statement-breakpoint

REVOKE ALL ON SCHEMA "workspace_private" FROM PUBLIC;
--> statement-breakpoint

ALTER DEFAULT PRIVILEGES IN SCHEMA "workspace_private" REVOKE ALL ON TABLES FROM PUBLIC;
--> statement-breakpoint

ALTER DEFAULT PRIVILEGES IN SCHEMA "workspace_private" REVOKE ALL ON SEQUENCES FROM PUBLIC;
--> statement-breakpoint

ALTER DEFAULT PRIVILEGES IN SCHEMA "workspace_private" REVOKE ALL ON FUNCTIONS FROM PUBLIC;
--> statement-breakpoint

-- 1. Table: projects
CREATE TABLE IF NOT EXISTS "workspace_private"."projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_id" uuid NOT NULL,
	"lifecycle_status" varchar(16) DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_id_subject_id_uniq" UNIQUE("id","subject_id"),
	CONSTRAINT "projects_lifecycle_status_check" CHECK ("lifecycle_status" IN ('active', 'archived', 'deleted'))
);
--> statement-breakpoint

-- 2. Table: conversations
CREATE TABLE IF NOT EXISTS "workspace_private"."conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_id" uuid NOT NULL,
	"scope_kind" varchar(16) NOT NULL,
	"project_id" uuid,
	"last_turn_sequence" integer DEFAULT 0 NOT NULL,
	"lifecycle_status" varchar(16) DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversations_id_subject_id_uniq" UNIQUE("id","subject_id"),
	CONSTRAINT "conversations_scope_kind_check" CHECK ("scope_kind" IN ('general', 'project')),
	CONSTRAINT "conversations_scope_project_check" CHECK (("scope_kind" = 'general' AND "project_id" IS NULL) OR ("scope_kind" = 'project' AND "project_id" IS NOT NULL)),
	CONSTRAINT "conversations_last_turn_sequence_check" CHECK ("last_turn_sequence" >= 0),
	CONSTRAINT "conversations_lifecycle_status_check" CHECK ("lifecycle_status" IN ('active', 'archived', 'deleted'))
);
--> statement-breakpoint

-- Foreign Keys (ON DELETE RESTRICT ON UPDATE NO ACTION)
DO $$ BEGIN
 ALTER TABLE "workspace_private"."projects" ADD CONSTRAINT "projects_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "hermes_control"."subject_identities"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "workspace_private"."conversations" ADD CONSTRAINT "conversations_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "hermes_control"."subject_identities"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "workspace_private"."conversations" ADD CONSTRAINT "conversations_project_subject_fk" FOREIGN KEY ("project_id","subject_id") REFERENCES "workspace_private"."projects"("id","subject_id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

-- Indexes
CREATE INDEX IF NOT EXISTS "projects_subject_lifecycle_updated_idx" ON "workspace_private"."projects" USING btree ("subject_id","lifecycle_status","updated_at");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "conversations_subject_scope_updated_idx" ON "workspace_private"."conversations" USING btree ("subject_id","scope_kind","lifecycle_status","updated_at");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "conversations_project_subject_idx" ON "workspace_private"."conversations" USING btree ("project_id","subject_id");
--> statement-breakpoint

-- Security Foundation: Revoke PUBLIC Table Access & Provision Least-Privilege Roles
REVOKE ALL ON ALL TABLES IN SCHEMA "workspace_private" FROM PUBLIC;
--> statement-breakpoint

DO $$ BEGIN
  CREATE ROLE workspace_private_runtime NOLOGIN NOINHERIT;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  CREATE ROLE workspace_private_login LOGIN NOINHERIT;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

GRANT workspace_private_runtime TO workspace_private_login WITH INHERIT FALSE, SET TRUE, ADMIN FALSE;
--> statement-breakpoint

GRANT USAGE ON SCHEMA "workspace_private" TO workspace_private_runtime;
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON TABLE "workspace_private"."projects" TO workspace_private_runtime;
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON TABLE "workspace_private"."conversations" TO workspace_private_runtime;
--> statement-breakpoint

GRANT USAGE ON SCHEMA "hermes_control" TO workspace_private_runtime;
--> statement-breakpoint

GRANT SELECT ON TABLE "hermes_control"."subject_identities" TO workspace_private_runtime;
