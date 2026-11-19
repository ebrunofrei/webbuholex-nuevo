import type { Metadata } from "next";
import { JurisprudencePublicDetail } from "@/components/jurisprudence/jurisprudence-public-detail";
import { createPageMetadata } from "@/lib/metadata";
import { getJurisprudencePublicBySlugAction } from "@/lib/jurisprudence/postgres-jurisprudence-public-actions";
import { getWorkspaceSession } from "@/lib/auth/session";
import { isLocalJurisprudenceCatalogEnabled } from "@/lib/jurisprudence/is-local-jurisprudence-catalog-enabled";

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ readonly slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  return createPageMetadata(
    "Detalle jurisprudencial",
    "Consulta estructurada de resolución jurisprudencial incorporada al catálogo público de BúhoLex.",
    `/jurisprudencia/${slug}`,
  );
}

export default async function JurisprudenceDetailPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly slug: string }>;
  readonly searchParams?: Promise<{ readonly [key: string]: string | string[] | undefined }>;
}) {
  const { slug } = await params;
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const session = await getWorkspaceSession();
  const isAuthenticated = session.status === "authenticated";

  const isLocalDemo = isLocalJurisprudenceCatalogEnabled();

  let getBySlugAction = getJurisprudencePublicBySlugAction;

  if (isLocalDemo) {
    const { getLocalVerifiedJurisprudenceBySlugAction } = await import(
      "@/lib/jurisprudence/local-verified-jurisprudence-public-actions"
    );
    getBySlugAction = getLocalVerifiedJurisprudenceBySlugAction;
  }

  return (
    <>
      {isLocalDemo ? (
        <aside
          role="note"
          aria-label="Aviso de catálogo de desarrollo"
          style={{
            background: "#f4eadc",
            borderLeft: "4px solid var(--terracotta, #c85a32)",
            borderBottom: "1px solid var(--bl-border, #e5dfd3)",
            color: "var(--bl-ink, #2d2d2d)",
            padding: "12px 24px",
            fontSize: "0.82rem",
            lineHeight: 1.5,
            fontWeight: 600,
          }}
        >
          <strong>MODO DE DESARROLLO LOCAL.</strong> Los resultados corresponden a un
          catálogo de prueba de tres resoluciones y no representan la base
          jurisprudencial completa de BúhoLex.
        </aside>
      ) : null}
      <JurisprudencePublicDetail
        slug={slug}
        getBySlugAction={getBySlugAction}
        isAuthenticated={isAuthenticated}
        {...(resolvedSearchParams !== undefined ? { rawSearchParams: resolvedSearchParams } : {})}
      />
    </>
  );
}
