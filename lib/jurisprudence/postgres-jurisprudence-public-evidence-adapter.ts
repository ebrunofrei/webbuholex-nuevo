import "server-only";

import { PostgresJurisprudencePublicReadRepository } from "@/lib/jurisprudence/postgres-jurisprudence-public-read-repository";
import {
  jurisprudenceEvidenceQuerySchema,
  validateCanonicalSlug,
  validateSafeUrl,
} from "@/lib/schemas/jurisprudence-evidence";
import type {
  JurisprudenceEvidenceDetailOutcome,
  JurisprudenceEvidenceQuery,
  JurisprudenceEvidenceSearchOutcome,
  JurisprudencePublicEvidenceItem,
  JurisprudencePublicEvidencePort,
  JurisprudencePublicReadRepositoryContract,
} from "@/types/jurisprudence-evidence";
import type {
  JurisprudencePublicSearchItem,
  JurisprudencePublicSearchPage,
  JurisprudencePublicSearchQuery,
} from "@/types/jurisprudence-public-search-gateway";
import type { JurisprudencePublicProjectionDetail } from "@/types/jurisprudence";

export interface PostgresJurisprudencePublicEvidenceAdapterDependencies {
  readonly repository: JurisprudencePublicReadRepositoryContract;
  readonly getNow?: () => Date;
}

/**
 * Standalone read-only evidence retrieval adapter.
 *
 * Connects high-level evidence queries to the PostgreSQL public jurisprudence
 * projection repository (jurisprudence_public.published_records).
 *
 * Invariant:
 * - Read-only: never performs writes or mutations.
 * - Public scope only: cannot access internal records or private workspace documents.
 * - Honest provenance: does NOT claim passage verification or claim substantiation.
 */
export class PostgresJurisprudencePublicEvidenceAdapter implements JurisprudencePublicEvidencePort {
  readonly #repository: JurisprudencePublicReadRepositoryContract;
  readonly #getNow: () => Date;

  constructor(deps?: Partial<PostgresJurisprudencePublicEvidenceAdapterDependencies>) {
    this.#repository = deps?.repository ?? new PostgresJurisprudencePublicReadRepository();
    this.#getNow = deps?.getNow ?? (() => new Date());
  }

