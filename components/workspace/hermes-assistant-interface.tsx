"use client";

import { useState, useEffect, useRef } from "react";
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

export function HermesAssistantInterface() {
  const searchParams = useSearchParams();
  const initialProjectId = searchParams.get("projectId");
  const initialConversationId = searchParams.get("conversationId");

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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 1. Load initial projects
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

  // 2. Load conversations whenever selectedProjectId changes
  useEffect(() => {
    if (!selectedProjectId) {
      setConversations([]);
      setSelectedConversationId(null);
      return;
    }

    let active = true;
    async function loadConversations() {
      if (!selectedProjectId) return;
      const res = await fetchHermesConversations(selectedProjectId, { limit: 50 });
      if (!active || !mountedRef.current) return;
      if (res.ok) {
        setConversations(res.data.items);
        if (res.data.items.length > 0) {
          setSelectedConversationId((prev) => {
            if (prev && res.data.items.some((c) => c.id === prev)) {
              return prev;
            }
            return res.data.items[0]?.id ?? null;
          });
        } else {
          setSelectedConversationId(null);
        }
      }
    }
    void loadConversations();
    return () => {
      active = false;
    };
  }, [selectedProjectId]);

  // 3. Load messages whenever selectedConversationId changes
  useEffect(() => {
    if (!selectedConversationId) {
      setMessages([]);
      setHasMoreMessages(false);
      setOlderMessagesCursor(null);
      return;
    }

    let active = true;
    async function loadMessages() {
      if (!selectedConversationId) return;
      const res = await fetchHermesMessages(selectedConversationId, {
        limit: 50,
        direction: "asc",
      });
      if (!active || !mountedRef.current) return;
      if (res.ok) {
        setMessages(res.data.items);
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
    setLoadingEarlier(true);

    const firstMsg = messages[0];
    const cursor = olderMessagesCursor ?? (firstMsg ? firstMsg.turnSequence : undefined);

    const res = await fetchHermesMessages(selectedConversationId, {
      limit: 50,
      cursor,
      direction: "desc",
    });

    if (!mountedRef.current) return;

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

  // Inline Project Creation
  const handleCreateProject = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = newProjectName.trim();
    if (trimmed.length === 0) return;

    setCreatingProjectLoading(true);
    const res = await createHermesProject({ name: trimmed });
    if (!mountedRef.current) return;

    if (res.ok) {
      setProjects((prev) => [res.data.project, ...prev]);
      setSelectedProjectId(res.data.project.id);
      setNewProjectName("");
      setIsCreatingProject(false);
    }
    setCreatingProjectLoading(false);
  };

  // Conversation Creation
  const handleCreateConversation = async () => {
    if (!selectedProjectId || creatingConversationLoading) return;
    setCreatingConversationLoading(true);

    const res = await createHermesConversation(selectedProjectId);
    if (!mountedRef.current) return;

    if (res.ok) {
      setConversations((prev) => [res.data.conversation, ...prev]);
      setSelectedConversationId(res.data.conversation.id);
      setMessages([]);
      setDispatchError(null);
      setReplayNotice(false);
    }
    setCreatingConversationLoading(false);
  };

  // Send Message Dispatch Handler
  const handleSendMessage = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmedMessage = inputText.trim();
    if (trimmedMessage.length === 0 || !selectedConversationId || isProcessing) {
      return;
    }

    setIsProcessing(true);
    setDispatchError(null);
    setReplayNotice(false);

    const idempotencyKey = currentIdempotencyKey;

    const res = await sendHermesConversationMessage({
      conversationId: selectedConversationId,
      messageText: trimmedMessage,
      idempotencyKey,
    });

    if (!mountedRef.current) return;

    if (res.ok) {
      const data = res.data;

      // Check if message is a replay
      if (data.isReplay) {
        setReplayNotice(true);
      }

      // Construct and append message turns if not already present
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

      setMessages((prev) => {
        const idSet = new Set(prev.map((m) => m.id));
        const next = [...prev];
        if (!idSet.has(newUserMsg.id)) {
          next.push(newUserMsg);
        }
        if (!idSet.has(newAssistantMsg.id)) {
          next.push(newAssistantMsg);
        }
        return next;
      });

      // Clear input and generate fresh idempotencyKey for subsequent message
      setInputText("");
      setCurrentIdempotencyKey(generateClientUuid());
    } else {
      // NOTE ON SAFETY & IDEMPOTENCY:
      // We retain currentIdempotencyKey on failure so that if the user retries
      // the exact same message, the server guarantees idempotency.
      // If code is outcome_unknown (504), NO automatic retry is launched.
      setDispatchError({
        code: res.error.code,
        message: res.error.message,
      });
    }

    setIsProcessing(false);
  };

  const selectedProject = projects.find((p) => p.id === selectedProjectId);
  const selectedConversation = conversations.find((c) => c.id === selectedConversationId);

  return (
    <div className={styles.container}>
      {/* Left Sidebar: Projects and Conversations */}
      <aside className={styles.sidebar} aria-label="Gestión de proyectos y conversaciones">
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
              onChange={(e) => setSelectedProjectId(e.target.value)}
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

        <section className={styles.sidebarSection}>
          <div className={styles.sectionHeader}>
            <h3>Conversaciones</h3>
            <button
              type="button"
              className={styles.smallButton}
              onClick={handleCreateConversation}
              disabled={!selectedProjectId || creatingConversationLoading}
            >
              {creatingConversationLoading ? "..." : "+ Nueva"}
            </button>
          </div>

          <ul className={styles.conversationList}>
            {conversations.length === 0 ? (
              <li style={{ fontSize: "0.8rem", color: "#6b7280", padding: "0.5rem" }}>
                Sin conversaciones en este proyecto.
              </li>
            ) : (
              conversations.map((conv) => {
                const isActive = conv.id === selectedConversationId;
                return (
                  <li key={conv.id}>
                    <button
                      type="button"
                      className={`${styles.conversationItem} ${isActive ? styles.activeConversation : ""}`}
                      onClick={() => {
                        setSelectedConversationId(conv.id);
                        setDispatchError(null);
                        setReplayNotice(false);
                      }}
                    >
                      <span style={{ fontWeight: 600 }}>
                        Conversación {conv.id.substring(0, 8)}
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
      <section className={styles.chatArea} aria-label="Espacio conversacional Hermes">
        <header className={styles.chatHeader}>
          <div className={styles.headerLeft}>
            <h2 className={styles.chatTitle}>Hermes — Asistente Jurídico</h2>
            <p className={styles.chatSubtitle}>
              {selectedProject ? `Proyecto: ${selectedProject.name}` : "Seleccione o cree un proyecto"}
              {selectedConversation ? ` · Turno #${selectedConversation.lastTurnSequence}` : ""}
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
                Elija una conversación de la lista lateral o cree una nueva para comenzar a
                analizar documentos y jurisprudencia con Hermes.
              </p>
            </div>
          ) : messages.length === 0 && !isProcessing ? (
            <div className={styles.emptyConversationPrompt}>
              <h4>Conversación iniciada</h4>
              <p>
                Escriba su consulta jurídica a continuación. Hermes procesará su solicitud con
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
                  aria-label={`Mensaje de ${isUser ? "Usuario" : "Asistente Hermes"}`}
                >
                  <div className={styles.messageMeta}>
                    <span className={styles.turnBadge}>Turno #{msg.turnSequence}</span>
                    <span>{isUser ? "Usted" : "Hermes"}</span>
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
              <span>Hermes está procesando su consulta legal con TX3...</span>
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
            onChange={(e) => setInputText(e.target.value)}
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
