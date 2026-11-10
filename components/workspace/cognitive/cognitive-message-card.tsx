import type { WorkspaceAssistantResponseContentDto } from "@/lib/workspace/hermes-client-types";
import { SafeRichText, isSafeUrl } from "./safe-rich-text";
import styles from "./cognitive-message.module.css";

export interface CognitiveMessageCardProps {
  readonly turnSequence: number;
  readonly response?: WorkspaceAssistantResponseContentDto | undefined;
  readonly fallbackContent?: string | undefined;
}

/**
 * Presentational component for MisharuDeep assistant cognitive responses.
 * Follows strict presentation rules:
 * - MisharuDeep identity
 * - Safe bounded rich text rendering for assistantText
 * - Provenance honesty: neutral indication for citations ("Referencia citada por el asistente; no cotejada con una fuente primaria")
 * - Safe citation link rendering with http/https validation
 * - Simulator transparency: visible development simulation label when technicalMetadata.simulated is true
 * - No fabrication of verified holdings or binding status
 */
export function CognitiveMessageCard({
  turnSequence,
  response,
  fallbackContent,
}: CognitiveMessageCardProps) {
  const assistantText = response?.assistantText ?? fallbackContent ?? "";
  const citations = response?.citations ?? [];
  const technicalMetadata = response?.technicalMetadata;
  const isSimulated = technicalMetadata?.simulated === true;

  return (
    <div className={styles.cognitiveCard} data-turn-sequence={turnSequence}>
      {/* 1. MisharuDeep Identity Header */}
      <div className={styles.cardHeader}>
        <div className={styles.identityTag}>
          <span className={styles.botIcon} aria-hidden="true">
            ⚖️
          </span>
          <span className={styles.assistantTitle}>MisharuDeep</span>
          <span className={styles.roleBadge}>Orientación Jurídica</span>
        </div>
      </div>

      {/* 2. Simulator Transparency Banner (if technicalMetadata.simulated === true) */}
      {isSimulated && (
        <div
          className={styles.simulationBanner}
          role="status"
          data-testid="simulator-label"
        >
          <span className={styles.simulationIcon} aria-hidden="true">
            ⚠️
          </span>
          <div className={styles.simulationText}>
            <strong>Simulación de desarrollo (Modo simulado)</strong>
            <span>
              Esta respuesta fue generada en un entorno de simulación para pruebas técnicas
              y no constituye asesoría jurídica vinculante ni análisis operativo real.
            </span>
          </div>
        </div>
      )}

      {/* 3. Main Legal Orientation Text (Safe Rich Text) */}
      <div className={styles.assistantBubbleContent}>
        <SafeRichText text={assistantText} />
      </div>

      {/* 4. Citations Box with Neutral Provenance Notice */}
      {citations.length > 0 && (
        <div className={styles.citationsBox}>
          <div className={styles.citationsHeader}>
            <h4 className={styles.citationsTitle}>
              Referencias citadas por el asistente ({citations.length})
            </h4>
            <p className={styles.citationProvenanceNotice}>
              Referencia citada por el asistente; no cotejada con una fuente primaria.
            </p>
          </div>

          {citations.map((cite, index) => {
            const hasSafeUrl = isSafeUrl(cite.url);
            return (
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
                {cite.url && hasSafeUrl && (
                  <a
                    href={cite.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={styles.citationLink}
                  >
                    Abrir enlace de referencia ↗
                  </a>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 5. Provider & Model Metadata */}
      {(response?.providerModel || (response?.usage?.totalTokens != null)) && (
        <div className={styles.metadataFooter}>
          {response.providerModel && (
            <span className={styles.modelTag}>
              Modelo: {response.providerModel.provider} / {response.providerModel.model}
            </span>
          )}
          {response.usage?.totalTokens != null && (
            <span className={styles.usageTag}>
              · {response.usage.totalTokens} tokens
            </span>
          )}
        </div>
      )}
    </div>
  );
}
