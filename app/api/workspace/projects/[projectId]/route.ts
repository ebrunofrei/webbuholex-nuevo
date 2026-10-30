import { handleWorkspaceProjectDetail } from "@/lib/workspace/workspace-project-management-http-handler";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ projectId: string }> }
) {
  return handleWorkspaceProjectDetail(request, context);
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ projectId: string }> }
) {
  return handleWorkspaceProjectDetail(request, context);
}
