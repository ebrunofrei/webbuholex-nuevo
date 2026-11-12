import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import type { DatabaseSslConfig } from "@/database/config";

export interface EvidenceLedgerDatabaseRuntimeConfig {
  readonly url: string;
  readonly maxConnections: number;
  readonly idleTimeoutSeconds: number;
  readonly connectTimeoutSeconds: number;
  readonly prepare: false;
  readonly ssl: DatabaseSslConfig;
}

const evidenceLedgerPgUrlSchema = z
  .string()
  .trim()
  .superRefine((val, ctx) => {
    if (val === "") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "empty" });
      return;
    }
    try {
      const parsed = new URL(val);
      if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "invalid_protocol" });
        return;
      }
      if (!parsed.hostname || parsed.hostname.includes(",")) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "invalid_host" });
        return;
      }
      if (!parsed.pathname || parsed.pathname === "/") {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "missing_database" });
        return;
      }
      if (!parsed.username) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "missing_username" });
        return;
      }
      if (!parsed.password) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "missing_password" });
        return;
      }
      // Fail closed on any URL query parameters or fragments: postgres.js parses
      // query parameters (e.g. sslmode, ssl, sslrootcert, host, dbname, user,
      // prepare, options, target_session_attrs) and forwards unknown keys into
      // startup parameters, which could override target identity or TLS policy.
      if (parsed.search !== "" || parsed.hash !== "") {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "disallowed_url_parameters" });
        return;
      }
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "invalid_url" });
    }
  });

function resolveEvidenceLedgerSslConfig(
  source: Readonly<Record<string, string | undefined>>
): DatabaseSslConfig {
  const isProduction = source.NODE_ENV === "production";
  const rawMode = source.EVIDENCE_LEDGER_SSL_MODE;
  const rawCa = source.EVIDENCE_LEDGER_SSL_CA;
  const rawServername = source.EVIDENCE_LEDGER_SSL_SERVERNAME;

  let trimmedServername: string | undefined;
  if (rawServername !== undefined) {
    trimmedServername = rawServername.trim();
    if (trimmedServername.length === 0 || /\s/.test(trimmedServername)) {
      throw new Error("evidence_ledger_ssl_configuration_invalid: invalid_servername");
    }
  }

  let trimmedMode: string | undefined;
  if (rawMode !== undefined) {
    trimmedMode = rawMode.trim();
    if (trimmedMode.length === 0) {
      throw new Error("evidence_ledger_ssl_configuration_invalid: empty_ssl_mode");
    }
    if (trimmedMode !== "require" && trimmedMode !== "verify-full") {
      throw new Error("evidence_ledger_ssl_configuration_invalid: unsupported_ssl_mode");
    }
  }

  if (isProduction && trimmedMode === "require") {
    throw new Error("evidence_ledger_ssl_configuration_invalid: production_requires_verified_tls");
  }

  if (trimmedMode === "require" && (rawCa !== undefined || trimmedServername !== undefined)) {
    throw new Error(
      "evidence_ledger_ssl_configuration_invalid: conflicting_ssl_mode_require_with_strict_options"
    );
  }

  if (trimmedServername !== undefined && rawCa === undefined) {
    throw new Error("evidence_ledger_ssl_configuration_invalid: servername_requires_ca");
  }

  if (rawCa !== undefined) {
    const trimmedCa = rawCa.trim();
    if (trimmedCa.length === 0) {
      throw new Error("evidence_ledger_ssl_configuration_invalid: empty_ca");
    }

    let caPem: string;
    if (trimmedCa.includes("-----BEGIN CERTIFICATE-----")) {
      caPem = trimmedCa;
    } else {
      if (!existsSync(trimmedCa)) {
        throw new Error("evidence_ledger_ssl_configuration_invalid: ca_file_not_found");
      }
      try {
        caPem = readFileSync(trimmedCa, "utf8").trim();
      } catch {
        throw new Error("evidence_ledger_ssl_configuration_invalid: ca_file_unreadable");
      }
      if (caPem.length === 0 || !caPem.includes("-----BEGIN CERTIFICATE-----")) {
        throw new Error("evidence_ledger_ssl_configuration_invalid: invalid_ca_pem");
      }
    }

    return {
      rejectUnauthorized: true,
      ca: caPem,
      ...(trimmedServername !== undefined ? { servername: trimmedServername } : {}),
    };
  }

  if (isProduction) {
    throw new Error("evidence_ledger_ssl_configuration_invalid: production_requires_ca");
  }

  if (trimmedMode === "verify-full") {
    throw new Error("evidence_ledger_ssl_configuration_invalid: verify_full_requires_ca");
  }

  return "require";
}

/**
 * Reads and validates the isolated PostgreSQL configuration for the evidence ledger.
 * Reads ONLY `EVIDENCE_LEDGER_DATABASE_URL` with zero fallback to shared database URLs.
 */
export function readEvidenceLedgerDatabaseConfig(
  source: Readonly<Record<string, string | undefined>> = process.env
): EvidenceLedgerDatabaseRuntimeConfig {
  const url = source.EVIDENCE_LEDGER_DATABASE_URL;
  if (!url || url.trim() === "") {
    throw new Error("evidence_ledger_database_configuration_missing");
  }

  const parsed = evidenceLedgerPgUrlSchema.safeParse(url);
  if (!parsed.success) {
    throw new Error("evidence_ledger_database_configuration_invalid");
  }

  const ssl = resolveEvidenceLedgerSslConfig(source);

  return {
    url: parsed.data,
    maxConnections: 1,
    idleTimeoutSeconds: 20,
    connectTimeoutSeconds: 5,
    prepare: false,
    ssl,
  };
}

/**
 * Builds a credential-free cache key identifying a distinct evidence ledger
 * connection configuration without exposing passwords or query secrets.
 */
export function buildEvidenceLedgerClientCacheKey(
  config: EvidenceLedgerDatabaseRuntimeConfig
): string {
  let sanitizedHost = "unknown";
  let sanitizedDb = "unknown";

  try {
    const parsed = new URL(config.url);
    sanitizedHost = `${parsed.hostname}:${parsed.port || "5432"}`;
    sanitizedDb = parsed.pathname.replace(/^\//, "");
  } catch {
    sanitizedHost = "invalid-url";
  }

  const sslFingerprint =
    typeof config.ssl === "object"
      ? {
          type: "strict" as const,
          rejectUnauthorized: config.ssl.rejectUnauthorized,
          caDigest: createHash("sha256").update(config.ssl.ca).digest("hex"),
          servername: config.ssl.servername ?? "",
        }
      : {
          type: "mode" as const,
          mode: config.ssl,
        };

  const payload = JSON.stringify({
    url: config.url,
    max: config.maxConnections,
    idle: config.idleTimeoutSeconds,
    connect: config.connectTimeoutSeconds,
    prepare: config.prepare,
    ssl: sslFingerprint,
  });

  const digest = createHash("sha256").update(payload).digest("hex");
  return `evidence-ledger:${sanitizedHost}/${sanitizedDb}#${digest}`;
}
