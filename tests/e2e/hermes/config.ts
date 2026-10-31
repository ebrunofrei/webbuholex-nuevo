/**
 * Configuración reproducible para la suite E2E de Hermes y Supabase Auth Local.
 * Permite sobreescritura mediante variables de entorno estándar.
 */

import path from "node:path";
import type { E2EConfig } from "./types";

export function loadE2EConfig(): E2EConfig {
  const baseUrl =
    process.env.E2E_BASE_URL ||
    process.env.TEST_BASE_URL ||
    "http://localhost:3005";

  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.E2E_SUPABASE_URL ||
    "http://127.0.0.1:54321";

  // Clave anon pública estándar para entorno local de pruebas GoTrue / Kong
  const supabaseAnonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.E2E_SUPABASE_ANON_KEY ||
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";

  const postgresUrl =
    process.env.DATABASE_WORKSPACE_PRIVATE_URL ||
    process.env.DATABASE_URL ||
    process.env.E2E_POSTGRES_URL ||
    "postgres://test_admin:test_admin_pw@127.0.0.1:54333/hermes_test";

  const artifactsDir =
    process.env.E2E_ARTIFACTS_DIR ||
    path.resolve(process.cwd(), "tests/e2e/artifacts");

  const headless = process.env.E2E_HEADLESS !== "false";

  const browserChannel = process.env.E2E_BROWSER_CHANNEL || "chrome";

  const parsedSupabase = new URL(supabaseUrl);
  if (!["127.0.0.1", "localhost", "::1"].includes(parsedSupabase.hostname.toLowerCase())) {
    throw new Error(
      `SEGURIDAD DISPOSABLE CLUSTER: Rechazo fail-closed ante endpoint Supabase no local: '${parsedSupabase.hostname}'. ` +
      "Las pruebas E2E solo están autorizadas contra entornos locales desechables."
    );
  }

  const parsedBase = new URL(baseUrl);
  if (!["127.0.0.1", "localhost", "::1"].includes(parsedBase.hostname.toLowerCase())) {
    throw new Error(
      `SEGURIDAD DISPOSABLE CLUSTER: Rechazo fail-closed ante baseUrl no local: '${parsedBase.hostname}'. ` +
      "Las pruebas E2E solo están autorizadas contra servidores locales de prueba."
    );
  }

  return {
    baseUrl,
    supabaseUrl,
    supabaseAnonKey,
    postgresUrl,
    artifactsDir,
    headless,
    browserChannel,
  };
}
