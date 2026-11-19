import { test, expect } from "../fixtures/browser-diagnostics";

test.describe("Public Jurisprudence Search (Local Development Catalog)", () => {
  test("renders development notice and exactly three preloaded records", async ({ page }) => {
    const response = await page.goto("/jurisprudencia");
    expect(response?.status()).toBe(200);

    // 1. Verify Development Demonstration Banner
    const banner = page.locator('aside[aria-label="Aviso de catálogo de desarrollo"]');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("MODO DE DESARROLLO LOCAL");
    await expect(banner).toContainText("Los resultados corresponden a un catálogo de prueba de tres resoluciones");

    // 2. Verify Exactly Three Results rendered in search
    const resultArticles = page.locator("#buscar ol > li article");
    await expect(resultArticles).toHaveCount(3);

    // 3. Verify the three specific canonical case numbers
    await expect(page.locator("#buscar")).toContainText("0090-2004-AA/TC");
    await expect(page.locator("#buscar")).toContainText("1417-2005-AA/TC");
    await expect(page.locator("#buscar")).toContainText("0008-2003-AI/TC");

    // 4. Verify canonical detail links (never shortened aliases)
    const link0090 = page.locator('a[href*="/jurisprudencia/0090-2004-aa-tc-discrecionalidad-motivacion-arbitrariedad"]');
    const link1417 = page.locator('a[href*="/jurisprudencia/1417-2005-aa-tc-contenido-protegido-pension-amparo"]');
    const link0008 = page.locator('a[href*="/jurisprudencia/0008-2003-ai-tc-constitucion-economica-decretos-urgencia"]');

    await expect(link0090.first()).toBeVisible();
    await expect(link1417.first()).toBeVisible();
    await expect(link0008.first()).toBeVisible();

    // 5. Verify no internal fields are exposed in DOM
    const pageText = await page.textContent("body");
    expect(pageText).not.toContain("sourceDocumentId");
    expect(pageText).not.toContain("reviewer");
    expect(pageText).not.toContain("privacyReviewStatus");
    expect(pageText).not.toContain("approvedForPublication");
  });

  test("filters search results by text query", async ({ page }) => {
    await page.goto("/jurisprudencia");

    const searchInput = page.locator("#jurisprudence-query");
    await expect(searchInput).toBeVisible();

    // Search for "pensión"
    await searchInput.fill("pensión");
    await page.locator('button[type="submit"]:has-text("Buscar")').click();

    // Only 1417 should match
    const resultArticles = page.locator("#buscar ol > li article");
    await expect(resultArticles).toHaveCount(1);
    await expect(resultArticles.first()).toContainText("1417-2005-AA/TC");
    await expect(resultArticles.first()).not.toContainText("0090-2004-AA/TC");
  });
});
