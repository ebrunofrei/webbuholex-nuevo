"use client";

import { useState, useEffect, useRef } from "react";
import { updateHermesProject } from "@/lib/workspace/hermes-client";
import type { WorkspaceProjectDetailDto } from "@/lib/workspace/hermes-client-types";
import styles from "./workspace-project-detail-view.module.css";

export interface WorkspaceProjectEditModalProps {
  readonly project: WorkspaceProjectDetailDto;
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onUpdated: (updatedProject: WorkspaceProjectDetailDto) => void;
}

export function WorkspaceProjectEditModal({
  project,
  isOpen,
  onClose,
  onUpdated,
}: WorkspaceProjectEditModalProps) {
  const [name, setName] = useState<string>(project.name);
  const [description, setDescription] = useState<string>(project.description ?? "");
  const [saving, setSaving] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);

  // Keep latest callbacks and project in refs to decouple lifecycle from inline prop changes
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;
  const projectRef = useRef(project);
  projectRef.current = project;

  // Track previous isOpen state to detect true opening transitions
  const prevIsOpenRef = useRef<boolean>(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (focusTimerRef.current) {
        clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
    };
  }, []);

  // OPENING TRANSITION & STATE INITIALIZATION
  useEffect(() => {
    const wasOpen = prevIsOpenRef.current;
    prevIsOpenRef.current = isOpen;

    if (!wasOpen && isOpen) {
      // Modal just opened: capture opener trigger and initialize form
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setName(projectRef.current.name);
      setDescription(projectRef.current.description ?? "");
      setErrorMessage(null);
    }
  }, [isOpen]);

  // DIALOG INTERACTION, BACKGROUND INERTNESS & ORDERED FOCUS RESTORATION
  useEffect(() => {
    if (!isOpen) return;

    // Prevent background scrolling
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    // Immediate and fallback focus on initial input control
    nameInputRef.current?.focus();
    focusTimerRef.current = setTimeout(() => {
      nameInputRef.current?.focus();
    }, 50);

    // Apply inert to sibling elements at each ancestor level outside the path to the modal
    const temporarilyInertElements: HTMLElement[] = [];
    const modalHostNode = dialogRef.current;
    if (modalHostNode) {
      let current: HTMLElement | null = modalHostNode;
      while (current && current !== document.body) {
        const parent: HTMLElement | null = current.parentElement;
        if (parent) {
          const siblings = Array.from(parent.children);
          for (const sibling of siblings) {
            if (sibling instanceof HTMLElement && sibling !== current && !sibling.contains(modalHostNode)) {
              if (!sibling.hasAttribute("inert")) {
                sibling.setAttribute("inert", "");
                temporarilyInertElements.push(sibling);
              }
            }
          }
        }
        current = parent;
      }
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (!savingRef.current) {
          e.preventDefault();
          onCloseRef.current();
        }
        return;
      }

      if (e.key === "Tab") {
        if (!dialogRef.current) return;
        const focusableElements = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusableElements.length === 0) {
          e.preventDefault();
          return;
        }

        const firstElement = focusableElements[0];
        const lastElement = focusableElements[focusableElements.length - 1];
        if (!firstElement || !lastElement) {
          e.preventDefault();
          return;
        }

        if (e.shiftKey) {
          if (document.activeElement === firstElement) {
            e.preventDefault();
            lastElement.focus();
          }
        } else {
          if (document.activeElement === lastElement) {
            e.preventDefault();
            firstElement.focus();
          }
        }
      }
    };

    // Modal isolation: prevent focus from escaping to background elements
    const handleFocusIn = (event: FocusEvent) => {
      if (dialogRef.current && !dialogRef.current.contains(event.target as Node)) {
        event.preventDefault();
        event.stopImmediatePropagation?.();
        nameInputRef.current?.focus();
      }
    };

    // Modal isolation: intercept any click outside the modal dialog card
    const handleClickCapture = (event: MouseEvent) => {
      if (dialogRef.current && !dialogRef.current.contains(event.target as Node)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("focusin", handleFocusIn, true);
    document.addEventListener("click", handleClickCapture, true);

    return () => {
      // 1. Remove temporary event listeners
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("focusin", handleFocusIn, true);
      document.removeEventListener("click", handleClickCapture, true);

      // 2. Restore inert attribute on background elements
      for (const el of temporarilyInertElements) {
        el.removeAttribute("inert");
      }

      // 3. Restore scrolling
      document.body.style.overflow = prevOverflow;

      if (focusTimerRef.current) {
        clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }

      // 4. Restore focus to original opener if connected, focusable, and not disabled
      const opener = openerRef.current;
      if (
        opener &&
        opener.isConnected &&
        typeof opener.focus === "function" &&
        !("disabled" in opener && (opener as HTMLButtonElement | HTMLInputElement).disabled)
      ) {
        opener.focus();
        openerRef.current = null;
      }
    };
  }, [isOpen]);

  if (!isOpen) {
    return null;
  }

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (savingRef.current) return;

    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setErrorMessage("El nombre del proyecto es obligatorio.");
      return;
    }
    if (trimmedName.length > 255) {
      setErrorMessage("El nombre no puede superar los 255 caracteres.");
      return;
    }
    if (description.length > 2000) {
      setErrorMessage("La descripción no puede superar los 2000 caracteres.");
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setErrorMessage(null);

    try {
      const res = await updateHermesProject(project.id, {
        name: trimmedName,
        description: description.trim().length > 0 ? description.trim() : null,
      });

      if (!mountedRef.current) return;

      if (res.ok) {
        onUpdatedRef.current(res.data.project);
        onCloseRef.current();
      } else {
        setErrorMessage(res.error.message || "Error al actualizar el proyecto.");
      }
    } catch {
      if (mountedRef.current) {
        setErrorMessage("Error de conexión al actualizar el proyecto.");
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  return (
    <div
      className={styles.modalBackdrop}
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-project-heading"
      ref={dialogRef}
      onClick={(e) => {
        if (e.target === e.currentTarget && !savingRef.current) {
          onCloseRef.current();
        }
      }}
    >
      <div className={styles.modalCard}>
        <div className={styles.modalHeader}>
          <h2 id="edit-project-heading" className={styles.modalTitle}>
            Editar Proyecto Jurídico
          </h2>
          <button
            type="button"
            className={styles.closeButton}
            onClick={() => onCloseRef.current()}
            disabled={saving}
            aria-label="Cerrar modal de edición"
          >
            ✕
          </button>
        </div>

        {errorMessage && (
          <div className={styles.alertError} role="alert">
            {errorMessage}
          </div>
        )}

        <form onSubmit={handleSubmit} className={styles.modalForm}>
          <div className={styles.fieldGroup}>
            <label htmlFor="edit-project-name" className={styles.label}>
              Nombre del proyecto *
            </label>
            <input
              id="edit-project-name"
              ref={nameInputRef}
              type="text"
              className={styles.input}
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={255}
              disabled={saving}
              required
            />
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="edit-project-description" className={styles.label}>
              Descripción u observaciones (opcional)
            </label>
            <textarea
              id="edit-project-description"
              className={styles.textarea}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={2000}
              rows={4}
              disabled={saving}
            />
          </div>

          <div className={styles.modalActions}>
            <button
              type="submit"
              className={styles.primaryButton}
              disabled={saving}
            >
              {saving ? "Guardando..." : "Guardar cambios"}
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => onCloseRef.current()}
              disabled={saving}
            >
              Cancelar
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
