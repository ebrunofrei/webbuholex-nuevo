import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import fs from "node:fs";
import path from "node:path";
import JurisprudencePage from "@/app/jurisprudencia/page";
import JurisprudenceDetailPage from "@/app/jurisprudencia/[slug]/page";
import { isLocalJurisprudenceCatalogEnabled } from "@/lib/jurisprudence/is-local-jurisprudence-catalog-enabled";
import { searchJurisprudencePublicAction } from "@/lib/jurisprudence/postgres-jurisprudence-public-actions";
import {
  searchLocalVerifiedJurisprudenceAction,
  getLocalVerifiedJurisprudenceBySlugAction,
} from "@/lib/jurisprudence/local-verified-jurisprudence-public-actions";

vi.mock("server-only", () => ({}));

// Mock action functions to observe selection
vi.mock("@/lib/jurisprudence/postgres-jurisprudence-public-actions", () => ({
  searchJurisprudencePublicAction: vi.fn(async () => ({
    status: "not_configured" as const,
    message: "Postgres action called",
  })),
  getJurisprudencePublicBySlugAction: vi.fn(async () => ({
    status: "not_configured" as const,
  })),
}));

vi.mock(
  "@/lib/jurisprudence/local-verified-jurisprudence-public-actions",
  () => ({
    searchLocalVerifiedJurisprudenceAction: vi.fn(async () => ({
      status: "success" as const,
      page: {
        items: [],
        total: 0,
        page: 1,
        pageSize: 10,
        totalPages: 1,
      },
    })),
    getLocalVerifiedJurisprudenceBySlugAction: vi.fn(async () => ({
      status: "not_found" as const,
    })),
  }),
);

vi.mock("@/lib/auth/session", () => ({
  getWorkspaceSession: vi.fn(async () => ({
    status: "unauthenticated",
    sessionId: null,
    providerSubjectId: null,
    issuedAt: null,
    expiresAt: null,
    provider: null,
  })),
}));

