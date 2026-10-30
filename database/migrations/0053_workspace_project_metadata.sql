-- Migration 0053: Workspace Project Metadata
-- Adds identifying project name and optional organizational description to workspace_private.projects.
-- Preserves backward compatibility for existing records and tests with a default name value and nullable description.

ALTER TABLE "workspace_private"."projects"
  ADD COLUMN IF NOT EXISTS "name" varchar(255) DEFAULT 'Proyecto sin título' NOT NULL,
  ADD COLUMN IF NOT EXISTS "description" text;
