import { test, expect } from "../fixtures/browser-diagnostics";

test.describe("Public Services Catalog & Details", () => {
  test("renders service catalog and navigates to service detail", async ({ page }) => {
    const response = await page.goto("/servicios");
    expect(response?.status()).toBe(200);

    // Verify Catalog Heading
    await expect(page.locator("h1")).toContainText("Soluciones profesionales");
    await expect(page).toHaveTitle(/Servicios jurídicos/);

    // Verify at least one service card exists with title and link
    const firstServiceLink = page.locator('a[href="/servicios/asesoria-juridica"]').first();
    await expect(firstServiceLink).toBeVisible();

    // Navigate to Service Detail
    await firstServiceLink.click();
    await expect(page).toHaveURL(/\/servicios\/asesoria-juridica$/);

    // Verify Service Detail Title
    await expect(page.locator("h1")).toContainText("Asesoría jurídica");

    // Verify consultation pathways
    const consultationLink = page.locator('a[href="/consulta-profesional"]').first();
    await expect(consultationLink).toBeVisible();
  });

  test("handles non-existent service slug gracefully with 404", async ({ page, diagnostics }) => {
    // Explicitly scope the expected 404 for this negative test
    diagnostics.allowExpectedFailure("/servicios/servicio-no-existente-xyz", 404);

    const response = await page.goto("/servicios/servicio-no-existente-xyz");
    expect(response?.status()).toBe(404);
  });

  test("contains consultation navigation CTA on services page", async ({ page }) => {
    await page.goto("/servicios");

    const evaluationButton = page.locator('a[href="/consulta-profesional"]:has-text("Ir al formulario de evaluación")');
    await expect(evaluationButton).toBeVisible();

    await evaluationButton.click();
    await expect(page).toHaveURL(/\/consulta-profesional$/);
    await expect(page.locator("h1")).toBeVisible();
  });
});
