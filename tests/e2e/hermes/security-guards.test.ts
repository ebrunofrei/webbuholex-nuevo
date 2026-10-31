/**
 * Controles Negativos de Seguridad para el Harness E2E de Hermes (EVII-01B.3J-F-REVIEW-01).
 * Verifica rigurosamente el comportamiento fail-closed ante configuraciones no autorizadas,
 * hosts remotos, bases de datos de producción y parámetros de teardown inválidos o ajenos.
 */

import { describe, it, expect, afterEach } from "vitest";
import { assertDisposableDatabaseTarget, createHermesE2EDatabase } from "./db";
import { loadE2EConfig } from "./config";

describe("EVII-01B.3J-F-REVIEW-01: Controles Negativos de Seguridad del Teardown y Configuración", () => {
  describe("1. Guard de Clúster PostgreSQL Desechable (assertDisposableDatabaseTarget)", () => {
    it("rechaza fail-closed cadenas de conexión vacías o indefinidas", () => {
      expect(() => assertDisposableDatabaseTarget("")).toThrow(
        "SEGURIDAD DISPOSABLE CLUSTER: Cadena de conexión vacía o indefinida."
      );
      expect(() => assertDisposableDatabaseTarget("   ")).toThrow(
        "SEGURIDAD DISPOSABLE CLUSTER: Cadena de conexión vacía o indefinida."
      );
    });

    it("rechaza fail-closed URLs malformadas", () => {
      expect(() => assertDisposableDatabaseTarget("not-a-valid-url")).toThrow(
        "SEGURIDAD DISPOSABLE CLUSTER: URL de conexión PostgreSQL malformada"
      );
    });

    it("rechaza fail-closed protocolos no autorizados", () => {
      expect(() =>
        assertDisposableDatabaseTarget("http://127.0.0.1:54333/hermes_test")
      ).toThrow("SEGURIDAD DISPOSABLE CLUSTER: Protocolo no autorizado: 'http:'");
      expect(() =>
        assertDisposableDatabaseTarget("mysql://127.0.0.1:54333/hermes_test")
      ).toThrow("SEGURIDAD DISPOSABLE CLUSTER: Protocolo no autorizado: 'mysql:'");
    });

    it("rechaza fail-closed hosts remotos, dominios en la nube o IPs públicas", () => {
      expect(() =>
        assertDisposableDatabaseTarget("postgres://user:pass@db.buholex.com:5432/hermes_test")
      ).toThrow("SEGURIDAD DISPOSABLE CLUSTER: Rechazo fail-closed ante host no local: 'db.buholex.com'");

      expect(() =>
        assertDisposableDatabaseTarget("postgres://user:pass@192.168.1.100:54333/hermes_test")
      ).toThrow("SEGURIDAD DISPOSABLE CLUSTER: Rechazo fail-closed ante host no local: '192.168.1.100'");

      expect(() =>
        assertDisposableDatabaseTarget("postgres://user:pass@aws-rds-instance.rds.amazonaws.com:5432/hermes_test")
      ).toThrow("SEGURIDAD DISPOSABLE CLUSTER: Rechazo fail-closed ante host no local");
    });

    it("rechaza fail-closed bases de datos que no corresponden a entornos de prueba (*_test)", () => {
      expect(() =>
        assertDisposableDatabaseTarget("postgres://test_admin:pass@127.0.0.1:54333/buholex_production")
      ).toThrow(
        "SEGURIDAD DISPOSABLE CLUSTER: Rechazo fail-closed ante base de datos no de prueba: 'buholex_production'"
      );

      expect(() =>
        assertDisposableDatabaseTarget("postgres://test_admin:pass@127.0.0.1:54333/buholex_staging")
      ).toThrow(
        "SEGURIDAD DISPOSABLE CLUSTER: Rechazo fail-closed ante base de datos no de prueba: 'buholex_staging'"
      );

      expect(() =>
        assertDisposableDatabaseTarget("postgres://test_admin:pass@127.0.0.1:54333/postgres")
      ).toThrow(
        "SEGURIDAD DISPOSABLE CLUSTER: Rechazo fail-closed ante base de datos no de prueba: 'postgres'"
      );
    });

    it("admite exclusivamente hosts locales desechables y bases de prueba autorizadas", () => {
      expect(() =>
        assertDisposableDatabaseTarget("postgres://test_admin:pass@127.0.0.1:54333/hermes_test")
      ).not.toThrow();

      expect(() =>
        assertDisposableDatabaseTarget("postgres://test_admin:pass@localhost:54333/hermes_disposable_test")
      ).not.toThrow();
    });
  });

  describe("2. Guard de Teardown y Restricción Estricta de Identidades", () => {
    const validLocalUrl = "postgres://test_admin:test_admin_pw@127.0.0.1:54333/hermes_test";

    it("rechaza registros de subjectId con formato UUID inválido o inyecciones maliciosas", () => {
      const db = createHermesE2EDatabase(validLocalUrl);
      expect(() => db.registerAuthorizedTestSubject("not-a-uuid")).toThrow(
        "TEARDOWN SEGURIDAD: subjectId con formato UUID inválido: 'not-a-uuid'"
      );
      expect(() => db.registerAuthorizedTestSubject("123; DROP TABLE users;")).toThrow(
        "TEARDOWN SEGURIDAD: subjectId con formato UUID inválido"
      );
      expect(() => db.registerAuthorizedTestSubject("")).toThrow(
        "TEARDOWN SEGURIDAD: subjectId con formato UUID inválido"
      );
    });

    it("rechaza ejecución de teardown para un subjectId no registrado en la corrida actual", async () => {
      const db = createHermesE2EDatabase(validLocalUrl);
      const foreignValidUuid = "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d";
      // Intentar limpiar un UUID válido pero que no fue emitido en la corrida actual
      await expect(db.cleanupSubjectData(foreignValidUuid)).rejects.toThrow(
        "TEARDOWN SEGURIDAD: Rechazo de limpieza de subjectId ajeno a la ejecución actual"
      );
    });

    it("permite el registro y limpieza confinada únicamente para el subjectId registrado en la sesión", async () => {
      const db = createHermesE2EDatabase(validLocalUrl);
      const authorizedSubjectId = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
      expect(() => db.registerAuthorizedTestSubject(authorizedSubjectId)).not.toThrow();
      // No lanza error de pertenencia de sesión
      await expect(db.cleanupSubjectData(authorizedSubjectId)).resolves.not.toThrow();
      await db.close();
    });
  });

  describe("3. Guard de Configuración de Entorno (loadE2EConfig)", () => {
    const origEnv = { ...process.env };

    afterEach(() => {
      process.env = { ...origEnv };
    });

    it("rechaza configuración cuando NEXT_PUBLIC_SUPABASE_URL apunta a un host remoto", () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://my-project.supabase.co";
      expect(() => loadE2EConfig()).toThrow(
        "SEGURIDAD DISPOSABLE CLUSTER: Rechazo fail-closed ante endpoint Supabase no local: 'my-project.supabase.co'"
      );
    });

    it("rechaza configuración cuando E2E_BASE_URL apunta a un host remoto o de producción", () => {
      process.env.E2E_BASE_URL = "https://app.buholex.com";
      expect(() => loadE2EConfig()).toThrow(
        "SEGURIDAD DISPOSABLE CLUSTER: Rechazo fail-closed ante baseUrl no local: 'app.buholex.com'"
      );
    });

    it("admite configuración cuando los endpoints son estrictamente locales", () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
      process.env.E2E_BASE_URL = "http://localhost:3005";
      expect(() => loadE2EConfig()).not.toThrow();
    });
  });
});