describe("Jurisprudence Page Composition & Development Selection", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe("isLocalJurisprudenceCatalogEnabled helper (server-only boundary)", () => {
    it("Case 1: Development, flag absent -> returns false (PostgreSQL only)", () => {
      expect(
        isLocalJurisprudenceCatalogEnabled({
          NODE_ENV: "development",
        }),
      ).toBe(false);
    });

    it("Case 2: Development, flag false -> returns false (PostgreSQL only)", () => {
      expect(
        isLocalJurisprudenceCatalogEnabled({
          NODE_ENV: "development",
          ENABLE_LOCAL_JURISPRUDENCE_CATALOG: "false",
        }),
      ).toBe(false);
    });

    it("Case 3: Development, flag true -> returns true (Local verified authorized)", () => {
      expect(
        isLocalJurisprudenceCatalogEnabled({
          NODE_ENV: "development",
          ENABLE_LOCAL_JURISPRUDENCE_CATALOG: "true",
        }),
      ).toBe(true);
    });

    it("Case 4: Production, flag true -> returns false (PostgreSQL only, strict isolation)", () => {
      expect(
        isLocalJurisprudenceCatalogEnabled({
          NODE_ENV: "production",
          ENABLE_LOCAL_JURISPRUDENCE_CATALOG: "true",
        }),
      ).toBe(false);
    });

    it("Rejects non-'true' values in development (e.g. '1', 'yes', arbitrary strings)", () => {
      expect(
        isLocalJurisprudenceCatalogEnabled({
          NODE_ENV: "development",
          ENABLE_LOCAL_JURISPRUDENCE_CATALOG: "1",
        }),
      ).toBe(false);

      expect(
        isLocalJurisprudenceCatalogEnabled({
          NODE_ENV: "development",
          ENABLE_LOCAL_JURISPRUDENCE_CATALOG: "yes",
        }),
      ).toBe(false);
    });

    it("Default environment fallback works without arguments", () => {
      (process.env as Record<string, string | undefined>).NODE_ENV = "test";
      delete process.env.ENABLE_LOCAL_JURISPRUDENCE_CATALOG;
      expect(isLocalJurisprudenceCatalogEnabled()).toBe(false);
    });
  });

  describe("Static Import Isolation", () => {
    it("verifies app/jurisprudencia/page.tsx does not contain static top-level import of local catalog actions", () => {
      const pagePath = path.resolve(
        process.cwd(),
        "app/jurisprudencia/page.tsx",
      );
      const content = fs.readFileSync(pagePath, "utf8");

      // Verify no top-level import of local-verified actions
      expect(content).not.toMatch(
        /^import\s+.*local-verified-jurisprudence-public-actions/m,
      );

      // Verify dynamic import is used
      expect(content).toContain(
        'await import(\n      "@/lib/jurisprudence/local-verified-jurisprudence-public-actions"\n    )',
      );
    });

    it("verifies app/jurisprudencia/[slug]/page.tsx does not contain static top-level import of local catalog actions", () => {
      const detailPagePath = path.resolve(
        process.cwd(),
        "app/jurisprudencia/[slug]/page.tsx",
      );
      const content = fs.readFileSync(detailPagePath, "utf8");

      expect(content).not.toMatch(
        /^import\s+.*local-verified-jurisprudence-public-actions/m,
      );

      expect(content).toContain(
        'await import(\n      "@/lib/jurisprudence/local-verified-jurisprudence-public-actions"\n    )',
      );
    });
  });

  describe("Page Composition: /jurisprudencia (Async & act hygiene)", () => {
    it("selects PostgreSQL search action by default when flag is not set", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        "development";
      delete process.env.ENABLE_LOCAL_JURISPRUDENCE_CATALOG;

      const pageElement = await JurisprudencePage();
      render(pageElement);

      await waitFor(() => {
        expect(searchJurisprudencePublicAction).toHaveBeenCalled();
      });

      expect(
        screen.queryByLabelText(/Aviso de catálogo de desarrollo/i),
      ).not.toBeInTheDocument();
      expect(searchLocalVerifiedJurisprudenceAction).not.toHaveBeenCalled();
    });

    it("selects PostgreSQL search action when NODE_ENV is production even if flag is set", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        "production";
      process.env.ENABLE_LOCAL_JURISPRUDENCE_CATALOG = "true";

      const pageElement = await JurisprudencePage();
      render(pageElement);

      await waitFor(() => {
        expect(searchJurisprudencePublicAction).toHaveBeenCalled();
      });

      expect(
        screen.queryByLabelText(/Aviso de catálogo de desarrollo/i),
      ).not.toBeInTheDocument();
      expect(searchLocalVerifiedJurisprudenceAction).not.toHaveBeenCalled();
    });

    it("selects Local Verified search action and renders persistent disclosure banner when flag is enabled in development", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        "development";
      process.env.ENABLE_LOCAL_JURISPRUDENCE_CATALOG = "true";

      const pageElement = await JurisprudencePage();
      render(pageElement);

      await waitFor(() => {
        expect(searchLocalVerifiedJurisprudenceAction).toHaveBeenCalled();
      });

      const banner = screen.getByLabelText(/Aviso de catálogo de desarrollo/i);
      expect(banner).toBeInTheDocument();
      expect(banner).toHaveTextContent(/MODO DE DESARROLLO LOCAL/i);
      expect(banner).toHaveTextContent(
        /Los resultados corresponden a un catálogo de prueba de tres resoluciones/i,
      );
      expect(searchJurisprudencePublicAction).not.toHaveBeenCalled();
    });
  });

  describe("Page Composition: /jurisprudencia/[slug] (Async & act hygiene)", () => {
    it("renders disclosure notice on detail route when local catalog is enabled in development", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        "development";
      process.env.ENABLE_LOCAL_JURISPRUDENCE_CATALOG = "true";

      const pageElement = await JurisprudenceDetailPage({
        params: Promise.resolve({ slug: "1417-2005-aa-tc-pension" }),
      });

      render(pageElement);

      await waitFor(() => {
        expect(getLocalVerifiedJurisprudenceBySlugAction).toHaveBeenCalledWith(
          "1417-2005-aa-tc-pension",
        );
      });

      const notice = screen.getByLabelText(/Aviso de catálogo de desarrollo/i);
      expect(notice).toBeInTheDocument();
      expect(notice).toHaveTextContent(/MODO DE DESARROLLO LOCAL/i);
    });

    it("does not render disclosure notice on detail route in production", async () => {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        "production";
      process.env.ENABLE_LOCAL_JURISPRUDENCE_CATALOG = "true";

      const pageElement = await JurisprudenceDetailPage({
        params: Promise.resolve({ slug: "1417-2005-aa-tc-pension" }),
      });

      render(pageElement);

      await waitFor(() => {
        expect(
          screen.queryByLabelText(/Aviso de catálogo de desarrollo/i),
        ).not.toBeInTheDocument();
      });
    });
  });
});
