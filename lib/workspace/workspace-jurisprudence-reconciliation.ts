/**
 * Workspace Jurisprudence Evidence Reconciliation Module
 * Governing: EVII-04-COGNITIVE-02-C1 / EVII-04-COGNITIVE-02-C1-R1 / EVII-04-COGNITIVE-02-C1-R2 / EVII-04-COGNITIVE-02-C1-R3 / EVII-04-COGNITIVE-02-C1-R4 / EVII-04-COGNITIVE-02-C1-R4-D1
 *
 * Provides a pure, deterministic, fail-closed reconciliation engine that correlates
 * untrusted citations from the LLM provider against authentic jurisprudence evidence
 * retrieved from the public projection.
 *
 * Authority & Remediation Invariants (R4):
 * 1. The LLM provider is completely untrusted. Any client- or provider-supplied provenance
 *    or verification flags are discarded at ingestion.
 * 2. Authentic provenance is built EXCLUSIVELY from JurisprudencePublicEvidenceItem instances.
 * 3. The verification indicators passageIndependentlyVerified and legalClaimSupportedByPassage
 *    are immutable literal false.
 * 4. Path 1 (Canonical Slug): MATCHED_PUBLIC_RECORD requires a concrete canonicalSlug
 *    from an authorized canonical reference, verified against retrievedEvidence without contradictions.
 * 5. Path 2 (Specific Resolution): MATCHED_PUBLIC_RECORD requires an exact match with a specific
 *    resolution identifier (resolutionNumber), verified against retrievedEvidence.
 * 6. Non-individualization of Expediente: documentNumber = caseNumber does NOT individualize
 *    a resolution. Adding case year, emission year, institution name, chamber, matter, or keywords
 *    does NOT elevate a caseNumber to MATCHED_PUBLIC_RECORD (fails to UNVERIFIED_CLAIM or AMBIGUOUS_MATCH).
 * 7. Canonical Origin & Alien Domain Guard: URLs on unauthorized domains citing /jurisprudencia/:slug
 *    are rejected and strictly forbid fallback to documentNumber.
 * 8. Divergent Slugs: Citations with differing canonical slugs in URL and documentNumber yield UNVERIFIED_CLAIM.
 * 9. Conflicted Duplicate Slugs: Evidence records sharing a canonicalSlug with incompatible data
 *    (including differing canonicalPath or materially different title) are poisoned and fail closed,
 *    independent of entry order.
 * 10. Document Contradiction Guard: Any documentNumber asserting an identifier incompatible
 *     with canonicalSlug, caseNumber, and resolutionNumber is strictly contradictory, including
 *     identifiers without compound numeric patterns.
 * 11. Document Class Invariants (R4): Prefixes representing contradictory document classes
 *     (e.g. AUTO vs SENTENCIA, RES vs EXP, CASACION vs QUEJA) are strictly incompatible regardless
 *     of numeric matches. Spelling variants within the same class (e.g. RES vs RESOLUCION) are preserved.
 *     Leading zeros are strictly preserved.
 * 12. Duplicate Determinism (R4): Equivalent duplicates produce 100% deterministic, order-independent
 *     provenance DTOs via strict canonical representative selection.
 * 13. Input arrays and objects are never mutated. Deterministic and pure.
 */

import { z } from "zod";
import type { JurisprudencePublicEvidenceItem } from "@/types/jurisprudence-evidence";
import {
  validateCanonicalSlug,
  validateSafeUrl,
} from "@/lib/schemas/jurisprudence-evidence";
import { siteConfig } from "@/lib/site-config";

/**
 * Deterministic match outcome between a provider citation and retrieved evidence.
 */
export const jurisprudenceEvidenceMatchStatusSchema = z.enum([
  "UNVERIFIED_CLAIM",
  "MATCHED_PUBLIC_RECORD",
  "AMBIGUOUS_MATCH",
]);

export type JurisprudenceEvidenceMatchStatus = z.infer<
  typeof jurisprudenceEvidenceMatchStatusSchema
>;

/**
 * Honest, non-fabricated public provenance DTO attached to a matched citation.
 * Extracted exclusively from authentic JurisprudencePublicEvidenceItem.
 */
export const workspaceAssistantJurisprudenceEvidenceDtoSchema = z.object({
  canonicalSlug: z.string().trim().min(1).max(200),
  canonicalPath: z.string().trim().min(1).max(500),
  title: z.string().trim().min(1).max(500),
  caseNumber: z.string().trim().min(1).max(200),
  resolutionNumber: z.string().trim().max(200).nullable().optional(),
  institutionName: z.string().trim().max(200).optional(),
  issuingBody: z.string().trim().max(200).optional(),
  issuedAt: z.string().trim().max(100).optional(),
  publicSourceUrl: z.string().url().max(1000).nullable().optional(),
  sourceKind: z.literal("jurisprudencia_public_projection"),
  recordFoundInPublicProjection: z.literal(true),
  passageIndependentlyVerified: z.literal(false),
  legalClaimSupportedByPassage: z.literal(false),
});

