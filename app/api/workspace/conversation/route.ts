import { handleWorkspaceConversationPost } from "@/lib/workspace/workspace-conversation-http-handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return handleWorkspaceConversationPost(request);
}