  async searchEvidence(rawQuery: JurisprudenceEvidenceQuery): Promise<JurisprudenceEvidenceSearchOutcome> {
    const parseResult = jurisprudenceEvidenceQuerySchema.safeParse(rawQuery);
    if (!parseResult.success) {
      const firstIssue = parseResult.error.issues[0];
      const errorMessage = firstIssue ? firstIssue.message : "Criterios de consulta inválidos.";
      return {
        status: "invalid_query",
        error: errorMessage,
      };
    }

    const validatedQuery = parseResult.data;
    const searchQuery: JurisprudencePublicSearchQuery = {
      ...(validatedQuery.text !== undefined ? { text: validatedQuery.text } : {}),
      filters: validatedQuery.filters ?? {},
      sort: validatedQuery.sort ?? "relevance",
      page: 1,
      pageSize: validatedQuery.maxResults ?? 5,
    };

    let page: JurisprudencePublicSearchPage;
    try {
      page = await this.#repository.search(searchQuery);
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      return {
        status: "read_unavailable",
        error: "No fue posible consultar la proyección pública de jurisprudencia.",
        cause,
      };
    }

    const nowIso = this.#getNow().toISOString();

    if (page.total === 0 && page.items.length === 0) {
      return {
        status: "empty",
        items: [],
        totalMatched: 0,
        retrievedAt: nowIso,
      };
    }

    if (page.total === 0 || page.items.length === 0 || page.total < page.items.length) {
      return {
        status: "read_unavailable",
        error: "La proyección pública retornó metadatos de paginación contradictorios.",
        cause: `inconsistent_pagination_metadata: total=${page.total}, itemsCount=${page.items.length}`,
      };
    }

    const mappedItems: JurisprudencePublicEvidenceItem[] = [];
    for (const item of page.items) {
      const slugValidation = validateCanonicalSlug(item.slug);
      if (!slugValidation.success) {
        return {
          status: "read_unavailable",
          error: "La proyección pública retornó un registro con identificador canónico (slug) inválido.",
          cause: `invalid_projection_slug: ${item.slug}`,
        };
      }

      mappedItems.push(this.#mapSearchItemToEvidence(item, slugValidation.slug, nowIso));
    }

    return {
      status: "success",
      items: mappedItems,
      totalMatched: page.total,
      retrievedAt: nowIso,
    };
  }

  async getEvidenceBySlug(slug: string): Promise<JurisprudenceEvidenceDetailOutcome> {
    const slugValidation = validateCanonicalSlug(slug);
    if (!slugValidation.success) {
      return {
        status: "invalid_slug",
        error: slugValidation.error,
      };
    }

    const validSlug = slugValidation.slug;
    const nowIso = this.#getNow().toISOString();

    let detail: JurisprudencePublicProjectionDetail | null;
    try {
      detail = await this.#repository.getBySlug(validSlug);
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      return {
        status: "read_unavailable",
        error: "No fue posible recuperar el detalle del registro público de jurisprudencia.",
        cause,
      };
    }

    if (!detail) {
      return {
        status: "not_found",
        slug: validSlug,
        retrievedAt: nowIso,
      };
    }

    // Validate the slug returned by repository.getBySlug()
    const returnedSlugValidation = validateCanonicalSlug(detail.slug);
    if (!returnedSlugValidation.success) {
      return {
        status: "read_unavailable",
        error: "El registro de jurisprudencia recuperado contiene un identificador canónico (slug) inválido.",
        cause: `invalid_projection_slug: ${detail.slug}`,
      };
    }

    // Ensure the returned slug matches the canonical requested slug
    if (returnedSlugValidation.slug !== validSlug) {
      return {
        status: "read_unavailable",
        error: "El registro recuperado no coincide con el identificador canónico solicitado.",
        cause: `slug_mismatch: requested=${validSlug}, returned=${returnedSlugValidation.slug}`,
      };
    }

    const item = this.#mapProjectionDetailToEvidence(detail, validSlug, nowIso);

    return {
      status: "success",
      item,
      retrievedAt: nowIso,
    };
  }

  #mapSearchItemToEvidence(
    item: JurisprudencePublicSearchItem,
    validSlug: string,
    nowIso: string
  ): JurisprudencePublicEvidenceItem {
    const canonicalPath = `/jurisprudencia/${validSlug}`;

    const trimmedSummary = item.summary.trim();
    const resolutionNumber =
      item.resolutionNumber !== null && item.resolutionNumber.trim().length > 0
        ? item.resolutionNumber.trim()
        : null;

    return {
      canonicalSlug: validSlug,
      canonicalPath,
      title: item.title,
      caseTitle: item.caseTitle,
      caseNumber: item.caseNumber,
      resolutionNumber,
      resolutionType: item.resolutionType,
      institutionName: item.institutionName,
      issuingBody: item.issuingBody,
      matter: item.matter,
      issuedAt: item.issuedAt,
      summary: trimmedSummary.length > 0 ? trimmedSummary : null,
      sourceName: item.sourceName,
      publicSourceUrl: null,
      retrievedAt: nowIso,
      provenance: {
        sourceKind: "jurisprudencia_public_projection",
        recordFoundInPublicProjection: true,
        passageIndependentlyVerified: false,
        legalClaimSupportedByPassage: false,
      },
    };
  }

  #mapProjectionDetailToEvidence(
    detail: JurisprudencePublicProjectionDetail,
    validSlug: string,
    nowIso: string
  ): JurisprudencePublicEvidenceItem {
    const canonicalPath = `/jurisprudencia/${validSlug}`;
    const safePdfUrl = validateSafeUrl(detail.officialPdfUrl);
    const safeHtmlUrl = validateSafeUrl(detail.officialHtmlUrl);
    const publicSourceUrl = safePdfUrl ?? safeHtmlUrl;

    const summary =
      detail.summary !== null && detail.summary.trim().length > 0
        ? detail.summary.trim()
        : null;

    const resolutionNumber =
      detail.resolutionNumber !== null && detail.resolutionNumber.trim().length > 0
        ? detail.resolutionNumber.trim()
        : null;

    return {
      canonicalSlug: validSlug,
      canonicalPath,
      title: detail.title,
      caseTitle: detail.caseTitle,
      caseNumber: detail.caseNumber,
      resolutionNumber,
      resolutionType: detail.resolutionType,
      institutionName: detail.institutionName,
      issuingBody: detail.issuingBody,
      matter: detail.matter,
      issuedAt: detail.issuedAt,
      summary,
      sourceName: detail.sourceName,
      publicSourceUrl,
      retrievedAt: nowIso,
      provenance: {
        sourceKind: "jurisprudencia_public_projection",
        recordFoundInPublicProjection: true,
        passageIndependentlyVerified: false,
        legalClaimSupportedByPassage: false,
      },
    };
  }
}
