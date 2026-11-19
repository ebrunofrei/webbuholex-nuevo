import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render, screen } from "@testing-library/react";
import RootLayout from "@/app/layout";

vi.mock("@vercel/analytics/react", () => ({
  Analytics: () => <div data-testid="mock-vercel-analytics" />,
}));

vi.mock("@/components/site-frame", () => ({
  SiteFrame: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="mock-site-frame">{children}</div>
  ),
}));

describe("RootLayout Vercel Analytics Isolation", () => {
  const originalEnv = process.env.NODE_ENV;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = originalEnv;
  });

  it("does not mount Analytics in development mode", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "development";

    render(
      <RootLayout>
        <div>Contenido de prueba</div>
      </RootLayout>,
    );

    expect(screen.queryByTestId("mock-vercel-analytics")).not.toBeInTheDocument();
  });

  it("does not mount Analytics in test mode", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";

    render(
      <RootLayout>
        <div>Contenido de prueba</div>
      </RootLayout>,
    );

    expect(screen.queryByTestId("mock-vercel-analytics")).not.toBeInTheDocument();
  });

  it("mounts Analytics when NODE_ENV is production", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";

    render(
      <RootLayout>
        <div>Contenido de prueba</div>
      </RootLayout>,
    );

    expect(screen.getByTestId("mock-vercel-analytics")).toBeInTheDocument();
  });
});
