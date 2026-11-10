import styles from "./cognitive-message.module.css";

export interface ConsultationStarterItem {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly prompt: string;
}

export const GENERAL_CONSULTATION_STARTERS: readonly ConsultationStarterItem[] = [
  {
    id: "gen-starter-1",
    title: "Despido Arbitrario e Indemnización",
    description: "Régimen laboral de la actividad privada y cálculo resarcitorio",
    prompt: "¿Cuál es el marco normativo y los criterios jurisprudenciales aplicables a la indemnización por despido arbitrario en el régimen laboral de la actividad privada?",
  },
  {
    id: "gen-starter-2",
    title: "Recurso de Casación Civil",
    description: "Requisitos de admisibilidad y causales de procedencia",
    prompt: "¿Cuáles son los requisitos de admisibilidad y causales de procedencia del recurso de casación civil conforme a la normativa procesal vigente?",
  },
  {
    id: "gen-starter-3",
    title: "Prescripción Extintiva Penal",
    description: "Causales de interrupción y suspensión",
    prompt: "¿Cuáles son las causales de interrupción y suspensión de la prescripción de la acción penal según la doctrina jurisprudencial vinculante?",
  },
];

export const PROJECT_CONSULTATION_STARTERS: readonly ConsultationStarterItem[] = [
  {
    id: "proj-starter-1",
    title: "Síntesis del Expediente",
    description: "Resumen de pretensiones y controversia jurídica",
    prompt: "Analizar los antecedentes procesales y sintetizar los principales puntos controvertidos y pretensiones de las partes en este expediente.",
  },
  {
    id: "proj-starter-2",
    title: "Vicios Procesales y Nulidad",
    description: "Detección de defectos de motivación o infracciones procesales",
    prompt: "Identificar posibles vicios procesales, causales de nulidad o vulneraciones a la debida motivación en las resoluciones del caso.",
  },
  {
    id: "proj-starter-3",
    title: "Precedentes Aplicables",
    description: "Matriz de doctrina jurisprudencial para la teoría del caso",
    prompt: "Elaborar una relación de precedentes vinculantes, plenos casatorios y jurisprudencia aplicables a la controversia de este proyecto.",
  },
];

export interface ConsultationStartersProps {
  readonly scopeKind: "general" | "project";
  readonly onSelectStarter: (prompt: string) => void;
  readonly disabled?: boolean;
}

/**
 * Consultation starters for initial conversation empty states.
 * Populates composer draft and focuses input.
 * Explicitly triggers no API calls and consumes no quota.
 */
export function ConsultationStarters({
  scopeKind,
  onSelectStarter,
  disabled = false,
}: ConsultationStartersProps) {
  const starters =
    scopeKind === "general"
      ? GENERAL_CONSULTATION_STARTERS
      : PROJECT_CONSULTATION_STARTERS;

  return (
    <div
      className={styles.startersContainer}
      aria-label="Sugerencias de consulta jurídica"
    >
      <div className={styles.startersHeader}>
        <span className={styles.startersIcon} aria-hidden="true">
          💡
        </span>
        <h5 className={styles.startersTitle}>
          Consultas sugeridas ({scopeKind === "general" ? "Ámbito General" : "Ámbito Proyecto"})
        </h5>
      </div>
      <p className={styles.startersSubtitle}>
        Seleccione un punto de partida para poblar el editor sin enviar la consulta automáticamente:
      </p>
      <div className={styles.startersGrid}>
        {starters.map((starter) => (
          <button
            key={starter.id}
            type="button"
            className={styles.starterButton}
            onClick={() => onSelectStarter(starter.prompt)}
            disabled={disabled}
            aria-label={`Usar sugerencia: ${starter.title}`}
          >
            <span className={styles.starterItemTitle}>{starter.title}</span>
            <span className={styles.starterItemDescription}>
              {starter.description}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
