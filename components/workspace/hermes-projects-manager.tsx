"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { fetchHermesProjects, createHermesProject } from "@/lib/workspace/hermes-client";
import type { WorkspaceProjectSummaryDto } from "@/lib/workspace/hermes-client-types";
import styles from "./hermes-projects-manager.module.css";

export function HermesProjectsManager() {
  const [projects, setProjects] = useState<readonly WorkspaceProjectSummaryDto[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [isFormOpen, setIsFormOpen] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Form input fields
  const [projectName, setProjectName] = useState<string>("");
  const [projectDescription, setProjectDescription] = useState<string>("");

  // Keyset pagination
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);

  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadInitialProjects = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchHermesProjects({ limit: 20 });
    if (!mountedRef.current) return;

    if (res.ok) {
      setProjects(res.data.items);
      setNextCursor(res.data.nextCursor);
      setHasMore(res.data.hasMore);
    } else {
      setError(res.error.message);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadInitialProjects();
  }, [loadInitialProjects]);

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    const res = await fetchHermesProjects({ limit: 20, cursor: nextCursor });
    if (!mountedRef.current) return;

    if (res.ok) {
      setProjects((prev) => [...prev, ...res.data.items]);
      setNextCursor(res.data.nextCursor);
      setHasMore(res.data.hasMore);
    } else {
      setError(res.error.message);
    }
    setLoadingMore(false);
  };

  const handleCreateSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmedName = projectName.trim();
    if (trimmedName.length === 0) {
      setFormError("El nombre del proyecto es obligatorio.");
      return;
    }
    if (trimmedName.length > 255) {
      setFormError("El nombre no puede superar los 255 caracteres.");
      return;
    }
    if (projectDescription.length > 2000) {
      setFormError("La descripción no puede superar los 2000 caracteres.");
      return;
    }

    setSubmitting(true);
    setFormError(null);

    const res = await createHermesProject({
      name: trimmedName,
      description: projectDescription.trim().length > 0 ? projectDescription.trim() : null,
    });

    if (!mountedRef.current) return;

    if (res.ok) {
      setProjects((prev) => [res.data.project, ...prev]);
      setProjectName("");
      setProjectDescription("");
      setIsFormOpen(false);
    } else {
      setFormError(res.error.message);
    }
    setSubmitting(false);
  };

  const formatDate = (iso: string): string => {
    try {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return iso;
      return d.toLocaleDateString("es-PE", {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
    } catch {
      return iso;
    }
  };

  return (
    <div className={styles.container}>
      <header className={styles.header}>
        <div className={styles.titleGroup}>
          <h1>Proyectos de Trabajo Jurídico</h1>
          <p>
            Organice sus expedientes, consultas temáticas y análisis jurisprudenciales
            en proyectos dedicados con historial conversacional cifrado e independiente.
          </p>
        </div>
        {!isFormOpen && (
          <button
            type="button"
            className={styles.createButton}
            onClick={() => {
              setIsFormOpen(true);
              setFormError(null);
            }}
          >
            + Crear nuevo proyecto
          </button>
        )}
      </header>

      {error && (
        <div className={styles.alertError} role="alert">
          <strong>Error:</strong> {error}
        </div>
      )}

      {isFormOpen && (
        <form
          className={styles.formCard}
          onSubmit={handleCreateSubmit}
          aria-labelledby="form-heading"
        >
          <h2 id="form-heading">Nuevo proyecto jurídico</h2>
          {formError && (
            <div className={styles.alertError} role="alert">
              {formError}
            </div>
          )}
          <div className={styles.fieldGroup}>
            <label htmlFor="project-name-input" className={styles.label}>
              Nombre del proyecto *
            </label>
            <input
              id="project-name-input"
              type="text"
              className={styles.input}
              placeholder="Ej. Análisis de Casación N° 1234-2022 o Demanda Laboral"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              disabled={submitting}
              maxLength={255}
              required
            />
          </div>
          <div className={styles.fieldGroup}>
            <label htmlFor="project-desc-input" className={styles.label}>
              Descripción u observaciones (opcional)
            </label>
            <textarea
              id="project-desc-input"
              className={styles.textarea}
              placeholder="Detalles del expediente, partes involucradas, pretensión o alcances temáticos..."
              value={projectDescription}
              onChange={(e) => setProjectDescription(e.target.value)}
              disabled={submitting}
              maxLength={2000}
              rows={3}
            />
          </div>
          <div className={styles.formActions}>
            <button
              type="submit"
              className={styles.saveButton}
              disabled={submitting || projectName.trim().length === 0}
            >
              {submitting ? "Registrando..." : "Guardar proyecto"}
            </button>
            <button
              type="button"
              className={styles.cancelButton}
              onClick={() => {
                setIsFormOpen(false);
                setFormError(null);
                setProjectName("");
                setProjectDescription("");
              }}
              disabled={submitting}
            >
              Cancelar
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className={styles.loadingSpinner} aria-live="polite">
          Cargando proyectos autenticados...
        </div>
      ) : projects.length === 0 ? (
        <div className={styles.emptyState}>
          <h2>No tiene proyectos registrados</h2>
          <p>
            Cree un primer proyecto para estructurar sus asuntos legales e iniciar
            consultas orientadas en la Sala de Deliberación con MisharuDeep.
          </p>
        </div>
      ) : (
        <>
          <div className={styles.projectsGrid}>
            {projects.map((project) => (
              <article key={project.id} className={styles.projectCard}>
                <div className={styles.cardTop}>
                  <div className={styles.cardBadgeRow}>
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
                  <Link
                    href={`/app/proyectos/${encodeURIComponent(project.id)}`}
                    style={{ textDecoration: "none", color: "inherit" }}
                  >
                    <h3 className={styles.projectName}>{project.name}</h3>
                  </Link>
                  {project.description ? (
                    <p className={styles.projectDescription}>{project.description}</p>
                  ) : (
                    <p className={styles.projectDescription} style={{ fontStyle: "italic", opacity: 0.7 }}>
                      Sin descripción adicional.
                    </p>
                  )}
                  <div className={styles.projectMeta}>
                    <span>Creado: {formatDate(project.createdAt)}</span>
                    <span>Actualizado: {formatDate(project.updatedAt)}</span>
                  </div>
                </div>
                <div className={styles.cardActions}>
                  <Link
                    href={`/app/proyectos/${encodeURIComponent(project.id)}`}
                    className={styles.viewDossierLink}
                  >
                    Ver expediente&nbsp;→
                  </Link>
                  <Link
                    href={`/app/asistente?projectId=${encodeURIComponent(project.id)}`}
                    className={styles.openAssistantLink}
                  >
                    Abrir Sala de Deliberación&nbsp;→
                  </Link>
                </div>
              </article>
            ))}
          </div>

          {hasMore && (
            <div className={styles.loadMoreContainer}>
              <button
                type="button"
                className={styles.loadMoreButton}
                onClick={handleLoadMore}
                disabled={loadingMore}
              >
                {loadingMore ? "Cargando más..." : "Cargar más proyectos"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
