/**
 * JURISPRUDENCE EVIDENCE TEST SCHEMA BOOTSTRAP
 *
 * Minimal canonical schema definition and synthetic test fixtures for the
 * disposable PostgreSQL 17 evidence test cluster.
 *
 * CANONICAL MIGRATION ALIGNMENT:
 * Derived directly from:
 * - 0019_jurisprudence_public_read_security.sql (table, roles, search_vector, GIN index)
 * - 0029_jurisprudence_resolution_number_nullable.sql (resolution_number DROP NOT NULL)
 * - 0030_jurisprudence_public_urls.sql (official_html_url, official_pdf_url columns)
 *
 * INTENTIONAL DIFFERENCES FROM STAGING MIGRATIONS:
 * 1. Single-pass creation: Table is created directly in its final target schema shape
 *    rather than applying historical ALTER statements across multiple migrations.
 * 2. Scope isolation: Omit unrelated schemas/tables (e.g. complaints, jurisprudence_internal,
 *    dossiers, executions, outbox).
 * 3. Boundary validation: Includes isolated placeholder schemas ('workspace_private' and
 *    'hermes_control') with strictly revoked access to physically test authorization
 *    boundary denial (PHYS-08, PHYS-09).
 * 4. Synthetic records only: Contains zero real user or production data.
 */

export const EVIDENCE_TEST_TABLE_COLUMNS = [
  "id",
  "record_version",
  "slug",
  "title",
  "case_title",
  "case_number",
  "resolution_number",
  "resolution_type",
  "institution_name",
  "issuing_body",
  "matter",
  "issued_at",
  "summary",
  "source_name",
  "official_html_url",
  "official_pdf_url",
  "normalized_search_text",
  "search_vector",
] as const;

export interface SyntheticEvidenceRecord {
  readonly id: string;
  readonly recordVersion: number;
  readonly slug: string;
  readonly title: string;
  readonly caseTitle: string;
  readonly caseNumber: string;
  readonly resolutionNumber: string | null;
  readonly resolutionType: string;
  readonly institutionName: string;
  readonly issuingBody: string;
  readonly matter: string;
  readonly issuedAt: string; // YYYY-MM-DD
  readonly summary: string | null;
  readonly sourceName: string;
  readonly officialHtmlUrl: string | null;
  readonly officialPdfUrl: string | null;
  readonly normalizedSearchText: string;
}

export const SYNTHETIC_EVIDENCE_FIXTURES: readonly SyntheticEvidenceRecord[] = [
  {
    id: "synth-rec-001",
    recordVersion: 1,
    slug: "sentencia-constitucional-2026-001",
    title: "Sentencia Constitucional sobre Acceso a Información Pública",
    caseTitle: "Caso Asociación de Transparencia contra Ministerio de Justicia",
    caseNumber: "EXP-2026-001-TC",
    resolutionNumber: "RES-001-2026",
    resolutionType: "Sentencia",
    institutionName: "Tribunal Constitucional",
    issuingBody: "Pleno Jurisdiccional",
    matter: "Constitucional",
    issuedAt: "2026-01-15",
    summary: "Se establece doctrina jurisprudencial vinculante sobre el principio de máxima divulgación y publicidad registral.",
    sourceName: "Diario Oficial El Peruano",
    officialHtmlUrl: "https://jurisprudencia.gob.pe/tc/res-001-2026.html",
    officialPdfUrl: "https://jurisprudencia.gob.pe/tc/res-001-2026.pdf",
    normalizedSearchText: "sentencia constitucional sobre acceso a informacion publica caso asociacion transparencia maxima divulgacion doctrina vinculante",
  },
  {
    id: "synth-rec-002",
    recordVersion: 1,
    slug: "casacion-suprema-penal-2026-104",
    title: "Casación sobre Reglas de Apreciación de Prueba Indiciaria",
    caseTitle: "Proceso Penal contra Funcionarios de Contrataciones",
    caseNumber: "CAS-2026-104-CS",
    resolutionNumber: "CAS-104-2026",
    resolutionType: "Casación",
    institutionName: "Corte Suprema de Justicia",
    issuingBody: "Sala Penal Permanente",
    matter: "Penal",
    issuedAt: "2026-02-20",
    summary: "Criterios vinculantes para la inferencia lógica y valoración armónica de la prueba por indicios.",
    sourceName: "Jurisprudencia Judicial Suprema",
    officialHtmlUrl: "https://pj.gob.pe/casaciones/cas-104-2026.html",
    officialPdfUrl: null,
    normalizedSearchText: "casacion sobre reglas de apreciacion de prueba indiciaria proceso penal funcionarios contrataciones inferencia logica",
  },
  {
    id: "synth-rec-003",
    recordVersion: 1,
    slug: "resolucion-tce-2026-302",
    title: "Resolución del Tribunal Administrativo sobre Consorcios y Responsabilidad",
    caseTitle: "Procedimiento Sancionador por Documentos Inexactos",
    caseNumber: "EXP-2026-302-TCE",
    resolutionNumber: null, // Nullable test case per 0029
    resolutionType: "Resolución",
    institutionName: "Tribunal de Contrataciones",
    issuingBody: "Tercera Sala",
    matter: "Administrativo",
    issuedAt: "2026-03-05",
    summary: "Delimitación de la responsabilidad solidaria en consorcios respecto a declaraciones juradas de experiencia previa.",
    sourceName: "Tribunal de Contrataciones del Estado",
    officialHtmlUrl: null,
    officialPdfUrl: "https://contrataciones.gob.pe/tce/res-302-2026.pdf",
    normalizedSearchText: "resolucion del tribunal administrativo sobre consorcios y responsabilidad declaraciones juradas experiencia licitacion publica",
  },
] as const;

