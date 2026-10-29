import { z } from "zod";

export interface DatabaseRuntimeConfig {
  readonly url: string;
  readonly maxConnections: number;
  readonly idleTimeoutSeconds: number;
  readonly connectTimeoutSeconds: number;
  readonly prepare: false;
}

export interface DatabaseMigrationConfig {
  readonly url: string;
}

const pgUrlSchema = z.string().trim().superRefine((val, ctx) => {
  if (val === "") {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "empty" });
    return;
  }
  try {
    const url = new URL(val);
    if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "invalid_protocol" });
      return;
    }
    if (!url.hostname) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "missing_host" });
      return;
    }
    if (!url.pathname || url.pathname === "/") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "missing_database" });
      return;
    }
    if (!url.password) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "missing_password" });
      return;
    }
  } catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "invalid_url" });
  }
});

export function readDatabaseRuntimeConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): DatabaseRuntimeConfig {
  const url = source.DATABASE_URL;
  if (!url) {
    throw new Error("database_runtime_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("database_runtime_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}

export function readDatabaseMigrationConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): DatabaseMigrationConfig {
  const url = source.DATABASE_MIGRATION_URL;
  if (!url) {
    throw new Error("database_migration_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("database_migration_configuration_invalid");
  }

  return {
    url: result.data,
  };
}

export type ComplaintsApiDatabaseRuntimeConfig = DatabaseRuntimeConfig;
export type ComplaintsWorkerDatabaseRuntimeConfig = DatabaseRuntimeConfig;
export type ComplaintsAdminDatabaseRuntimeConfig = DatabaseRuntimeConfig;
export type ComplaintsAdminReadDatabaseRuntimeConfig = DatabaseRuntimeConfig;

export function readComplaintsApiDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): ComplaintsApiDatabaseRuntimeConfig {
  const url = source.DATABASE_API_URL;
  if (!url) {
    throw new Error("complaints_api_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("complaints_api_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}

export function readComplaintsWorkerDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): ComplaintsWorkerDatabaseRuntimeConfig {
  const url = source.DATABASE_WORKER_URL;
  if (!url) {
    throw new Error("complaints_worker_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("complaints_worker_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}

export function readComplaintsAdminDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): ComplaintsAdminDatabaseRuntimeConfig {
  const url = source.DATABASE_ADMIN_URL;
  if (!url) {
    throw new Error("complaints_admin_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("complaints_admin_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}

export function readComplaintsAdminReadDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): ComplaintsAdminReadDatabaseRuntimeConfig {
  const url = source.DATABASE_ADMIN_READ_URL;
  if (!url) {
    throw new Error("complaints_admin_read_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("complaints_admin_read_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}

export type ComplaintsAdminDetailReadDatabaseRuntimeConfig =
  | { readonly available: true; readonly url: string; readonly maxConnections: number; readonly idleTimeoutSeconds: number; readonly connectTimeoutSeconds: number; readonly prepare: false; }
  | { readonly available: false; readonly reason: "missing" | "invalid" };

export function readComplaintsAdminDetailReadDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): ComplaintsAdminDetailReadDatabaseRuntimeConfig {
  const url = source.DATABASE_ADMIN_DETAIL_READ_URL;
  if (!url) {
    return { available: false, reason: "missing" };
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    return { available: false, reason: "invalid" };
  }

  return {
    available: true,
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}

export type AuthorizationDatabaseRuntimeConfig = DatabaseRuntimeConfig;

export function readAuthorizationDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): AuthorizationDatabaseRuntimeConfig {
  const url = source.DATABASE_AUTHORIZATION_URL;
  if (!url) {
    throw new Error("authorization_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("authorization_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}

export type JurisprudenceAuthorizationDatabaseRuntimeConfig = DatabaseRuntimeConfig;

export function readJurisprudenceAuthorizationDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): JurisprudenceAuthorizationDatabaseRuntimeConfig {
  const url = source.DATABASE_JURISPRUDENCE_AUTHORIZATION_URL;
  if (!url) {
    throw new Error("jurisprudence_authorization_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("jurisprudence_authorization_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}

export type JurisprudencePublicReadDatabaseRuntimeConfig = DatabaseRuntimeConfig;

export function readJurisprudencePublicReadDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): JurisprudencePublicReadDatabaseRuntimeConfig {
  const url = source.DATABASE_JURISPRUDENCE_READ_URL;
  if (!url) {
    throw new Error("jurisprudence_public_read_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("jurisprudence_public_read_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false, // Explicitly set prepare: false for transaction pooler compatibility (port 6543)
  };
}

export type JurisprudencePublicWriteDatabaseRuntimeConfig = DatabaseRuntimeConfig;

export function readJurisprudencePublicWriteDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): JurisprudencePublicWriteDatabaseRuntimeConfig {
  const url = source.DATABASE_JURISPRUDENCE_WRITE_URL;
  if (!url) {
    throw new Error("jurisprudence_public_write_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("jurisprudence_public_write_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}

export type JurisprudenceInternalDatabaseRuntimeConfig = DatabaseRuntimeConfig;

export function readJurisprudenceInternalDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): JurisprudenceInternalDatabaseRuntimeConfig {
  const url = source.DATABASE_JURISPRUDENCE_INTERNAL_URL;
  if (!url) {
    throw new Error("jurisprudence_internal_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("jurisprudence_internal_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}

export type JurisprudenceOutboxDatabaseRuntimeConfig = DatabaseRuntimeConfig;

export function readJurisprudenceOutboxDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): JurisprudenceOutboxDatabaseRuntimeConfig {
  const url = source.DATABASE_JURISPRUDENCE_OUTBOX_URL;
  if (!url) {
    throw new Error("jurisprudence_outbox_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("jurisprudence_outbox_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}

export type JurisprudenceInternalWriteDatabaseRuntimeConfig = DatabaseRuntimeConfig;

export function readJurisprudenceInternalWriteDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): JurisprudenceInternalWriteDatabaseRuntimeConfig {
  const url = source.DATABASE_JURISPRUDENCE_INTERNAL_WRITE_URL;
  if (!url) {
    throw new Error("jurisprudence_internal_write_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("jurisprudence_internal_write_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}

export type JurisprudenceInterpretationReadDatabaseRuntimeConfig = DatabaseRuntimeConfig;

export function readJurisprudenceInterpretationReadDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): JurisprudenceInterpretationReadDatabaseRuntimeConfig {
  const url = source.DATABASE_JURISPRUDENCE_INTERPRETATION_READ_URL;
  if (!url) {
    throw new Error("jurisprudence_interpretation_read_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("jurisprudence_interpretation_read_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}

export type HermesControlDatabaseRuntimeConfig = DatabaseRuntimeConfig;

export function readHermesControlDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): HermesControlDatabaseRuntimeConfig {
  const url = source.DATABASE_HERMES_CONTROL_URL;
  if (!url) {
    throw new Error("hermes_control_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("hermes_control_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}
export type WorkspacePrivateDatabaseRuntimeConfig = DatabaseRuntimeConfig;

export function readWorkspacePrivateDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): WorkspacePrivateDatabaseRuntimeConfig {
  const url = source.DATABASE_WORKSPACE_PRIVATE_URL;
  if (!url) {
    throw new Error("workspace_private_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("workspace_private_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}
export type WorkspaceCoordinatorDatabaseRuntimeConfig = DatabaseRuntimeConfig;

export function readWorkspaceCoordinatorDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): WorkspaceCoordinatorDatabaseRuntimeConfig {
  const url = source.DATABASE_WORKSPACE_COORDINATOR_URL;
  if (!url) {
    throw new Error("workspace_coordinator_database_configuration_missing");
  }

  const result = pgUrlSchema.safeParse(url);
  if (!result.success) {
    throw new Error("workspace_coordinator_database_configuration_invalid");
  }

  return {
    url: result.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
  };
}
