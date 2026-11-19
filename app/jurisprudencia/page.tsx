import type { Metadata } from "next";
import { createPageMetadata } from "@/lib/metadata";
import { JurisprudencePublicPage } from "@/components/jurisprudence/jurisprudence-public-page";
import { searchJurisprudencePublicAction } from "@/lib/jurisprudence/postgres-jurisprudence-public-actions";
import { isLocalJurisprudenceCatalogEnabled } from "@/lib/jurisprudence/is-local-jurisprudence-catalog-enabled";

export const metadata: Metadata = createPageMetadata(
  "Jurisprudencia",
  "El corpus jurisprudencial se encuentra actualmente en fase de preparación y revisión. Consulta resoluciones incorporadas al catálogo público de BúhoLex.",
  "/jurisprudencia",
);

export default async function JurisprudencePage() {
  const isLocalDemo = isLocalJurisprudenceCatalogEnabled();

  let searchAction = searchJurisprudencePublicAction;

  if (isLocalDemo) {
    const { searchLocalVerifiedJurisprudenceAction } = await import(
      "@/lib/jurisprudence/local-verified-jurisprudence-public-actions"
    );
    searchAction = searchLocalVerifiedJurisprudenceAction;
  }

  return (
    <JurisprudencePublicPage
      searchAction={searchAction}
      isLocalDemo={isLocalDemo}
    />
  );
}