export interface BootstrapSqlOptions {
  readonly readPasswordScramSha256: string;
  readonly adminUser?: string;
}

export type CanonicalBootstrapGroup =
  | "create_schemas"
  | "create_tables"
  | "create_indexes"
  | "boundary_schemas"
  | "create_roles"
  | "grant_privileges"
  | "seed_fixtures";

export interface CanonicalBootstrapStep {
  readonly id: string;
  readonly group: CanonicalBootstrapGroup;
  readonly description: string;
  readonly sql: string;
}

export const CANONICAL_BOOTSTRAP_STEP_COUNT = 21;

/**
 * Escapes a single SQL string literal safely.
 */
function escapeSqlStringLiteral(value: string): string {
  return "'" + value.replace(/'/g, "''") + "'";
}

/**
 * Returns the discrete canonical bootstrap steps for the disposable PostgreSQL 17 test cluster.
 * Single source of truth for step definitions, ordering, and statement counting.
 */
export function getCanonicalBootstrapSteps(options: BootstrapSqlOptions): readonly CanonicalBootstrapStep[] {
  const readPasswordLiteral = escapeSqlStringLiteral(options.readPasswordScramSha256);

  const fixtureSteps: CanonicalBootstrapStep[] = SYNTHETIC_EVIDENCE_FIXTURES.map((rec, index) => {
    const resNumLiteral = rec.resolutionNumber !== null ? escapeSqlStringLiteral(rec.resolutionNumber) : "NULL";
    const summaryLiteral = rec.summary !== null ? escapeSqlStringLiteral(rec.summary) : "NULL";
    const htmlUrlLiteral = rec.officialHtmlUrl !== null ? escapeSqlStringLiteral(rec.officialHtmlUrl) : "NULL";
    const pdfUrlLiteral = rec.officialPdfUrl !== null ? escapeSqlStringLiteral(rec.officialPdfUrl) : "NULL";

    const sql = `INSERT INTO "jurisprudence_public"."published_records" (
      "id", "record_version", "slug", "title", "case_title", "case_number",
      "resolution_number", "resolution_type", "institution_name", "issuing_body",
      "matter", "issued_at", "summary", "source_name", "official_html_url",
      "official_pdf_url", "normalized_search_text"
    ) VALUES (
      ${escapeSqlStringLiteral(rec.id)},
      ${rec.recordVersion},
      ${escapeSqlStringLiteral(rec.slug)},
      ${escapeSqlStringLiteral(rec.title)},
      ${escapeSqlStringLiteral(rec.caseTitle)},
      ${escapeSqlStringLiteral(rec.caseNumber)},
      ${resNumLiteral},
      ${escapeSqlStringLiteral(rec.resolutionType)},
      ${escapeSqlStringLiteral(rec.institutionName)},
      ${escapeSqlStringLiteral(rec.issuingBody)},
      ${escapeSqlStringLiteral(rec.matter)},
      ${escapeSqlStringLiteral(rec.issuedAt)},
      ${summaryLiteral},
      ${escapeSqlStringLiteral(rec.sourceName)},
      ${htmlUrlLiteral},
      ${pdfUrlLiteral},
      ${escapeSqlStringLiteral(rec.normalizedSearchText)}
    ) ON CONFLICT ("id") DO NOTHING;`;

    return {
      id: `step_${String(19 + index).padStart(2, "0")}_seed_${rec.id}`,
      group: "seed_fixtures" as const,
      description: `Insert Synthetic Test Record: ${rec.id}`,
      sql,
    };
  });

  const coreSteps: CanonicalBootstrapStep[] = [
    {
      id: "step_01_create_public_schema",
      group: "create_schemas",
      description: "Create Public Schema",
      sql: 'CREATE SCHEMA IF NOT EXISTS "jurisprudence_public";',
    },
    {
      id: "step_02_create_published_records_table",
      group: "create_tables",
      description: "Create Published Records Table",
      sql: `CREATE TABLE IF NOT EXISTS "jurisprudence_public"."published_records" (
    "id" varchar PRIMARY KEY NOT NULL,
    "record_version" integer NOT NULL,
    "slug" varchar,
    "title" varchar NOT NULL,
    "case_title" varchar NOT NULL,
    "case_number" varchar NOT NULL,
    "resolution_number" varchar,
    "resolution_type" varchar NOT NULL,
    "institution_name" varchar NOT NULL,
    "issuing_body" varchar NOT NULL,
    "matter" varchar NOT NULL,
    "issued_at" date NOT NULL,
    "summary" varchar,
    "source_name" varchar NOT NULL,
    "official_html_url" varchar,
    "official_pdf_url" varchar,
    "normalized_search_text" varchar NOT NULL,
    "search_vector" tsvector GENERATED ALWAYS AS (to_tsvector('spanish', normalized_search_text)) STORED,
    CONSTRAINT "published_records_slug_unique" UNIQUE("slug"),
    CONSTRAINT "published_record_version_positive" CHECK ("record_version" > 0)
);`,
    },
    {
      id: "step_03_create_case_idx",
      group: "create_indexes",
      description: "Create Published Records Case Number Index",
      sql: 'CREATE INDEX IF NOT EXISTS "published_records_case_idx" ON "jurisprudence_public"."published_records" USING btree ("case_number");',
    },
    {
      id: "step_04_create_resolution_idx",
      group: "create_indexes",
      description: "Create Published Records Resolution Number Index",
      sql: 'CREATE INDEX IF NOT EXISTS "published_records_resolution_idx" ON "jurisprudence_public"."published_records" USING btree ("resolution_number");',
    },
    {
      id: "step_05_create_issued_at_idx",
      group: "create_indexes",
      description: "Create Published Records Issued At Index",
      sql: 'CREATE INDEX IF NOT EXISTS "published_records_issued_at_idx" ON "jurisprudence_public"."published_records" USING btree ("issued_at");',
    },
    {
      id: "step_06_create_fts_gin_idx",
      group: "create_indexes",
      description: "Create Published Records Full-Text Search GIN Index",
      sql: 'CREATE INDEX IF NOT EXISTS "published_records_fts_gin_idx" ON "jurisprudence_public"."published_records" USING gin ("search_vector");',
    },
    {
      id: "step_07_create_boundary_workspace_private_schema",
      group: "boundary_schemas",
      description: "Create Isolation Boundary Workspace Private Schema",
      sql: 'CREATE SCHEMA IF NOT EXISTS "workspace_private";',
    },
    {
      id: "step_08_create_boundary_internal_dossiers_table",
      group: "boundary_schemas",
      description: "Create Isolation Boundary Internal Dossiers Table",
      sql: `CREATE TABLE IF NOT EXISTS "workspace_private"."internal_dossiers" (
    "id" varchar PRIMARY KEY NOT NULL,
    "confidential_notes" text NOT NULL
);`,
    },
    {
      id: "step_09_create_boundary_hermes_control_schema",
      group: "boundary_schemas",
      description: "Create Isolation Boundary Hermes Control Schema",
      sql: 'CREATE SCHEMA IF NOT EXISTS "hermes_control";',
    },
    {
      id: "step_10_create_boundary_leases_table",
      group: "boundary_schemas",
      description: "Create Isolation Boundary Leases Table",
      sql: `CREATE TABLE IF NOT EXISTS "hermes_control"."leases" (
    "id" varchar PRIMARY KEY NOT NULL,
    "lease_token" varchar NOT NULL
);`,
    },
    {
      id: "step_11_create_roles_block",
      group: "create_roles",
      description: "Create Runtime and Login Roles",
      sql: `DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'jurisprudence_public_read_runtime') THEN
        CREATE ROLE jurisprudence_public_read_runtime NOLOGIN;
    END IF;

    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'jurisprudence_public_read_login') THEN
        CREATE ROLE jurisprudence_public_read_login WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT ENCRYPTED PASSWORD ${readPasswordLiteral};
    ELSE
        ALTER ROLE jurisprudence_public_read_login WITH ENCRYPTED PASSWORD ${readPasswordLiteral};
    END IF;
END $$;`,
    },
    {
      id: "step_12_grant_runtime_to_login",
      group: "grant_privileges",
      description: "Grant Runtime Role to Login Role",
      sql: "GRANT jurisprudence_public_read_runtime TO jurisprudence_public_read_login WITH SET TRUE, INHERIT FALSE, ADMIN FALSE;",
    },
    {
      id: "step_13_grant_public_schema_usage",
      group: "grant_privileges",
      description: "Grant Minimal Read-Only Schema Privileges",
      sql: "GRANT USAGE ON SCHEMA jurisprudence_public TO jurisprudence_public_read_runtime;",
    },
    {
      id: "step_14_grant_published_records_select",
      group: "grant_privileges",
      description: "Grant Minimal Read-Only Table Privileges",
      sql: "GRANT SELECT ON jurisprudence_public.published_records TO jurisprudence_public_read_runtime;",
    },
    {
      id: "step_15_revoke_workspace_private_schema",
      group: "grant_privileges",
      description: "Revoke Privileges on Workspace Private Schema",
      sql: "REVOKE ALL ON SCHEMA workspace_private FROM PUBLIC, jurisprudence_public_read_login, jurisprudence_public_read_runtime;",
    },
    {
      id: "step_16_revoke_workspace_private_tables",
      group: "grant_privileges",
      description: "Revoke Privileges on Workspace Private Tables",
      sql: "REVOKE ALL ON ALL TABLES IN SCHEMA workspace_private FROM PUBLIC, jurisprudence_public_read_login, jurisprudence_public_read_runtime;",
    },
    {
      id: "step_17_revoke_hermes_control_schema",
      group: "grant_privileges",
      description: "Revoke Privileges on Hermes Control Schema",
      sql: "REVOKE ALL ON SCHEMA hermes_control FROM PUBLIC, jurisprudence_public_read_login, jurisprudence_public_read_runtime;",
    },
    {
      id: "step_18_revoke_hermes_control_tables",
      group: "grant_privileges",
      description: "Revoke Privileges on Hermes Control Tables",
      sql: "REVOKE ALL ON ALL TABLES IN SCHEMA hermes_control FROM PUBLIC, jurisprudence_public_read_login, jurisprudence_public_read_runtime;",
    },
  ];

  return Object.freeze([...coreSteps, ...fixtureSteps]);
}

/**
 * Builds the complete schema bootstrap SQL for the disposable PostgreSQL 17 cluster.
 * Preserves existing public string-returning interface while deriving from canonical steps.
 */
export function buildSchemaBootstrapSql(options: BootstrapSqlOptions): string {
  const steps = getCanonicalBootstrapSteps(options);
  return steps.map((s) => s.sql.trim()).join("\n\n");
}
