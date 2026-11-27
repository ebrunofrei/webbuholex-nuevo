"use client";

import { useState, useEffect, useLayoutEffect, useRef, useCallback } from "react";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import Link from "next/link";
import {
  fetchHermesProjects,
  fetchHermesProject,
  createHermesProject,
  fetchHermesConversations,
  createHermesConversation,
  archiveHermesConversation,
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
import { CognitiveMessageCard } from "./cognitive/cognitive-message-card";
import { ConsultationStarters } from "./cognitive/consultation-starters";
import styles from "./hermes-assistant-interface.module.css";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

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
  const router = useRouter();
  const pathname = usePathname();
  const routerRef = useRef(router);
  routerRef.current = router;
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const initialProjectId = searchParams.get("projectId");
  const initialConversationId = searchParams.get("conversationId");
  const initialProjectIdRef = useRef(initialProjectId);

  // Scope State: "general" vs "project"
  const [scopeKind, setScopeKind] = useState<"general" | "project">(
    initialProjectId ? "project" : "general"
  );

  // Navigation & Hierarchy State
  const [projects, setProjects] = useState<readonly WorkspaceProjectSummaryDto[]>([]);
  const [isProjectsLoading, setIsProjectsLoading] = useState<boolean>(true);
  const [individualProjects, setIndividualProjects] = useState<Record<string, WorkspaceProjectSummaryDto>>({});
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

  // Draft Protection State (EVII-04-FRONTEND-01A)
  const [pendingTransition, setPendingTransition] = useState<{
    readonly type: "scope" | "project" | "conversation" | "create_conversation" | "create_project" | "return_to_dossier";
    readonly targetScope?: "general" | "project";
    readonly targetProjectId?: string;
    readonly targetConversationId?: string;
    readonly projectName?: string;
    readonly returnHref?: string;
  } | null>(null);

  const draftStayButtonRef = useRef<HTMLButtonElement | null>(null);
  const draftDiscardButtonRef = useRef<HTMLButtonElement | null>(null);

  // Conversation Archiving State (EVII-04-FRONTEND-01C)
  const [pendingArchiveConversation, setPendingArchiveConversation] =
    useState<WorkspaceConversationSummaryDto | null>(null);
  const [isArchiving, setIsArchiving] = useState<boolean>(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);

  const archiveCancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const archiveConfirmButtonRef = useRef<HTMLButtonElement | null>(null);

  // Conversation Keyset Pagination State (EVII-04-FRONTEND-01C)
  const [conversationsNextCursor, setConversationsNextCursor] = useState<string | null>(null);
  const [hasMoreConversations, setHasMoreConversations] = useState<boolean>(false);
  const [loadingMoreConversations, setLoadingMoreConversations] = useState<boolean>(false);
  const [conversationsPaginationError, setConversationsPaginationError] = useState<string | null>(null);

  // Scroll Restoration State & Refs (EVII-04-FRONTEND-01C-R1 / R2)
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollRestoreRef = useRef<{
    readonly conversationId: string;
    readonly selectionGeneration: number;
    readonly scrollHeight: number;
    readonly scrollTop: number;
    ready: boolean;
  } | null>(null);
  const lastBottomMessageIdRef = useRef<string | null>(null);
  const lastSelectedConvForScrollRef = useRef<string | null>(initialConversationId);

  const mountedRef = useRef<boolean>(true);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  // Responsive Drawer State (F2-UX-I3-I3-I1)
  const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);
  const drawerToggleRef = useRef<HTMLButtonElement | null>(null);
  const drawerCloseRef = useRef<HTMLButtonElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const prevDrawerOpenRef = useRef<boolean>(false);

  // Composer Ergonomics & Auto-expanding Textarea (F2-UX-I3-I3-A2-COMPOSER-C1)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const adjustTextareaHeight = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    // Reset height temporarily to allow shrink on text deletion
    textarea.style.height = "auto";

    const isLandscapeCompact =
      typeof window !== "undefined" &&
      window.innerHeight <= 500 &&
      window.innerWidth > window.innerHeight;
    const isMobile =
      typeof window !== "undefined" && window.innerWidth <= 640;

    let minHeight = 100;
    let maxHeight = 320;

    if (isLandscapeCompact) {
      minHeight = 48;
      maxHeight = 100;
    } else if (isMobile) {
      minHeight = 72;
      maxHeight = 180;
    }

    const scrollHeight = textarea.scrollHeight;
    const targetHeight = Math.min(Math.max(scrollHeight, minHeight), maxHeight);
    textarea.style.height = `${targetHeight}px`;
    textarea.style.overflowY = scrollHeight > maxHeight ? "auto" : "hidden";
  }, []);

  useEffect(() => {
    adjustTextareaHeight();
  }, [inputText, adjustTextareaHeight]);

  useEffect(() => {
    window.addEventListener("resize", adjustTextareaHeight);
    return () => window.removeEventListener("resize", adjustTextareaHeight);
  }, [adjustTextareaHeight]);

  const handleToggleDrawer = useCallback(() => {
    setIsDrawerOpen((prev) => !prev);
  }, []);

  const handleCloseDrawer = useCallback(() => {
    setIsDrawerOpen(false);
  }, []);

  useEffect(() => {
    if (isDrawerOpen && !prevDrawerOpenRef.current) {
      drawerCloseRef.current?.focus();
    } else if (!isDrawerOpen && prevDrawerOpenRef.current) {
      drawerToggleRef.current?.focus();
    }
    prevDrawerOpenRef.current = isDrawerOpen;
  }, [isDrawerOpen]);

  useEffect(() => {
    if (!isDrawerOpen) return;
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setIsDrawerOpen(false);
        drawerToggleRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [isDrawerOpen]);

  const handleSidebarKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setIsDrawerOpen(false);
        drawerToggleRef.current?.focus();
        return;
      }
      if (e.key === "Tab" && isDrawerOpen && sidebarRef.current) {
        const focusable = sidebarRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (!focusable || focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!first || !last) return;

        if (e.shiftKey) {
          if (document.activeElement === first) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    },
    [isDrawerOpen]
  );

  // Concurrency Guard & Context Identity (HERMES-CONCURRENCY-01)
  const selectionRef = useRef<ActiveSelectionContext>({
    scopeKind: initialProjectId ? "project" : "general",
    projectId: initialProjectId,
    conversationId: initialConversationId,
    generation: 0,
  });

  const loadConversationsSeqRef = useRef<number>(0);
  const loadMessagesSeqRef = useRef<number>(0);
  const loadProjectSeqRef = useRef<number>(0);

  const pendingConversationsRef = useRef<Set<string>>(new Set());
  const draftsByConversationRef = useRef<Map<string, string>>(new Map());
  const idempotencyKeysByConversationRef = useRef<Map<string, string>>(new Map());
  const pendingRetriesByConversationRef = useRef<Map<string, PendingRetryEntry>>(new Map());
  const dispatchErrorsByConversationRef = useRef<Map<string, DispatchErrorEntry>>(new Map());
  const pendingCreatedConversationsRef = useRef<Map<string, WorkspaceConversationSummaryDto>>(new Map());
  const optimisticMessagesByConversationRef = useRef<Map<string, Map<string, DecryptedWorkspaceMessageDto>>>(new Map());

  // Coherent Project Selection & Navigation Transition (C3-01 / EVII-04-FRONTEND-01A-R1)
  const executeProjectSelect = useCallback((projectId: string) => {
    setIsDrawerOpen(false);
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
    routerRef.current.replace(`${pathnameRef.current || "/app/asistente"}?projectId=${projectId}`);
    setInputText("");
    setSelectedConversationId(null);
    setConversations([]);
    setConversationsNextCursor(null);
    setHasMoreConversations(false);
    setLoadingMoreConversations(false);
    setConversationsPaginationError(null);
    setPendingArchiveConversation(null);
    setArchiveError(null);
    scrollRestoreRef.current = null;
    setMessages([]);
    setHasMoreMessages(false);
    setOlderMessagesCursor(null);
    setDispatchError(null);
    setReplayNotice(false);
    setCurrentIdempotencyKey(generateClientUuid());
    setIsProcessing(false);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Manage focus trap and accessibility controls for draft protection dialog (EVII-04-FRONTEND-01A-R1)
  useEffect(() => {
    if (!pendingTransition) return;

    // Focus safe action initially
    draftStayButtonRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        handleCancelTransition();
        return;
      }

      if (e.key === "Tab") {
        const stayBtn = draftStayButtonRef.current;
        const discardBtn = draftDiscardButtonRef.current;
        if (!stayBtn || !discardBtn) return;

        const activeEl = document.activeElement;

        if (e.shiftKey) {
          // Shift + Tab: reverse navigation within dialog
          e.preventDefault();
          if (activeEl === stayBtn || (activeEl !== stayBtn && activeEl !== discardBtn)) {
            discardBtn.focus();
          } else {
            stayBtn.focus();
          }
        } else {
          // Tab: forward navigation within dialog
          e.preventDefault();
          if (activeEl === discardBtn || (activeEl !== stayBtn && activeEl !== discardBtn)) {
            stayBtn.focus();
          } else {
            discardBtn.focus();
          }
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [pendingTransition]);

  // Manage focus trap and accessibility controls for archive confirmation dialog (EVII-04-FRONTEND-01C)
  useEffect(() => {
    if (!pendingArchiveConversation) return;

    // Focus safe action initially
    archiveCancelButtonRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!isArchiving) {
          setPendingArchiveConversation(null);
          setArchiveError(null);
        }
        return;
      }

      if (e.key === "Tab") {
        const cancelBtn = archiveCancelButtonRef.current;
        const confirmBtn = archiveConfirmButtonRef.current;
        if (!cancelBtn || !confirmBtn) return;

        const activeEl = document.activeElement;

        if (e.shiftKey) {
          e.preventDefault();
          if (activeEl === cancelBtn || (activeEl !== cancelBtn && activeEl !== confirmBtn)) {
            confirmBtn.focus();
          } else {
            cancelBtn.focus();
          }
        } else {
          e.preventDefault();
          if (activeEl === confirmBtn || (activeEl !== cancelBtn && activeEl !== confirmBtn)) {
            cancelBtn.focus();
          } else {
            confirmBtn.focus();
          }
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [pendingArchiveConversation, isArchiving]);

  // 1. Load initial projects (for project scope)
  useEffect(() => {
    let active = true;
    async function loadProjects() {
      setIsProjectsLoading(true);
      const res = await fetchHermesProjects({ limit: 50 });
      if (!active || !mountedRef.current) return;
      if (res.ok) {
        setProjects(res.data.items);
        if (res.data.items.length > 0) {
          setSelectedProjectId((prev) => {
            if (prev && (res.data.items.some((p) => p.id === prev) || res.data.hasMore)) {
              return prev;
            }
            return res.data.items[0]?.id ?? null;
          });

          // Synchronize URL & context if initialProjectId was foreign and rejected outright (C3-01)
          const targetInitialId = initialProjectIdRef.current;
          if (
            targetInitialId &&
            !res.data.items.some((p) => p.id === targetInitialId) &&
            !res.data.hasMore
          ) {
            const fallbackId = res.data.items[0]?.id;
            if (fallbackId) {
              executeProjectSelect(fallbackId);
            }
          }
        }
      }
      setIsProjectsLoading(false);
    }
    void loadProjects();
    return () => {
      active = false;
    };
  }, [executeProjectSelect]);

  // 1b. Resolve individual project if not in projects list (C2-01 / C3-01)
  useEffect(() => {
    if (!selectedProjectId || scopeKind !== "project" || isProjectsLoading) return;
    const inInitialList = projects.some((p) => p.id === selectedProjectId);
    const alreadyFetchedIndividual = individualProjects[selectedProjectId];
    if (inInitialList || alreadyFetchedIndividual) return;

    let active = true;
    const fetchSeq = ++loadProjectSeqRef.current;
    const targetId = selectedProjectId;

    async function loadIndividualProject() {
      const res = await fetchHermesProject(targetId);
      if (!active || !mountedRef.current) return;
      if (fetchSeq !== loadProjectSeqRef.current) return;

      if (res.ok && res.data.project.id === targetId) {
        setIndividualProjects((prev) => ({
          ...prev,
          [targetId]: res.data.project,
        }));
      } else {
        // Individual resolution failed (unauthorized, 404, or invalid ID) (C3-01)
        // If user has authorized projects in the initial list, perform a coherent transition
        // to the first authorized project: selection, conversation, and URL are synchronized.
        if (projects.length > 0) {
          const fallbackId = projects[0]?.id ?? null;
          if (fallbackId) {
            executeProjectSelect(fallbackId);
          }
        }
        // If user has NO authorized projects, keep unresolved state and allow user to switch to general scope
      }
    }

    void loadIndividualProject();
    return () => {
      active = false;
    };
  }, [selectedProjectId, scopeKind, projects, individualProjects, isProjectsLoading, executeProjectSelect]);

  // 2. Load conversations whenever scopeKind or selectedProjectId changes
  const loadConversations = useCallback(async () => {
    const targetScope = scopeKind;
    const targetProjectId = selectedProjectId;
    const fetchSeq = ++loadConversationsSeqRef.current;

    if (targetScope === "general") {
      const res = await fetchHermesConversations({ scopeKind: "general" }, { limit: 20 });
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
        setConversationsNextCursor(res.data.nextCursor);
        setHasMoreConversations(res.data.hasMore);
        setConversationsPaginationError(null);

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
      } else {
        setConversationsPaginationError(res.error.message || "Error al cargar conversaciones.");
      }
    } else {
      if (!targetProjectId) {
        setConversations([]);
        setSelectedConversationId(null);
        setConversationsNextCursor(null);
        setHasMoreConversations(false);
        setConversationsPaginationError(null);
        return;
      }
      const res = await fetchHermesConversations(
        { scopeKind: "project", projectId: targetProjectId },
        { limit: 20 }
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
        setConversationsNextCursor(res.data.nextCursor);
        setHasMoreConversations(res.data.hasMore);
        setConversationsPaginationError(null);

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
      } else {
        setConversationsPaginationError(res.error.message || "Error al cargar conversaciones.");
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

  // Synchronize draft, idempotency key, error banner and processing status for an active conversation (EVII-04-FRONTEND-01A-R1)
  const syncConversationState = useCallback((convId: string) => {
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

    const targetError = dispatchErrorsByConversationRef.current.get(convId) ?? null;
    setDispatchError(targetError);

    setIsProcessing(pendingConversationsRef.current.has(convId));
  }, []);

  // 3. Load messages whenever selectedConversationId changes
  useEffect(() => {
    if (!selectedConversationId) {
      setMessages([]);
      setHasMoreMessages(false);
      setOlderMessagesCursor(null);
      return;
    }

    syncConversationState(selectedConversationId);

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
  }, [selectedConversationId, syncConversationState]);

  // Scroll management: compensation on prepend, smooth autoscroll on turn / processing, auto on switch (EVII-04-FRONTEND-01C-R1)
  useIsomorphicLayoutEffect(() => {
    // 1. Conversation switched: prioritize detection of conversation change over historical restoration
    if (lastSelectedConvForScrollRef.current !== selectedConversationId) {
      lastSelectedConvForScrollRef.current = selectedConversationId;
      scrollRestoreRef.current = null; // Invalidate any prior snapshot from previous conversation
      const lastMsg = messages[messages.length - 1];
      lastBottomMessageIdRef.current = lastMsg ? lastMsg.id : null;
      messagesEndRef.current?.scrollIntoView({ behavior: "auto" });
      return;
    }

    // 2. Scroll compensation when earlier messages are prepended (validating conversation identity, generation, and ready flag)
    if (scrollRestoreRef.current) {
      if (
        scrollRestoreRef.current.conversationId !== selectedConversationId ||
        scrollRestoreRef.current.selectionGeneration !== selectionRef.current.generation
      ) {
        scrollRestoreRef.current = null;
      } else if (scrollRestoreRef.current.ready && messagesScrollRef.current) {
        const {
          scrollHeight: prevHeight,
          scrollTop: prevTop,
        } = scrollRestoreRef.current;

        const newHeight = messagesScrollRef.current.scrollHeight;
        const delta = newHeight - prevHeight;
        messagesScrollRef.current.scrollTop = prevTop + delta;
        scrollRestoreRef.current = null;
        return;
      }
    }

    // 3. New message added at the bottom or processing started: smooth scroll
    const currentBottomMsgId = messages.length > 0 ? messages[messages.length - 1]?.id ?? null : null;
    const hasNewBottomMessage = currentBottomMsgId !== lastBottomMessageIdRef.current;
    lastBottomMessageIdRef.current = currentBottomMsgId;

    if (!loadingEarlier && (hasNewBottomMessage || isProcessing)) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, isProcessing, loadingEarlier, selectedConversationId]);

  // Handle pagination: Load earlier messages
  const handleLoadEarlierMessages = async () => {
    if (
      !selectedConversationId ||
      !hasMoreMessages ||
      loadingEarlier ||
      pendingTransition ||
      pendingArchiveConversation
    ) {
      return;
    }
    const targetConversationId = selectedConversationId;
    const originGen = selectionRef.current.generation;
    const originScope = selectionRef.current.scopeKind;
    const originProjectId = selectionRef.current.projectId;
    setLoadingEarlier(true);

    const firstMsg = messages[0];
    const cursor = olderMessagesCursor ?? (firstMsg ? firstMsg.turnSequence : undefined);

    // Snapshot scroll position before loading earlier messages (EVII-04-FRONTEND-01C-R1 / R2)
    // Note: ready is initialized to false so intermediate renders (e.g. from setLoadingEarlier(true))
    // do not prematurely consume or discard the snapshot.
    const container = messagesScrollRef.current;
    if (container) {
      scrollRestoreRef.current = {
        conversationId: targetConversationId,
        selectionGeneration: originGen,
        scrollHeight: container.scrollHeight,
        scrollTop: container.scrollTop,
        ready: false,
      };
    }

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
      scrollRestoreRef.current = null;
      setLoadingEarlier(false);
      return;
    }

    if (res.ok) {
      // res.data.items in desc order; reverse to prepend in asc order
      const olderAsc = [...res.data.items].reverse();
      const existingIds = new Set(messages.map((m) => m.id));
      const newUnique = olderAsc.filter((m) => !existingIds.has(m.id));
      if (newUnique.length === 0) {
        scrollRestoreRef.current = null;
      } else if (scrollRestoreRef.current) {
        scrollRestoreRef.current.ready = true;
      }
      setMessages((prev) => {
        const prevExistingIds = new Set(prev.map((m) => m.id));
        const toAdd = olderAsc.filter((m) => !prevExistingIds.has(m.id));
        if (toAdd.length === 0) return prev;
        return [...toAdd, ...prev];
      });
      setHasMoreMessages(res.data.hasMore);
      setOlderMessagesCursor(res.data.nextCursor);
    } else {
      scrollRestoreRef.current = null;
    }
    setLoadingEarlier(false);
  };

  // Keyset Pagination: Load More Conversations (EVII-04-FRONTEND-01C)
  const handleLoadMoreConversations = async () => {
    if (loadingMoreConversations || !hasMoreConversations || !conversationsNextCursor) {
      return;
    }
    setLoadingMoreConversations(true);
    setConversationsPaginationError(null);

    const targetScope = scopeKind;
    const targetProjectId = selectedProjectId;
    const fetchSeq = loadConversationsSeqRef.current;

    const res =
      targetScope === "general"
        ? await fetchHermesConversations(
          { scopeKind: "general" },
          { limit: 20, cursor: conversationsNextCursor }
        )
        : targetProjectId
          ? await fetchHermesConversations(
            { scopeKind: "project", projectId: targetProjectId },
            { limit: 20, cursor: conversationsNextCursor }
          )
          : null;

    if (!mountedRef.current) return;
    if (
      fetchSeq !== loadConversationsSeqRef.current ||
      selectionRef.current.scopeKind !== targetScope ||
      (targetScope === "project" && selectionRef.current.projectId !== targetProjectId)
    ) {
      setLoadingMoreConversations(false);
      return;
    }

    if (!res || !res.ok) {
      setLoadingMoreConversations(false);
      setConversationsPaginationError(
        res?.error?.message || "Error al cargar más conversaciones."
      );
      return;
    }

    const newItems = res.data.items;
    setConversations((prev) => {
      const existingIds = new Set(prev.map((c) => c.id));
      const filtered = newItems.filter((c) => !existingIds.has(c.id));
      return [...prev, ...filtered];
    });

    setConversationsNextCursor(res.data.nextCursor);
    setHasMoreConversations(res.data.hasMore);
    setLoadingMoreConversations(false);
  };

  // Context Navigation Executors
  const executeScopeChange = (newScope: "general" | "project") => {
    // EVII-04-FRONTEND-01A-R1: State maps are strictly keyed by conversationId;
    // preserve in-flight operations and recoverable states across scope transitions.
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
    setConversationsNextCursor(null);
    setHasMoreConversations(false);
    setLoadingMoreConversations(false);
    setConversationsPaginationError(null);
    setPendingArchiveConversation(null);
    setArchiveError(null);
    scrollRestoreRef.current = null;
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

    if (newScope === "general") {
      router.replace(pathname || "/app/asistente");
    } else if (nextProjectId) {
      router.replace(`${pathname || "/app/asistente"}?projectId=${nextProjectId}`);
    }
  };

  const executeConversationSelect = (convId: string) => {
    setIsDrawerOpen(false);
    scrollRestoreRef.current = null;
    setMessages([]);
    setHasMoreMessages(false);
    setOlderMessagesCursor(null);

    const nextGen = selectionRef.current.generation + 1;
    selectionRef.current = {
      scopeKind,
      projectId: selectedProjectId,
      conversationId: convId,
      generation: nextGen,
    };

    setSelectedConversationId(convId);
    setReplayNotice(false);
    syncConversationState(convId);
  };

  const executeCreateProject = async (projectName: string) => {
    setIsDrawerOpen(false);
    const originScope = scopeKind;

    setCreatingProjectLoading(true);
    const res = await createHermesProject({ name: projectName });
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
        setInputText("");
      }
    }
    setCreatingProjectLoading(false);
  };

  const executeCreateConversation = async () => {
    if (creatingConversationLoading) return;
    if (scopeKind === "project" && !selectedProjectId) return;

    setIsDrawerOpen(false);
    setCreatingConversationLoading(true);

    const originScope = scopeKind;
    const originProjectId = scopeKind === "project" ? selectedProjectId : null;

    const res =
      scopeKind === "general"
        ? await createHermesConversation({ scopeKind: "general" })
        : await createHermesConversation({
          scopeKind: "project",
          projectId: selectedProjectId as string,
        });

    if (!mountedRef.current) return;

    if (res.ok) {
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

  // Draft-Protected Interceptors (EVII-04-FRONTEND-01A / R2)
  const handleScopeChange = (newScope: "general" | "project") => {
    if (pendingTransition || pendingArchiveConversation) return;
    if (newScope === scopeKind) return;
    if (!isProcessing && inputText.trim().length > 0) {
      setPendingTransition({ type: "scope", targetScope: newScope });
      return;
    }
    executeScopeChange(newScope);
  };

  const handleProjectSelect = (projectId: string) => {
    if (pendingTransition || pendingArchiveConversation) return;
    if (projectId === selectedProjectId) return;
    if (!isProcessing && inputText.trim().length > 0) {
      setPendingTransition({ type: "project", targetProjectId: projectId });
      return;
    }
    executeProjectSelect(projectId);
  };

  const handleConversationSelect = (convId: string) => {
    if (pendingTransition || pendingArchiveConversation) return;
    if (convId === selectedConversationId) return;
    if (!isProcessing && inputText.trim().length > 0) {
      setPendingTransition({ type: "conversation", targetConversationId: convId });
      return;
    }
    executeConversationSelect(convId);
  };

  const handleCreateProject = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pendingTransition || pendingArchiveConversation) return;
    const trimmed = newProjectName.trim();
    if (trimmed.length === 0) return;
    if (!isProcessing && inputText.trim().length > 0) {
      setPendingTransition({ type: "create_project", projectName: trimmed });
      return;
    }
    await executeCreateProject(trimmed);
  };

  const handleCreateConversation = async () => {
    if (creatingConversationLoading || pendingTransition || pendingArchiveConversation) return;
    if (scopeKind === "project" && !selectedProjectId) return;
    if (!isProcessing && inputText.trim().length > 0) {
      setPendingTransition({ type: "create_conversation" });
      return;
    }
    await executeCreateConversation();
  };

  const handleCancelTransition = () => {
    setPendingTransition(null);
    const textarea = document.getElementById("hermes-message-input");
    if (textarea instanceof HTMLTextAreaElement) {
      textarea.focus();
    }
  };

  const handleConfirmTransition = () => {
    if (!pendingTransition) return;
    setIsDrawerOpen(false);
    const transition = pendingTransition;
    setPendingTransition(null);

    // Discard unsent draft on user confirmation
    setInputText("");
    if (selectedConversationId) {
      draftsByConversationRef.current.delete(selectedConversationId);
    }

    switch (transition.type) {
      case "scope":
        if (transition.targetScope) {
          executeScopeChange(transition.targetScope);
        }
        break;
      case "project":
        if (transition.targetProjectId) {
          executeProjectSelect(transition.targetProjectId);
        }
        break;
      case "conversation":
        if (transition.targetConversationId) {
          executeConversationSelect(transition.targetConversationId);
        }
        break;
      case "create_conversation":
        void executeCreateConversation();
        break;
      case "create_project":
        if (transition.projectName) {
          void executeCreateProject(transition.projectName);
        }
        break;
      case "return_to_dossier":
        if (transition.returnHref) {
          router.push(transition.returnHref);
        }
        break;
    }
  };

  const handleReturnToDossier = (e: React.MouseEvent<HTMLAnchorElement>) => {
    // Preserve native multi-tab / modified clicks (Ctrl, Cmd, Shift, Alt, middle click)
    const isModified = e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
    const isNonPrimary = e.button !== 0;

    if (isModified || isNonPrimary) {
      return;
    }

    if (isProcessing) {
      e.preventDefault();
      return;
    }

    if (inputText.trim().length > 0) {
      e.preventDefault();
      const targetId = selectedProject?.id ?? selectedProjectId;
      const returnHref = `/app/proyectos/${targetId}`;
      setPendingTransition({
        type: "return_to_dossier",
        returnHref,
      });
      return;
    }
  };

  // Archive Handlers (EVII-04-FRONTEND-01C-R1)
  const handlePromptArchive = (conv: WorkspaceConversationSummaryDto) => {
    if (pendingTransition || isArchiving) {
      return;
    }

    // Guard against archiving when there is an unresolved HTTP 504 outcome
    const hasUnresolvedOutcome =
      pendingRetriesByConversationRef.current.has(conv.id) ||
      dispatchErrorsByConversationRef.current.get(conv.id)?.code === "provider_outcome_unknown";

    if (hasUnresolvedOutcome) {
      if (selectionRef.current.conversationId === conv.id) {
        setDispatchError({
          code: "provider_outcome_unknown",
          message:
            "No es posible archivar esta conversación porque tiene una consulta con resultado incierto (504) pendiente de confirmación o reintento.",
        });
      }
      return;
    }

    // Guard against archiving during in-flight dispatch
    if (isProcessing || pendingConversationsRef.current.has(conv.id)) {
      return;
    }

    setArchiveError(null);
    setPendingArchiveConversation(conv);
  };

  const handleCancelArchive = () => {
    if (isArchiving) return;
    setPendingArchiveConversation(null);
    setArchiveError(null);
  };

  const handleConfirmArchive = async () => {
    if (!pendingArchiveConversation || isArchiving) return;
    const targetConv = pendingArchiveConversation;

    // Double check unresolved outcome and in-flight dispatch guard
    const hasUnresolvedOutcome =
      pendingRetriesByConversationRef.current.has(targetConv.id) ||
      dispatchErrorsByConversationRef.current.get(targetConv.id)?.code === "provider_outcome_unknown";

    if (hasUnresolvedOutcome || pendingConversationsRef.current.has(targetConv.id)) {
      setIsArchiving(false);
      setPendingArchiveConversation(null);
      if (selectionRef.current.conversationId === targetConv.id) {
        setDispatchError({
          code: "provider_outcome_unknown",
          message:
            "No es posible archivar esta conversación porque tiene una consulta con resultado incierto (504) pendiente de confirmación o reintento.",
        });
      }
      return;
    }

    setIsArchiving(true);
    setArchiveError(null);

    const res = await archiveHermesConversation(targetConv.id);

    if (!mountedRef.current) return;

    if (!res.ok) {
      setIsArchiving(false);
      const errMsg = res.error.message || "Error al archivar la conversación.";
      setArchiveError(errMsg);
      setDispatchError({
        code: res.error.code || "archive_failed",
        message: errMsg,
      });
      return;
    }

    const targetId = targetConv.id;
    pendingCreatedConversationsRef.current.delete(targetId);
    draftsByConversationRef.current.delete(targetId);
    idempotencyKeysByConversationRef.current.delete(targetId);
    pendingRetriesByConversationRef.current.delete(targetId);
    dispatchErrorsByConversationRef.current.delete(targetId);
    optimisticMessagesByConversationRef.current.delete(targetId);

    // Deterministically compute remaining list and update React state without nested functional updaters (EVII-04-FRONTEND-01C-R1)
    const remaining = conversations.filter((c) => c.id !== targetId);
    setConversations(remaining);

    if (selectedConversationId === targetId) {
      const nextId = remaining[0]?.id ?? null;
      loadMessagesSeqRef.current += 1; // Invalidate any in-flight message loads from targetId
      const nextGen = selectionRef.current.generation + 1;
      selectionRef.current = {
        ...selectionRef.current,
        conversationId: nextId,
        generation: nextGen,
      };
      setSelectedConversationId(nextId);
      if (!nextId) {
        setMessages([]);
        setInputText("");
        setDispatchError(null);
        setReplayNotice(false);
        setIsProcessing(false);
      }
    }

    setIsArchiving(false);
    setPendingArchiveConversation(null);
  };

  // Canonical Draft and Idempotency Change Policy (HERMES-IDEMPOTENCY-01 / EVII-04-COGNITIVE-UI-01A-R1)
  const handleDraftChange = (newText: string) => {
    if (pendingTransition || pendingArchiveConversation) return;
    setInputText(newText);
    if (!selectedConversationId) return;

    draftsByConversationRef.current.set(selectedConversationId, newText);

    const pendingRetry = pendingRetriesByConversationRef.current.get(selectedConversationId);
    if (pendingRetry) {
      if (newText.trim() === pendingRetry.text) {
        // Intentionally retrying the SAME unchanged message: preserve exact idempotency key
        setCurrentIdempotencyKey(pendingRetry.key);
        idempotencyKeysByConversationRef.current.set(selectedConversationId, pendingRetry.key);
      } else {
        // User modified the text to a different logical message: rotate to fresh key
        const freshKey = generateClientUuid();
        setCurrentIdempotencyKey(freshKey);
        idempotencyKeysByConversationRef.current.set(selectedConversationId, freshKey);
        pendingRetriesByConversationRef.current.delete(selectedConversationId);
        dispatchErrorsByConversationRef.current.delete(selectedConversationId);
        setDispatchError(null);
      }
    }
  };

  // Consultation Starter Handler (EVII-04-COGNITIVE-UI-01A)
  const handleSelectStarter = (starterPrompt: string) => {
    if (!selectedConversationId || isProcessing || pendingTransition || pendingArchiveConversation) return;
    handleDraftChange(starterPrompt);

    const textarea = document.getElementById("hermes-message-input");
    if (textarea instanceof HTMLTextAreaElement) {
      textarea.focus();
    }
  };

  // Send Message Dispatch Handler
  const handleSendMessage = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pendingTransition || pendingArchiveConversation || isProcessing) return;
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

      // Failed dispatch:
      // EVII-04-FRONTEND-01A-R1: Always preserve error, draft and idempotency key
      // for originConversationId regardless of navigation, without polluting active selection.
      dispatchErrorsByConversationRef.current.set(originConversationId, errorEntry);
      draftsByConversationRef.current.set(originConversationId, trimmedMessage);
      idempotencyKeysByConversationRef.current.set(originConversationId, originIdempotencyKey);

      if (isCurrentSelection) {
        setDispatchError(errorEntry);
      }
    }
  };

  const selectedProject =
    projects.find((p) => p.id === selectedProjectId) ??
    (selectedProjectId ? individualProjects[selectedProjectId] : undefined);
  const selectedConversation = conversations.find((c) => c.id === selectedConversationId);
  const hasSelectedConvUnresolvedOutcome =
    selectedConversation !== undefined &&
    (pendingRetriesByConversationRef.current.has(selectedConversation.id) ||
      dispatchErrorsByConversationRef.current.get(selectedConversation.id)?.code === "provider_outcome_unknown");

  return (
    <div className={styles.container}>
      {/* Draft Protection Confirmation Dialog (EVII-04-FRONTEND-01A / R2) */}
      {pendingTransition && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="draft-protection-title"
          aria-describedby="draft-protection-desc"
          className={styles.draftProtectionOverlay}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              handleCancelTransition();
            }
          }}
        >
          <div className={styles.draftProtectionCard}>
            <h4 id="draft-protection-title" className={styles.draftProtectionTitle}>
              Borrador sin enviar
            </h4>
            <p id="draft-protection-desc" className={styles.draftProtectionText}>
              Tiene un mensaje en redacción que no ha sido enviado. Para proteger la
              confidencialidad entre contextos, este borrador no se transferirá al nuevo destino.
            </p>
            <div className={styles.draftProtectionActions}>
              <button
                type="button"
                ref={draftStayButtonRef}
                className={styles.draftStayButton}
                onClick={handleCancelTransition}
              >
                Permanecer y seguir escribiendo
              </button>
              <button
                type="button"
                ref={draftDiscardButtonRef}
                className={styles.draftDiscardButton}
                onClick={handleConfirmTransition}
              >
                Descartar y cambiar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Archive Confirmation Dialog (EVII-04-FRONTEND-01C) */}
      {pendingArchiveConversation && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="archive-dialog-title"
          aria-describedby="archive-dialog-desc"
          className={styles.draftProtectionOverlay}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              handleCancelArchive();
            }
          }}
        >
          <div className={styles.draftProtectionCard}>
            <h4 id="archive-dialog-title" className={styles.draftProtectionTitle}>
              Archivar conversación
            </h4>
            <p id="archive-dialog-desc" className={styles.draftProtectionText}>
              ¿Está seguro de que desea archivar esta conversación? Dejará de mostrarse en su lista activa de consultas.
            </p>
            {archiveError && (
              <p className={styles.paginationErrorMessage} role="alert">
                {archiveError}
              </p>
            )}
            <div className={styles.draftProtectionActions}>
              <button
                type="button"
                ref={archiveCancelButtonRef}
                className={styles.archiveStayButton}
                onClick={handleCancelArchive}
                disabled={isArchiving}
              >
                Cancelar
              </button>
              <button
                type="button"
                ref={archiveConfirmButtonRef}
                className={styles.archiveConfirmButton}
                onClick={handleConfirmArchive}
                disabled={isArchiving}
              >
                {isArchiving ? "Archivando..." : "Archivar conversación"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Responsive Drawer Backdrop (F2-UX-I3-I3-I1) */}
      {isDrawerOpen && (
        <div
          className={styles.drawerBackdrop}
          onClick={handleCloseDrawer}
          aria-hidden="true"
        />
      )}

      {/* Left Sidebar: Scope, Projects and Conversations */}
      <aside
        id="hermes-sidebar-drawer"
        ref={sidebarRef}
        role={isDrawerOpen ? "dialog" : undefined}
        aria-modal={isDrawerOpen ? "true" : undefined}
        onKeyDown={handleSidebarKeyDown}
        className={`${styles.sidebar} ${isDrawerOpen ? styles.sidebarOpen : ""}`}
        aria-label="Gestión de contexto, proyectos y conversaciones"
      >
        <div className={styles.drawerHeader}>
          <span className={styles.drawerTitle}>Contexto e historial</span>
          <button
            type="button"
            ref={drawerCloseRef}
            className={styles.drawerCloseButton}
            onClick={handleCloseDrawer}
            aria-label="Cerrar panel de contexto e historial"
          >
            <span aria-hidden="true">✕</span>
          </button>
        </div>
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
                onClick={() => {
                  if (!pendingTransition) setIsCreatingProject((v) => !v);
                }}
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
                  <>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                    {selectedProjectId &&
                      !projects.some((p) => p.id === selectedProjectId) && (
                        <option value={selectedProjectId}>
                          {individualProjects[selectedProjectId]?.name ?? "Cargando proyecto..."}
                        </option>
                      )}
                  </>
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
                const isConvProcessing = isProcessing || pendingConversationsRef.current.has(conv.id);
                const hasConvUnresolvedOutcome =
                  pendingRetriesByConversationRef.current.has(conv.id) ||
                  dispatchErrorsByConversationRef.current.get(conv.id)?.code === "provider_outcome_unknown";
                return (
                  <li key={conv.id}>
                    <div className={styles.conversationItemWrapper}>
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
                      <button
                        type="button"
                        className={styles.archiveIconButton}
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePromptArchive(conv);
                        }}
                        disabled={
                          isConvProcessing ||
                          hasConvUnresolvedOutcome ||
                          !!pendingTransition ||
                          isArchiving
                        }
                        aria-label={`Archivar conversación ${conv.id.substring(0, 8)}`}
                        title={
                          hasConvUnresolvedOutcome
                            ? "No es posible archivar una conversación con consulta pendiente de resolución (504)"
                            : "Archivar conversación"
                        }
                      >
                        Archivar
                      </button>
                    </div>
                  </li>
                );
              })
            )}
          </ul>
          {hasMoreConversations && (
            <div className={styles.loadMoreConversationsContainer}>
              <button
                type="button"
                className={styles.loadMoreConversationsButton}
                onClick={handleLoadMoreConversations}
                disabled={loadingMoreConversations}
              >
                {loadingMoreConversations ? "Cargando..." : "Cargar más conversaciones"}
              </button>
              {conversationsPaginationError && (
                <div className={styles.paginationErrorMessage} role="alert">
                  {conversationsPaginationError}
                </div>
              )}
            </div>
          )}
          {!hasMoreConversations && conversationsPaginationError && (
            <div className={styles.paginationErrorMessage} role="alert">
              {conversationsPaginationError}
            </div>
          )}
        </section>
      </aside>

      {/* Main Chat Area */}
      <section
        className={styles.chatArea}
        aria-label="Espacio conversacional MisharuDeep"
        inert={isDrawerOpen ? true : undefined}
        aria-hidden={isDrawerOpen ? "true" : undefined}
      >
        {/* Contextual Conversation Header (F2-UX-I3-I3-A2-HEADER-C2) */}
        <header className={styles.chatHeader}>
          <div className={styles.headerLeft}>
            <div className={styles.headerTitleRow}>
              <h2 className={styles.chatTitle}>Sala de Deliberación</h2>
              <span className={styles.scopeBadge}>
                {scopeKind === "general" ? "Ámbito general" : "Expediente"}
              </span>
            </div>

            <div className={styles.chatSubtitle}>
              {scopeKind === "general" ? (
                <span>
                  Agente jurídico cognitivo de BúhoLex · Conversación general
                  {selectedConversation ? ` · Turno #${selectedConversation.lastTurnSequence}` : ""}
                </span>
              ) : isProjectsLoading ? (
                <span className={styles.loadingProjectNotice}>
                  Agente jurídico cognitivo de BúhoLex · Cargando proyecto...
                </span>
              ) : selectedProject ? (
                <div className={styles.projectContextWrapper}>
                  <span
                    className={styles.projectNameText}
                    tabIndex={0}
                    aria-label={`Proyecto completo: ${selectedProject.name}`}
                    title={selectedProject.name}
                  >
                    {`Agente jurídico cognitivo de BúhoLex · Proyecto: ${selectedProject.name}`}
                  </span>
                  <span className={styles.headerSeparator} aria-hidden="true">·</span>
                  <Link
                    href={`/app/proyectos/${selectedProject.id}`}
                    className={`${styles.returnLink} ${isProcessing ? styles.returnLinkProcessing : ""}`}
                    onClick={handleReturnToDossier}
                    aria-label={
                      isProcessing
                        ? `Ver expediente ${selectedProject.name} (navegación en esta pestaña pausada durante consulta; disponible en nueva pestaña)`
                        : `Regresar al expediente ${selectedProject.name}`
                    }
                    title={
                      isProcessing
                        ? "Navegación directa en esta pestaña pausada durante procesamiento. Puede abrir el expediente en una nueva pestaña (Ctrl+clic o clic central)."
                        : `Regresar al Expediente Vivo: ${selectedProject.name}`
                    }
                  >
                    <span aria-hidden="true">← </span>Ver expediente
                  </Link>
                  {selectedConversation && (
                    <>
                      <span className={styles.headerSeparator} aria-hidden="true">·</span>
                      <span className={styles.headerTurnText}>Turno #{selectedConversation.lastTurnSequence}</span>
                    </>
                  )}
                </div>
              ) : (
                <span className={styles.unresolvedProjectNotice}>
                  Agente jurídico cognitivo de BúhoLex · {selectedProjectId ? "Proyecto no encontrado o no disponible" : "Seleccione o cree un proyecto"}
                </span>
              )}
            </div>
          </div>
          <div className={styles.headerRight}>
            {selectedConversation && (
              <button
                type="button"
                className={styles.headerArchiveButton}
                onClick={() => handlePromptArchive(selectedConversation)}
                disabled={
                  isProcessing ||
                  pendingConversationsRef.current.has(selectedConversation.id) ||
                  hasSelectedConvUnresolvedOutcome ||
                  !!pendingTransition ||
                  isArchiving
                }
                aria-label="Archivar conversación actual"
                title={
                  hasSelectedConvUnresolvedOutcome
                    ? "No es posible archivar una conversación con consulta pendiente de resolución (504)"
                    : "Archivar conversación actual"
                }
              >
                Archivar
              </button>
            )}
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
            aria-live="assertive"
          >
            <strong>
              {dispatchError.code === "idempotency_conflict"
                ? "Conflicto de Idempotencia"
                : dispatchError.code === "provider_dispatch_already_started"
                ? "Operación en Curso"
                : dispatchError.code === "conversation_inactive"
                ? "Conversación Inactiva"
                : dispatchError.code === "quota_exhausted"
                ? "Límite de Cuota Alcanzado"
                      : dispatchError.code === "subject_concurrency_conflict"
                        ? "Mensaje en Procesamiento Simultáneo"
                        : dispatchError.code === "provider_daily_limit_exhausted"
                          ? "Capacidad Diaria del Servicio Completada"
                          : dispatchError.code === "control_unavailable" || dispatchError.code === "http_503"
                            ? "Servicio Temporalmente No Disponible"
                            : dispatchError.code === "provider_outcome_unknown"
                              ? "Resultado Incierto (Timeout de Proveedor)"
                              : "Error en el Despacho"}
            </strong>
            <span>{dispatchError.message}</span>
            {dispatchError.code === "provider_outcome_unknown" && (
              <small style={{ marginTop: "0.25rem", color: "#78350f" }}>
                Por políticas de seguridad, BúhoLex no ejecuta reintentos automáticos
                ante respuestas inciertas. Verifique su historial antes de reenviar manualmente.
              </small>
            )}
            {(dispatchError.code === "control_unavailable" || dispatchError.code === "http_503") && (
              <small style={{ marginTop: "0.25rem", color: "#991b1b" }}>
                El servicio conversacional no se encuentra disponible temporalmente.
                No ha sido posible confirmar el estado final de la operación.
                Consulte el historial de la conversación antes de intentar nuevamente.
              </small>
            )}
            {dispatchError.code === "idempotency_conflict" && (
              <small style={{ marginTop: "0.25rem", color: "#991b1b" }}>
                La clave de esta solicitud ya está asociada a una operación con parámetros diferentes.
                Verifique el estado de la conversación antes de iniciar una nueva consulta.
              </small>
            )}
            {dispatchError.code === "provider_dispatch_already_started" && (
              <small style={{ marginTop: "0.25rem", color: "#991b1b" }}>
                La solicitud ya se encuentra en despacho hacia el motor de inferencia.
                Espere a que finalice sin enviar duplicados.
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
        <div ref={messagesScrollRef} className={styles.messagesScroll}>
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
                  : "Elija una conversación de la lista lateral o cree una nueva para interactuar con MisharuDeep en este proyecto."}
              </p>
            </div>
          ) : messages.length === 0 && !isProcessing ? (
            <div className={styles.emptyConversationPrompt}>
              <h4>Conversación iniciada</h4>
              <p>
                {scopeKind === "general"
                  ? "MisharuDeep está preparado para recibir tu consulta. Las funciones de análisis y consulta de fuentes estarán disponibles según los servicios habilitados."
                  : "Esta conversación pertenece al proyecto seleccionado. Los documentos y las fuentes solo podrán utilizarse cuando estén disponibles y autorizados."}
              </p>
              <ConsultationStarters
                scopeKind={scopeKind}
                onSelectStarter={handleSelectStarter}
                disabled={isProcessing}
              />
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
                    <CognitiveMessageCard
                      turnSequence={msg.turnSequence}
                      response={msg.response}
                      fallbackContent={msg.content}
                    />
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
          <div className={styles.composerContainer}>
            <label htmlFor="hermes-message-input" className={styles.visuallyHidden}>
              Consulta jurídica para MisharuDeep
            </label>
            <textarea
              id="hermes-message-input"
              ref={textareaRef}
              className={styles.textarea}
              placeholder={
                !selectedConversationId
                  ? "Seleccione o cree una conversación para escribir..."
                  : "Plantee su consulta jurídica o análisis jurisprudencial..."
              }
              value={inputText}
              onChange={(e) => handleDraftChange(e.target.value)}
              disabled={!selectedConversationId || isProcessing}
              maxLength={20000}
              rows={3}
              aria-label="Consulta jurídica para MisharuDeep"
              aria-describedby="composer-char-count"
              aria-invalid={dispatchError ? "true" : undefined}
            />
            <div className={styles.composerBottom}>
              <div className={styles.composerTools}>
                <button
                  type="button"
                  ref={drawerToggleRef}
                  className={styles.contextPanelButton}
                  onClick={handleToggleDrawer}
                  aria-expanded={isDrawerOpen}
                  aria-controls="hermes-sidebar-drawer"
                  aria-label={isDrawerOpen ? "Cerrar contexto e historial" : "Contexto e historial"}
                  title="Contexto e historial"
                >
                  <span className={styles.contextPanelIcon} aria-hidden="true">
                    ☰
                  </span>
                  <span className={styles.contextPanelText}>Contexto e historial</span>
                </button>
              </div>
              <div className={styles.composerActions}>
                <span id="composer-char-count" className={styles.charCount}>{inputText.length} / 20000</span>
                <button
                  type="submit"
                  className={styles.sendButton}
                  aria-busy={isProcessing}
                  disabled={
                    !selectedConversationId ||
                    isProcessing ||
                    inputText.trim().length === 0
                  }
                >
                  {isProcessing ? "Procesando..." : "Enviar consulta"}
                </button>
              </div>
            </div>
          </div>
        </form>
      </section>
    </div>
  );
}
