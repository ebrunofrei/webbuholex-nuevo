import type { Metadata } from "next";
import { HermesProjectsManager } from "@/components/workspace/hermes-projects-manager";

export const metadata: Metadata = {
  title: "Proyectos | Espacio BúhoLex",
  description: "Gestión de proyectos y expedientes jurídicos privados en BúhoLex.",
};

export default function WorkspaceProjectsPage() {
  return <HermesProjectsManager />;
}