export type WorkspaceAssistantJurisprudenceEvidenceDto = z.infer<
  typeof workspaceAssistantJurisprudenceEvidenceDtoSchema
>;

/**
 * Reconciled citation contract with untrusted metadata stripped and authentic provenance attached if matched.
 */
export const reconciledWorkspaceAssistantCitationSchema = z.object({
  title: z.string().trim().min(1).max(500),
  documentNumber: z.string().trim().min(1).max(200).optional(),
  year: z.number().int().min(1900).max(2100).optional(),
  source: z.string().trim().min(1).max(500).optional(),
  url: z.string().url().max(1000).optional(),
  excerpt: z.string().trim().min(1).max(2000).optional(),
  evidenceMatchStatus: jurisprudenceEvidenceMatchStatusSchema,
  provenance: workspaceAssistantJurisprudenceEvidenceDtoSchema.optional(),
});

export type ReconciledWorkspaceAssistantCitation = z.infer<
  typeof reconciledWorkspaceAssistantCitationSchema
>;

export interface ReconcileCitationsOptions {
  readonly allowedCanonicalOrigins?: readonly string[];
}

interface SanitizedRawCitation {
  readonly title: string;
  readonly documentNumber?: string;
  readonly year?: number;
  readonly source?: string;
  readonly url?: string;
  readonly excerpt?: string;
}

/**
 * Normalizes text for comparison: lowercased, unaccented, collapsed whitespace.
 */
function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normalizes title for material comparison, tolerating cosmetic differences
 * (casing, accents, whitespace, punctuation).
 */
function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Normalizes an identifier without stripping leading zeros.
 * Preserves alphanumeric characters, dashes, and slashes.
 */
function normalizeIdentifier(identifier: string): string {
  return identifier
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/[._]/g, "-");
}

type DocumentClass =
  | "AUTO"
  | "SENTENCIA"
  | "RESOLUCION"
  | "EXPEDIENTE"
  | "CASACION"
  | "QUEJA"
  | "RECURSO"
  | "ACUERDO_PLENARIO";

interface ParsedDocumentIdentifier {
  readonly docClass: DocumentClass | null;
  readonly core: string;
}

/**
 * Parses an identifier into its standardized document class and normalized core value (R4).
 * Strips class prefixes and optional numbering words (e.g. "N°", "NUM"), preserving leading zeros.
 */
function parseDocumentIdentifier(identifier: string): ParsedDocumentIdentifier {
  const norm = normalizeIdentifier(identifier);

  const prefixMatch = norm.match(
    /^(AUTO|AUT|ATC|SENTENCIA|SENT|STC|RESOLUCION|RESOL|RES|EXPEDIENTE|EXPDTE|EXP|CASO|CASACION|CASAC|CAS|QUEJA|QJ|RECURSO|REC|ACUERDO-PLENARIO|ACUERDOPLENARIO|ACUERDO|AP)(?:-+|(?=[0-9]))/i
  );

  if (!prefixMatch || !prefixMatch[1]) {
    return { docClass: null, core: norm };
  }

  const rawPrefix = prefixMatch[1].toUpperCase();
  let docClass: DocumentClass;

  switch (rawPrefix) {
    case "AUTO":
    case "AUT":
    case "ATC":
      docClass = "AUTO";
      break;
    case "SENTENCIA":
    case "SENT":
    case "STC":
      docClass = "SENTENCIA";
      break;
    case "RESOLUCION":
    case "RESOL":
    case "RES":
      docClass = "RESOLUCION";
      break;
    case "EXPEDIENTE":
    case "EXPDTE":
    case "EXP":
    case "CASO":
      docClass = "EXPEDIENTE";
      break;
    case "CASACION":
    case "CASAC":
    case "CAS":
      docClass = "CASACION";
      break;
    case "QUEJA":
    case "QJ":
      docClass = "QUEJA";
      break;
    case "RECURSO":
    case "REC":
      docClass = "RECURSO";
      break;
    case "ACUERDO-PLENARIO":
    case "ACUERDOPLENARIO":
    case "ACUERDO":
    case "AP":
      docClass = "ACUERDO_PLENARIO";
      break;
    default:
      return { docClass: null, core: norm };
  }

  const core = norm
    .slice(prefixMatch[0].length)
    .replace(/^[-_]+/, "")
    .replace(/^(?:N[°ºO]?|NUM)[-_.]*/i, "")
    .replace(/^[-_]+/, "");

  return { docClass, core };
}

/**
 * Checks whether one docket sequence is a valid prefix/suffix extension of another (e.g. 00025-2019-PI/TC vs 00025-2019-PI).
 * Strictly preserves leading zeros and requires standard punctuation boundary.
 */
function isDocketExtensionMatch(a: string, b: string): boolean {
  if (a === b) {
    return true;
  }
  // Require at least a compound docket base (e.g. "00001-20") to prevent spurious short matches
  if (a.length < 7 || b.length < 7) {
    return false;
  }
  if (a.startsWith(b + "-") || a.startsWith(b + "/")) {
    return true;
  }
  if (b.startsWith(a + "-") || b.startsWith(a + "/")) {
    return true;
  }
  return false;
}

