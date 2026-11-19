import { test, expect } from "../fixtures/browser-diagnostics";

test.describe("Public Jurisprudence Detail Pages (Local Development Catalog)", () => {
  const CANONICAL_RECORDS = [
    {
      caseNumber: "0090-2004-AA/TC",
      slug: "0090-2004-aa-tc-discrecionalidad-motivacion-arbitrariedad",
      keyword: "discrecionalidad",
    },
    {
      caseNumber: "1417-2005-AA/TC",
      slug: "1417-2005-aa-tc-contenido-protegido-pension-amparo",
      keyword: "pensión",
    },
    {
      caseNumber: "0008-2003-AI/TC",
      slug: "0008-2003-ai-tc-constitucion-economica-decretos-urgencia",
      keyword: "inconstitucionalidad",
    },
  ];

  for (const record of CANONICAL_RECORDS) {
    test(`renders canonical detail for ${record.caseNumber}`, async ({ page }) => {
      const response = await page.goto(`/jurisprudencia/${record.slug}`);
      expect(response?.status()).toBe(200);

      // Verify Development notice
      const banner = page.locator('aside[aria-label="Aviso de catálogo de desarrollo"]');
      await expect(banner).toBeVisible();
      await expect(banner).toContainText("MODO DE DESARROLLO LOCAL");

      // Verify Case Number
      await expect(page.locator("body")).toContainText(record.caseNumber);

      // Verify Official links have safe attributes without triggering remote navigation
      const officialLinks = page.locator('a[href^="https://www.tc.gob.pe"]');
      const count = await officialLinks.count();
      for (let i = 0; i < count; i++) {
        const link = officialLinks.nth(i);
        await expect(link).toHaveAttribute("target", "_blank");
        await expect(link).toHaveAttribute("rel", /noopener/);
      }

      // Verify no internal fields leaked
      const pageText = await page.textContent("body");
      expect(pageText).not.toContain("sourceDocumentId");
      expect(pageText).not.toContain("reviewer");
      expect(pageText).not.toContain("privacyReviewStatus");
    });
  }

  test("search-to-detail round-trip maintains resolution identity", async ({ page }) => {
    await page.goto("/jurisprudencia");

    // Click on the first search result's "VER FICHA COMPLETA" link
    const firstDetailLink = page.locator('#buscar a:has-text("VER FICHA COMPLETA")').first();
    await expect(firstDetailLink).toBeVisible();

    const expectedHref = await firstDetailLink.getAttribute("href");
    expect(expectedHref).toBeTruthy();

    await firstDetailLink.click();

    // Verify URL matches expected canonical href
    await expect(page).toHaveURL(new RegExp(expectedHref!.replace(/\?.*/, "")));

    // Verify detail rendered successfully with case metadata
    await expect(page.locator("h1")).toBeVisible();
    await expect(page.locator('aside[aria-label="Aviso de catálogo de desarrollo"]')).toBeVisible();
  });

  test("displays 'Resolución no encontrada' for unknown slug", async ({ page }) => {
    const response = await page.goto("/jurisprudencia/resolucion-inexistente-2026");
    expect(response?.status()).toBe(200);

    const notFoundBlock = page.locator('div[role="status"]:has-text("Resolución no encontrada")');
    await expect(notFoundBlock).toBeVisible();
    await expect(notFoundBlock).toContainText("La resolución solicitada no existe o no se encuentra disponible");
  });
});
