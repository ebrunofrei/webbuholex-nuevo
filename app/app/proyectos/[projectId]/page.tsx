import type { Metadata } from "next";
import { WorkspaceProjectDetailView } from "@/components/workspace/workspace-project-detail-view";

export const metadata: Metadata = {
  title: "Expediente Vivo | Espacio BúhoLex",
  description: "Detalle y deliberaciones del proyecto jurídico en BúhoLex / MisharuDeep.",
};

interface WorkspaceProjectDetailPageProps {
  params: Promise<{ projectId: string }>;
}

export default async function WorkspaceProjectDetailPage({
  params,
}: WorkspaceProjectDetailPageProps) {
  const { projectId } = await params;

  return <WorkspaceProjectDetailView projectId={projectId} />;
}
