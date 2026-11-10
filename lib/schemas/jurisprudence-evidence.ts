import { z } from "zod";
import { jurisprudencePublicSlugSchema } from "@/lib/schemas/jurisprudence-public-search-gateway";
import type {
  JurisprudenceEvidenceQuery,
  JurisprudenceEvidenceQueryFilters,
} from "@/types/jurisprudence-evidence";

const optionalFilterText = z.string().trim().min(1).max(240).optional();
const optionalIsoDate = z.string().date().optional();

export const jurisprudenceEvidenceFiltersSchema = z
  .object({
    caseNumber: optionalFilterText,
    resolutionNumber: optionalFilterText,
    institutionName: optionalFilterText,
    issuingBody: optionalFilterText,
    matter: optionalFilterText,
    resolutionType: optionalFilterText,
    issuedFrom: optionalIsoDate,
    issuedTo: optionalIsoDate,
  })
  .strict()
  .transform((v): JurisprudenceEvidenceQueryFilters => ({
    ...(v.caseNumber !== undefined ? { caseNumber: v.caseNumber } : {}),
    ...(v.resolutionNumber !== undefined ? { resolutionNumber: v.resolutionNumber } : {}),
    ...(v.institutionName !== undefined ? { institutionName: v.institutionName } : {}),
    ...(v.issuingBody !== undefined ? { issuingBody: v.issuingBody } : {}),
    ...(v.matter !== undefined ? { matter: v.matter } : {}),
    ...(v.resolutionType !== undefined ? { resolutionType: v.resolutionType } : {}),
    ...(v.issuedFrom !== undefined ? { issuedFrom: v.issuedFrom } : {}),
    ...(v.issuedTo !== undefined ? { issuedTo: v.issuedTo } : {}),
  }));

export const jurisprudenceEvidenceQuerySchema = z
  .object({
    text: z.string().trim().min(2).max(160).optional(),
    filters: jurisprudenceEvidenceFiltersSchema.optional(),
    sort: z.enum(["relevance", "issued_desc", "issued_asc", "title_asc"]).optional(),
    maxResults: z.number().int().min(1).max(20).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.filters?.issuedFrom && data.filters?.issuedTo && data.filters.issuedFrom > data.filters.issuedTo) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["filters", "issuedTo"],
        message: "La fecha hasta debe ser igual o posterior a la fecha desde.",
      });
    }

    const hasText = data.text !== undefined && data.text.length >= 2;
    const filterKeys = data.filters ? Object.keys(data.filters) : [];
    const hasAnyFilter = filterKeys.length > 0;

    if (!hasText && !hasAnyFilter) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["text"],
        message: "Debe especificar al menos un criterio de búsqueda (texto o filtro).",
      });
    }
  })
  .transform((v): JurisprudenceEvidenceQuery => ({
    ...(v.text !== undefined ? { text: v.text } : {}),
    ...(v.filters !== undefined ? { filters: v.filters } : {}),
    ...(v.sort !== undefined ? { sort: v.sort } : {}),
    ...(v.maxResults !== undefined ? { maxResults: v.maxResults } : {}),
  }));

/**
 * Validates a canonical slug against the public projection slug rules.
 */
export function validateCanonicalSlug(slug: string): { success: true; slug: string } | { success: false; error: string } {
  const result = jurisprudencePublicSlugSchema.safeParse(slug);
  if (result.success) {
    return { success: true, slug: result.data };
  }
  return { success: false, error: "El slug especificado tiene un formato inválido." };
}

/**
 * Validates an external URL strictly accepting absolute http: and https: protocols up to 1024 characters.
 *
 * Rejects:
 * - javascript:
 * - data:
 * - file:
 * - protocol-relative URLs (e.g. //...)
 * - malformed URLs
 * - URLs exceeding 1024 characters
 * - embedded ASCII whitespace and controls (0x00-0x1F, whitespace \s)
 * - ASCII DEL character (0x7F)
 *
 * Preserves valid absolute HTTP and HTTPS URLs.
 * Note: A valid URL is NOT proof of document authenticity or verified origin.
 */
export function validateSafeUrl(url: string | null | undefined): string | null {
  if (url === null || url === undefined) {
    return null;
  }
  if (typeof url !== "string") {
    return null;
  }
  // Reject ASCII controls (0x00-0x1F) and ASCII DEL (0x7F) anywhere in input
  if (/[\x00-\x1F\x7F]/.test(url)) {
    return null;
  }
  const trimmed = url.trim();
  if (trimmed.length === 0 || trimmed.length > 1024) {
    return null;
  }
  // Reject protocol-relative URLs (e.g. //example.com/foo)
  if (trimmed.startsWith("//")) {
    return null;
  }
  // Reject embedded ASCII whitespace
  if (/\s/.test(trimmed)) {
    return null;
  }
  // Must strictly start with http:// or https:// (case-insensitive)
  if (!/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (!parsed.hostname || parsed.hostname.length === 0) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}
