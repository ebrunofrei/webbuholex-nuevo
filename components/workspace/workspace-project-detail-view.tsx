"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import {
  fetchHermesProject,
  fetchHermesConversations,
} from "@/lib/workspace/hermes-client";
import type {
  WorkspaceProjectDetailDto,
  WorkspaceConversationSummaryDto,
} from "@/lib/workspace/hermes-client-types";
import { WorkspaceProjectEditModal } from "./workspace-project-edit-modal";
import styles from "./workspace-project-detail-view.module.css";

export interface WorkspaceProjectDetailViewProps {
  readonly projectId: string;
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString("es-PE", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return iso;
  }
}

export function WorkspaceProjectDetailView({ projectId }: WorkspaceProjectDetailViewProps) {
  const [project, setProject] = useState<WorkspaceProjectDetailDto | null>(null);
  const [conversations, setConversations] = useState<readonly WorkspaceConversationSummaryDto[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState<boolean>(false);

  // Dedicated Conversation Error and Loading State
  const [conversationsError, setConversationsError] = useState<string | null>(null);
  const [conversationsLoading, setConversationsLoading] = useState<boolean>(false);

  // Edit Modal State
  const [isEditModalOpen, setIsEditModalOpen] = useState<boolean>(false);
  const editButtonRef = useRef<HTMLButtonElement | null>(null);

  // Pagination State for linked conversations
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [paginationError, setPaginationError] = useState<string | null>(null);

  const mountedRef = useRef<boolean>(true);
  const requestIdRef = useRef<number>(0);
  const paginationSeqRef = useRef<number>(0);
  const activePaginationOpIdRef = useRef<number>(0);
  const convSeqRef = useRef<number>(0);
  const activeConvReqIdRef = useRef<number>(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadProjectAndConversations = useCallback(async () => {
    const currentReqId = ++requestIdRef.current;
    activePaginationOpIdRef.current = 0;
    activeConvReqIdRef.current = 0;
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    setNotFound(false);
    setConversationsError(null);
    setPaginationError(null);

    try {
      // 1. Fetch authorized project details
      const projectRes = await fetchHermesProject(projectId);
      if (!mountedRef.current || requestIdRef.current !== currentReqId) return;

      if (!projectRes.ok) {
        if (
          projectRes.error.code === "not_found" ||
          projectRes.error.code === "project_not_found"
        ) {
          setNotFound(true);
        } else {
          setError(projectRes.error.message || "Error al consultar el proyecto.");
        }
        return;
      }

      setProject(projectRes.data.project);

      // 2. Fetch linked conversations for this specific project
      const currentConvReqId = ++convSeqRef.current;
      activeConvReqIdRef.current = currentConvReqId;
      setConversationsLoading(true);
      try {
        const convRes = await fetchHermesConversations(
          { scopeKind: "project", projectId },
          { limit: 20 }
        );
        if (
          !mountedRef.current ||
          requestIdRef.current !== currentReqId ||
          activeConvReqIdRef.current !== currentConvReqId
        ) {
          return;
        }

        if (convRes.ok) {
          setConversations(convRes.data.items ?? []);
          setNextCursor(convRes.data.nextCursor ?? null);
          setHasMore(Boolean(convRes.data.hasMore));
          setConversationsError(null);
        } else {
          setConversations([]);
          setNextCursor(null);
          setHasMore(false);
          setConversationsError(
            convRes.error.message || "No fue posible cargar las conversaciones vinculadas."
          );
        }
      } catch {
        if (
          mountedRef.current &&
          requestIdRef.current === currentReqId &&
          activeConvReqIdRef.current === currentConvReqId
        ) {
          setConversations([]);
          setNextCursor(null);
          setHasMore(false);
          setConversationsError("Error de conexión al consultar las conversaciones vinculadas.");
        }
      } finally {
        if (activeConvReqIdRef.current === currentConvReqId) {
          activeConvReqIdRef.current = 0;
          if (mountedRef.current && requestIdRef.current === currentReqId) {
            setConversationsLoading(false);
          }
        }
      }
    } catch {
      if (mountedRef.current && requestIdRef.current === currentReqId) {
        setError("Error de conexión al cargar el proyecto.");
      }
    } finally {
      if (mountedRef.current && requestIdRef.current === currentReqId) {
        setLoading(false);
      }
    }
  }, [projectId]);

  const handleRetryConversations = async () => {
    // Synchronous exclusion: if a conversation fetch is already in flight or loading project, return synchronously
    if (activeConvReqIdRef.current !== 0 || loading) return;

    const currentProjectReqId = requestIdRef.current;
    const currentConvReqId = ++convSeqRef.current;
    activeConvReqIdRef.current = currentConvReqId;
    const targetProjectId = projectId;

    setConversationsLoading(true);
    setConversationsError(null);

    try {
      const convRes = await fetchHermesConversations(
        { scopeKind: "project", projectId: targetProjectId },
        { limit: 20 }
      );

      if (
        !mountedRef.current ||
        requestIdRef.current !== currentProjectReqId ||
        activeConvReqIdRef.current !== currentConvReqId
      ) {
        return;
      }

      if (convRes.ok) {
        setConversations(convRes.data.items ?? []);
        setNextCursor(convRes.data.nextCursor ?? null);
        setHasMore(Boolean(convRes.data.hasMore));
        setConversationsError(null);
      } else {
        setConversationsError(
          convRes.error.message || "No fue posible cargar las conversaciones vinculadas."
        );
      }
    } catch {
      if (
        mountedRef.current &&
        requestIdRef.current === currentProjectReqId &&
        activeConvReqIdRef.current === currentConvReqId
      ) {
        setConversationsError("Error de conexión al consultar las conversaciones vinculadas.");
      }
    } finally {
      if (activeConvReqIdRef.current === currentConvReqId) {
        activeConvReqIdRef.current = 0;
        if (mountedRef.current && requestIdRef.current === currentProjectReqId) {
          setConversationsLoading(false);
        }
      }
    }
  };

  const handleLoadMoreConversations = async () => {
    // Synchronously guard: if no nextCursor, or pagination is already running, or project is loading:
    if (!nextCursor || activePaginationOpIdRef.current !== 0 || loading) return;

    const currentProjectReqId = requestIdRef.current;
    const currentOpId = ++paginationSeqRef.current;
    activePaginationOpIdRef.current = currentOpId;
    const targetProjectId = projectId;

    setLoadingMore(true);
    setPaginationError(null);

    try {
      const res = await fetchHermesConversations(
        { scopeKind: "project", projectId: targetProjectId },
        { limit: 20, cursor: nextCursor }
      );

      if (
        !mountedRef.current ||
        requestIdRef.current !== currentProjectReqId ||
        activePaginationOpIdRef.current !== currentOpId
      ) {
        return;
      }

      if (res.ok) {
        setConversations((prev) => [
          ...prev,
          ...res.data.items.filter((item) => !prev.some((p) => p.id === item.id)),
        ]);
        setNextCursor(res.data.nextCursor ?? null);
        setHasMore(Boolean(res.data.hasMore));
        setPaginationError(null);
      } else {
        setPaginationError(
          res.error.message || "Error al cargar la siguiente página de conversaciones."
        );
      }
    } catch {
      if (
        mountedRef.current &&
        requestIdRef.current === currentProjectReqId &&
        activePaginationOpIdRef.current === currentOpId
      ) {
        setPaginationError("Error de conexión al paginar conversaciones vinculadas.");
      }
    } finally {
      // ONLY release the lock and loading state IF this operation is still the active one!
      if (activePaginationOpIdRef.current === currentOpId) {
        activePaginationOpIdRef.current = 0;
        if (mountedRef.current && requestIdRef.current === currentProjectReqId) {
          setLoadingMore(false);
        }
      }
    }
  };

  useEffect(() => {
    void loadProjectAndConversations();
  }, [loadProjectAndConversations]);

  const handleProjectUpdated = (updated: WorkspaceProjectDetailDto) => {
    setProject(updated);
  };

  if (loading) {
    return (
      <div className={styles.loadingSpinner} aria-live="polite">
        Cargando expediente vivo...
      </div>
    );
  }

  if (notFound) {
    return (
      <div className={styles.notFoundContainer} role="alert">
        <h2 className={styles.notFoundTitle}>Expediente no disponible</h2>
        <p className={styles.notFoundDesc}>
          El proyecto solicitado no existe o no cuenta con autorización para acceder a él.
        </p>
        <Link href="/app/proyectos" className={styles.primaryActionLink}>
          ← Volver a Proyectos
        </Link>
      </div>
    );
  }

  if (error || !project) {
    return (
      <div className={styles.alertError} role="alert">
        <strong>Error:</strong> {error || "No fue posible cargar el proyecto."}
        <div style={{ marginTop: "1rem" }}>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() => void loadProjectAndConversations()}
          >
            Reintentar
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.container}>
      {/* Top Navigation */}
      <nav className={styles.topNav} aria-label="Navegación de expediente">
        <Link href="/app/proyectos" className={styles.backLink}>
          ← Volver a Proyectos
        </Link>
      </nav>

      {/* Expediente Vivo Header Card */}
      <article className={styles.projectHeaderCard}>
        <div className={styles.headerTop}>
          <div className={styles.titleArea}>
            <div className={styles.badgeRow}>
              <span
                className={
                  project.lifecycleStatus === "active"
                    ? styles.badgeActive
                    : styles.badgeArchived
                }
              >
                {project.lifecycleStatus === "active" ? "Activo" : project.lifecycleStatus}
              </span>
            </div>
            <h1 className={styles.projectName}>{project.name}</h1>
            {project.description ? (
              <p className={styles.projectDescription}>{project.description}</p>
            ) : (
              <p className={styles.noDescription}>Sin descripción registrada.</p>
            )}
          </div>

          <div className={styles.actionRow}>
            <Link
              href={`/app/asistente?projectId=${encodeURIComponent(project.id)}`}
              className={styles.primaryActionLink}
            >
              Abrir Sala de Deliberación →
            </Link>
            <button
              ref={editButtonRef}
              type="button"
              className={styles.editButton}
              onClick={() => setIsEditModalOpen(true)}
            >
              ✎ Editar datos
            </button>
          </div>
        </div>

        {/* Secondary Metadata */}
        <div className={styles.metadataGrid}>
          <div className={styles.metaItem}>
            <span className={styles.metaLabel}>Fecha de creación</span>
            <span className={styles.metaValue}>{formatDate(project.createdAt)}</span>
          </div>
          <div className={styles.metaItem}>
            <span className={styles.metaLabel}>Última actualización</span>
            <span className={styles.metaValue}>{formatDate(project.updatedAt)}</span>
          </div>
        </div>
      </article>

      {/* Linked Conversations Section */}
      <section className={styles.deliberationsSection}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>Conversaciones vinculadas</h2>
        </div>

        {conversationsError ? (
          <div className={styles.alertError} role="alert">
            <strong>Error en conversaciones:</strong> {conversationsError}
            <div style={{ marginTop: "0.75rem" }}>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => void handleRetryConversations()}
                disabled={conversationsLoading}
              >
                {conversationsLoading ? "Reintentando..." : "Reintentar cargar conversaciones"}
              </button>
            </div>
          </div>
        ) : (conversations ?? []).length === 0 ? (
          <div className={styles.emptyCard}>
            <h3>Sin conversaciones vinculadas</h3>
            <p>
              Las consultas realizadas en la Sala de Deliberación vinculadas a este proyecto
              se registrarán aquí automáticamente.
            </p>
          </div>
        ) : (
          <div className={styles.conversationsList}>
            {conversations.map((conv) => (
              <article key={conv.id} className={styles.conversationCard}>
                <div className={styles.convInfo}>
                  <div className={styles.convHeader}>
                    <span>Consulta #{conv.id.substring(0, 8)}</span>
                  </div>
                  <div className={styles.convMeta}>
                    <span>Turnos: {conv.lastTurnSequence}</span>
                    <span>Actualizada: {formatDate(conv.updatedAt)}</span>
                  </div>
                </div>
                <Link
                  href={`/app/asistente?projectId=${encodeURIComponent(
                    project.id
                  )}&conversationId=${encodeURIComponent(conv.id)}`}
                  className={styles.openConvLink}
                >
                  Continuar deliberación →
                </Link>
              </article>
            ))}
          </div>
        )}

        {paginationError && (
          <div className={styles.alertError} role="alert" style={{ marginTop: "1rem" }}>
            <span>{paginationError}</span>
            <button
              type="button"
              className={styles.secondaryButton}
              style={{ marginLeft: "1rem" }}
              onClick={() => void handleLoadMoreConversations()}
              disabled={loadingMore}
            >
              Reintentar
            </button>
          </div>
        )}

        {hasMore && (
          <div style={{ display: "flex", justifyContent: "center", marginTop: "1rem" }}>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={handleLoadMoreConversations}
              disabled={loadingMore}
            >
              {loadingMore ? "Cargando más..." : "Cargar más conversaciones"}
            </button>
          </div>
        )}
      </section>

      {/* Edit Project Accessible Modal */}
      <WorkspaceProjectEditModal
        project={project}
        isOpen={isEditModalOpen}
        onClose={() => {
          setIsEditModalOpen(false);
        }}
        onUpdated={handleProjectUpdated}
      />
    </div>
  );
}
