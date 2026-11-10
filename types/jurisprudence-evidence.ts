import type {
  JurisprudencePublicSearchPage,
  JurisprudencePublicSearchQuery,
  JurisprudencePublicSearchSort,
} from "@/types/jurisprudence-public-search-gateway";
import type { JurisprudencePublicProjectionDetail } from "@/types/jurisprudence";

/**
 * Honest, non-fabricated provenance indicators.
 *
 * Explicitly separates:
 * 1. Existence of published record in public projection.
 * 2. Independent verification of specific passages (NOT performed in E1).
 * 3. Substantiation of conversational/legal claims (NOT performed in E1).
 */
export interface JurisprudencePublicEvidenceProvenance {
  readonly sourceKind: "jurisprudencia_public_projection";
  readonly recordFoundInPublicProjection: true;
  readonly passageIndependentlyVerified: false;
  readonly legalClaimSupportedByPassage: false;
}

/**
 * Normalized evidence item retrieved strictly from the public projection.
 */
export interface JurisprudencePublicEvidenceItem {
  readonly canonicalSlug: string;
  readonly canonicalPath: string;
  readonly title: string;
  readonly caseTitle: string;
  readonly caseNumber: string;
  readonly resolutionNumber: string | null;
  readonly resolutionType: string;
  readonly institutionName: string;
  readonly issuingBody: string;
  readonly matter: string;
  readonly issuedAt: string;
  readonly summary: string | null;
  readonly sourceName: string;
  readonly publicSourceUrl: string | null;
  readonly retrievedAt: string;
  readonly provenance: JurisprudencePublicEvidenceProvenance;
}

/**
 * Query filters supported by the evidence retrieval adapter.
 */
export interface JurisprudenceEvidenceQueryFilters {
  readonly caseNumber?: string;
  readonly resolutionNumber?: string;
  readonly institutionName?: string;
  readonly issuingBody?: string;
  readonly matter?: string;
  readonly resolutionType?: string;
  readonly issuedFrom?: string;
  readonly issuedTo?: string;
}

/**
 * Bounded query input for evidence retrieval.
 */
export interface JurisprudenceEvidenceQuery {
  readonly text?: string;
  readonly filters?: JurisprudenceEvidenceQueryFilters;
  readonly sort?: JurisprudencePublicSearchSort;
  readonly maxResults?: number;
}

/**
 * Explicit, typed outcomes for evidence search queries.
 */
export type JurisprudenceEvidenceSearchOutcome =
  | {
      readonly status: "success";
      readonly items: readonly JurisprudencePublicEvidenceItem[];
      readonly totalMatched: number;
      readonly retrievedAt: string;
    }
  | {
      readonly status: "empty";
      readonly items: readonly [];
      readonly totalMatched: 0;
      readonly retrievedAt: string;
    }
  | {
      readonly status: "invalid_query";
      readonly error: string;
    }
  | {
      readonly status: "read_unavailable";
      readonly error: string;
      readonly cause?: string;
    };

/**
 * Explicit, typed outcomes for single evidence record lookup by slug.
 */
export type JurisprudenceEvidenceDetailOutcome =
  | {
      readonly status: "success";
      readonly item: JurisprudencePublicEvidenceItem;
      readonly retrievedAt: string;
    }
  | {
      readonly status: "not_found";
      readonly slug: string;
      readonly retrievedAt: string;
    }
  | {
      readonly status: "invalid_slug";
      readonly error: string;
    }
  | {
      readonly status: "read_unavailable";
      readonly error: string;
      readonly cause?: string;
    };

/**
 * Structural contract for underlying public read repository.
 * Matches PostgresJurisprudencePublicReadRepository methods.
 */
export interface JurisprudencePublicReadRepositoryContract {
  search(query: JurisprudencePublicSearchQuery): Promise<JurisprudencePublicSearchPage>;
  getBySlug(slug: string): Promise<JurisprudencePublicProjectionDetail | null>;
}

/**
 * Port contract for standalone read-only jurisprudence evidence retrieval.
 */
export interface JurisprudencePublicEvidencePort {
  searchEvidence(query: JurisprudenceEvidenceQuery): Promise<JurisprudenceEvidenceSearchOutcome>;
  getEvidenceBySlug(slug: string): Promise<JurisprudenceEvidenceDetailOutcome>;
}
