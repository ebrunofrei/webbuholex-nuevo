export type LegalDocumentId = "privacy" | "terms" | "cookies";

export type LegalDocumentStatus = "PUBLISHED" | "DRAFT";

export interface LegalDocumentMetadata<
  TPath extends string = "/privacidad" | "/terminos" | "/cookies",
  TVersion extends string = "1.0" | "1.1"
> {
  readonly id: LegalDocumentId;
  readonly title: string;
  readonly version: TVersion;
  readonly status: LegalDocumentStatus;
  readonly canonicalPath: TPath;
  /**
   * ISO string de fecha de publicación efectiva.
   * DEPLOYMENT GATE: Debe permanecer null hasta el despliegue efectivo en producción.
   */
  readonly publishedAt: string | null;
  /**
   * ISO string de fecha de entrada en vigencia efectiva.
   * DEPLOYMENT GATE: Debe permanecer null hasta el despliegue efectivo en producción.
   */
  readonly effectiveAt: string | null;
}

export interface LegalDocumentsRegistry {
  readonly privacy: LegalDocumentMetadata<"/privacidad", "1.0">;
  readonly terms: LegalDocumentMetadata<"/terminos", "1.0">;
  readonly cookies: LegalDocumentMetadata<"/cookies", "1.0">;
}

export const LEGAL_DOCUMENTS: LegalDocumentsRegistry = {
  privacy: {
    id: "privacy",
    title: "Política de Privacidad y Tratamiento de Datos Personales de BúhoLex",
    version: "1.0",
    status: "PUBLISHED",
    canonicalPath: "/privacidad",
    publishedAt: "2026-10-28T22:15:28-05:00",
    effectiveAt: "2026-10-28T22:15:28-05:00",
  },
  terms: {
    id: "terms",
    title: "Términos y Condiciones de Uso de BúhoLex",
    version: "1.0",
    status: "PUBLISHED",
    canonicalPath: "/terminos",
    publishedAt: "2026-10-28T22:15:28-05:00",
    effectiveAt: "2026-10-28T22:15:28-05:00",
  },
  cookies: {
    id: "cookies",
    title: "Aviso de Cookies y Tecnologías Similares de BúhoLex",
    version: "1.0",
    status: "PUBLISHED",
    canonicalPath: "/cookies",
    publishedAt: "2026-10-28T22:15:28-05:00",
    effectiveAt: "2026-10-28T22:15:28-05:00",
  },
} as const;

export const TERMS_CONDITIONS_V1_1_METADATA: LegalDocumentMetadata<"/terminos", "1.1"> = {
  id: "terms",
  title: "Términos y Condiciones de Uso de BúhoLex",
  version: "1.1",
  status: "DRAFT",
  canonicalPath: "/terminos",
  publishedAt: null,
  effectiveAt: null,
} as const;

export interface LegalDocumentVersionHistory {
  readonly terms: {
    readonly "1.0": LegalDocumentMetadata<"/terminos", "1.0">;
    readonly "1.1": LegalDocumentMetadata<"/terminos", "1.1">;
  };
  readonly privacy: {
    readonly "1.0": LegalDocumentMetadata<"/privacidad", "1.0">;
  };
  readonly cookies: {
    readonly "1.0": LegalDocumentMetadata<"/cookies", "1.0">;
  };
}

export const LEGAL_DOCUMENT_VERSIONS: LegalDocumentVersionHistory = {
  terms: {
    "1.0": LEGAL_DOCUMENTS.terms,
    "1.1": TERMS_CONDITIONS_V1_1_METADATA,
  },
  privacy: {
    "1.0": LEGAL_DOCUMENTS.privacy,
  },
  cookies: {
    "1.0": LEGAL_DOCUMENTS.cookies,
  },
} as const;

export interface LegalDocumentDraftsRegistry {
  readonly terms: readonly [LegalDocumentMetadata<"/terminos", "1.1">];
  readonly privacy: readonly [];
  readonly cookies: readonly [];
}

export const LEGAL_DOCUMENT_DRAFTS: LegalDocumentDraftsRegistry = {
  terms: [TERMS_CONDITIONS_V1_1_METADATA],
  privacy: [],
  cookies: [],
} as const;

export function getLegalDocument(id: LegalDocumentId): LegalDocumentMetadata {
  return LEGAL_DOCUMENTS[id];
}

export function getLegalDocumentVersion<
  TId extends LegalDocumentId,
  TVer extends keyof LegalDocumentVersionHistory[TId]
>(id: TId, version: TVer): LegalDocumentVersionHistory[TId][TVer] {
  return LEGAL_DOCUMENT_VERSIONS[id][version];
}

export function getLegalDocumentDrafts<TId extends LegalDocumentId>(
  id: TId
): LegalDocumentDraftsRegistry[TId] {
  return LEGAL_DOCUMENT_DRAFTS[id];
}
