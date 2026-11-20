/**
 * Test Database Target Isolation Policy (J-STG-01D-A-R1)
 *
 * PREREQUISITE & FIXTURE LIFECYCLE:
 * Closing a PostgreSQL connection (afterAll) does not remove test fixtures from persistent databases.
 * Physical integration tests write durable rows (jurisprudence_records, outbox, published_records,
 * projection_barriers) which accumulate as contamination. A local hostname plus a database name
 * containing "test", or DISPOSABLE_TEST_DATABASE=true, is NOT independent proof of disposability.
 * host.docker.internal is NOT inherently an isolated host.
 *
 * An isolated disposable database must be created specifically for the test run and destroyed or
 * reliably reset afterward. Until an independently verified ephemeral database lifecycle (e.g., dynamic
 * container provisioning with guaranteed teardown) exists, physical batch integration suites are
 * DISABLED by default and fail closed.
 */

export interface TestDatabaseTargetValidationResult {
  readonly isSafe: boolean;
  readonly reason: string;
}

export function validateTestDatabaseTarget(
  rawUrl: string | undefined,
  env: Record<string, string | undefined> = process.env,
): TestDatabaseTargetValidationResult {
  if (!rawUrl || rawUrl.trim() === "") {
    return {
      isSafe: false,
      reason: "test_target_missing: DATABASE_MIGRATION_URL is required but not provided",
    };
  }

  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      isSafe: false,
      reason: "test_target_invalid: malformed database URL",
    };
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    return {
      isSafe: false,
      reason: `test_target_invalid_protocol: expected postgres: or postgresql:, got ${parsed.protocol}`,
    };
  }

  const normalized = trimmed.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();
  const username = decodeURIComponent(parsed.username).toLowerCase();

  // 1. Explicitly reject historical STAGING project (eyaxxyacysfawlsallic)
  if (
    normalized.includes("eyaxxyacysfawlsallic") ||
    hostname.includes("eyaxxyacysfawlsallic") ||
    username.includes("eyaxxyacysfawlsallic")
  ) {
    return {
      isSafe: false,
      reason: "test_target_forbidden: historical staging project target (eyaxxyacysfawlsallic) rejected fail-closed",
    };
  }

  // 2. Reject every known production project reference
  const prodRefs = [
    env.COMPLAINTS_PRODUCTION_PROJECT_REF,
    env.JURISPRUDENCE_PRODUCTION_PROJECT_REF,
    env.PRODUCTION_PROJECT_REF,
    env.SUPABASE_PRODUCTION_PROJECT_REF,
  ].filter((ref): ref is string => typeof ref === "string" && ref.trim().length > 0);

  for (const ref of prodRefs) {
    const lowerRef = ref.toLowerCase();
    if (normalized.includes(lowerRef) || hostname.includes(lowerRef) || username.includes(lowerRef)) {
      return {
        isSafe: false,
        reason: `test_target_forbidden: production project target (${ref}) rejected fail-closed`,
      };
    }
  }

  // 3. Reject remote / shared Supabase targets by default
  if (
    hostname.endsWith(".supabase.co") ||
    hostname.endsWith(".pooler.supabase.com") ||
    hostname.includes("supabase")
  ) {
    return {
      isSafe: false,
      reason: `test_target_forbidden: remote Supabase shared pooler/host '${hostname}' rejected by default`,
    };
  }

  // 4. Reject remote / shared database hosts by default
  const allowedLocalHosts = new Set(["localhost", "127.0.0.1", "::1"]);
  if (!allowedLocalHosts.has(hostname)) {
    return {
      isSafe: false,
      reason: `test_target_forbidden: remote or shared host '${hostname}' rejected; remote databases cannot be used for batch physical tests`,
    };
  }

  // 5. Fail-closed: Localhost / 127.0.0.1 is NOT proof of disposability.
  // A local hostname plus a database name containing "test" is NOT proof of disposability.
  // DISPOSABLE_TEST_DATABASE=true is NOT independent proof.
  // host.docker.internal is NOT inherently an isolated host.
  // Until an independently verified ephemeral database lifecycle exists,
  // this physical integration suite is kept DISABLED by default.
  return {
    isSafe: false,
    reason: `test_target_unverified: local target '${hostname}' rejected; physical batch integration suite is disabled by default until an independently verified ephemeral database lifecycle is established`,
  };
}

export function assertIsolatedTestDatabaseTarget(
  rawUrl: string | undefined,
  env: Record<string, string | undefined> = process.env,
): string {
  const result = validateTestDatabaseTarget(rawUrl, env);
  if (!result.isSafe || !rawUrl) {
    throw new Error(result.reason);
  }
  return rawUrl;
}
