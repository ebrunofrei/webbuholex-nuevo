import { Suspense } from "react";
import type { Metadata } from "next";
import { HermesAssistantInterface } from "@/components/workspace/hermes-assistant-interface";

export const metadata: Metadata = {
  title: "MisharuDeep | Espacio BúhoLex",
  description: "Agente jurídico cognitivo de BúhoLex con historial cifrado y citas jurisprudenciales.",
};

export default function WorkspaceAssistantPage() {
  return (
    <Suspense
      fallback={
        <div style={{ padding: "2rem", color: "#6b7280" }}>
          Cargando MisharuDeep...
        </div>
      }
    >
      <HermesAssistantInterface />
    </Suspense>
  );
}
