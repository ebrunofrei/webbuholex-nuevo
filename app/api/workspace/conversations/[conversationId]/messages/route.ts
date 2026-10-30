import { handleWorkspaceConversationMessages } from "@/lib/workspace/workspace-conversation-management-http-handler";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ conversationId: string }> }
) {
  return handleWorkspaceConversationMessages(request, context);
}
