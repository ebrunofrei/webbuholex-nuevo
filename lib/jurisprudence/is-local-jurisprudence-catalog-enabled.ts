import "server-only";

/**
 * Evaluates whether the in-memory local verified jurisprudence catalog is authorized.
 * Strictly requires development environment AND explicit enablement flag.
 * Default in all other environments (test, staging, production) is always false (PostgreSQL).
 */
export function isLocalJurisprudenceCatalogEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (
    env.NODE_ENV === "development" &&
    env.ENABLE_LOCAL_JURISPRUDENCE_CATALOG === "true"
  );
}
