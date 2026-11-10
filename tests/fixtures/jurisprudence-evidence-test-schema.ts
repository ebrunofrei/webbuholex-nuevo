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

/**
 * Escapes a single SQL string literal safely.
 */
function escapeSqlStringLiteral(value: string): string {
  return "'" + value.replace(/'/g, "''") + "'";
}

/**
 * Builds the complete schema bootstrap SQL for the disposable PostgreSQL 17 cluster.
 */
export function buildSchemaBootstrapSql(options: BootstrapSqlOptions): string {
  const readPasswordLiteral = escapeSqlStringLiteral(options.readPasswordScramSha256);

  const fixtureInserts = SYNTHETIC_EVIDENCE_FIXTURES.map((rec) => {
    const resNumLiteral = rec.resolutionNumber !== null ? escapeSqlStringLiteral(rec.resolutionNumber) : "NULL";
    const summaryLiteral = rec.summary !== null ? escapeSqlStringLiteral(rec.summary) : "NULL";
    const htmlUrlLiteral = rec.officialHtmlUrl !== null ? escapeSqlStringLiteral(rec.officialHtmlUrl) : "NULL";
    const pdfUrlLiteral = rec.officialPdfUrl !== null ? escapeSqlStringLiteral(rec.officialPdfUrl) : "NULL";

    return `INSERT INTO "jurisprudence_public"."published_records" (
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
  }).join("\n");

  return `
-- =========================================================================
-- EVII-04-EVIDENCE-BRIDGE-E3-I2: MINIMAL DISPOSABLE POSTGRESQL TEST SCHEMA
-- =========================================================================

-- 1. Create Jurisprudence Public Schema
CREATE SCHEMA IF NOT EXISTS "jurisprudence_public";

-- 2. Create Published Records Table (incorporates 0019, 0029, 0030)
CREATE TABLE IF NOT EXISTS "jurisprudence_public"."published_records" (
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
);

-- 3. Create Search and Filter Indexes
CREATE INDEX IF NOT EXISTS "published_records_case_idx" ON "jurisprudence_public"."published_records" USING btree ("case_number");
CREATE INDEX IF NOT EXISTS "published_records_resolution_idx" ON "jurisprudence_public"."published_records" USING btree ("resolution_number");
CREATE INDEX IF NOT EXISTS "published_records_issued_at_idx" ON "jurisprudence_public"."published_records" USING btree ("issued_at");
CREATE INDEX IF NOT EXISTS "published_records_fts_gin_idx" ON "jurisprudence_public"."published_records" USING gin ("search_vector");

-- 4. Create Isolation Boundary Placeholder Schemas
CREATE SCHEMA IF NOT EXISTS "workspace_private";
CREATE TABLE IF NOT EXISTS "workspace_private"."internal_dossiers" (
    "id" varchar PRIMARY KEY NOT NULL,
    "confidential_notes" text NOT NULL
);

CREATE SCHEMA IF NOT EXISTS "hermes_control";
CREATE TABLE IF NOT EXISTS "hermes_control"."leases" (
    "id" varchar PRIMARY KEY NOT NULL,
    "lease_token" varchar NOT NULL
);

-- 5. Role Setup and Privilege Boundary
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'jurisprudence_public_read_runtime') THEN
        CREATE ROLE jurisprudence_public_read_runtime NOLOGIN;
    END IF;

    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'jurisprudence_public_read_login') THEN
        CREATE ROLE jurisprudence_public_read_login WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT ENCRYPTED PASSWORD ${readPasswordLiteral};
    ELSE
        ALTER ROLE jurisprudence_public_read_login WITH ENCRYPTED PASSWORD ${readPasswordLiteral};
    END IF;
END $$;

-- 6. Grant Runtime Role to Login Role
GRANT jurisprudence_public_read_runtime TO jurisprudence_public_read_login WITH SET TRUE, INHERIT FALSE, ADMIN FALSE;

-- 7. Grant Minimal Read-Only Privileges
GRANT USAGE ON SCHEMA jurisprudence_public TO jurisprudence_public_read_runtime;
GRANT SELECT ON jurisprudence_public.published_records TO jurisprudence_public_read_runtime;

-- 8. Fail-Closed Boundaries: Revoke all access on private schemas from public and read roles
REVOKE ALL ON SCHEMA workspace_private FROM PUBLIC, jurisprudence_public_read_login, jurisprudence_public_read_runtime;
REVOKE ALL ON ALL TABLES IN SCHEMA workspace_private FROM PUBLIC, jurisprudence_public_read_login, jurisprudence_public_read_runtime;
REVOKE ALL ON SCHEMA hermes_control FROM PUBLIC, jurisprudence_public_read_login, jurisprudence_public_read_runtime;
REVOKE ALL ON ALL TABLES IN SCHEMA hermes_control FROM PUBLIC, jurisprudence_public_read_login, jurisprudence_public_read_runtime;

-- 9. Insert Synthetic Fixtures
${fixtureInserts}
`;
}
