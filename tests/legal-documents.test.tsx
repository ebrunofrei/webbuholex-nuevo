import { describe, it, expect } from "vitest";
import {
  LEGAL_DOCUMENTS,
  LEGAL_DOCUMENT_VERSIONS,
  LEGAL_DOCUMENT_DRAFTS,
  TERMS_CONDITIONS_V1_1_METADATA,
  getLegalDocument,
  getLegalDocumentVersion,
  getLegalDocumentDrafts,
} from "@/lib/legal/legal-documents";
import { PrivacyPolicyV1 } from "@/lib/legal/privacy/v1";
import { TermsAndConditionsV1 } from "@/lib/legal/terms/v1";
import { TermsAndConditionsV1_1 } from "@/lib/legal/terms/v1_1";
import { CookieNoticeV1 } from "@/lib/legal/cookies/v1";
import TermsPage from "@/app/terminos/page";
import { render, screen } from "@testing-library/react";

const LEGAL_V1_RELEASE_TIMESTAMP = "2026-10-28T22:15:28-05:00";

describe("Registro Central de Documentos Legales", () => {
  it("contiene los tres contratos legales canónicos tipados", () => {
    expect(LEGAL_DOCUMENTS).toHaveProperty("privacy");
    expect(LEGAL_DOCUMENTS).toHaveProperty("terms");
    expect(LEGAL_DOCUMENTS).toHaveProperty("cookies");
  });

  it("mantiene versión 1.0 y estado PUBLISHED para todos los documentos activos", () => {
    expect(LEGAL_DOCUMENTS.privacy.version).toBe("1.0");
    expect(LEGAL_DOCUMENTS.privacy.status).toBe("PUBLISHED");
    expect(LEGAL_DOCUMENTS.terms.version).toBe("1.0");
    expect(LEGAL_DOCUMENTS.terms.status).toBe("PUBLISHED");
    expect(LEGAL_DOCUMENTS.cookies.version).toBe("1.0");
    expect(LEGAL_DOCUMENTS.cookies.status).toBe("PUBLISHED");
  });

  it("mantiene rutas canónicas correctas sin redirects innecesarios", () => {
    expect(LEGAL_DOCUMENTS.privacy.canonicalPath).toBe("/privacidad");
    expect(LEGAL_DOCUMENTS.terms.canonicalPath).toBe("/terminos");
    expect(LEGAL_DOCUMENTS.cookies.canonicalPath).toBe("/cookies");
  });

  it("custodia las fechas oficiales e inmutables del release legal V1.0", () => {
    expect(LEGAL_DOCUMENTS.privacy.version).toBe("1.0");
    expect(LEGAL_DOCUMENTS.privacy.publishedAt).toBe(LEGAL_V1_RELEASE_TIMESTAMP);
    expect(LEGAL_DOCUMENTS.privacy.effectiveAt).toBe(LEGAL_V1_RELEASE_TIMESTAMP);
    expect(LEGAL_DOCUMENTS.privacy.canonicalPath).toBe("/privacidad");

    expect(LEGAL_DOCUMENTS.terms.version).toBe("1.0");
    expect(LEGAL_DOCUMENTS.terms.publishedAt).toBe(LEGAL_V1_RELEASE_TIMESTAMP);
    expect(LEGAL_DOCUMENTS.terms.effectiveAt).toBe(LEGAL_V1_RELEASE_TIMESTAMP);
    expect(LEGAL_DOCUMENTS.terms.canonicalPath).toBe("/terminos");

    expect(LEGAL_DOCUMENTS.cookies.version).toBe("1.0");
    expect(LEGAL_DOCUMENTS.cookies.publishedAt).toBe(LEGAL_V1_RELEASE_TIMESTAMP);
    expect(LEGAL_DOCUMENTS.cookies.effectiveAt).toBe(LEGAL_V1_RELEASE_TIMESTAMP);
    expect(LEGAL_DOCUMENTS.cookies.canonicalPath).toBe("/cookies");
  });

  it("getLegalDocument devuelve el documento solicitado en versión activa 1.0", () => {
    const doc = getLegalDocument("privacy");
    expect(doc.id).toBe("privacy");
    expect(doc.title).toBe("Política de Privacidad y Tratamiento de Datos Personales de BúhoLex");
    expect(doc.version).toBe("1.0");

    const termsDoc = getLegalDocument("terms");
    expect(termsDoc.id).toBe("terms");
    expect(termsDoc.version).toBe("1.0");
    expect(termsDoc.status).toBe("PUBLISHED");
  });
});

