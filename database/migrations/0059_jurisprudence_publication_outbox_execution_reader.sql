-- Migration 0059: Jurisprudence Publication Outbox Execution Reader Security
-- Grants column-level least-privilege SELECT access on publication execution metadata
-- to the outbox runtime role for execution ownership and lifecycle verification.

GRANT SELECT (
  execution_id,
  record_id,
  record_version,
  version,
  status
) ON jurisprudence_internal.jurisprudence_publication_executions TO jurisprudence_publication_outbox_runtime;
