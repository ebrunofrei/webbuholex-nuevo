"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import {
  fetchHermesProjects,
  createHermesProject,
  fetchHermesConversations,
  createHermesConversation,
  fetchHermesMessages,
  sendHermesConversationMessage,
} from "@/lib/workspace/hermes-client";
import type {
  WorkspaceProjectSummaryDto,
  WorkspaceConversationSummaryDto,
  DecryptedWorkspaceMessageDto,
  DecryptedWorkspaceAssistantMessageDto,
  DecryptedWorkspaceUserMessageDto,
} from "@/lib/workspace/hermes-client-types";
import styles from "./hermes-assistant-interface.module.css";

function generateClientUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

interface ActiveSelectionContext {
  readonly scopeKind: "general" | "project";
  readonly projectId: string | null;
  readonly conversationId: string | null;
  readonly generation: number;
}

interface PendingRetryEntry {
  readonly key: string;
  readonly text: string;
}

interface DispatchErrorEntry {
  readonly code: string;
  readonly message: string;
}

export function HermesAssistantInterface() {
  const searchParams = useSearchParams();
  const initialProjectId = searchParams.get("projectId");
  const initialConversationId = searchParams.get("conversationId");

  // Scope State: "general" vs "project"
  const [scopeKind, setScopeKind] = useState<"general" | "project">(
    initialProjectId ? "project" : "general"
  );

  // Navigation & Hierarchy State
  const [projects, setProjects] = useState<readonly WorkspaceProjectSummaryDto[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(initialProjectId);
  const [conversations, setConversations] = useState<readonly WorkspaceConversationSummaryDto[]>([]);
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(initialConversationId);

  // Messages Thread State
  const [messages, setMessages] = useState<readonly DecryptedWorkspaceMessageDto[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState<boolean>(false);
  const [olderMessagesCursor, setOlderMessagesCursor] = useState<number | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState<boolean>(false);

  // Message Composer & Dispatch State
  const [inputText, setInputText] = useState<string>("");
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [currentIdempotencyKey, setCurrentIdempotencyKey] = useState<string>(() => generateClientUuid());
  const [dispatchError, setDispatchError] = useState<{ readonly code: string; readonly message: string } | null>(null);
  const [replayNotice, setReplayNotice] = useState<boolean>(false);

  // Inline Quick Creation State
  const [isCreatingProject, setIsCreatingProject] = useState<boolean>(false);
  const [newProjectName, setNewProjectName] = useState<string>("");
  const [creatingProjectLoading, setCreatingProjectLoading] = useState<boolean>(false);
  const [creatingConversationLoading, setCreatingConversationLoading] = useState<boolean>(false);

  const mountedRef = useRef<boolean>(true);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  // Concurrency Guard & Context Identity (HERMES-CONCURRENCY-01)
  const selectionRef = useRef<ActiveSelectionContext>({
    scopeKind: initialProjectId ? "project" : "general",
    projectId: initialProjectId,
    conversationId: initialConversationId,
    generation: 0,
  });

  const loadConversationsSeqRef = useRef<number>(0);
  const loadMessagesSeqRef = useRef<number>(0);

  const pendingConversationsRef = useRef<Set<string>>(new Set());
  const draftsByConversationRef = useRef<Map<string, string>>(new Map());
  const idempotencyKeysByConversationRef = useRef<Map<string, string>>(new Map());
  const pendingRetriesByConversationRef = useRef<Map<string, PendingRetryEntry>>(new Map());
  const dispatchErrorsByConversationRef = useRef<Map<string, DispatchErrorEntry>>(new Map());
  const pendingCreatedConversationsRef = useRef<Map<string, WorkspaceConversationSummaryDto>>(new Map());
  const optimisticMessagesByConversationRef = useRef<Map<string, Map<string, DecryptedWorkspaceMessageDto>>>(new Map());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 1. Load initial projects (for project scope)
  useEffect(() => {
    let active = true;
    async function loadProjects() {
      const res = await fetchHermesProjects({ limit: 50 });
      if (!active || !mountedRef.current) return;
      if (res.ok) {
        setProjects(res.data.items);
        if (res.data.items.length > 0) {
          setSelectedProjectId((prev) => {
            if (prev && res.data.items.some((p) => p.id === prev)) {
              return prev;
            }
            return res.data.items[0]?.id ?? null;
          });
        }
      }
    }
    void loadProjects();
    return () => {
      active = false;
    };
  }, []);

  // 2. Load conversations whenever scopeKind or selectedProjectId changes
  const loadConversations = useCallback(async () => {
    const targetScope = scopeKind;
    const targetProjectId = selectedProjectId;
    const fetchSeq = ++loadConversationsSeqRef.current;

    if (targetScope === "general") {
      const res = await fetchHermesConversations({ scopeKind: "general" }, { limit: 50 });
      if (!mountedRef.current) return;
      if (
        fetchSeq !== loadConversationsSeqRef.current ||
        selectionRef.current.scopeKind !== "general"
      ) {
        return;
      }
      if (res.ok) {
        for (const item of res.data.items) {
          pendingCreatedConversationsRef.current.delete(item.id);
        }

        const incomingIds = new Set(res.data.items.map((c) => c.id));
        const pendingLocals = Array.from(pendingCreatedConversationsRef.current.values()).filter(
          (c) =>
            c.scopeKind === "general" &&
            c.projectId === null &&
            !incomingIds.has(c.id)
        );

        setConversations([...pendingLocals, ...res.data.items]);

        if (res.data.items.length > 0 || pendingLocals.length > 0) {
          const firstId = pendingLocals[0]?.id ?? res.data.items[0]?.id ?? null;
          setSelectedConversationId((prev) => {
            if (prev && (incomingIds.has(prev) || pendingLocals.some((c) => c.id === prev))) {
              return prev;
            }
            return firstId;
          });
          const activeId = selectionRef.current.conversationId;
          if (
            !activeId ||
            (!incomingIds.has(activeId) && !pendingLocals.some((c) => c.id === activeId))
          ) {
            selectionRef.current = {
              ...selectionRef.current,
              conversationId: firstId,
            };
          }
        } else {
          setSelectedConversationId(null);
          selectionRef.current = {
            ...selectionRef.current,
            conversationId: null,
          };
        }
      }
    } else {
      if (!targetProjectId) {
        setConversations([]);
        setSelectedConversationId(null);
        return;
      }
      const res = await fetchHermesConversations(
        { scopeKind: "project", projectId: targetProjectId },
        { limit: 50 }
      );
      if (!mountedRef.current) return;
      if (
        fetchSeq !== loadConversationsSeqRef.current ||
        selectionRef.current.scopeKind !== "project" ||
        selectionRef.current.projectId !== targetProjectId
      ) {
        return;
      }
      if (res.ok) {
        for (const item of res.data.items) {
          pendingCreatedConversationsRef.current.delete(item.id);
        }

        const incomingIds = new Set(res.data.items.map((c) => c.id));
        const pendingLocals = Array.from(pendingCreatedConversationsRef.current.values()).filter(
          (c) =>
            c.scopeKind === "project" &&
            c.projectId === targetProjectId &&
            !incomingIds.has(c.id)
        );

        setConversations([...pendingLocals, ...res.data.items]);

        if (res.data.items.length > 0 || pendingLocals.length > 0) {
          const firstId = pendingLocals[0]?.id ?? res.data.items[0]?.id ?? null;
          setSelectedConversationId((prev) => {
            if (prev && (incomingIds.has(prev) || pendingLocals.some((c) => c.id === prev))) {
              return prev;
            }
            return firstId;
          });
          const activeId = selectionRef.current.conversationId;
          if (
            !activeId ||
            (!incomingIds.has(activeId) && !pendingLocals.some((c) => c.id === activeId))
          ) {
            selectionRef.current = {
              ...selectionRef.current,
              conversationId: firstId,
            };
          }
        } else {
          setSelectedConversationId(null);
          selectionRef.current = {
            ...selectionRef.current,
            conversationId: null,
          };
        }
      }
    }
  }, [scopeKind, selectedProjectId]);

  useEffect(() => {
    let active = true;
    void (async () => {
      if (active) {
        await loadConversations();
      }
    })();
    return () => {
      active = false;
    };
  }, [loadConversations]);

  // 3. Load messages whenever selectedConversationId changes
  useEffect(() => {
    if (!selectedConversationId) {
      setMessages([]);
      setHasMoreMessages(false);
      setOlderMessagesCursor(null);
      return;
    }

    let active = true;
    const targetConversationId = selectedConversationId;
    const fetchSeq = ++loadMessagesSeqRef.current;
    const targetScope = selectionRef.current.scopeKind;
    const targetProjectId = selectionRef.current.projectId;

    async function loadMessages() {
      if (!targetConversationId) return;
      const res = await fetchHermesMessages(targetConversationId, {
        limit: 50,
        direction: "asc",
      });
      if (!active || !mountedRef.current) return;
      if (
        fetchSeq !== loadMessagesSeqRef.current ||
        selectionRef.current.conversationId !== targetConversationId ||
        selectionRef.current.scopeKind !== targetScope ||
        selectionRef.current.projectId !== targetProjectId
      ) {
        return;
      }
      if (res.ok) {
        const optimisticMap = optimisticMessagesByConversationRef.current.get(targetConversationId);
        if (optimisticMap) {
          for (const item of res.data.items) {
            optimisticMap.delete(item.id);
          }
        }
        const pendingOptimistic = optimisticMap ? Array.from(optimisticMap.values()) : [];
        const incomingIds = new Set(res.data.items.map((m) => m.id));
        const unconfirmedOptimistic = pendingOptimistic.filter((m) => !incomingIds.has(m.id));

        const merged = [...res.data.items, ...unconfirmedOptimistic].sort(
          (a, b) => a.turnSequence - b.turnSequence
        );
        setMessages(merged);
        setHasMoreMessages(res.data.hasMore);
        setOlderMessagesCursor(res.data.nextCursor);
      }
    }
    void loadMessages();
    return () => {
      active = false;
    };
  }, [selectedConversationId]);

  // Scroll to bottom on new messages
  useEffect(() => {
    if (!loadingEarlier && messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, isProcessing, loadingEarlier]);

  // Handle pagination: Load earlier messages
  const handleLoadEarlierMessages = async () => {
    if (!selectedConversationId || !hasMoreMessages || loadingEarlier) return;
    const targetConversationId = selectedConversationId;
    const originGen = selectionRef.current.generation;
    const originScope = selectionRef.current.scopeKind;
    const originProjectId = selectionRef.current.projectId;
    setLoadingEarlier(true);

    const firstMsg = messages[0];
    const cursor = olderMessagesCursor ?? (firstMsg ? firstMsg.turnSequence : undefined);

    const res = await fetchHermesMessages(targetConversationId, {
      limit: 50,
      cursor,
      direction: "desc",
    });

    if (!mountedRef.current) return;
    if (
      selectionRef.current.generation !== originGen ||
      selectionRef.current.scopeKind !== originScope ||
      selectionRef.current.projectId !== originProjectId ||
      selectionRef.current.conversationId !== targetConversationId
    ) {
      setLoadingEarlier(false);
      return;
    }

    if (res.ok) {
      // res.data.items in desc order; reverse to prepend in asc order
      const olderAsc = [...res.data.items].reverse();
      setMessages((prev) => {
        const existingIds = new Set(prev.map((m) => m.id));
        const newUnique = olderAsc.filter((m) => !existingIds.has(m.id));
        return [...newUnique, ...prev];
      });
      setHasMoreMessages(res.data.hasMore);
      setOlderMessagesCursor(res.data.nextCursor);
    }
    setLoadingEarlier(false);
  };

  // Explicit Scope Switch Handler
  const handleScopeChange = (newScope: "general" | "project") => {
    if (newScope === scopeKind) return;

    // Explicit Rule: Changing scope discards unsent drafts and uncertain operations to prevent cross-scope leakage
    draftsByConversationRef.current.clear();
    idempotencyKeysByConversationRef.current.clear();
    pendingRetriesByConversationRef.current.clear();
    dispatchErrorsByConversationRef.current.clear();
    optimisticMessagesByConversationRef.current.clear();

    loadConversationsSeqRef.current++;
    loadMessagesSeqRef.current++;

    const nextProjectId =
      newScope === "project"
        ? (selectedProjectId ?? (projects[0]?.id ?? null))
        : null;

    const nextGen = selectionRef.current.generation + 1;
    selectionRef.current = {
      scopeKind: newScope,
      projectId: nextProjectId,
      conversationId: null,
      generation: nextGen,
    };

    setScopeKind(newScope);
    setInputText("");
    setSelectedConversationId(null);
    setConversations([]);
    setMessages([]);
    setHasMoreMessages(false);
    setOlderMessagesCursor(null);
    setDispatchError(null);
    setReplayNotice(false);
    setCurrentIdempotencyKey(generateClientUuid());
    setIsProcessing(false);

    if (newScope === "project" && !selectedProjectId && projects.length > 0) {
      setSelectedProjectId(projects[0]?.id ?? null);
    }
  };

  // Project Select Handler
  const handleProjectSelect = (projectId: string) => {
    if (projectId === selectedProjectId) return;

    // Explicit Rule: Switching projects discards unsent drafts of previous project
    draftsByConversationRef.current.clear();
    idempotencyKeysByConversationRef.current.clear();
    pendingRetriesByConversationRef.current.clear();
    dispatchErrorsByConversationRef.current.clear();
    optimisticMessagesByConversationRef.current.clear();

    loadConversationsSeqRef.current++;
    loadMessagesSeqRef.current++;

    const nextGen = selectionRef.current.generation + 1;
    selectionRef.current = {
      scopeKind: "project",
      projectId,
      conversationId: null,
      generation: nextGen,
    };

    setSelectedProjectId(projectId);
    setInputText("");
    setSelectedConversationId(null);
    setConversations([]);
    setMessages([]);
    setHasMoreMessages(false);
    setOlderMessagesCursor(null);
    setDispatchError(null);
    setReplayNotice(false);
    setCurrentIdempotencyKey(generateClientUuid());
    setIsProcessing(false);
  };

  // Conversation Select Handler with Draft and Idempotency Key Preservation
  const handleConversationSelect = (convId: string) => {
    if (convId === selectedConversationId) return;

    // Save previous conversation draft and key before switching
    if (selectedConversationId) {
      draftsByConversationRef.current.set(selectedConversationId, inputText);
      idempotencyKeysByConversationRef.current.set(selectedConversationId, currentIdempotencyKey);
    }

    const nextGen = selectionRef.current.generation + 1;
    selectionRef.current = {
      scopeKind,
      projectId: selectedProjectId,
      conversationId: convId,
      generation: nextGen,
    };

    setSelectedConversationId(convId);
    setReplayNotice(false);

    // Reset messages thread state immediately on conversation switch to prevent cross-conversation leakage
    setMessages([]);
    setHasMoreMessages(false);
    setOlderMessagesCursor(null);

    // Restore draft and key for the newly selected conversation
    const targetDraft = draftsByConversationRef.current.get(convId) ?? "";
    const pendingRetry = pendingRetriesByConversationRef.current.get(convId);
    let targetKey: string;
    if (pendingRetry && targetDraft.trim() === pendingRetry.text) {
      targetKey = pendingRetry.key;
    } else {
      targetKey = idempotencyKeysByConversationRef.current.get(convId) ?? generateClientUuid();
    }
    idempotencyKeysByConversationRef.current.set(convId, targetKey);
    setInputText(targetDraft);
    setCurrentIdempotencyKey(targetKey);

    // Restore error banner if the target conversation had an error in this scope
    const targetError = dispatchErrorsByConversationRef.current.get(convId) ?? null;
    setDispatchError(targetError);

    // Synchronize isProcessing with active in-flight status of target conversation
    setIsProcessing(pendingConversationsRef.current.has(convId));
  };

  // Inline Project Creation
  const handleCreateProject = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = newProjectName.trim();
    if (trimmed.length === 0) return;

    const originScope = scopeKind;

    setCreatingProjectLoading(true);
    const res = await createHermesProject({ name: trimmed });
    if (!mountedRef.current) return;

    if (res.ok) {
      if (selectionRef.current.scopeKind === originScope) {
        setProjects((prev) => [res.data.project, ...prev.filter((p) => p.id !== res.data.project.id)]);
        setSelectedProjectId(res.data.project.id);
        const nextGen = selectionRef.current.generation + 1;
        selectionRef.current = {
          scopeKind: "project",
          projectId: res.data.project.id,
          conversationId: null,
          generation: nextGen,
        };
        setNewProjectName("");
        setIsCreatingProject(false);
      }
    }
    setCreatingProjectLoading(false);
  };

  // Conversation Creation
  const handleCreateConversation = async () => {
    if (creatingConversationLoading) return;
    if (scopeKind === "project" && !selectedProjectId) return;

    setCreatingConversationLoading(true);

    const originScope = scopeKind;
    const originProjectId = scopeKind === "project" ? selectedProjectId : null;

    // Save draft of current conversation before creating a new one
    if (selectedConversationId) {
      draftsByConversationRef.current.set(selectedConversationId, inputText);
      idempotencyKeysByConversationRef.current.set(selectedConversationId, currentIdempotencyKey);
    }

    const res =
      scopeKind === "general"
        ? await createHermesConversation({ scopeKind: "general" })
        : await createHermesConversation({
            scopeKind: "project",
            projectId: selectedProjectId as string,
          });

    if (!mountedRef.current) return;

    if (res.ok) {
      // Guard: Ensure user has not switched scope or project during creation
      if (
        selectionRef.current.scopeKind === originScope &&
        selectionRef.current.projectId === originProjectId
      ) {
        const newConv = res.data.conversation;
        pendingCreatedConversationsRef.current.set(newConv.id, newConv);
        const nextGen = selectionRef.current.generation + 1;
        selectionRef.current = {
          scopeKind: originScope,
          projectId: originProjectId,
          conversationId: newConv.id,
          generation: nextGen,
        };

        const freshKey = generateClientUuid();
        idempotencyKeysByConversationRef.current.set(newConv.id, freshKey);
        draftsByConversationRef.current.set(newConv.id, "");
        pendingRetriesByConversationRef.current.delete(newConv.id);
        dispatchErrorsByConversationRef.current.delete(newConv.id);

        setConversations((prev) => [newConv, ...prev.filter((c) => c.id !== newConv.id)]);
        setSelectedConversationId(newConv.id);
        setMessages([]);
        setInputText("");
        setDispatchError(null);
        setReplayNotice(false);
        setCurrentIdempotencyKey(freshKey);
        setIsProcessing(false);
      }
    }
    setCreatingConversationLoading(false);
  };

  // Send Message Dispatch Handler
  const handleSendMessage = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmedMessage = inputText.trim();
    if (trimmedMessage.length === 0 || !selectedConversationId) {
      return;
    }

    // Capture exact context of origin
    const originScopeKind = scopeKind;
    const originProjectId = scopeKind === "project" ? selectedProjectId : null;
    const originConversationId = selectedConversationId;

    // Check if there is an uncertain retry entry for this conversation
    const pendingRetry = pendingRetriesByConversationRef.current.get(originConversationId);
    let originIdempotencyKey = currentIdempotencyKey;
    if (pendingRetry) {
      if (trimmedMessage === pendingRetry.text) {
        // Exact retry after 504: preserve exact idempotency key
        originIdempotencyKey = pendingRetry.key;
      } else {
        // User modified the text: rotate to fresh key to avoid silent key reuse
        originIdempotencyKey = generateClientUuid();
        setCurrentIdempotencyKey(originIdempotencyKey);
        idempotencyKeysByConversationRef.current.set(originConversationId, originIdempotencyKey);
        pendingRetriesByConversationRef.current.delete(originConversationId);
      }
    }

    if (pendingConversationsRef.current.has(originConversationId)) {
      return;
    }

    pendingConversationsRef.current.add(originConversationId);
    setIsProcessing(true);
    setDispatchError(null);
    setReplayNotice(false);

    const res = await sendHermesConversationMessage({
      conversationId: originConversationId,
      messageText: trimmedMessage,
      idempotencyKey: originIdempotencyKey,
    });

    pendingConversationsRef.current.delete(originConversationId);

    if (!mountedRef.current) return;

    const isCurrentSelection =
      selectionRef.current.conversationId === originConversationId &&
      selectionRef.current.scopeKind === originScopeKind &&
      selectionRef.current.projectId === originProjectId;

    // Sync isProcessing with active selection
    if (isCurrentSelection) {
      setIsProcessing(false);
    } else if (
      selectionRef.current.conversationId &&
      !pendingConversationsRef.current.has(selectionRef.current.conversationId)
    ) {
      setIsProcessing(false);
    }

    if (res.ok) {
      const data = res.data;

      // Risk 3: Only delete saved draft if it exactly matches the dispatched message text
      const savedDraft = draftsByConversationRef.current.get(originConversationId);
      if (savedDraft !== undefined && savedDraft.trim() === trimmedMessage) {
        draftsByConversationRef.current.delete(originConversationId);
      }

      pendingRetriesByConversationRef.current.delete(originConversationId);
      dispatchErrorsByConversationRef.current.delete(originConversationId);

      const freshKey = generateClientUuid();
      idempotencyKeysByConversationRef.current.set(originConversationId, freshKey);

      const newUserMsg: DecryptedWorkspaceUserMessageDto = {
        id: data.userMessageId,
        turnSequence: data.userTurnSequence,
        messageRole: "user",
        content: trimmedMessage,
        createdAt: data.completedAt,
      };

      const newAssistantMsg: DecryptedWorkspaceAssistantMessageDto = {
        id: data.assistantMessageId,
        turnSequence: data.assistantTurnSequence,
        messageRole: "assistant",
        content: data.response.assistantText,
        response: data.response,
        createdAt: data.completedAt,
      };

      // Store in optimistic tracking for originConversationId
      let optimisticMap = optimisticMessagesByConversationRef.current.get(originConversationId);
      if (!optimisticMap) {
        optimisticMap = new Map();
        optimisticMessagesByConversationRef.current.set(originConversationId, optimisticMap);
      }
      optimisticMap.set(newUserMsg.id, newUserMsg);
      optimisticMap.set(newAssistantMsg.id, newAssistantMsg);

      if (isCurrentSelection) {
        if (data.isReplay) {
          setReplayNotice(true);
        }

        setMessages((prev) => {
          const idSet = new Set(prev.map((m) => m.id));
          const next = [...prev];
          if (!idSet.has(newUserMsg.id)) {
            next.push(newUserMsg);
          }
          if (!idSet.has(newAssistantMsg.id)) {
            next.push(newAssistantMsg);
          }
          return next.sort((a, b) => a.turnSequence - b.turnSequence);
        });

        setInputText((prev) => (prev.trim() === trimmedMessage ? "" : prev));
        setCurrentIdempotencyKey(freshKey);
      }
    } else {
      // Failed dispatch
      const errorEntry: DispatchErrorEntry = {
        code: res.error.code,
        message: res.error.message,
      };

      if (res.error.code === "provider_outcome_unknown") {
        pendingRetriesByConversationRef.current.set(originConversationId, {
          key: originIdempotencyKey,
          text: trimmedMessage,
        });
      }

      if (
        selectionRef.current.scopeKind === originScopeKind &&
        selectionRef.current.projectId === originProjectId
      ) {
        dispatchErrorsByConversationRef.current.set(originConversationId, errorEntry);
      }

      if (isCurrentSelection) {
        setDispatchError(errorEntry);
      } else {
        // Stale error from previous conversation:
        // Do NOT overwrite current selection's error banner!
        // ONLY preserve draft and key if still in the same scope and project
        if (
          selectionRef.current.scopeKind === originScopeKind &&
          selectionRef.current.projectId === originProjectId
        ) {
          draftsByConversationRef.current.set(originConversationId, trimmedMessage);
          idempotencyKeysByConversationRef.current.set(originConversationId, originIdempotencyKey);
        }
      }
    }
  };

  const selectedProject = projects.find((p) => p.id === selectedProjectId);
  const selectedConversation = conversations.find((c) => c.id === selectedConversationId);

  return (
    <div className={styles.container}>
      {/* Left Sidebar: Scope, Projects and Conversations */}
      <aside className={styles.sidebar} aria-label="Gestión de proyectos y conversaciones">
        {/* Scope Selector */}
        <section className={styles.sidebarSection}>
          <div className={styles.sectionHeader}>
            <h3>Ámbito</h3>
          </div>
          <div
            className={styles.scopeSelector}
            role="tablist"
            aria-label="Selección de ámbito conversacional"
          >
            <button
              type="button"
              role="tab"
              aria-selected={scopeKind === "general"}
              className={`${styles.scopeTab} ${scopeKind === "general" ? styles.activeScopeTab : ""}`}
              onClick={() => handleScopeChange("general")}
            >
              General
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scopeKind === "project"}
              className={`${styles.scopeTab} ${scopeKind === "project" ? styles.activeScopeTab : ""}`}
              onClick={() => handleScopeChange("project")}
            >
              Proyecto
            </button>
          </div>
        </section>

        {/* Project Selector (only visible in project scope) */}
        {scopeKind === "project" && (
          <section className={styles.sidebarSection}>
            <div className={styles.sectionHeader}>
              <h3>Proyecto</h3>
              <button
                type="button"
                className={styles.smallButton}
                onClick={() => setIsCreatingProject((v) => !v)}
              >
                {isCreatingProject ? "Cerrar" : "+ Nuevo"}
              </button>
            </div>

            {isCreatingProject ? (
              <form onSubmit={handleCreateProject} style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                <input
                  type="text"
                  placeholder="Nombre del proyecto"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  maxLength={255}
                  required
                  disabled={creatingProjectLoading}
                  style={{ padding: "0.4rem", fontSize: "0.825rem", borderRadius: "4px", border: "1px solid #d1d5db" }}
                />
                <button
                  type="submit"
                  className={styles.smallButton}
                  disabled={creatingProjectLoading || newProjectName.trim().length === 0}
                  style={{ alignSelf: "flex-start", backgroundColor: "#102a2e", color: "#ffffff" }}
                >
                  {creatingProjectLoading ? "Creando..." : "Guardar"}
                </button>
              </form>
            ) : (
              <select
                className={styles.projectSelect}
                value={selectedProjectId || ""}
                onChange={(e) => handleProjectSelect(e.target.value)}
                aria-label="Seleccionar proyecto"
              >
                {projects.length === 0 ? (
                  <option value="">Sin proyectos registrados</option>
                ) : (
                  projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))
                )}
              </select>
            )}
          </section>
        )}

        {/* Conversations List */}
        <section className={styles.sidebarSection}>
          <div className={styles.sectionHeader}>
            <h3>Conversaciones</h3>
            <button
              type="button"
              className={styles.smallButton}
              onClick={handleCreateConversation}
              disabled={
                creatingConversationLoading ||
                (scopeKind === "project" && !selectedProjectId)
              }
            >
              {creatingConversationLoading ? "..." : "+ Nueva"}
            </button>
          </div>

          <ul className={styles.conversationList}>
            {conversations.length === 0 ? (
              <li style={{ fontSize: "0.8rem", color: "#6b7280", padding: "0.5rem" }}>
                {scopeKind === "general"
                  ? "Sin conversaciones generales."
                  : "Sin conversaciones en este proyecto."}
              </li>
            ) : (
              conversations.map((conv) => {
                const isActive = conv.id === selectedConversationId;
                return (
                  <li key={conv.id}>
                    <button
                      type="button"
                      className={`${styles.conversationItem} ${isActive ? styles.activeConversation : ""}`}
                      onClick={() => handleConversationSelect(conv.id)}
                    >
                      <span style={{ fontWeight: 600 }}>
                        {conv.scopeKind === "general" ? "General " : "Proyecto "}
                        {conv.id.substring(0, 8)}
                      </span>
                      <div className={styles.conversationMeta}>
                        <span>{conv.lastTurnSequence} turnos</span>
                        <span>{conv.lifecycleStatus}</span>
                      </div>
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </section>
      </aside>

      {/* Main Chat Area */}
      <section className={styles.chatArea} aria-label="Espacio conversacional MisharuDeep">
        <header className={styles.chatHeader}>
          <div className={styles.headerLeft}>
            <h2 className={styles.chatTitle}>MisharuDeep</h2>
            <p className={styles.chatSubtitle}>
              {scopeKind === "general"
                ? `Agente jurídico cognitivo de BúhoLex · Conversación general${
                    selectedConversation ? ` · Turno #${selectedConversation.lastTurnSequence}` : ""
                  }`
                : `Agente jurídico cognitivo de BúhoLex · ${
                    selectedProject ? `Proyecto: ${selectedProject.name}` : "Seleccione o cree un proyecto"
                  }${selectedConversation ? ` · Turno #${selectedConversation.lastTurnSequence}` : ""}`}
            </p>
          </div>
          <div className={styles.headerRight}>
            <span className={styles.statusPill}>
              {selectedConversation ? "Cifrado AES-256-GCM" : "Esperando selección"}
            </span>
          </div>
        </header>

        {/* Error Banners */}
        {dispatchError && (
          <div
            className={`${styles.alertBanner} ${
              dispatchError.code === "provider_outcome_unknown"
                ? styles.alertWarning
                : styles.alertDanger
            }`}
            role="alert"
          >
            <strong>
              {dispatchError.code === "provider_outcome_unknown"
                ? "Resultado Incierto (Timeout de Proveedor)"
                : dispatchError.code === "quota_exhausted"
                ? "Límite de Cuota Alcanzado"
                : dispatchError.code === "subject_concurrency_conflict"
                ? "Conflicto de Concurrencia"
                : "Error en el Despacho"}
            </strong>
            <span>{dispatchError.message}</span>
            {dispatchError.code === "provider_outcome_unknown" && (
              <small style={{ marginTop: "0.25rem", color: "#78350f" }}>
                Por políticas de seguridad, BúhoLex no ejecuta reintentos automáticos
                ante respuestas inciertas. Verifique su historial antes de reenviar manualmente.
              </small>
            )}
          </div>
        )}

        {replayNotice && (
          <div className={`${styles.alertBanner} ${styles.alertReplay}`} role="status">
            <strong>Respuesta Idempotente (Replay):</strong>
            <span>
              La solicitud ya había sido completada previamente. El asistente devolvió el registro existente
              sin duplicar turnos ni recargar cuota.
            </span>
          </div>
        )}

        {/* Messages Scroll Area */}
        <div className={styles.messagesScroll}>
          {hasMoreMessages && (
            <div className={styles.loadEarlierContainer}>
              <button
                type="button"
                className={styles.loadEarlierButton}
                onClick={handleLoadEarlierMessages}
                disabled={loadingEarlier}
              >
                {loadingEarlier ? "Cargando mensajes anteriores..." : "↑ Cargar mensajes anteriores"}
              </button>
            </div>
          )}

          {!selectedConversationId ? (
            <div className={styles.emptyConversationPrompt}>
              <h4>No hay conversación seleccionada</h4>
              <p>
                {scopeKind === "general"
                  ? "Elija una conversación general o cree una nueva con '+ Nueva' para consultar a MisharuDeep."
                  : "Elija una conversación de la lista lateral o cree una nueva para comenzar a analizar documentos y jurisprudencia con MisharuDeep."}
              </p>
            </div>
          ) : messages.length === 0 && !isProcessing ? (
            <div className={styles.emptyConversationPrompt}>
              <h4>Conversación iniciada</h4>
              <p>
                Plantee su consulta jurídica a continuación. MisharuDeep procesará su solicitud con
                fundamentos normativos y citas jurisprudenciales recuperadas.
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              const isUser = msg.messageRole === "user";
              return (
                <article
                  key={msg.id}
                  className={`${styles.messageRow} ${
                    isUser ? styles.userMessageRow : styles.assistantMessageRow
                  }`}
                  aria-label={`Mensaje de ${isUser ? "Usuario" : "MisharuDeep"}`}
                >
                  <div className={styles.messageMeta}>
                    <span className={styles.turnBadge}>Turno #{msg.turnSequence}</span>
                    <span>{isUser ? "Usted" : "MisharuDeep"}</span>
                  </div>

                  {isUser ? (
                    <div className={styles.userBubble}>{msg.content}</div>
                  ) : (
                    <div className={styles.assistantBubble}>
                      <div className={styles.assistantBubbleContent}>{msg.content}</div>

                      {/* Provider model metadata badge */}
                      {msg.response?.providerModel && (
                        <div className={styles.modelTag}>
                          Modelo: {msg.response.providerModel.provider} / {msg.response.providerModel.model}
                        </div>
                      )}

                      {/* Authentic Retrieved Citations ONLY */}
                      {msg.response?.citations && msg.response.citations.length > 0 && (
                        <div className={styles.citationsBox}>
                          <h4 className={styles.citationsTitle}>
                            Fuentes y Citas Recuperadas ({msg.response.citations.length})
                          </h4>
                          {msg.response.citations.map((cite, index) => (
                            <div key={index} className={styles.citationCard}>
                              <span className={styles.citationTitle}>{cite.title}</span>
                              {(cite.documentNumber || cite.year || cite.source) && (
                                <div className={styles.citationDetails}>
                                  {cite.documentNumber && <span>Doc: {cite.documentNumber}</span>}
                                  {cite.year && <span>Año: {cite.year}</span>}
                                  {cite.source && <span>Fuente: {cite.source}</span>}
                                </div>
                              )}
                              {cite.excerpt && (
                                <blockquote className={styles.citationExcerpt}>
                                  “{cite.excerpt}”
                                </blockquote>
                              )}
                              {cite.url && (
                                <a
                                  href={cite.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className={styles.citationLink}
                                >
                                  Ver documento oficial ↗
                                </a>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })
          )}

          {isProcessing && (
            <div className={styles.processingRow} role="status">
              <span className={styles.pulseDot} />
              <span>MisharuDeep está analizando tu consulta…</span>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Message Composer */}
        <form onSubmit={handleSendMessage} className={styles.composerArea}>
          <label htmlFor="hermes-message-input" style={{ position: "absolute", width: "1px", height: "1px", overflow: "hidden", clip: "rect(0, 0, 0, 0)" }}>
            Consulta jurídica
          </label>
          <textarea
            id="hermes-message-input"
            className={styles.textarea}
            placeholder={
              !selectedConversationId
                ? "Seleccione o cree una conversación para escribir..."
                : "Plantee su consulta jurídica o análisis jurisprudencial..."
            }
            value={inputText}
            onChange={(e) => {
              const val = e.target.value;
              setInputText(val);
              if (selectedConversationId) {
                draftsByConversationRef.current.set(selectedConversationId, val);
                const pendingRetry = pendingRetriesByConversationRef.current.get(selectedConversationId);
                if (pendingRetry) {
                  if (val.trim() !== pendingRetry.text) {
                    const freshKey = generateClientUuid();
                    setCurrentIdempotencyKey(freshKey);
                    idempotencyKeysByConversationRef.current.set(selectedConversationId, freshKey);
                    pendingRetriesByConversationRef.current.delete(selectedConversationId);
                    dispatchErrorsByConversationRef.current.delete(selectedConversationId);
                    setDispatchError(null);
                  }
                }
              }
            }}
            disabled={!selectedConversationId || isProcessing}
            maxLength={20000}
            rows={3}
          />
          <div className={styles.composerBottom}>
            <span className={styles.charCount}>{inputText.length} / 20000</span>
            <button
              type="submit"
              className={styles.sendButton}
              disabled={
                !selectedConversationId ||
                isProcessing ||
                inputText.trim().length === 0
              }
            >
              {isProcessing ? "Procesando..." : "Enviar consulta"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
