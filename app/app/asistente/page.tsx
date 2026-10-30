import { Suspense } from "react";
import type { Metadata } from "next";
import { HermesAssistantInterface } from "@/components/workspace/hermes-assistant-interface";

export const metadata: Metadata = {
  title: "Asistente Hermes | Espacio BúhoLex",
  description: "Asistente jurídico inteligente Hermes con historial cifrado y citas jurisprudenciales.",
};

export default function WorkspaceAssistantPage() {
  return (
    <Suspense
      fallback={
        <div style={{ padding: "2rem", color: "#6b7280" }}>
          Cargando asistente Hermes...
        </div>
      }
    >
      <HermesAssistantInterface />
    </Suspense>
  );
}
