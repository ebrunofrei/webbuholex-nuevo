import { test, expect } from "../fixtures/browser-diagnostics";

test.describe("Authentication Boundary & Redirect Contracts", () => {
  test("unauthenticated access to /app redirects to login with returnTo", async ({ page }) => {
    await page.goto("/app");
    // Verify redirect to login route with sanitized returnTo
    await expect(page).toHaveURL(/\/iniciar-sesion\?returnTo=%2Fapp$/);
    await expect(page.locator("h1")).toBeVisible();
  });

  test("unauthenticated access to /app/asistente redirects to login with returnTo", async ({ page }) => {
    await page.goto("/app/asistente");
    // Verify redirect to login route with returnTo=/app/asistente
    await expect(page).toHaveURL(/\/iniciar-sesion\?returnTo=%2Fapp%2Fasistente$/);
    await expect(page.locator("h1")).toBeVisible();
  });

  test("public jurisprudence page contains honest assistant CTA with general workspace scope", async ({ page }) => {
    await page.goto("/jurisprudencia");

    // "Preguntar al Asistente" link in the intelligent actions grid
    const assistantLink = page.locator('a[href="/iniciar-sesion?returnTo=%2Fapp%2Fasistente"]');
    await expect(assistantLink).toBeVisible();
    await expect(assistantLink).toContainText("Preguntar al Asistente");

    // Verify honest explanatory copy stating no automatic case context transfer
    await expect(assistantLink).toContainText(
      "Accede a MisharuDeep en tu espacio privado para realizar una consulta independiente",
    );
  });
});
