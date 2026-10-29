-- Migration 0046: Workspace Private Messages Schema, Composite Constraints & Least-Privilege Grants
-- Adds workspace_private.messages with composite FK (conversation_id, subject_id),
-- turn sequence uniqueness, closed role and lifecycle enums, AES-256-GCM envelope columns,
-- and least-privilege runtime role boundaries (EVII-01B.1).
--
-- Security & Operational Notes:
-- - Composite FK (conversation_id, subject_id) references workspace_private.conversations(id, subject_id)
--   ON DELETE RESTRICT, physically preventing cross-user message associations.
-- - UNIQUE(conversation_id, turn_sequence) and CHECK (turn_sequence > 0) enforce physical
--   ordering integrity within each conversation.
-- - Plaintext columns are strictly prohibited; payload is stored exclusively in authenticated
--   AES-256-GCM envelope columns (key_version, algorithm, nonce, ciphertext, auth_tag).
-- - workspace_private_runtime is granted SELECT, INSERT, UPDATE only (NO DELETE).
-- - hermes_control_runtime receives ZERO grants on workspace_private.messages.
-- - Direct FK linkage to hermes_control.analysis_operations is deferred to full TX1/TX3 orchestration.

CREATE TABLE IF NOT EXISTS "workspace_private"."messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"turn_sequence" integer NOT NULL,
	"message_role" varchar(16) NOT NULL,
	"lifecycle_status" varchar(16) DEFAULT 'active' NOT NULL,
	"key_version" varchar(32) NOT NULL,
	"algorithm" varchar(32) DEFAULT 'aes-256-gcm' NOT NULL,
	"nonce" varchar(64) NOT NULL,
	"ciphertext" text NOT NULL,
	"auth_tag" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "messages_id_subject_id_uniq" UNIQUE("id","subject_id"),
	CONSTRAINT "messages_conversation_turn_uniq" UNIQUE("conversation_id","turn_sequence"),
	CONSTRAINT "messages_turn_sequence_check" CHECK ("turn_sequence" > 0),
	CONSTRAINT "messages_message_role_check" CHECK ("message_role" IN ('user', 'assistant')),
	CONSTRAINT "messages_lifecycle_status_check" CHECK ("lifecycle_status" IN ('active', 'archived', 'deleted')),
	CONSTRAINT "messages_algorithm_check" CHECK ("algorithm" IN ('aes-256-gcm')),
	CONSTRAINT "messages_key_version_not_empty" CHECK (length("key_version") > 0),
	CONSTRAINT "messages_nonce_not_empty" CHECK (length("nonce") > 0),
	CONSTRAINT "messages_ciphertext_not_empty" CHECK (length("ciphertext") > 0),
	CONSTRAINT "messages_auth_tag_not_empty" CHECK (length("auth_tag") > 0)
);
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "workspace_private"."messages" ADD CONSTRAINT "messages_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "hermes_control"."subject_identities"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "workspace_private"."messages" ADD CONSTRAINT "messages_conversation_subject_fk" FOREIGN KEY ("conversation_id","subject_id") REFERENCES "workspace_private"."conversations"("id","subject_id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "messages_conversation_lifecycle_turn_idx" ON "workspace_private"."messages" USING btree ("conversation_id","lifecycle_status","turn_sequence");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "messages_subject_lifecycle_created_idx" ON "workspace_private"."messages" USING btree ("subject_id","lifecycle_status","created_at");
--> statement-breakpoint

REVOKE ALL ON TABLE "workspace_private"."messages" FROM PUBLIC;
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON TABLE "workspace_private"."messages" TO workspace_private_runtime;
