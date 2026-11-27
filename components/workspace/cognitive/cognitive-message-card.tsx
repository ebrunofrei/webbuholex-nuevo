import type { WorkspaceAssistantResponseContentDto } from "@/lib/workspace/hermes-client-types";
import { MisharuRenderer } from "./misharu-renderer";
import { isSafeUrl } from "./safe-url";
import styles from "./cognitive-message.module.css";

/**
 * Validates that a canonical path strictly adheres to the public jurisprudence route contract.
 *
 * Route contract: /jurisprudencia/<slug>
 * Where <slug> satisfies jurisprudencePublicSlugSchema:
 * - Lowercase alphanumeric with single hyphen separators: ^[a-z0-9]+(?:-[a-z0-9]+)*$
 * - Length between 3 and 180 characters.
 *
 * Strictly rejects:
 * - Path traversal (dot segments e.g. /../, /..)
 * - Encoded path traversal (%2e%2e, %2E%2E)
 * - Encoded delimiters (%2f, %2F, %5c, %5C)
 * - Backslashes (\) and backslash normalization
 * - Protocol-relative paths (//)
 * - External schemes and origins (http:, https:, javascript:, data:)
 * - Query strings (?) and hash fragments (#)
 * - Extra path segments or trailing slashes
 * - Malformed, empty, or non-string inputs
 */
export function isSafeCanonicalPath(path: string | undefined | null): boolean {
  if (!path || typeof path !== "string") {
    return false;
  }
  const trimmed = path.trim();
  if (trimmed.length < 19 || trimmed.length > 196) {
    return false;
  }

  // Reject backslashes, percent encodings, queries, hashes, or protocol-relative prefixes
  if (
    trimmed.includes("\\") ||
    trimmed.includes("%") ||
    trimmed.includes("?") ||
    trimmed.includes("#") ||
    trimmed.startsWith("//")
  ) {
    return false;
  }

  // Enforce exact route shape: /jurisprudencia/<canonical-slug>
  const match = /^\/jurisprudencia\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(trimmed);
  if (!match || !match[1]) {
    return false;
  }

  const slug = match[1];
  return slug.length >= 3 && slug.length <= 180;
}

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

      {/* 3. Main Legal Orientation Text (Misharu Faithful GFM AST Renderer) */}
      <div className={styles.assistantBubbleContent}>
        <MisharuRenderer text={assistantText} />
      </div>

      {/* 4. Citations Box with Neutral Provenance Notice & Reconciliation Status */}
      {citations.length > 0 && (
        <div className={styles.citationsBox}>
          <div className={styles.citationsHeader}>
            <h4 className={styles.citationsTitle}>
              Referencias citadas por el asistente ({citations.length})
            </h4>
            <p className={styles.citationProvenanceNotice}>
              {citations.some(
                (cite) =>
                  cite.evidenceMatchStatus !== "MATCHED_PUBLIC_RECORD" ||
                  !cite.provenance ||
                  cite.provenance.recordFoundInPublicProjection !== true
              )
                ? "Referencia citada por el asistente; no cotejada con una fuente primaria."
                : "Referencias cotejadas con la base jurisprudencial pública; no constituyen certificación judicial."}
            </p>
          </div>

          {citations.map((cite, index) => {
            const hasSafeUrl = isSafeUrl(cite.url);
            const isMatched =
              cite.evidenceMatchStatus === "MATCHED_PUBLIC_RECORD" &&
              cite.provenance?.recordFoundInPublicProjection === true;
            const hasSafeCanonical =
              isMatched && isSafeCanonicalPath(cite.provenance?.canonicalPath);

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

                {/* Jurisprudence Reconciliation Status & Authentic Provenance (EVII-04-FRONTEND-POST-TX3-01) */}
                {isMatched && cite.provenance && (
                  <div
                    className={styles.reconciliationStatus}
                    data-status="matched"
                  >
                    <span className={styles.statusBadgeMatched}>
                      Registro cotejado en repositorio público
                    </span>
                    <div className={styles.provenanceDetails}>
                      <span>Expediente: {cite.provenance.caseNumber}</span>
                      {cite.provenance.resolutionNumber && (
                        <span>Resolución: {cite.provenance.resolutionNumber}</span>
                      )}
                      {cite.provenance.issuingBody && (
                        <span>Órgano: {cite.provenance.issuingBody}</span>
                      )}
                      {cite.provenance.issuedAt && (
                        <span>Fecha: {cite.provenance.issuedAt}</span>
                      )}
                    </div>
                    <p className={styles.reconciliationDisclaimer}>
                      Registro localizado en la base pública de jurisprudencia de BúhoLex. La cita y su correspondencia con el caso no constituyen certificación judicial.
                    </p>
                    {hasSafeCanonical && (
                      <a
                        href={cite.provenance.canonicalPath}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={styles.canonicalRecordLink}
                      >
                        Ver registro en jurisprudencia pública ↗
                      </a>
                    )}
                  </div>
                )}

                {cite.evidenceMatchStatus === "MATCHED_PUBLIC_RECORD" &&
                  (!cite.provenance ||
                    cite.provenance.recordFoundInPublicProjection !== true) && (
                    <div
                      className={styles.reconciliationStatus}
                      data-status="unverified"
                    >
                      <span className={styles.statusBadgeUnverified}>
                        Referencia sin evidencia de cotejo válida
                      </span>
                    </div>
                  )}

                {cite.evidenceMatchStatus === "AMBIGUOUS_MATCH" && (
                  <div
                    className={styles.reconciliationStatus}
                    data-status="ambiguous"
                  >
                    <span className={styles.statusBadgeAmbiguous}>
                      Coincidencia múltiple en repositorio público
                    </span>
                    <p className={styles.reconciliationDisclaimer}>
                      La referencia coincide con múltiples registros en el repositorio público. Se requiere número de resolución específico para individualizarla.
                    </p>
                  </div>
                )}

                {cite.evidenceMatchStatus === "UNVERIFIED_CLAIM" && (
                  <div
                    className={styles.reconciliationStatus}
                    data-status="unverified"
                  >
                    <span className={styles.statusBadgeUnverified}>
                      Referencia no cotejada con repositorio público
                    </span>
                  </div>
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
