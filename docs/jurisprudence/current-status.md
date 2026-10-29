# Estado Actual de Jurisprudencia (Handoff Reconciliado al `HEAD 5763c5a`)

Este documento registra el estado real del dominio de Jurisprudencia al `HEAD 5763c5a` en `C:\Projects\Buholex-rev\WebBuholex`, distinguiendo el carril de **Jurisprudencia Pública** del carril de **Jurisprudencia dentro de Hermes**.

---

## 1. Resumen Ejecutivo de los Dos Carriles

### A. Jurisprudencia Pública (Fuente Pública / Adquisición SEO)
- **Superficie pública y estado SEO en Production (`https://www.buholex.com`, tras `SEO-2A` `591176d`)**:
  - El hub público de jurisprudencia `/jurisprudencia` es rastreable (`Allow: /` en `robots.txt`, sin bloqueo `noindex`) y está incluido en el `sitemap.xml` actual (`app/sitemap.ts`).
  - Las rutas de detalle `/jurisprudencia/[slug]` existen públicamente y no están sujetas al antiguo bloqueo global `noindex`, pero las URLs dinámicas individuales de jurisprudencia aún no son emitidas por el `sitemap.xml` actual; su tratamiento completo de SEO/indexación dinámica permanece pendiente.
- **Piloto real ingerido en Production (`e4bb9fa`)**: se implementó el pipeline de ingesta canónica de producción (`lib/jurisprudence/jurisprudence-production-ingestion.ts`, `scripts/jurisprudence-ingest-production.ts`) y se ingirió un piloto real de jurisprudencia en Production (`1417-2005-AA/TC`, `data/jurisprudence/records/1417-2005-AA-TC.json`).
- **Trabajo pendiente en publicación dinámica / governance**: la existencia del piloto ingerido y la apertura de crawlability pública **no significan que toda la publicación dinámica institucional esté terminada**. El runtime institucional completo `createJurisprudencePublicationExecutionRuntime` (`D3-B6`: editorial → dossier → authorization → execution → outbox/processor) está implementado y testeado en código (`CODE_AVAILABLE` / `TESTED`), pero mantiene pendiente su verificación operativa E2E viva completa.

### B. Jurisprudencia dentro de Hermes (Análisis Asistido y Futuro Tool/RAG)
- **Implementado y verificado en código (`HERMES-PROD-A2` a `A3.1`)**:
  - Endpoint `POST /api/jurisprudence/interpret` (`app/api/jurisprudence/interpret/route.ts`, `lib/jurisprudence/jurisprudence-interpret-http-handler.ts`);
  - Resolución exclusiva por slug público (`lib/jurisprudence/jurisprudence-public-slug-resolver.ts`);
  - Panel de análisis en `/jurisprudencia/[slug]` (`components/jurisprudence/jurisprudence-analysis-panel.tsx`, `7b1b318`);
  - Capa de control en PostgreSQL (`hermes_control`, migraciones `0041`–`0043`) y cron de reconciliación (`/api/internal/cron/hermes-reconciliation`, `c6a32a3`).
- **Dirección futura en el Espacio Virtual Inteligente (`/app`)**:
  - Hermes podrá consultar jurisprudencia como **herramienta/RAG integrada** dentro de las conversaciones y proyectos del usuario en `/app` (no confundir con la página pública `/jurisprudencia`).

---

## 2. Fases y Hitos Reconciliados de Jurisprudencia

| Fase / Hito | Estado | Detalle |
| :--- | :--- | :--- |
| `J1-E`, `J1-F`, `J1-G.1` a `J1-G.8` | `CLOSED` | Fundamentos de dominio, persistencia, outbox, processor y runtime freeze inicial. |
| `J2-A.2G`, `J2-A.2J`, `J2-A.2K-F2` | `CLOSED` | Texto privado pre-publicación, `resolutionNumber` nullable y validación exacta de preview. |
| `J2-A.3` | `CLOSED` | Persistencia física controlada en STAGING de tres pilotos iniciales (`00001-2010-PI/TC`, `00005-2010-PI/TC`, `00002-2010-PI/TC`). |
| `J2-WEB-HYGIENE-A1` | `CLOSED / VERIFIED` | Saneamiento de fixtures sintéticos en STAGING. |
| `J2-WEB-PROVENANCE-P1 / D1 / D2` | `CLOSED` | Contratos y validación de URLs oficiales (`officialHtmlUrl`, `officialPdfUrl`, migración `0030`). |
| `D3-B6` Runtime Composition | `CLOSED (CODE & TESTS)` | `createJurisprudencePublicationExecutionRuntime` (`850d0a9`); pendiente verificación E2E viva completa del workflow administrativo. |
| `HERMES-PROD-A2` a `A3.1` | `CLOSED (CODE & TESTS)` | Interpretación jurisprudencial autenticada por slug público, UI en `/jurisprudencia/[slug]` y controles `hermes_control`. |
| **Canonical Production Ingestion (`e4bb9fa`)** | `CLOSED / INGERIDO EN PROD` | Ingesta canónica de producción implementada y piloto real `1417-2005-AA/TC` ingerido en Production. |

---

## 3. Migraciones Relacionadas con Jurisprudencia y Hermes

Migraciones verificadas físicamente en `database/migrations/`:

| Migración | Dominio | PROPÓSITO |
| :--- | :--- | :--- |
| `0018` a `0027` | `JURISPRUDENCE` | Esquemas `jurisprudence_internal` y `jurisprudence_public`, roles de lectura/escritura, ejecución, outbox y barrera de proyección. |
| `0028_...linkage.sql` | `JURISPRUDENCE` | Enlace de recuperación de outbox. |
| `0029_...nullable.sql` | `JURISPRUDENCE` | `resolution_number` nullable en modelo canónico. |
| `0030_...urls.sql` | `JURISPRUDENCE` | URLs oficiales (`official_html_url`, `official_pdf_url`). |
| `0031_...foundation.sql` | `JURISPRUDENCE` | Tablas de workflow editorial, dossier y autorización de publicación. |
| `0032_...persistence.sql` | `JURISPRUDENCE` | Persistencia de asignación de roles jurisprudenciales. |
| `0038_jurisprudence_source_binding_fk.sql` | `JURISPRUDENCE` | Integridad referencial de source binding. |
| `0039_jurisprudence_interpretation_rate_limiter.sql` | `JURISPRUDENCE / HERMES` | Tabla `jurisprudence_public.jurisprudence_rate_limits`. |
| `0040_jurisprudence_interpretation_read_security.sql` | `JURISPRUDENCE / HERMES` | Permisos de lectura para interpretación jurisprudencial. |
| `0041` a `0043` | `HERMES_CONTROL / AUTH` | Esquema `hermes_control`, privilegios de advisory lock y soporte de proveedor `supabase` en identidades/autorización. |
