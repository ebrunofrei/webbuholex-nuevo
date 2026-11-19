import { test as base, expect, type Page, type Request, type Response } from "@playwright/test";

export interface ExpectedHttpFailure {
  readonly urlPattern: RegExp | string;
  readonly status: number;
}

export interface FailedRequestRecord {
  readonly url: string;
  readonly failureText: string;
}

export interface HttpFailureRecord {
  readonly url: string;
  readonly status: number;
  readonly resourceType: string;
}

export class BrowserDiagnostics {
  readonly pageErrors: string[] = [];
  readonly failedRequests: FailedRequestRecord[] = [];
  readonly httpFailures: HttpFailureRecord[] = [];
  readonly externalRequests: string[] = [];
  private readonly expectedHttpFailures: ExpectedHttpFailure[] = [];

  constructor(private readonly page: Page) {}

  /**
   * Explicitly scopes an expected HTTP failure status code for a given URL pattern.
   * Prevents broad allowlists while supporting intentional negative tests (e.g. 404 tests).
   */
  allowExpectedFailure(urlPattern: RegExp | string, status: number): void {
    this.expectedHttpFailures.push({ urlPattern, status });
  }

  isExpectedFailure(url: string, status: number): boolean {
    return this.expectedHttpFailures.some((expected) => {
      if (expected.status !== status) return false;
      if (typeof expected.urlPattern === "string") {
        return url.includes(expected.urlPattern);
      }
      return expected.urlPattern.test(url);
    });
  }

  async attach(): Promise<void> {
    // 1. Unhandled Page Exceptions
    this.page.on("pageerror", (error) => {
      this.pageErrors.push(error.message || String(error));
    });

    // 2. Outbound Network Guard: Block non-loopback requests
    await this.page.route("**/*", (route) => {
      const url = route.request().url();
      try {
        const parsed = new URL(url);
        const hostname = parsed.hostname.toLowerCase();
        const protocol = parsed.protocol.toLowerCase();

        // Allow loopback origins and client protocols
        const isLoopback =
          hostname === "127.0.0.1" ||
          hostname === "localhost" ||
          hostname === "::1" ||
          protocol === "data:" ||
          protocol === "blob:" ||
          protocol === "about:";

        if (!isLoopback) {
          // Offending external request detected — record without credentials or queries
          const sanitizedUrl = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
          this.externalRequests.push(sanitizedUrl);
          void route.abort("blockedbyclient");
          return;
        }
      } catch {
        this.externalRequests.push(url);
        void route.abort("blockedbyclient");
        return;
      }

      void route.continue();
    });

    // 3. Failed Requests (network drops, DNS failures, connection refused)
    this.page.on("requestfailed", (request: Request) => {
      const url = request.url();
      const failure = request.failure();
      const failureText = failure?.errorText || "Unknown network failure";

      // If aborted by our intentional outbound network guard, it is tracked in externalRequests
      if (failureText === "net::ERR_BLOCKED_BY_CLIENT" || failureText === "blockedbyclient") {
        return;
      }

      this.failedRequests.push({ url, failureText });
    });

    // 4. HTTP Response Failures (CSS, JS chunks, API, 4xx/5xx)
    this.page.on("response", (response: Response) => {
      const status = response.status();
      const url = response.url();
      const request = response.request();
      const resourceType = request.resourceType();

      if (status >= 400) {
        if (!this.isExpectedFailure(url, status)) {
          this.httpFailures.push({ url, status, resourceType });
        }
      }
    });
  }

  async assertHealthy(): Promise<void> {
    // 1. Check Next.js runtime error overlay if page remains open
    if (!this.page.isClosed()) {
      const overlay = this.page.locator("nextjs-portal, [data-nextjs-dialog]");
      const isOverlayVisible = await overlay.isVisible().catch(() => false);
      expect(isOverlayVisible, "Next.js runtime error overlay detected on page").toBe(false);
    }

    // 2. Assert zero unhandled JS exceptions
    expect(this.pageErrors, "Unhandled page errors detected").toEqual([]);

    // 3. Assert zero unexpected external requests
    expect(
      this.externalRequests,
      "Outbound external requests blocked by network guard",
    ).toEqual([]);

    // 4. Assert zero unexpected request failures
    expect(this.failedRequests, "Failed requests detected").toEqual([]);

    // 5. Assert zero unexpected HTTP failure responses (CSS, JS chunks, API, 4xx/5xx)
    expect(this.httpFailures, "Unexpected HTTP failure responses detected").toEqual([]);
  }
}

/**
 * Custom Playwright test fixture providing automatic diagnostics and teardown health assertion.
 */
export const test = base.extend<{ diagnostics: BrowserDiagnostics }>({
  diagnostics: [
    async ({ page }, provideFixture) => {
      const diagnostics = new BrowserDiagnostics(page);
      await diagnostics.attach();
      await provideFixture(diagnostics);
      await diagnostics.assertHealthy();
    },
    { auto: true },
  ],
});

export { expect };
