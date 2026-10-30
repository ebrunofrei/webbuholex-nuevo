-- Migration 0052: Workspace Coordinator Lease Finalization Privileges
-- Grants SELECT, UPDATE, and DELETE on hermes_control.concurrency_leases to workspace_coordinator_runtime
-- enabling atomic lease row locking (SELECT ... FOR UPDATE) and lease release during TX3 finalization
-- in a single joint transaction (EVII-01B.3D).
--
-- Security Invariants:
-- 1. Least Privilege Boundary:
--    - Grants only SELECT, UPDATE, and DELETE on hermes_control.concurrency_leases.
--    - UPDATE is strictly required by PostgreSQL engine semantics for SELECT ... FOR UPDATE row-level fencing.
--    - ZERO INSERT grants (leasing is strictly controlled by hermes_control_runtime in TX2).
--    - ZERO grants on provider_daily_usage or other schemas.
-- 2. Single-Transaction Atomicity:
--    - Enables workspace_coordinator_runtime to verify and delete the concurrency lease
--      atomically with assistant message persistence and quota capture.

GRANT SELECT, UPDATE, DELETE ON TABLE "hermes_control"."concurrency_leases" TO workspace_coordinator_runtime;
