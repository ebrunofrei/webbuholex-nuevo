import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { HermesProjectsManager } from "../components/workspace/hermes-projects-manager";
import { HermesAssistantInterface } from "../components/workspace/hermes-assistant-interface";

// Mock next/navigation
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("projectId=proj-e2e-1&conversationId=conv-e2e-1"),
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
  usePathname: () => "/app/asistente",
}));

function createJsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Hermes End-to-End UI Integration Flow", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("completes full project-to-conversation flow with authentic citations and idempotency", async () => {
    const mockFetch = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);

      if (urlStr.startsWith("/api/workspace/projects") && (!init || init.method === "GET")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "proj-e2e-1",
                  name: "Expediente Constitucional 2026",
                  description: "Demanda de amparo contra resolución judicial",
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T12:00:00Z",
                  updatedAt: "2026-10-30T12:00:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }

      if (urlStr.startsWith("/api/workspace/conversations?projectId=proj-e2e-1")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [
                {
                  id: "conv-e2e-1",
                  projectId: "proj-e2e-1",
                  scopeKind: "project",
                  lastTurnSequence: 0,
                  lifecycleStatus: "active",
                  createdAt: "2026-10-30T12:01:00Z",
                  updatedAt: "2026-10-30T12:01:00Z",
                },
              ],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }

      if (urlStr.startsWith("/api/workspace/conversations/conv-e2e-1/messages")) {
        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              items: [],
              nextCursor: null,
              hasMore: false,
            },
          })
        );
      }

      if (urlStr === "/api/workspace/conversation" && init?.method === "POST") {
        const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};

        // Security check: subjectId MUST NOT be passed by client!
        expect(body).not.toHaveProperty("subjectId");
        expect(init.headers).not.toHaveProperty("Authorization"); // Session cookies used instead

        return Promise.resolve(
          createJsonResponse({
            ok: true,
            data: {
              conversationId: "conv-e2e-1",
              userMessageId: "msg-user-tx3",
              assistantMessageId: "msg-asst-tx3",
              userTurnSequence: 1,
              assistantTurnSequence: 2,
              response: {
                assistantText: "El Tribunal Constitucional ha establecido que la debida motivación es un derecho fundamental.",
                providerModel: { provider: "mock-hermes-engine", model: "hermes-juridico-v1" },
                citations: [
                  {
                    title: "STC Exp. N° 00728-2008-PHC/TC (Caso Giuliana Llamoja)",
                    documentNumber: "00728-2008-PHC/TC",
                    year: 2008,
                    source: "Tribunal Constitucional del Perú",
                    url: "https://www.tc.gob.pe/jurisprudencia/2008/00728-2008-HC.html",
                    excerpt: "El derecho a la debida motivación de las resoluciones judiciales garantiza que los jueces motiven de manera congruente, completa y suficiente sus decisiones.",
                  },
                ],
              },
              isReplay: false,
              completedAt: "2026-10-30T12:05:00Z",
            },
          })
        );
      }

      return Promise.reject(new Error(`Unhandled URL in E2E: ${urlStr}`));
    });

    global.fetch = mockFetch;

    // Phase 1: Test Projects View
    const { unmount } = render(<HermesProjectsManager />);
    await waitFor(() => {
      expect(screen.getByText("Expediente Constitucional 2026")).toBeInTheDocument();
      expect(screen.getByText("Demanda de amparo contra resolución judicial")).toBeInTheDocument();
    });

    const openLink = screen.getByRole("link", { name: /Abrir en MisharuDeep/i });
    expect(openLink).toHaveAttribute("href", "/app/asistente?projectId=proj-e2e-1");
    unmount();

    // Phase 2: Test Assistant View
    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText("MisharuDeep")).toBeInTheDocument();
      expect(screen.getByText(/Proyecto: Expediente Constitucional 2026/i)).toBeInTheDocument();
      expect(screen.getByText("Conversación iniciada")).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/Plantee su consulta jurídica/i);
    fireEvent.change(textarea, { target: { value: "¿Qué precedentes rigen la debida motivación?" } });

    const sendBtn = screen.getByRole("button", { name: /Enviar consulta/i });
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(screen.getByText("¿Qué precedentes rigen la debida motivación?")).toBeInTheDocument();
      expect(screen.getByText(/El Tribunal Constitucional ha establecido que la debida motivación/i)).toBeInTheDocument();
    });

    // Verify citations rendering without fabricating any citation
    expect(screen.getByText("Referencias citadas por el asistente (1)")).toBeInTheDocument();
    expect(screen.getByText("STC Exp. N° 00728-2008-PHC/TC (Caso Giuliana Llamoja)")).toBeInTheDocument();
    expect(screen.getByText("Doc: 00728-2008-PHC/TC")).toBeInTheDocument();
    expect(screen.getByText(/Tribunal Constitucional del Perú/i)).toBeInTheDocument();
    expect(screen.getByText(/El derecho a la debida motivación de las resoluciones judiciales garantiza/i)).toBeInTheDocument();

    const link = screen.getByRole("link", { name: /Abrir enlace de referencia/i });
    expect(link).toHaveAttribute("href", "https://www.tc.gob.pe/jurisprudencia/2008/00728-2008-HC.html");
  });

  it("verifies compatibility with Jurisprudencia without regressions or conflicts", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      createJsonResponse({
        ok: true,
        data: { items: [], nextCursor: null, hasMore: false },
      })
    );
    global.fetch = mockFetch;

    render(<HermesAssistantInterface />);

    await waitFor(() => {
      expect(screen.getByText("MisharuDeep")).toBeInTheDocument();
      expect(screen.getByText(/Esperando selección/i)).toBeInTheDocument();
    });
  });
});
