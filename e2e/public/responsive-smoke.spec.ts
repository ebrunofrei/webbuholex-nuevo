import { test, expect } from "../fixtures/browser-diagnostics";

test.describe("Responsive Smoke & Layout Viewports", () => {
  const VIEWPORTS = [
    { name: "Mobile", width: 390, height: 844 },
    { name: "Tablet", width: 768, height: 1024 },
    { name: "Desktop", width: 1280, height: 800 },
  ];

  for (const vp of VIEWPORTS) {
    test(`renders public routes without horizontal overflow on ${vp.name} (${vp.width}x${vp.height})`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });

      const routes = ["/", "/servicios", "/jurisprudencia"];
      for (const route of routes) {
        await page.goto(route);

        const hasHorizontalOverflow = await page.evaluate(() => {
          return document.documentElement.scrollWidth > document.documentElement.clientWidth;
        });
        expect(hasHorizontalOverflow, `Horizontal overflow detected on ${route} at ${vp.name}`).toBe(false);
      }
    });
  }

  test("operates mobile navigation drawer toggle", async ({ page }) => {
    // Set mobile viewport
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/explorar");

    const menuToggle = page.locator("button.menu-toggle");
    await expect(menuToggle).toBeVisible();
    await expect(menuToggle).toHaveAttribute("aria-expanded", "false");

    // Open menu
    await menuToggle.click();
    await expect(menuToggle).toHaveAttribute("aria-expanded", "true");
    const nav = page.locator("#public-navigation");
    await expect(nav).toHaveClass(/is-open/);

    // Close menu
    await menuToggle.click();
    await expect(menuToggle).toHaveAttribute("aria-expanded", "false");
    await expect(nav).not.toHaveClass(/is-open/);
  });
});
