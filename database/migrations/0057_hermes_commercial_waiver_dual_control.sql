-- Migration 0057: Hermes Commercial Waiver Dual Control Schema Foundation
-- Relational foundation, life cycle constraints, audit trigger, and role isolation for commercial waivers

CREATE TABLE IF NOT EXISTS "hermes_control"."commercial_waiver_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operation_id" uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"requested_by_operator_id" uuid NOT NULL,
	"approved_by_operator_id" uuid,
	"status" varchar(32) DEFAULT 'pending_approval' NOT NULL,
	"units" integer NOT NULL,
	"policy_category" varchar(64) NOT NULL,
	"ticket_reference" varchar(64) NOT NULL,
	"justification" text NOT NULL,
	"request_fingerprint" varchar(64) NOT NULL,
	"approval_fingerprint" varchar(64),
	"expires_at" timestamp with time zone NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"resolution_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commercial_waiver_approvals_units_check" CHECK ("units" >= 1),
	CONSTRAINT "commercial_waiver_approvals_policy_category_check" CHECK ("policy_category" IN ('goodwill_customer_service', 'platform_incident_concession', 'disputed_billing_settlement')),
	CONSTRAINT "commercial_waiver_approvals_status_check" CHECK ("status" IN ('pending_approval', 'approved', 'rejected', 'revoked', 'expired', 'consumed')),
	CONSTRAINT "commercial_waiver_approvals_expiry_check" CHECK ("expires_at" > "requested_at"),
	CONSTRAINT "commercial_waiver_approvals_justification_check" CHECK (char_length(trim("justification")) >= 20),
	CONSTRAINT "commercial_waiver_approvals_ticket_ref_check" CHECK (char_length(trim("ticket_reference")) >= 3),
	CONSTRAINT "commercial_waiver_approvals_request_fp_check" CHECK ("request_fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "commercial_waiver_approvals_approval_fp_check" CHECK ("approval_fingerprint" IS NULL OR "approval_fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "commercial_waiver_approvals_separation_of_duty_check" CHECK (
		"approved_by_operator_id" IS NULL OR "approved_by_operator_id" <> "requested_by_operator_id"
	),
	CONSTRAINT "commercial_waiver_approvals_pending_state_check" CHECK (
		"status" <> 'pending_approval' OR (
			"approved_by_operator_id" IS NULL AND
			"approved_at" IS NULL AND
			"approval_fingerprint" IS NULL AND
			"resolution_id" IS NULL AND
			"consumed_at" IS NULL
		)
	),
	CONSTRAINT "commercial_waiver_approvals_approved_state_check" CHECK (
		"status" <> 'approved' OR (
			"approved_by_operator_id" IS NOT NULL AND
			"approved_at" IS NOT NULL AND
			"approval_fingerprint" IS NOT NULL AND
			"resolution_id" IS NULL AND
			"consumed_at" IS NULL
		)
	),
	CONSTRAINT "commercial_waiver_approvals_consumed_state_check" CHECK (
		"status" <> 'consumed' OR (
			"approved_by_operator_id" IS NOT NULL AND
			"approved_at" IS NOT NULL AND
			"approval_fingerprint" IS NOT NULL AND
			"resolution_id" IS NOT NULL AND
			"consumed_at" IS NOT NULL AND
			"consumed_at" <= "expires_at"
		)
	),
	CONSTRAINT "commercial_waiver_approvals_terminal_unconsumed_check" CHECK (
		"status" NOT IN ('rejected', 'revoked', 'expired') OR (
			"resolution_id" IS NULL AND
			"consumed_at" IS NULL
		)
	)
);
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "hermes_control"."commercial_waiver_approvals" ADD CONSTRAINT "commercial_waiver_approvals_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "hermes_control"."analysis_operations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "hermes_control"."commercial_waiver_approvals" ADD CONSTRAINT "commercial_waiver_approvals_subject_id_fk" FOREIGN KEY ("subject_id") REFERENCES "hermes_control"."subject_identities"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "hermes_control"."commercial_waiver_approvals" ADD CONSTRAINT "commercial_waiver_approvals_requested_by_fk" FOREIGN KEY ("requested_by_operator_id") REFERENCES "authorization"."operators"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "hermes_control"."commercial_waiver_approvals" ADD CONSTRAINT "commercial_waiver_approvals_approved_by_fk" FOREIGN KEY ("approved_by_operator_id") REFERENCES "authorization"."operators"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "hermes_control"."commercial_waiver_approvals" ADD CONSTRAINT "commercial_waiver_approvals_resolution_id_fk" FOREIGN KEY ("resolution_id") REFERENCES "hermes_control"."administrative_resolutions"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "commercial_waiver_approvals_active_operation_uniq"
	ON "hermes_control"."commercial_waiver_approvals" ("operation_id")
	WHERE "status" IN ('pending_approval', 'approved');
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "commercial_waiver_approvals_consumed_operation_uniq"
	ON "hermes_control"."commercial_waiver_approvals" ("operation_id")
	WHERE "status" = 'consumed';
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "commercial_waiver_approvals_resolution_id_uniq"
	ON "hermes_control"."commercial_waiver_approvals" ("resolution_id")
	WHERE "resolution_id" IS NOT NULL;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "commercial_waiver_approvals_operation_idx"
	ON "hermes_control"."commercial_waiver_approvals" USING btree ("operation_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "commercial_waiver_approvals_subject_idx"
	ON "hermes_control"."commercial_waiver_approvals" USING btree ("subject_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "commercial_waiver_approvals_requester_idx"
	ON "hermes_control"."commercial_waiver_approvals" USING btree ("requested_by_operator_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "commercial_waiver_approvals_approver_idx"
	ON "hermes_control"."commercial_waiver_approvals" USING btree ("approved_by_operator_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "commercial_waiver_approvals_status_idx"
	ON "hermes_control"."commercial_waiver_approvals" USING btree ("status");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "commercial_waiver_approvals_expires_at_idx"
	ON "hermes_control"."commercial_waiver_approvals" USING btree ("expires_at");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "hermes_control"."commercial_waiver_approval_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"approval_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"previous_status" varchar(32),
	"new_status" varchar(32) NOT NULL,
	"actor_operator_id" uuid,
	"actor_type" varchar(32) DEFAULT 'operator' NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" text NOT NULL,
	"resolution_id" uuid,
	CONSTRAINT "commercial_waiver_approval_events_actor_type_check" CHECK ("actor_type" IN ('operator', 'system')),
	CONSTRAINT "commercial_waiver_approval_events_new_status_check" CHECK ("new_status" IN ('pending_approval', 'approved', 'rejected', 'revoked', 'expired', 'consumed')),
	CONSTRAINT "commercial_waiver_approval_events_prev_status_check" CHECK ("previous_status" IS NULL OR "previous_status" IN ('pending_approval', 'approved', 'rejected', 'revoked', 'expired', 'consumed')),
	CONSTRAINT "commercial_waiver_approval_events_reason_check" CHECK (char_length(trim("reason")) >= 10)
);
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "hermes_control"."commercial_waiver_approval_events" ADD CONSTRAINT "commercial_waiver_approval_events_approval_id_fk" FOREIGN KEY ("approval_id") REFERENCES "hermes_control"."commercial_waiver_approvals"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "hermes_control"."commercial_waiver_approval_events" ADD CONSTRAINT "commercial_waiver_approval_events_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "hermes_control"."analysis_operations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "hermes_control"."commercial_waiver_approval_events" ADD CONSTRAINT "commercial_waiver_approval_events_actor_fk" FOREIGN KEY ("actor_operator_id") REFERENCES "authorization"."operators"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

DO $$ BEGIN
 ALTER TABLE "hermes_control"."commercial_waiver_approval_events" ADD CONSTRAINT "commercial_waiver_approval_events_resolution_fk" FOREIGN KEY ("resolution_id") REFERENCES "hermes_control"."administrative_resolutions"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "commercial_waiver_approval_events_approval_idx"
	ON "hermes_control"."commercial_waiver_approval_events" USING btree ("approval_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "commercial_waiver_approval_events_operation_idx"
	ON "hermes_control"."commercial_waiver_approval_events" USING btree ("operation_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "commercial_waiver_approval_events_occurred_at_idx"
	ON "hermes_control"."commercial_waiver_approval_events" USING btree ("occurred_at");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "commercial_waiver_approval_events_actor_idx"
	ON "hermes_control"."commercial_waiver_approval_events" USING btree ("actor_operator_id");
--> statement-breakpoint

CREATE OR REPLACE FUNCTION "hermes_control"."commercial_waiver_approvals_guard_fn"()
RETURNS TRIGGER
SET search_path = pg_catalog, hermes_control
AS $$
DECLARE
	v_op_subject_id uuid;
	v_resolution record;
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'commercial_waiver_approvals rows cannot be deleted';
	END IF;

	IF TG_OP = 'INSERT' THEN
		-- Note: Insertion of new commercial waiver requests requires institutional workflow authority (PKG-2/PKG-4).
		-- The settlement role hermes_control_admin_runtime possesses ZERO INSERT privilege on commercial_waiver_approvals.
		IF NEW.status IS DISTINCT FROM 'pending_approval' THEN
			RAISE EXCEPTION 'New commercial waiver must be inserted in pending_approval status, found %', NEW.status;
		END IF;

		-- Verify subject_id coherence with technical operation from analysis_operations
		SELECT op.subject_id INTO v_op_subject_id
		FROM "hermes_control"."analysis_operations" op
		WHERE op.id = NEW.operation_id;

		IF v_op_subject_id IS NULL THEN
			RAISE EXCEPTION 'Referenced analysis operation % does not exist', NEW.operation_id;
		END IF;

		IF v_op_subject_id IS DISTINCT FROM NEW.subject_id THEN
			RAISE EXCEPTION 'Waiver subject_id % does not match operation subject_id %', NEW.subject_id, v_op_subject_id;
		END IF;

		RETURN NEW;
	END IF;

	IF TG_OP = 'UPDATE' THEN
		-- Enforce state transition: updates without status change are strictly prohibited
		IF OLD.status IS NOT DISTINCT FROM NEW.status THEN
			RAISE EXCEPTION 'Updates without status transition are prohibited';
		END IF;

		-- Guard immutable fields with NULL-safe comparison (IS DISTINCT FROM)
		IF OLD.id IS DISTINCT FROM NEW.id OR
		   OLD.operation_id IS DISTINCT FROM NEW.operation_id OR
		   OLD.subject_id IS DISTINCT FROM NEW.subject_id OR
		   OLD.requested_by_operator_id IS DISTINCT FROM NEW.requested_by_operator_id OR
		   OLD.requested_at IS DISTINCT FROM NEW.requested_at OR
		   OLD.units IS DISTINCT FROM NEW.units OR
		   OLD.policy_category IS DISTINCT FROM NEW.policy_category OR
		   OLD.ticket_reference IS DISTINCT FROM NEW.ticket_reference OR
		   OLD.request_fingerprint IS DISTINCT FROM NEW.request_fingerprint THEN
			RAISE EXCEPTION 'Immutable fields of commercial_waiver_approvals cannot be modified';
		END IF;

		-- Guard approval_fingerprint once set (NULL-safe: prohibits modification or removal)
		IF OLD.approval_fingerprint IS NOT NULL AND OLD.approval_fingerprint IS DISTINCT FROM NEW.approval_fingerprint THEN
			RAISE EXCEPTION 'approval_fingerprint is immutable once established';
		END IF;

		-- Guard approved_by_operator_id once set (NULL-safe: cannot be altered during settlement or revocation)
		IF OLD.approved_by_operator_id IS NOT NULL AND OLD.approved_by_operator_id IS DISTINCT FROM NEW.approved_by_operator_id THEN
			RAISE EXCEPTION 'approved_by_operator_id is immutable once established';
		END IF;

		-- Guard approved_at once set (NULL-safe: cannot be altered during settlement or revocation)
		IF OLD.approved_at IS NOT NULL AND OLD.approved_at IS DISTINCT FROM NEW.approved_at THEN
			RAISE EXCEPTION 'approved_at is immutable once established';
		END IF;

		-- Guard terminal states
		IF OLD.status IN ('rejected', 'revoked', 'expired', 'consumed') THEN
			RAISE EXCEPTION 'Cannot transition from terminal state %', OLD.status;
		END IF;

		-- Enforce strict role isolation for settlement runtime role (hermes_control_admin_runtime)
		-- The settlement role is exclusively authorized for approved -> consumed.
		-- All other transitions (approved, rejected, revoked, expired) are strictly rejected.
		-- Role identification strictly uses effective execution role (CURRENT_USER exact equality)
		-- avoiding pg_has_role superuser/membership inheritance misclassification.
		IF CURRENT_USER = 'hermes_control_admin_runtime' THEN
			IF NOT (OLD.status = 'approved' AND NEW.status = 'consumed') THEN
				RAISE EXCEPTION 'Role hermes_control_admin_runtime is exclusively authorized for approved -> consumed transition, cannot perform % -> %', OLD.status, NEW.status;
			END IF;
		END IF;

		-- Fail-closed guard for institutional transitions pending PKG-2/PKG-4
		-- Rejection and revocation currently lack an authorized institutional workflow role or trusted actor identity.
		IF NEW.status IN ('rejected', 'revoked') THEN
			RAISE EXCEPTION 'Transition to % is fail-closed: requires institutional workflow authority and verified actor identity (pending PKG-2/PKG-4)', NEW.status;
		END IF;

		-- Guard allowed state transitions
		IF OLD.status = 'pending_approval' AND NEW.status NOT IN ('approved', 'rejected', 'revoked', 'expired') THEN
			RAISE EXCEPTION 'Invalid status transition from pending_approval to %', NEW.status;
		END IF;

		IF OLD.status = 'approved' AND NEW.status NOT IN ('consumed', 'revoked', 'expired') THEN
			RAISE EXCEPTION 'Invalid status transition from approved to %', NEW.status;
		END IF;

		-- Guard separation of duty on approval
		IF NEW.status = 'approved' AND (NEW.approved_by_operator_id IS NULL OR NEW.approved_by_operator_id = NEW.requested_by_operator_id) THEN
			RAISE EXCEPTION 'Separation of duties violation: approver must be distinct non-null officer';
		END IF;

		-- Validate consumed transition and enforce strict physical linkage to administrative_resolutions
		IF NEW.status = 'consumed' THEN
			IF OLD.status IS DISTINCT FROM 'approved' THEN
				RAISE EXCEPTION 'Waiver can only be consumed from approved state';
			END IF;

			IF NEW.resolution_id IS NULL OR NEW.consumed_at IS NULL THEN
				RAISE EXCEPTION 'Consumed waiver requires resolution_id and consumed_at';
			END IF;

			-- Check 7: Waiver must be unexpired at time of consumption
			IF OLD.expires_at <= now() OR NEW.consumed_at > OLD.expires_at THEN
				RAISE EXCEPTION 'Cannot consume expired commercial waiver approval (expired at %)', OLD.expires_at;
			END IF;

			-- Full relational verification against hermes_control.administrative_resolutions
			SELECT
				r.id,
				r.operation_id,
				r.subject_id,
				r.decision,
				r.units,
				r.operator_id
			INTO v_resolution
			FROM "hermes_control"."administrative_resolutions" r
			WHERE r.id = NEW.resolution_id;

			IF v_resolution.id IS NULL THEN
				RAISE EXCEPTION 'Referenced administrative resolution % does not exist', NEW.resolution_id;
			END IF;

			-- Check 1: operation_id matches waiver
			IF v_resolution.operation_id IS DISTINCT FROM NEW.operation_id THEN
				RAISE EXCEPTION 'Resolution operation_id % does not match waiver operation_id %', v_resolution.operation_id, NEW.operation_id;
			END IF;

			-- Check 2: subject_id matches waiver
			IF v_resolution.subject_id IS DISTINCT FROM NEW.subject_id THEN
				RAISE EXCEPTION 'Resolution subject_id % does not match waiver subject_id %', v_resolution.subject_id, NEW.subject_id;
			END IF;

			-- Check 3: decision is waive_commercial
			IF v_resolution.decision IS DISTINCT FROM 'waive_commercial' THEN
				RAISE EXCEPTION 'Resolution decision must be waive_commercial, found %', v_resolution.decision;
			END IF;

			-- Check 4: units match waiver
			IF v_resolution.units IS DISTINCT FROM NEW.units THEN
				RAISE EXCEPTION 'Resolution units % do not match waiver units %', v_resolution.units, NEW.units;
			END IF;

			-- Check 5: operator_id is non-null and valid
			IF v_resolution.operator_id IS NULL THEN
				RAISE EXCEPTION 'Resolution operator_id cannot be null';
			END IF;

			-- Check 6: Separation of duties between waiver approver and settlement executor
			IF v_resolution.operator_id = OLD.approved_by_operator_id THEN
				RAISE EXCEPTION 'Separation of duties violation: settlement operator % cannot be waiver approver', v_resolution.operator_id;
			END IF;

			-- Check 8: No incompatible resolution or waiver already consumed
			IF EXISTS (
				SELECT 1
				FROM "hermes_control"."commercial_waiver_approvals" a
				WHERE a.id <> NEW.id
				  AND (a.operation_id = NEW.operation_id OR a.resolution_id = NEW.resolution_id)
				  AND a.status = 'consumed'
			) THEN
				RAISE EXCEPTION 'Incompatible commercial waiver already consumed for operation % or resolution %', NEW.operation_id, NEW.resolution_id;
			END IF;

			IF EXISTS (
				SELECT 1
				FROM "hermes_control"."administrative_resolutions" r2
				WHERE r2.operation_id = NEW.operation_id
				  AND (r2.id <> NEW.resolution_id OR r2.decision <> 'waive_commercial')
			) THEN
				RAISE EXCEPTION 'Incompatible administrative resolution exists for operation %', NEW.operation_id;
			END IF;
		END IF;

		NEW.updated_at = now();
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

REVOKE ALL ON FUNCTION "hermes_control"."commercial_waiver_approvals_guard_fn"() FROM PUBLIC;
--> statement-breakpoint

GRANT EXECUTE ON FUNCTION "hermes_control"."commercial_waiver_approvals_guard_fn"() TO hermes_control_admin_runtime;
--> statement-breakpoint

DROP TRIGGER IF EXISTS "commercial_waiver_approvals_guard_trg" ON "hermes_control"."commercial_waiver_approvals";
--> statement-breakpoint

CREATE TRIGGER "commercial_waiver_approvals_guard_trg"
	BEFORE INSERT OR UPDATE OR DELETE ON "hermes_control"."commercial_waiver_approvals"
	FOR EACH ROW EXECUTE FUNCTION "hermes_control"."commercial_waiver_approvals_guard_fn"();
--> statement-breakpoint

CREATE OR REPLACE FUNCTION "hermes_control"."commercial_waiver_approvals_audit_fn"()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = pg_catalog, hermes_control
AS $$
-- Ownership & Security Note:
-- This function runs with SECURITY DEFINER to append audit records to commercial_waiver_approval_events
-- without granting runtime roles direct INSERT privileges on the event ledger.
-- Function owner is the migration runner / schema owner.
-- Creation of a specialized, non-login least-privilege audit owner role depends on PKG-2 institutional workflow foundation.
DECLARE
	v_executor_operator_id uuid;
BEGIN
	IF TG_OP = 'INSERT' THEN
		INSERT INTO "hermes_control"."commercial_waiver_approval_events" (
			"approval_id",
			"operation_id",
			"previous_status",
			"new_status",
			"actor_operator_id",
			"actor_type",
			"occurred_at",
			"reason",
			"resolution_id"
		) VALUES (
			NEW.id,
			NEW.operation_id,
			NULL,
			NEW.status,
			NEW.requested_by_operator_id,
			'operator',
			NEW.requested_at,
			NEW.justification,
			NULL
		);
	ELSIF TG_OP = 'UPDATE' THEN
		IF OLD.status IS DISTINCT FROM NEW.status THEN
			IF NEW.status = 'consumed' THEN
				-- Query executor operator id from the verified administrative resolution
				SELECT r.operator_id INTO v_executor_operator_id
				FROM "hermes_control"."administrative_resolutions" r
				WHERE r.id = NEW.resolution_id;

				IF v_executor_operator_id IS NULL THEN
					RAISE EXCEPTION 'Consumed waiver requires existing administrative resolution with valid operator_id';
				END IF;
			END IF;

			INSERT INTO "hermes_control"."commercial_waiver_approval_events" (
				"approval_id",
				"operation_id",
				"previous_status",
				"new_status",
				"actor_operator_id",
				"actor_type",
				"occurred_at",
				"reason",
				"resolution_id"
			) VALUES (
				NEW.id,
				NEW.operation_id,
				OLD.status,
				NEW.status,
				CASE
					WHEN NEW.status = 'approved' THEN NEW.approved_by_operator_id
					WHEN NEW.status = 'consumed' THEN v_executor_operator_id
					ELSE NULL
				END,
				CASE
					WHEN NEW.status = 'expired' THEN 'system'
					ELSE 'operator'
				END,
				COALESCE(NEW.updated_at, now()),
				CASE
					WHEN NEW.status = 'approved' THEN 'Institutional commercial waiver approved by independent officer'
					WHEN NEW.status = 'rejected' THEN 'Commercial waiver request rejected'
					WHEN NEW.status = 'revoked' THEN 'Commercial waiver revoked prior to consumption'
					WHEN NEW.status = 'expired' THEN 'Commercial waiver expired without consumption'
					WHEN NEW.status = 'consumed' THEN 'Commercial waiver consumed by administrative resolution'
					ELSE 'Commercial waiver status transition'
				END,
				NEW.resolution_id
			);
		END IF;
	END IF;

	RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

REVOKE ALL ON FUNCTION "hermes_control"."commercial_waiver_approvals_audit_fn"() FROM PUBLIC;
--> statement-breakpoint

GRANT EXECUTE ON FUNCTION "hermes_control"."commercial_waiver_approvals_audit_fn"() TO hermes_control_admin_runtime;
--> statement-breakpoint

DROP TRIGGER IF EXISTS "commercial_waiver_approvals_audit_trg" ON "hermes_control"."commercial_waiver_approvals";
--> statement-breakpoint

CREATE TRIGGER "commercial_waiver_approvals_audit_trg"
	AFTER INSERT OR UPDATE ON "hermes_control"."commercial_waiver_approvals"
	FOR EACH ROW EXECUTE FUNCTION "hermes_control"."commercial_waiver_approvals_audit_fn"();
--> statement-breakpoint

CREATE OR REPLACE FUNCTION "hermes_control"."commercial_waiver_approval_events_guard_fn"()
RETURNS TRIGGER
SET search_path = pg_catalog, hermes_control
AS $$
BEGIN
	RAISE EXCEPTION 'commercial_waiver_approval_events is append-only: UPDATE and DELETE are strictly prohibited';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

REVOKE ALL ON FUNCTION "hermes_control"."commercial_waiver_approval_events_guard_fn"() FROM PUBLIC;
--> statement-breakpoint

DROP TRIGGER IF EXISTS "commercial_waiver_approval_events_guard_trg" ON "hermes_control"."commercial_waiver_approval_events";
--> statement-breakpoint

CREATE TRIGGER "commercial_waiver_approval_events_guard_trg"
	BEFORE UPDATE OR DELETE ON "hermes_control"."commercial_waiver_approval_events"
	FOR EACH ROW EXECUTE FUNCTION "hermes_control"."commercial_waiver_approval_events_guard_fn"();
--> statement-breakpoint

-- Settlement Runtime Privileges:
-- hermes_control_admin_runtime is the administrative settlement role.
-- Strictly scoped UPDATE to consume pre-approved waivers: status, resolution_id, consumed_at, updated_at.
-- ZERO INSERT on approvals (cannot fabricate waiver requests).
-- ZERO UPDATE on approved_by_operator_id, approved_at, approval_fingerprint (cannot forge approvals).
-- ZERO INSERT on events (events are emitted solely via SECURITY DEFINER audit trigger).
GRANT SELECT, UPDATE (status, resolution_id, consumed_at, updated_at)
	ON TABLE "hermes_control"."commercial_waiver_approvals" TO hermes_control_admin_runtime;
--> statement-breakpoint

GRANT SELECT ON TABLE "hermes_control"."commercial_waiver_approval_events" TO hermes_control_admin_runtime;