/**
 * Checks whether candidate identifier format is compatible with target identifier (R4).
 * Enforces legal document class invariants:
 * - Rejects matches across conflicting document classes (e.g. AUTO vs SENTENCIA, RES vs EXP).
 * - Distinguishes spelling variations and abbreviations of the SAME class (e.g. RES vs RESOLUCION, EXP vs EXPEDIENTE).
 * - Strictly preserves leading zeros (e.g. 00025 vs 25).
 * - Supports safe, explicit docket extension notation only for case/expediente dockets.
 * - Fails closed to false upon any ambiguity or class contradiction.
 */
function isIdentifierFormatCompatible(
  candidate: string,
  target: string,
  targetType?: "case" | "resolution"
): boolean {
  const normCandidate = normalizeIdentifier(candidate);
  const normTarget = normalizeIdentifier(target);

  if (normCandidate.length === 0 || normTarget.length === 0) {
    return false;
  }

  // Exact normalized string match
  if (normCandidate === normTarget) {
    return true;
  }

  const parsedCand = parseDocumentIdentifier(candidate);
  const parsedTgt = parseDocumentIdentifier(target);

  // 1. Both have explicit document classes
  if (parsedCand.docClass !== null && parsedTgt.docClass !== null) {
    // If document classes contradict (e.g. AUTO vs SENTENCIA, RES vs EXP, CASACION vs QUEJA):
    if (parsedCand.docClass !== parsedTgt.docClass) {
      return false;
    }

    // Same document class (e.g. RES and RESOLUCION, AUTO and AUT, EXP and EXPEDIENTE)
    if (parsedCand.core === parsedTgt.core) {
      return true;
    }

    // Docket extension matching only for EXPEDIENTE class
    if (parsedCand.docClass === "EXPEDIENTE" || targetType === "case") {
      return isDocketExtensionMatch(parsedCand.core, parsedTgt.core);
    }

    return false;
  }

  // 2. Candidate has explicit class, target is unprefixed (null class)
  if (parsedCand.docClass !== null && parsedTgt.docClass === null) {
    if (targetType === "case") {
      // For a case docket: candidate must be EXPEDIENTE class
      if (parsedCand.docClass !== "EXPEDIENTE") {
        return false;
      }
      return parsedCand.core === parsedTgt.core || isDocketExtensionMatch(parsedCand.core, parsedTgt.core);
    }

    if (targetType === "resolution") {
      // For a resolution: candidate CANNOT be EXPEDIENTE class
      if (parsedCand.docClass === "EXPEDIENTE") {
        return false;
      }
      // Exact core match for resolutions (e.g. RES-00100 matches 00100)
      return parsedCand.core === parsedTgt.core;
    }

    // Untyped target
    if (parsedCand.docClass === "EXPEDIENTE") {
      return parsedCand.core === parsedTgt.core || isDocketExtensionMatch(parsedCand.core, parsedTgt.core);
    }
    return parsedCand.core === parsedTgt.core;
  }

  // 3. Candidate is unprefixed (null class), target has explicit class
  if (parsedCand.docClass === null && parsedTgt.docClass !== null) {
    if (targetType === "case" || parsedTgt.docClass === "EXPEDIENTE") {
      return parsedCand.core === parsedTgt.core || isDocketExtensionMatch(parsedCand.core, parsedTgt.core);
    }
    return parsedCand.core === parsedTgt.core;
  }

  // 4. Neither has a document class prefix
  if (parsedCand.core === parsedTgt.core) {
    return true;
  }
  if (targetType === "case") {
    return isDocketExtensionMatch(parsedCand.core, parsedTgt.core);
  }

  return false;
}

/**
 * Extracts sequence of core numbers with optional year (e.g. "00025-2019" from "00025-2019-PI/TC").
 * Preserves leading zeros.
 */
function extractCoreNumberSequence(text: string): string | null {
  const match = text.match(/(?:^|[^0-9])([0-9]{1,8}-[0-9]{2,4})(?:[^0-9]|$)/);
  if (match && match[1]) {
    return match[1];
  }
  return null;
}

/**
 * Extracts a 4-digit calendar year (1900-2100) from text if present.
 */
function extractYearFromText(text: string): number | null {
  const match = text.match(/(?:^|[^0-9])((?:19|20)[0-9]{2})(?:[^0-9]|$)/);
  if (match && match[1]) {
    const year = parseInt(match[1], 10);
    if (!isNaN(year) && year >= 1900 && year <= 2100) {
      return year;
    }
  }
  return null;
}

/**
 * Detects if a URL attempts to assert a canonical Búholex path (/jurisprudencia/:slug)
 * from an unauthorized or alien origin (R1-B / R2 Scenario 8).
 */