describe("Gestión Versionada y Registro de Borradores (Términos V1.1)", () => {
  it("LEGAL_DOCUMENTS.terms.version continúa siendo estrictamente 1.0", () => {
    expect(LEGAL_DOCUMENTS.terms.version).toBe("1.0");
    expect(LEGAL_DOCUMENTS.terms.status).toBe("PUBLISHED");
    expect(LEGAL_DOCUMENTS.terms.publishedAt).toBe(LEGAL_V1_RELEASE_TIMESTAMP);
    expect(LEGAL_DOCUMENTS.terms.effectiveAt).toBe(LEGAL_V1_RELEASE_TIMESTAMP);
  });

  it("V1.1 se encuentra registrada únicamente como borrador (DRAFT) sin fechas de vigencia activas", () => {
    expect(TERMS_CONDITIONS_V1_1_METADATA.id).toBe("terms");
    expect(TERMS_CONDITIONS_V1_1_METADATA.version).toBe("1.1");
    expect(TERMS_CONDITIONS_V1_1_METADATA.status).toBe("DRAFT");
    expect(TERMS_CONDITIONS_V1_1_METADATA.canonicalPath).toBe("/terminos");
    expect(TERMS_CONDITIONS_V1_1_METADATA.publishedAt).toBeNull();
    expect(TERMS_CONDITIONS_V1_1_METADATA.effectiveAt).toBeNull();

    expect(LEGAL_DOCUMENT_VERSIONS.terms["1.0"]).toBe(LEGAL_DOCUMENTS.terms);
    expect(LEGAL_DOCUMENT_VERSIONS.terms["1.1"]).toBe(TERMS_CONDITIONS_V1_1_METADATA);

    const versionDoc = getLegalDocumentVersion("terms", "1.1");
    expect(versionDoc.status).toBe("DRAFT");
    expect(versionDoc.publishedAt).toBeNull();
    expect(versionDoc.effectiveAt).toBeNull();

    const drafts = getLegalDocumentDrafts("terms");
    expect(drafts).toHaveLength(1);
    expect(LEGAL_DOCUMENT_DRAFTS.terms).toBe(drafts);
    const firstDraft = drafts[0];
    expect(firstDraft).toBeDefined();
    if (firstDraft) {
      expect(firstDraft.version).toBe("1.1");
      expect(firstDraft.status).toBe("DRAFT");
    }

    expect(getLegalDocumentDrafts("privacy")).toHaveLength(0);
    expect(getLegalDocumentDrafts("cookies")).toHaveLength(0);
    expect(LEGAL_DOCUMENT_DRAFTS.privacy).toHaveLength(0);
    expect(LEGAL_DOCUMENT_DRAFTS.cookies).toHaveLength(0);
  });
});

