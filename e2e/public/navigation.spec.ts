import { test, expect } from "../fixtures/browser-diagnostics";

test.describe("Public Navigation & Shell", () => {
  test("renders homepage correctly without horizontal overflow", async ({ page, diagnostics }) => {
    // diagnostics fixture automatically monitors pageerror, failed requests, CSS, JS chunks
    expect(diagnostics).toBeDefined();

    const response = await page.goto("/");
    expect(response?.status()).toBe(200);

    // Verify main title and brand presence
    await expect(page.locator("h1")).toContainText("Bienvenido a tu plataforma jurídica interactiva");

    // Verify choices (public and private cards)
    const publicChoice = page.locator('a[href="/explorar"]');
    await expect(publicChoice).toBeVisible();

    const privateChoice = page.locator('a[href="/app"]');
    await expect(privateChoice).toBeVisible();

    // Verify no horizontal overflow
    const hasHorizontalOverflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > document.documentElement.clientWidth;
    });
    expect(hasHorizontalOverflow).toBe(false);
  });

  test("renders public navigation and site footer on public pages", async ({ page }) => {
    const response = await page.goto("/explorar");
    expect(response?.status()).toBe(200);

    // Public Header
    const header = page.locator("header.public-header");
    await expect(header).toBeVisible();

    // Nav Links
    const nav = page.locator("#public-navigation");
    await expect(nav).toBeVisible();

    const servicesLink = nav.locator('a[href="/servicios"]');
    await expect(servicesLink).toBeVisible();

    const jurisprudenceLink = nav.locator('a[href="/jurisprudencia"]');
    await expect(jurisprudenceLink).toBeVisible();

    // Site Footer
    const footer = page.locator("footer");
    await expect(footer).toBeVisible();
  });

  test("navigates through public header links", async ({ page }) => {
    await page.goto("/explorar");

    // Click on Servicios
    await page.locator('#public-navigation a[href="/servicios"]').click();
    await expect(page).toHaveURL(/\/servicios$/);
    await expect(page.locator("h1")).toContainText("Soluciones profesionales");

    // Click on Jurisprudencia
    await page.locator('#public-navigation a[href="/jurisprudencia"]').click();
    await expect(page).toHaveURL(/\/jurisprudencia$/);
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Jurisprudencia",
        exact: true,
      }),
    ).toBeVisible();
  });
});
