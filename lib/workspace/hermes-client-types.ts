/**
 * Hermes Client Types & API Response Contracts
 * Governing: EVII-01B.3I
 *
 * Client-safe data contracts for authenticated Hermes workspace integration.
 * Fully decoupled from server-only and node:crypto modules.
 */

export type WorkspaceClientLifecycleStatus =
  | "active"
  | "archived"
  | "deletion_requested"
  | "deleted";

export interface WorkspaceProjectSummaryDto {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly lifecycleStatus: WorkspaceClientLifecycleStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type WorkspaceProjectDetailDto = WorkspaceProjectSummaryDto;

export type WorkspaceConversationSummaryDto =
  | {
      readonly id: string;
      readonly scopeKind: "general";
      readonly projectId: null;
      readonly lastTurnSequence: number;
      readonly lifecycleStatus: WorkspaceClientLifecycleStatus;
      readonly createdAt: string;
      readonly updatedAt: string;
    }
  | {
      readonly id: string;
      readonly scopeKind: "project";
      readonly projectId: string;
      readonly lastTurnSequence: number;
      readonly lifecycleStatus: WorkspaceClientLifecycleStatus;
      readonly createdAt: string;
      readonly updatedAt: string;
    };

export type WorkspaceConversationDetailDto = WorkspaceConversationSummaryDto;

export type FetchConversationsScope =
  | { readonly scopeKind: "general" }
  | { readonly scopeKind: "project"; readonly projectId: string };

export type CreateConversationScopeInput =
  | { readonly scopeKind: "general"; readonly projectId?: null | undefined }
  | { readonly scopeKind?: "project" | undefined; readonly projectId: string };

import type {
  JurisprudenceEvidenceMatchStatus,
  WorkspaceAssistantJurisprudenceEvidenceDto,
} from "./workspace-jurisprudence-reconciliation";

export type {
  JurisprudenceEvidenceMatchStatus,
  WorkspaceAssistantJurisprudenceEvidenceDto,
};

export interface WorkspaceAssistantCitationDto {
  readonly title: string;
  readonly documentNumber?: string | undefined;
  readonly year?: number | undefined;
  readonly source?: string | undefined;
  readonly url?: string | undefined;
  readonly excerpt?: string | undefined;
  readonly evidenceMatchStatus?: JurisprudenceEvidenceMatchStatus | undefined;
  readonly provenance?: WorkspaceAssistantJurisprudenceEvidenceDto | undefined;
}

export interface WorkspaceAssistantResponseContentDto {
  readonly assistantText: string;
  readonly providerModel?: {
    readonly provider: string;
    readonly model: string;
  } | undefined;
  readonly usage?: {
    readonly promptTokens?: number | undefined;
    readonly completionTokens?: number | undefined;
    readonly totalTokens?: number | undefined;
  } | undefined;
  readonly citations: readonly WorkspaceAssistantCitationDto[];
  readonly technicalMetadata?: Readonly<Record<string, string | number | boolean | null>> | undefined;
}

export interface DecryptedWorkspaceUserMessageDto {
  readonly id: string;
  readonly turnSequence: number;
  readonly messageRole: "user";
  readonly content: string;
  readonly createdAt: string;
}

export interface DecryptedWorkspaceAssistantMessageDto {
  readonly id: string;
  readonly turnSequence: number;
  readonly messageRole: "assistant";
  readonly content: string;
  readonly response: WorkspaceAssistantResponseContentDto;
  readonly createdAt: string;
}

export type DecryptedWorkspaceMessageDto =
  | DecryptedWorkspaceUserMessageDto
  | DecryptedWorkspaceAssistantMessageDto;

export interface HermesSendMessageSuccessData {
  readonly conversationId: string;
  readonly userMessageId: string;
  readonly assistantMessageId: string;
  readonly userTurnSequence: number;
  readonly assistantTurnSequence: number;
  readonly response: WorkspaceAssistantResponseContentDto;
  readonly isReplay: boolean;
  readonly completedAt: string;
}

export interface HermesApiSuccessResponse<T> {
  readonly ok: true;
  readonly data: T;
}

export interface HermesApiErrorDetail {
  readonly code: string;
  readonly message: string;
}

export interface HermesApiErrorResponse {
  readonly ok: false;
  readonly error: HermesApiErrorDetail;
}

export type HermesApiResponse<T> =
  | HermesApiSuccessResponse<T>
  | HermesApiErrorResponse;

export interface ListProjectsResponseData {
  readonly items: readonly WorkspaceProjectSummaryDto[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export interface CreateProjectResponseData {
  readonly project: WorkspaceProjectSummaryDto;
}

export interface FetchProjectResponseData {
  readonly project: WorkspaceProjectDetailDto;
}

export interface UpdateHermesProjectInput {
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
}

export interface UpdateProjectResponseData {
  readonly project: WorkspaceProjectDetailDto;
}

export interface MutateProjectLifecycleResponseData {
  readonly project: WorkspaceProjectDetailDto;
}

export interface ListConversationsResponseData {
  readonly items: readonly WorkspaceConversationSummaryDto[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export interface CreateConversationResponseData {
  readonly conversation: WorkspaceConversationSummaryDto;
}

export interface FetchConversationResponseData {
  readonly conversation: WorkspaceConversationDetailDto;
}

export interface MutateConversationLifecycleResponseData {
  readonly conversation: WorkspaceConversationDetailDto;
}

export interface ListMessagesResponseData {
  readonly items: readonly DecryptedWorkspaceMessageDto[];
  readonly nextCursor: number | null;
  readonly hasMore: boolean;
}

export interface SendConversationMessageInput {
  readonly conversationId: string;
  readonly messageText: string;
  readonly idempotencyKey: string;
  readonly config?: {
    readonly modelId?: string | undefined;
    readonly temperature?: number | undefined;
    readonly maxTokens?: number | undefined;
  } | undefined;
}