describe("Renderizado y Contenido Contractual: V1.0 vs V1.1", () => {
  it("renderiza la Política de Privacidad 1.0 con texto aprobado", () => {
    render(<PrivacyPolicyV1 />);
    expect(screen.getByRole("heading", { name: "1. Identificación del responsable" })).toBeInTheDocument();
    expect(screen.getByText(/EMPRESA CONSTRUCTORA, CONSULTORA, BIENES Y SERVICIOS EN GENERAL JULITA S.A.C./i)).toBeInTheDocument();
    expect(screen.getByText(/20571585902/i)).toBeInTheDocument();
    expect(screen.getAllByText(/eduardo@buholex.com/i)[0]).toBeInTheDocument();
  });

  it("renderiza los Términos y Condiciones 1.0 con texto aprobado histórico", () => {
    const { container } = render(<TermsAndConditionsV1 />);
    expect(screen.getByRole("heading", { name: "1. Identidad, objeto y ámbito de aplicación" })).toBeInTheDocument();
    expect(screen.getAllByText(/Jr. José Gálvez N.° 844, Barranca, Lima, Perú/i)[0]).toBeInTheDocument();

    const indexLink = container.querySelector('a[href="#herramientas-ia"]');
    expect(indexLink).not.toBeNull();
    expect(indexLink?.textContent).toBe("6. Hermes, Búho Analítico e inteligencia artificial");

    const section6Heading = container.querySelector("#herramientas-ia h2");
    expect(section6Heading).not.toBeNull();
    expect(section6Heading?.textContent).toBe("6. Hermes, Búho Analítico e inteligencia artificial");
  });

  it("renderiza el Aviso de Cookies 1.0 con texto aprobado", () => {
    render(<CookieNoticeV1 />);
    expect(screen.getByRole("heading", { name: "1. Objeto" })).toBeInTheDocument();
    expect(screen.getAllByText(/Vercel Web Analytics/i)[0]).toBeInTheDocument();
  });

  it("V1.1 contiene exactamente las dos sustituciones autorizadas en índice y encabezado de cláusula 6", () => {
    const { container } = render(<TermsAndConditionsV1_1 />);

    const indexLink = container.querySelector('a[href="#herramientas-ia"]');
    expect(indexLink).not.toBeNull();
    expect(indexLink?.textContent).toBe("6. Análisis jurisprudencial, MisharuDeep e inteligencia artificial");

    const section6Heading = container.querySelector("#herramientas-ia h2");
    expect(section6Heading).not.toBeNull();
    expect(section6Heading?.textContent).toBe("6. Análisis jurisprudencial, MisharuDeep e inteligencia artificial");

    expect(container.textContent).not.toContain("Hermes, Búho Analítico");
  });

  it("V1.1 mantiene identidad textual absoluta con V1.0 en todas las demás secciones y contenido contractual", () => {
    const { container: containerV1, unmount: unmountV1 } = render(<TermsAndConditionsV1 />);

    // Secciones 1 a 5 y 7 a 24 deben tener exactamente el mismo contenido HTML interno
    const sectionsToCheck = [
      "identidad",
      "descripcion",
      "cuenta",
      "naturaleza",
      "ausencia-relacion",
      "consulta-profesional",
      "libro-reclamaciones",
      "uso-permitido",
      "uso-prohibido",
      "contenido-usuario",
      "propiedad-intelectual",
      "fuentes-juridicas",
      "disponibilidad",
      "servicios-pagados",
      "proveedores",
      "seguridad",
      "suspension",
      "responsabilidad",
      "proteccion-consumidor",
      "proteccion-datos",
      "modificaciones",
      "legislacion",
      "contacto",
    ];

    const v1SectionsHtml = new Map<string, string>();
    for (const sectionId of sectionsToCheck) {
      const secV1 = containerV1.querySelector(`#${sectionId}`);
      expect(secV1).not.toBeNull();
      v1SectionsHtml.set(sectionId, secV1?.innerHTML ?? "");
    }

    const pV1 = Array.from(containerV1.querySelectorAll("#herramientas-ia p")).map((el) => el.textContent);
    const ulV1 = Array.from(containerV1.querySelectorAll("#herramientas-ia ul li")).map((el) => el.textContent);
    const navLinksV1 = Array.from(containerV1.querySelectorAll("nav ol li a"))
      .filter((a) => a.getAttribute("href") !== "#herramientas-ia")
      .map((a) => ({ href: a.getAttribute("href"), text: a.textContent }));

    unmountV1();

    const { container: containerV1_1 } = render(<TermsAndConditionsV1_1 />);

    for (const sectionId of sectionsToCheck) {
      const secV1_1 = containerV1_1.querySelector(`#${sectionId}`);
      expect(secV1_1).not.toBeNull();
      expect(secV1_1?.innerHTML).toBe(v1SectionsHtml.get(sectionId));
    }

    // En la sección 6 (#herramientas-ia), todos los párrafos y listas son idénticos
    const pV1_1 = Array.from(containerV1_1.querySelectorAll("#herramientas-ia p")).map((el) => el.textContent);
    expect(pV1_1).toEqual(pV1);

    const ulV1_1 = Array.from(containerV1_1.querySelectorAll("#herramientas-ia ul li")).map((el) => el.textContent);
    expect(ulV1_1).toEqual(ulV1);

    // En el índice de navegación, todos los demás ítems son idénticos
    const navLinksV1_1 = Array.from(containerV1_1.querySelectorAll("nav ol li a"))
      .filter((a) => a.getAttribute("href") !== "#herramientas-ia")
      .map((a) => ({ href: a.getAttribute("href"), text: a.textContent }));
    expect(navLinksV1_1).toEqual(navLinksV1);

    // Vigencia y trazabilidad de V1.1 refleja el estado borrador sin fechas asignadas
    const vigenciaV1_1 = containerV1_1.querySelector("#vigencia");
    expect(vigenciaV1_1?.textContent).toContain("Versión: 1.1");
    expect(vigenciaV1_1?.textContent).toContain("Fecha de publicación: Pendiente de publicación oficial");
    expect(vigenciaV1_1?.textContent).toContain("Fecha de entrada en vigencia: Pendiente de publicación oficial");
  });

  it("la ruta /terminos renderiza estrictamente V1.0 activa y no el borrador V1.1", () => {
    const { container } = render(<TermsPage />);

    expect(screen.getByText("Versión 1.0")).toBeInTheDocument();
    expect(screen.queryByText("Versión 1.1")).not.toBeInTheDocument();
    expect(screen.queryByText(/Pendiente de publicación/i)).not.toBeInTheDocument();

    const indexLink = container.querySelector('a[href="#herramientas-ia"]');
    expect(indexLink?.textContent).toBe("6. Hermes, Búho Analítico e inteligencia artificial");

    const section6Heading = container.querySelector("#herramientas-ia h2");
    expect(section6Heading?.textContent).toBe("6. Hermes, Búho Analítico e inteligencia artificial");

    expect(container.textContent).not.toContain("MisharuDeep");
  });

  it("no se altera la instantánea legal ni metadatos requeridos por el sistema de reclamaciones", () => {
    const privacy = LEGAL_DOCUMENTS.privacy;
    expect(privacy.version).toBe("1.0");
    expect(privacy.status).toBe("PUBLISHED");
    expect(privacy.publishedAt).toBe(LEGAL_V1_RELEASE_TIMESTAMP);
    expect(privacy.effectiveAt).toBe(LEGAL_V1_RELEASE_TIMESTAMP);
    expect(privacy.canonicalPath).toBe("/privacidad");

    // Verificar que un objeto de contexto legal construido desde el registro canónico preserve exactitud
    const legalContextSnapshot = {
      privacyPolicyVersion: privacy.version,
      privacyPolicyPublishedAt: privacy.publishedAt,
      privacyPolicyEffectiveAt: privacy.effectiveAt,
      privacyPolicyPath: privacy.canonicalPath,
    };

    expect(legalContextSnapshot).toEqual({
      privacyPolicyVersion: "1.0",
      privacyPolicyPublishedAt: "2026-10-28T22:15:28-05:00",
      privacyPolicyEffectiveAt: "2026-10-28T22:15:28-05:00",
      privacyPolicyPath: "/privacidad",
    });
  });
});
