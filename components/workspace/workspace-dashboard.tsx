"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import {
  fetchHermesProjects,
  fetchHermesConversations,
} from "@/lib/workspace/hermes-client";
import type {
  WorkspaceProjectSummaryDto,
  WorkspaceConversationSummaryDto,
} from "@/lib/workspace/hermes-client-types";
import styles from "./workspace-dashboard.module.css";

interface AsyncResourceState<T> {
  readonly loading: boolean;
  readonly data: readonly T[] | null;
  readonly error: { readonly code: string; readonly message: string } | null;
}

function formatDate(isoDate: string): string {
  try {
    const d = new Date(isoDate);
    if (Number.isNaN(d.getTime())) return isoDate;
    return d.toLocaleDateString("es-PE", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return isoDate;
  }
}

const UNEXPECTED_PROJECTS_ERROR_MESSAGE =
  "No fue posible cargar los proyectos. Intente acceder nuevamente más tarde.";

const UNEXPECTED_CONVERSATIONS_ERROR_MESSAGE =
  "No fue posible cargar las consultas. Intente acceder nuevamente más tarde.";

export function WorkspaceDashboard() {
  const effectGenerationRef = useRef<number>(0);

  const [projectsState, setProjectsState] = useState<
    AsyncResourceState<WorkspaceProjectSummaryDto>
  >({
    loading: true,
    data: null,
    error: null,
  });

  const [conversationsState, setConversationsState] = useState<
    AsyncResourceState<WorkspaceConversationSummaryDto>
  >({
    loading: true,
    data: null,
    error: null,
  });

  useEffect(() => {
    const generationId = ++effectGenerationRef.current;
    let isActiveGeneration = true;

    const isGenerationValid = (): boolean => {
      return isActiveGeneration && effectGenerationRef.current === generationId;
    };

    // 1. Carga independiente de proyectos (R1-H01 & R1-H02)
    async function executeProjectsLoad() {
      try {
        const response = await fetchHermesProjects({ limit: 4 });
        if (!isGenerationValid()) return;

        if (response.ok) {
          setProjectsState({
            loading: false,
            data: response.data.items.slice(0, 4),
            error: null,
          });
        } else {
          setProjectsState({
            loading: false,
            data: null,
            error: response.error,
          });
        }
      } catch {
        if (!isGenerationValid()) return;
        setProjectsState({
          loading: false,
          data: null,
          error: {
            code: "unexpected_error",
            message: UNEXPECTED_PROJECTS_ERROR_MESSAGE,
          },
        });
      }
    }

    // 2. Carga independiente de conversaciones (R1-H01 & R1-H02)
    async function executeConversationsLoad() {
      try {
        const response = await fetchHermesConversations(
          { scopeKind: "general" },
          { limit: 4 }
        );
        if (!isGenerationValid()) return;

        if (response.ok) {
          setConversationsState({
            loading: false,
            data: response.data.items.slice(0, 4),
            error: null,
          });
        } else {
          setConversationsState({
            loading: false,
            data: null,
            error: response.error,
          });
        }
      } catch {
        if (!isGenerationValid()) return;
        setConversationsState({
          loading: false,
          data: null,
          error: {
            code: "unexpected_error",
            message: UNEXPECTED_CONVERSATIONS_ERROR_MESSAGE,
          },
        });
      }
    }

    // Iniciar cargas concurrentes desacopladas
    void executeProjectsLoad();
    void executeConversationsLoad();

    return () => {
      isActiveGeneration = false;
    };
  }, []);

  return (
    <div className={styles.container}>
      {/* Bienvenida Institucional */}
      <header className={styles.welcomeSection}>
        <span className={styles.institutionalBadge}>
          BúhoLex — Espacio Virtual Inteligente
        </span>
        <h1 className={styles.welcomeHeading}>Panel de Inicio</h1>
        <p className={styles.welcomeDescription}>
          Bienvenido a su entorno privado de trabajo jurídico. Desde aquí puede
          gestionar sus proyectos legales, consultar el acervo jurisprudencial y
          coordinar análisis con MisharuDeep.
        </p>
      </header>

      {/* Identidad Cognitiva Destacada - MisharuDeep */}
      <section
        className={styles.cognitiveCard}
        aria-labelledby="cognitive-agent-title"
      >
        <div className={styles.cognitiveHeader}>
          <span className={styles.cognitiveTag}>Agente Cognitivo Oficial</span>
          <h2 id="cognitive-agent-title" className={styles.cognitiveTitle}>
            MisharuDeep
          </h2>
          <p className={styles.cognitiveSubtitle}>
            Agente jurídico cognitivo de BúhoLex
          </p>
          <p className={styles.cognitiveDescription}>
            Análisis legal especializado, contrastación jurisprudencial y
            razonamiento estructurado sobre expedientes y consultas normativas.
          </p>
        </div>

        <div className={styles.cognitiveActions}>
          <Link href="/app/asistente" className={styles.primaryActionButton}>
            Nueva consulta
          </Link>
          <Link href="/app/proyectos" className={styles.cognitiveSecondaryLink}>
            Vincular asunto a un proyecto
          </Link>
        </div>
      </section>

      {/* Cuadrícula de Actividad Reciente */}
      <div className={styles.activityGrid}>
        {/* Proyectos Jurídicos Recientes */}
        <section
          className={styles.sectionBlock}
          aria-labelledby="recent-projects-heading"
        >
          <div className={styles.sectionHeader}>
            <h2 id="recent-projects-heading" className={styles.sectionHeading}>
              Proyectos jurídicos recientes
            </h2>
            <Link href="/app/proyectos" className={styles.sectionActionLink}>
              Ver proyectos →
            </Link>
          </div>

          {projectsState.loading && (
            <div
              className={styles.stateFeedback}
              role="status"
              aria-live="polite"
            >
              Cargando proyectos autorizados...
            </div>
          )}

          {!projectsState.loading && projectsState.error && (
            <div className={styles.errorState} role="alert">
              <p className={styles.errorHeading}>
                {projectsState.error.code === "authentication_required" ||
                projectsState.error.code === "unauthorized"
                  ? "Error de autorización"
                  : projectsState.error.code === "network_error"
                  ? "Error de conexión"
                  : "Error al consultar proyectos"}
              </p>
              <p className={styles.errorMessage}>
                {projectsState.error.message}
              </p>
            </div>
          )}

          {!projectsState.loading &&
            !projectsState.error &&
            projectsState.data &&
            projectsState.data.length === 0 && (
              <div className={styles.emptyState}>
                <p className={styles.emptyStateTitle}>
                  No tiene proyectos registrados
                </p>
                <p className={styles.emptyStateText}>
                  Organice sus expedientes y causas legales en proyectos dedicados
                  para contextualizar las consultas de MisharuDeep.
                </p>
                <Link href="/app/proyectos" className={styles.emptyStateButton}>
                  Crear proyecto
                </Link>
              </div>
            )}

          {!projectsState.loading &&
            !projectsState.error &&
            projectsState.data &&
            projectsState.data.length > 0 && (
              <ul className={styles.itemsList}>
                {projectsState.data.map((project) => (
                  <li key={project.id}>
                    <article className={styles.itemCard}>
                      <div className={styles.cardTopRow}>
                        <h3 className={styles.itemTitle}>{project.name}</h3>
                        <span
                          className={`${styles.badge} ${
                            project.lifecycleStatus === "active"
                              ? styles.badgeActive
                              : styles.badgeArchived
                          }`}
                        >
                          {project.lifecycleStatus === "active"
                            ? "Activo"
                            : project.lifecycleStatus}
                        </span>
                      </div>

                      {project.description ? (
                        <p className={styles.itemDescription}>
                          {project.description}
                        </p>
                      ) : (
                        <p
                          className={styles.itemDescription}
                          style={{ fontStyle: "italic", opacity: 0.7 }}
                        >
                          Sin descripción registrada.
                        </p>
                      )}

                      <div className={styles.itemMeta}>
                        <span>Actualizado: {formatDate(project.updatedAt)}</span>
                      </div>

                      <div className={styles.cardFooter}>
                        <Link
                          href={`/app/asistente?projectId=${encodeURIComponent(
                            project.id
                          )}`}
                          className={styles.cardActionLink}
                        >
                          Abrir en MisharuDeep →
                        </Link>
                      </div>
                    </article>
                  </li>
                ))}
              </ul>
            )}
        </section>

        {/* Consultas Generales Recientes */}
        <section
          className={styles.sectionBlock}
          aria-labelledby="recent-conversations-heading"
        >
          <div className={styles.sectionHeader}>
            <h2
              id="recent-conversations-heading"
              className={styles.sectionHeading}
            >
              Consultas generales recientes
            </h2>
            <Link href="/app/asistente" className={styles.sectionActionLink}>
              Ir al asistente →
            </Link>
          </div>

          {conversationsState.loading && (
            <div
              className={styles.stateFeedback}
              role="status"
              aria-live="polite"
            >
              Cargando consultas recientes...
            </div>
          )}

          {!conversationsState.loading && conversationsState.error && (
            <div className={styles.errorState} role="alert">
              <p className={styles.errorHeading}>
                {conversationsState.error.code === "authentication_required" ||
                conversationsState.error.code === "unauthorized"
                  ? "Error de autorización"
                  : conversationsState.error.code === "network_error"
                  ? "Error de conexión"
                  : "Error al consultar conversaciones"}
              </p>
              <p className={styles.errorMessage}>
                {conversationsState.error.message}
              </p>
            </div>
          )}

          {!conversationsState.loading &&
            !conversationsState.error &&
            conversationsState.data &&
            conversationsState.data.length === 0 && (
              <div className={styles.emptyState}>
                <p className={styles.emptyStateTitle}>
                  No registra consultas generales
                </p>
                <p className={styles.emptyStateText}>
                  Inicie un diálogo analítico con MisharuDeep para explorar
                  interpretaciones normativas y criterios jurisprudenciales.
                </p>
                <Link href="/app/asistente" className={styles.emptyStateButton}>
                  Iniciar consulta
                </Link>
              </div>
            )}

          {!conversationsState.loading &&
            !conversationsState.error &&
            conversationsState.data &&
            conversationsState.data.length > 0 && (
              <ul className={styles.itemsList}>
                {conversationsState.data.map((conversation) => (
                  <li key={conversation.id}>
                    <article className={styles.itemCard}>
                      <div className={styles.cardTopRow}>
                        <h3 className={styles.itemTitle}>
                          Consulta del {formatDate(conversation.createdAt)}
                        </h3>
                        <span
                          className={`${styles.badge} ${
                            conversation.lifecycleStatus === "active"
                              ? styles.badgeActive
                              : styles.badgeArchived
                          }`}
                        >
                          {conversation.lifecycleStatus === "active"
                            ? "Activa"
                            : conversation.lifecycleStatus}
                        </span>
                      </div>

                      <div className={styles.itemMeta}>
                        <span>
                          {conversation.lastTurnSequence === 1
                            ? "1 turno registrado"
                            : `${conversation.lastTurnSequence} turnos registrados`}
                        </span>
                        <span>•</span>
                        <span>
                          Actualizada: {formatDate(conversation.updatedAt)}
                        </span>
                      </div>

                      <div className={styles.cardFooter}>
                        <Link
                          href={`/app/asistente?conversationId=${encodeURIComponent(
                            conversation.id
                          )}`}
                          className={styles.cardActionLink}
                        >
                          Reanudar consulta →
                        </Link>
                      </div>
                    </article>
                  </li>
                ))}
              </ul>
            )}
        </section>
      </div>

      {/* Acceso a Jurisprudencia Pública */}
      <section
        className={styles.jurisprudenceSection}
        aria-labelledby="jurisprudence-section-heading"
      >
        <div className={styles.jurisprudenceContent}>
          <h2
            id="jurisprudence-section-heading"
            className={styles.jurisprudenceHeading}
          >
            Jurisprudencia
          </h2>
          <p className={styles.jurisprudenceText}>
            Acceda al repositorio y motor de búsqueda jurisprudencial de BúhoLex
            para consultar resoluciones, casaciones y precedentes de libre acceso.
          </p>
          <p className={styles.jurisprudenceNotice}>
            Servicio público institucional de consulta y fundamentación legal.
          </p>
        </div>

        <Link href="/jurisprudencia" className={styles.jurisprudenceButton}>
          Buscador de jurisprudencia →
        </Link>
      </section>
    </div>
  );
}
