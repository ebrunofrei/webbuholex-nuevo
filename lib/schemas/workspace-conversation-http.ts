import { z } from "zod";
import { workspaceConversationExecutionConfigSchema } from "@/lib/workspace/workspace-conversation-orchestrator-types";

export const workspaceConversationHttpRequestSchema = z
  .object({
    conversationId: z.string().uuid("conversation_id_must_be_valid_uuid"),
    messageText: z
      .string()
      .min(1, "message_text_cannot_be_empty")
      .max(20000, "message_text_exceeds_maximum_length"),
    idempotencyKey: z
      .string()
      .min(1, "idempotency_key_cannot_be_empty")
      .max(64, "idempotency_key_exceeds_maximum_length")
      .regex(/^[a-zA-Z0-9_-]+$/, "idempotency_key_invalid_format"),
    config: workspaceConversationExecutionConfigSchema.strict().optional(),
  })
  .strict();

export type WorkspaceConversationHttpRequest = z.infer<
  typeof workspaceConversationHttpRequestSchema
>;