function hasAlienJurisprudenceUrl(
  urlStr: string | undefined,
  allowedOrigins: ReadonlySet<string>
): boolean {
  if (!urlStr) {
    return false;
  }
  const safe = validateSafeUrl(urlStr);
  if (!safe) {
    return false;
  }
  try {
    const parsed = new URL(safe);
    if (!allowedOrigins.has(parsed.origin.toLowerCase())) {
      if (parsed.pathname.startsWith("/jurisprudencia/")) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Extracts candidate slug from citation URL path (e.g. /jurisprudencia/slug-abc-123)
 * strictly verifying that the URL origin is in the authorized canonical origins set (R1-B).
 */
function extractSlugFromCitationUrl(
  urlStr: string | undefined,
  allowedOrigins: ReadonlySet<string>
): string | null {
  if (!urlStr) {
    return null;
  }
  const safe = validateSafeUrl(urlStr);
  if (!safe) {
    return null;
  }
  try {
    const parsed = new URL(safe);

    if (!allowedOrigins.has(parsed.origin.toLowerCase())) {
      return null;
    }

    const prefix = "/jurisprudencia/";
    if (parsed.pathname.startsWith(prefix)) {
      const rawSlug = parsed.pathname.slice(prefix.length).replace(/\/$/, "");
      const validation = validateCanonicalSlug(rawSlug);
      if (validation.success) {
        return validation.slug;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Extracts candidate slug if the documentNumber itself is a valid canonical slug in the evidence index.
 */
function extractSlugFromCitationDocNumber(
  docNumber: string | undefined,
  evidenceKnownSlugs: ReadonlySet<string>
): string | null {
  if (!docNumber) {
    return null;
  }
  const trimmed = docNumber.trim().toLowerCase();
  const validation = validateCanonicalSlug(trimmed);
  if (validation.success && evidenceKnownSlugs.has(validation.slug)) {
    return validation.slug;
  }
  return null;
}

/**
 * Checks if citation.documentNumber contradicts the item's caseNumber, resolutionNumber, or canonicalSlug (R3).
 * Fails closed if citationDocNumber asserts an identifier incompatible with the record,
 * including identifiers without compound numeric patterns.
 */
function isDocumentNumberContradictory(
  citationDocNumber: string | undefined,
  item: JurisprudencePublicEvidenceItem
): boolean {
  if (!citationDocNumber) {
    return false;
  }

  const trimmedDoc = citationDocNumber.trim();
  if (trimmedDoc.length === 0) {
    return false;
  }

  // 1. Direct match with canonical slug
  if (trimmedDoc.toLowerCase() === item.canonicalSlug.toLowerCase()) {
    return false;
  }

  // 2. Compatibility check against caseNumber (expediente)
  const isCaseCompatible = isIdentifierFormatCompatible(trimmedDoc, item.caseNumber, "case");
  if (isCaseCompatible) {
    return false;
  }

  // 3. Compatibility check against resolutionNumber (if present)
  if (item.resolutionNumber !== null) {
    const isResCompatible = isIdentifierFormatCompatible(trimmedDoc, item.resolutionNumber, "resolution");
    if (isResCompatible) {
      return false;
    }
  }

  // If citationDocNumber does not match canonicalSlug, does not match caseNumber,
  // and does not match resolutionNumber: it asserts an incompatible document identifier!
  return true;
}

/**
 * Checks if citation.year contradicts the item.
 * NOTE: Does NOT assume emission year is equivalent to case numbering year (T20).
 */
function isYearContradictory(
  citationYear: number | undefined,
  item: JurisprudencePublicEvidenceItem
): boolean {
  if (citationYear === undefined) {
    return false;
  }

  // 1. Emission year from issuedAt
  const emissionYearStr = item.issuedAt.slice(0, 4);
  const emissionYear = parseInt(emissionYearStr, 10);
  const hasValidEmissionYear = !isNaN(emissionYear) && emissionYear >= 1900 && emissionYear <= 2100;

  if (hasValidEmissionYear && citationYear === emissionYear) {
    return false;
  }

  // 2. Case numbering year
  const caseYear = extractYearFromText(item.caseNumber);
  if (caseYear !== null && citationYear === caseYear) {
    return false;
  }

  // 3. Resolution numbering year
  const resYear = item.resolutionNumber ? extractYearFromText(item.resolutionNumber) : null;
  if (resYear !== null && citationYear === resYear) {
    return false;
  }

  // If we have at least one anchor year and citation matches neither:
  if (hasValidEmissionYear || caseYear !== null || resYear !== null) {
    return true;
  }

  return false;
}

/**
 * Checks if citation.source explicitly contradicts the item's institution or body.
 */
function isSourceContradictory(
  citationSource: string | undefined,
  item: JurisprudencePublicEvidenceItem
): boolean {
  if (!citationSource) {
    return false;
  }
  const normSource = normalizeText(citationSource);
  const normInst = normalizeText(item.institutionName);
  const normBody = normalizeText(item.issuingBody);

  if (normSource === normInst || normSource === normBody) {
    return false;
  }

  if (normInst.includes(normSource) || normBody.includes(normSource) || normSource.includes(normInst)) {
    return false;
  }

  const isTcSource = normSource.includes("tribunal constitucional") || /\btc\b/.test(normSource);
  const isPjSource =
    normSource.includes("corte suprema") ||
    normSource.includes("poder judicial") ||
    normSource.includes("corte superior");

  const isTcItem = normInst.includes("tribunal constitucional") || normBody.includes("tribunal constitucional");
  const isPjItem =
    normInst.includes("poder judicial") ||
    normInst.includes("corte suprema") ||
    normBody.includes("corte suprema");

  if (isTcSource && isPjItem && !isTcItem) {
    return true;
  }
  if (isPjSource && isTcItem && !isPjItem) {
    return true;
  }

  const sourceTokens = normSource.split(" ").filter((t) => t.length > 0);
  const instTokens = new Set(normInst.split(" ").filter((t) => t.length > 0));
  const bodyTokens = new Set(normBody.split(" ").filter((t) => t.length > 0));

  const distinctSuffixes = ["a", "b", "c", "d", "1", "2", "3", "primera", "segunda", "tercera"];
  for (const suffix of distinctSuffixes) {
    if (sourceTokens.includes(suffix)) {
      if (!instTokens.has(suffix) && !bodyTokens.has(suffix)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Checks if citation.title is unequivocally contradictory to the item's content (T4).
 */
function isTitleContradictory(
  citationTitle: string,
  item: JurisprudencePublicEvidenceItem
): boolean {
  const normCitTitle = normalizeText(citationTitle);
  const normItemTitle = normalizeText(item.title);
  const normItemCaseTitle = normalizeText(item.caseTitle);
  const normItemMatter = normalizeText(item.matter);

  // 1. Conflicting explicit compound document number with year embedded in title (e.g. Casación 9999-2024)
  const compoundMatch = normCitTitle.match(/(?:^|[^0-9])([0-9]{1,8}-[0-9]{2,4})(?:[^0-9]|$)/);
  if (compoundMatch && compoundMatch[1]) {
    const citCore = compoundMatch[1];
    const caseCore = extractCoreNumberSequence(normalizeIdentifier(item.caseNumber));
    const resCore = item.resolutionNumber
      ? extractCoreNumberSequence(normalizeIdentifier(item.resolutionNumber))
      : null;
    const itemTitleCore = extractCoreNumberSequence(normItemTitle);

    const matchesAny =
      (caseCore && citCore === caseCore) ||
      (resCore && citCore === resCore) ||
      (itemTitleCore && citCore === itemTitleCore);

    if (!matchesAny && (caseCore || resCore)) {
      return true;
    }
  }

  // 2. Conflicting substantive legal matters (e.g. labor/despido vs tributario/arbitrios)
  const isLabor = normCitTitle.includes("despido") || normCitTitle.includes("laboral") || normCitTitle.includes("pesquer");
  const isTax = normCitTitle.includes("tributari") || normCitTitle.includes("arbitrio") || normCitTitle.includes("impuesto");
  const isPenal = normCitTitle.includes("penal") || normCitTitle.includes("delito") || normCitTitle.includes("prision");

  const itemIsLabor = normItemTitle.includes("laboral") || normItemMatter.includes("laboral") || normItemCaseTitle.includes("laboral");
  const itemIsTax = normItemTitle.includes("tributari") || normItemMatter.includes("tributari") || normItemTitle.includes("arbitrio") || normItemMatter.includes("arbitrio");
  const itemIsPenal = normItemTitle.includes("penal") || normItemMatter.includes("penal") || normItemTitle.includes("delito");

  if (isLabor && itemIsTax && !itemIsLabor) {
    return true;
  }
  if (isTax && itemIsLabor && !itemIsTax) {
    return true;
  }
  if (isPenal && (itemIsTax || itemIsLabor) && !itemIsPenal) {
    return true;
  }

  return false;
}

/**
 * Evaluates whether two evidence items sharing the same canonicalSlug are equivalent duplicates or contradictory (R1-C / R3).
 * Incorporates conservative checks for caseNumber, resolutionNumber, institutionName, issuingBody,
 * issuedAt, canonicalPath, and title (tolerating cosmetic differences).
 */
function areEvidenceItemsEquivalent(
  a: JurisprudencePublicEvidenceItem,
  b: JurisprudencePublicEvidenceItem
): boolean {
  if (normalizeIdentifier(a.caseNumber) !== normalizeIdentifier(b.caseNumber)) {
    return false;
  }
  const aRes = a.resolutionNumber ? normalizeIdentifier(a.resolutionNumber) : null;
  const bRes = b.resolutionNumber ? normalizeIdentifier(b.resolutionNumber) : null;
  if (aRes !== bRes) {
    return false;
  }
  if (normalizeText(a.institutionName) !== normalizeText(b.institutionName)) {
    return false;
  }
  if (normalizeText(a.issuingBody) !== normalizeText(b.issuingBody)) {
    return false;
  }
  if (a.issuedAt.slice(0, 10) !== b.issuedAt.slice(0, 10)) {
    return false;
  }
  if (a.canonicalPath.trim().toLowerCase() !== b.canonicalPath.trim().toLowerCase()) {
    return false;
  }
  if (normalizeTitle(a.title) !== normalizeTitle(b.title)) {
    return false;
  }
  return true;
}

/**
 * Compares two equivalent evidence items deterministically (R4 / R4-D1).
 * Defines a strict total ordering across all fields that can affect
 * the resulting provenance DTO, ensuring zero accidental ties for
 * items with divergent DTO representations.
 */
function compareEvidenceItems(
  a: JurisprudencePublicEvidenceItem,
  b: JurisprudencePublicEvidenceItem
): number {
  // 1. Title
  if (a.title !== b.title) {
    return a.title < b.title ? -1 : 1;
  }
  // 2. Canonical Path
  if (a.canonicalPath !== b.canonicalPath) {
    return a.canonicalPath < b.canonicalPath ? -1 : 1;
  }
  // 3. Case Number
  if (a.caseNumber !== b.caseNumber) {
    return a.caseNumber < b.caseNumber ? -1 : 1;
  }
  // 4. Resolution Number
  const resA = a.resolutionNumber ?? "";
  const resB = b.resolutionNumber ?? "";
  if (resA !== resB) {
    return resA < resB ? -1 : 1;
  }
  // 5. Institution Name
  if (a.institutionName !== b.institutionName) {
    return a.institutionName < b.institutionName ? -1 : 1;
  }
  // 6. Issuing Body
  if (a.issuingBody !== b.issuingBody) {
    return a.issuingBody < b.issuingBody ? -1 : 1;
  }
  // 7. Issued At (exact timestamp including time component)
  if (a.issuedAt !== b.issuedAt) {
    return a.issuedAt < b.issuedAt ? -1 : 1;
  }
  // 8. Public Source URL
  const urlA = a.publicSourceUrl ?? "";
  const urlB = b.publicSourceUrl ?? "";
  if (urlA !== urlB) {
    return urlA < urlB ? -1 : 1;
  }

  // Secondary tie-breakers for non-DTO fields to guarantee strict total ordering:
  const caseTitleA = a.caseTitle ?? "";
  const caseTitleB = b.caseTitle ?? "";
  if (caseTitleA !== caseTitleB) {
    return caseTitleA < caseTitleB ? -1 : 1;
  }
  if (a.resolutionType !== b.resolutionType) {
    return a.resolutionType < b.resolutionType ? -1 : 1;
  }
  if (a.matter !== b.matter) {
    return a.matter < b.matter ? -1 : 1;
  }
  const summaryA = a.summary ?? "";
  const summaryB = b.summary ?? "";
  if (summaryA !== summaryB) {
    return summaryA < summaryB ? -1 : 1;
  }
  if (a.sourceName !== b.sourceName) {
    return a.sourceName < b.sourceName ? -1 : 1;
  }
  if (a.retrievedAt !== b.retrievedAt) {
    return a.retrievedAt < b.retrievedAt ? -1 : 1;
  }

  return 0;
}

function selectDeterministicRepresentative(
  a: JurisprudencePublicEvidenceItem,
  b: JurisprudencePublicEvidenceItem
): JurisprudencePublicEvidenceItem {
  return compareEvidenceItems(a, b) <= 0 ? a : b;
}

/**
 * Builds the evidence index, separating clean unique items from contradictory duplicated slugs (R1-C / R3 / R4).
 * Guarantees order-independent fail-closed poisoning of conflicting slugs,
 * and deterministic canonical selection for equivalent duplicates.
 */
function buildEvidenceIndex(evidenceList: readonly JurisprudencePublicEvidenceItem[]): {
  readonly uniqueMap: Map<string, JurisprudencePublicEvidenceItem>;
  readonly conflictedSlugs: Set<string>;
  readonly knownSlugs: Set<string>;
} {
  const uniqueMap = new Map<string, JurisprudencePublicEvidenceItem>();
  const conflictedSlugs = new Set<string>();
  const knownSlugs = new Set<string>();

  // 1. Group items by canonicalSlug
  const slugGroups = new Map<string, JurisprudencePublicEvidenceItem[]>();
  for (const item of evidenceList) {
    if (!item || typeof item.canonicalSlug !== "string") {
      continue;
    }
    const slug = item.canonicalSlug;
    knownSlugs.add(slug);

    const group = slugGroups.get(slug);
    if (!group) {
      slugGroups.set(slug, [item]);
    } else {
      group.push(item);
    }
  }

  // 2. Process each slug group deterministically
  for (const [slug, items] of slugGroups.entries()) {
    if (items.length === 1) {
      uniqueMap.set(slug, items[0]!);
      continue;
    }

    // Check mutual equivalence among all duplicates
    let isGroupEquivalent = true;
    const first = items[0]!;
    for (let i = 1; i < items.length; i++) {
      if (!areEvidenceItemsEquivalent(first, items[i]!)) {
        isGroupEquivalent = false;
        break;
      }
    }

    if (!isGroupEquivalent) {
      // Conflicting duplicates under the same slug: poison slug and fail closed
      conflictedSlugs.add(slug);
    } else {
      // Equivalent duplicates: select deterministic representative
      const winner = items.reduce((best, curr) => selectDeterministicRepresentative(best, curr));
      uniqueMap.set(slug, winner);
    }
  }

  return { uniqueMap, conflictedSlugs, knownSlugs };
}

/**
 * Safely sanitizes an untrusted raw citation object from the provider.
 * Drops ANY unverified or malicious provenance / status fields.
 */
function sanitizeRawCitation(raw: unknown): SanitizedRawCitation | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }

  const record = raw as Record<string, unknown>;

  if (typeof record.title !== "string" || record.title.trim().length === 0) {
    return null;
  }

  const title = record.title.trim().slice(0, 500);

  let documentNumber: string | undefined = undefined;
  if (typeof record.documentNumber === "string" && record.documentNumber.trim().length > 0) {
    documentNumber = record.documentNumber.trim().slice(0, 200);
  }

  let year: number | undefined = undefined;
  if (typeof record.year === "number" && Number.isInteger(record.year)) {
    if (record.year >= 1900 && record.year <= 2100) {
      year = record.year;
    }
  }

  let source: string | undefined = undefined;
  if (typeof record.source === "string" && record.source.trim().length > 0) {
    source = record.source.trim().slice(0, 500);
  }

  let url: string | undefined = undefined;
  if (typeof record.url === "string") {
    const safeUrl = validateSafeUrl(record.url);
    if (safeUrl !== null && safeUrl.length <= 1000) {
      url = safeUrl;
    }
  }

  let excerpt: string | undefined = undefined;
  if (typeof record.excerpt === "string" && record.excerpt.trim().length > 0) {
    excerpt = record.excerpt.trim().slice(0, 2000);
  }

  return {
    title,
    ...(documentNumber !== undefined ? { documentNumber } : {}),
    ...(year !== undefined ? { year } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(excerpt !== undefined ? { excerpt } : {}),
  };
}

/**
 * Builds the immutable provenance DTO from an authentic evidence item.
 */
function buildProvenanceDto(
  item: JurisprudencePublicEvidenceItem
): WorkspaceAssistantJurisprudenceEvidenceDto {
  return {
    canonicalSlug: item.canonicalSlug,
    canonicalPath: item.canonicalPath,
    title: item.title,
    caseNumber: item.caseNumber,
    ...(item.resolutionNumber !== null ? { resolutionNumber: item.resolutionNumber } : {}),
    institutionName: item.institutionName,
    issuingBody: item.issuingBody,
    issuedAt: item.issuedAt,
    ...(item.publicSourceUrl !== null ? { publicSourceUrl: item.publicSourceUrl } : {}),
    sourceKind: "jurisprudencia_public_projection",
    recordFoundInPublicProjection: true,
    passageIndependentlyVerified: false,
    legalClaimSupportedByPassage: false,
  };
}

/**
 * Pure, fail-closed reconciliation engine that correlates provider citations against retrieved evidence.
 *
 * @param rawCitations Untrusted citation candidates from the LLM provider.
 * @param retrievedEvidence Verified evidence items retrieved from the public projection.
 * @param options Optional configuration for allowed canonical origins (R1-B).
 * @returns Reconciled citations preserving order, with stripped authority and conservative provenance matching.
 */
export function reconcileCitationsWithEvidence(
  rawCitations: readonly unknown[],
  retrievedEvidence: readonly JurisprudencePublicEvidenceItem[],
  options?: ReconcileCitationsOptions
): readonly ReconciledWorkspaceAssistantCitation[] {
  if (!Array.isArray(rawCitations) || rawCitations.length === 0) {
    return [];
  }

  // Resolve authorized canonical origins (R1-B)
  const allowedOrigins: ReadonlySet<string> = options?.allowedCanonicalOrigins
    ? new Set(options.allowedCanonicalOrigins.map((o) => o.toLowerCase()))
    : new Set([new URL(siteConfig.url).origin.toLowerCase(), "https://buholex.com"]);

  // Index evidence items, separating clean unique items from conflicted duplicates (R1-C / R3)
  const evidenceList = Array.isArray(retrievedEvidence) ? retrievedEvidence : [];
  const { uniqueMap, conflictedSlugs, knownSlugs } = buildEvidenceIndex(evidenceList);
  const uniqueEvidence = Array.from(uniqueMap.values());

  const results: ReconciledWorkspaceAssistantCitation[] = [];

  for (const rawCitation of rawCitations) {
    const sanitized = sanitizeRawCitation(rawCitation);
    if (!sanitized) {
      continue;
    }

    let matchStatus: JurisprudenceEvidenceMatchStatus = "UNVERIFIED_CLAIM";
    let matchedItem: JurisprudencePublicEvidenceItem | null = null;

    if (evidenceList.length > 0) {
      // Check for alien canonical reference attempt (R1-B / R2 Scenario 8)
      const isAlienCanonicalUrl = hasAlienJurisprudenceUrl(sanitized.url, allowedOrigins);

      // Extract canonical slugs if present
      const slugFromUrl = extractSlugFromCitationUrl(sanitized.url, allowedOrigins);
      const slugFromDoc = extractSlugFromCitationDocNumber(sanitized.documentNumber, knownSlugs);

      if (isAlienCanonicalUrl) {
        // Scenario 8: Alien URL attempts canonical /jurisprudencia/ path.
        // Prohibit fallback by documentNumber; fail closed.
        matchStatus = "UNVERIFIED_CLAIM";
        matchedItem = null;
      } else if (slugFromUrl !== null && slugFromDoc !== null && slugFromUrl !== slugFromDoc) {
        // Scenario 9: URL and documentNumber assert conflicting canonical slugs.
        matchStatus = "UNVERIFIED_CLAIM";
        matchedItem = null;
      } else if (slugFromUrl !== null || slugFromDoc !== null) {
        // Path 1 (R2): Explicit canonical slug declared.
        // It must stand or fall on its canonical correspondence; FALLBACK IS STRICTLY FORBIDDEN (R1-A).
        const explicitSlugCandidate = slugFromUrl ?? slugFromDoc!;
        if (conflictedSlugs.has(explicitSlugCandidate)) {
          // Scenario 10 / R1-C / R3: Poisoned / conflicted slug
          matchStatus = "UNVERIFIED_CLAIM";
          matchedItem = null;
        } else {
          const candidateItem = uniqueMap.get(explicitSlugCandidate);
          if (candidateItem) {
            const hasDocContradiction = isDocumentNumberContradictory(sanitized.documentNumber, candidateItem);
            const hasYearContradiction = isYearContradictory(sanitized.year, candidateItem);
            const hasSourceContradiction = isSourceContradictory(sanitized.source, candidateItem);
            const hasTitleContradiction = isTitleContradictory(sanitized.title, candidateItem);

            if (
              !hasDocContradiction &&
              !hasYearContradiction &&
              !hasSourceContradiction &&
              !hasTitleContradiction
            ) {
              matchStatus = "MATCHED_PUBLIC_RECORD";
              matchedItem = candidateItem;
            } else {
              matchStatus = "UNVERIFIED_CLAIM";
              matchedItem = null;
            }
          } else {
            // Slug is nonexistent in retrieved evidence
            matchStatus = "UNVERIFIED_CLAIM";
            matchedItem = null;
          }
        }
      } else {
        // Path 2 (R2): No canonical slug declared. Try matching by specific resolution identifier (R2).
        if (sanitized.documentNumber && sanitized.documentNumber.length >= 2) {
          // Category A: Exact match with specific resolutionNumber (R2 Rule IV / R4)
          const resolutionMatches = uniqueEvidence.filter((item) => {
            if (conflictedSlugs.has(item.canonicalSlug)) return false;
            if (item.resolutionNumber === null) return false;
            if (!isIdentifierFormatCompatible(sanitized.documentNumber!, item.resolutionNumber, "resolution")) {
              return false;
            }
            if (isYearContradictory(sanitized.year, item)) return false;
            if (isSourceContradictory(sanitized.source, item)) return false;
            if (isTitleContradictory(sanitized.title, item)) return false;
            return true;
          });

          if (resolutionMatches.length === 1) {
            // Unequivocal match with specific resolution identifier
            matchStatus = "MATCHED_PUBLIC_RECORD";
            matchedItem = resolutionMatches[0]!;
          } else if (resolutionMatches.length > 1) {
            // Multiple resolutions match this resolution identifier
            matchStatus = "AMBIGUOUS_MATCH";
            matchedItem = null;
          } else {
            // Category B: Matches general expediente (caseNumber).
            // R2 Rule III: documentNumber = caseNumber does NOT individualize a resolution.
            const caseMatches = uniqueEvidence.filter((item) => {
              if (conflictedSlugs.has(item.canonicalSlug)) return false;
              if (!isIdentifierFormatCompatible(sanitized.documentNumber!, item.caseNumber, "case")) {
                return false;
              }
              if (isYearContradictory(sanitized.year, item)) return false;
              if (isSourceContradictory(sanitized.source, item)) return false;
              if (isTitleContradictory(sanitized.title, item)) return false;
              return true;
            });

            if (caseMatches.length > 1) {
              // Scenario 5: Multiple resolutions under this expediente -> AMBIGUOUS_MATCH
              matchStatus = "AMBIGUOUS_MATCH";
              matchedItem = null;
            } else {
              // Scenario 1, 2, 3: Single caseNumber does not individualize resolution -> UNVERIFIED_CLAIM
              matchStatus = "UNVERIFIED_CLAIM";
              matchedItem = null;
            }
          }
        }
      }
    }

    const reconciled: ReconciledWorkspaceAssistantCitation = {
      title: sanitized.title,
      ...(sanitized.documentNumber !== undefined ? { documentNumber: sanitized.documentNumber } : {}),
      ...(sanitized.year !== undefined ? { year: sanitized.year } : {}),
      ...(sanitized.source !== undefined ? { source: sanitized.source } : {}),
      ...(sanitized.url !== undefined ? { url: sanitized.url } : {}),
      ...(sanitized.excerpt !== undefined ? { excerpt: sanitized.excerpt } : {}),
      evidenceMatchStatus: matchStatus,
      ...(matchedItem ? { provenance: buildProvenanceDto(matchedItem) } : {}),
    };

    results.push(reconciled);
  }

  return results;
}
