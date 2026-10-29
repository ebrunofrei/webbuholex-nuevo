# Jurisprudence Architecture

Este documento describe la arquitectura efectiva del dominio de Jurisprudencia en `C:\Projects\Buholex-rev\WebBuholex` al `HEAD 5763c5a`, diferenciando claramente los **dos carriles arquitectónicos** de Jurisprudencia: **A. Jurisprudencia Pública** y **B. Jurisprudencia dentro de Hermes**.

---

## 1. Separación Estricta de Carriles

### Carril A — Jurisprudencia Pública (Fuente Oficial y Adquisición SEO)
- **Propósito**: fuente pública/indexable de resoluciones verificadas y futuro motor de adquisición SEO (`/jurisprudencia`, `/jurisprudencia/[slug]`, `/api/jurisprudence/search`).
- **Estado en Production (`HEAD 5763c5a`)**:
  - Existe un **piloto real de jurisprudencia ya ingerido en Production** (`1417-2005-AA/TC` — *Precedente Anicama*, incorporado mediante el pipeline canónico de ingesta de producción en `e4bb9fa`, `lib/jurisprudence/jurisprudence-production-ingestion.ts` y `scripts/jurisprudence-ingest-production.ts`).
  - La apertura de crawlability pública (`SEO-2A`, `591176d`) habilita el rastreo de `/jurisprudencia`, pero **no significa que toda la publicación dinámica institucional esté terminada ni que un catálogo masivo esté ya indexable**.
  - La composición institucional `D3-B6` está disponible y probada en código; permanece pendiente la verificación E2E viva completa del workflow administrativo. El estado actual de programación/activación del cron protegido en Production no ha sido verificado en vivo (`NOT_LIVE_VERIFIED`).

### Carril B — Jurisprudencia dentro de Hermes (Capacidad Cognitiva Autenticada)
- **Propósito**: análisis estructurado y fundamentación jurisprudencial asistida por IA bajo control estricto de citas.
- **Estado implementado al `HEAD 5763c5a` (`HERMES-PROD-A2` a `A3.1`)**:
  - Endpoint autenticado `POST /api/jurisprudence/interpret` que recibe exclusivamente `{ slug }`, resuelve contra la proyección pública (`jurisprudence_public.jurisprudence_published_records` vía `withJurisprudencePublicReadRole`), aplica rate limiting e invoca el runtime guardado de Hermes (`hermes_control` + `JurisprudenceInterpretationOrchestrator` + `OpenAIHermesAdapter`) con verificación de citas verbatim y `A1.13B` reference binding.
  - Entrada de usuario montada en `/jurisprudencia/[slug]` (`components/jurisprudence/jurisprudence-analysis-panel.tsx`) con preservación segura de intención post-login (`?intent=analyze`).
- **Dirección futura en el Espacio Virtual Inteligente (`/app`)**:
  - Dentro de **Hermes V1+**, Hermes podrá consultar jurisprudencia como **herramienta integrada / RAG** en las conversaciones y proyectos del usuario.
  - No debe confundirse esta capacidad cognitiva interna de Hermes con la página pública de jurisprudencia.

---

## 2. Estructura de Datos y Esquemas PostgreSQL

- **`jurisprudence_internal`**: esquema interno para registros canónicos (`jurisprudence_records`), casos editoriales, dossiers de publicación, autorizaciones institucionales, ejecuciones, outbox e idempotencia.
- **`jurisprudence_public`**: esquema de proyección pública (`jurisprudence_published_records`) y limitación de tasa (`jurisprudence_rate_limits`). El acceso de lectura pública e interpretación se ejecuta bajo el rol `jurisprudence_public_read_runtime` en transacciones `repeatable read` / `read only`.
- **PostgreSQL FTS**: `CODE_AVAILABLE` en los repositorios de búsqueda pública.

---

## 3. Pipeline de Ingestión

- **Ingesta institucional / STAGING (`lib/jurisprudence-ingestion-pipeline.ts`)**:
  - Normalización, `preview` en memoria contra `jurisprudenceNewRecordSchema`, validación de `resolutionNumber` nullable (`0029`), confirmación persistente, idempotencia de comando y restricción durable `deduplication_key`.
- **Ingesta canónica de Production (`e4bb9fa` — `lib/jurisprudence/jurisprudence-production-ingestion.ts`)**:
  - Script y servicio transaccional (`scripts/jurisprudence-ingest-production.ts`) con extracción determinista de PDF oficial (`lib/jurisprudence/pdf-text-extractor.ts`), verificación de integridad y registro del piloto real (`1417-2005-AA/TC`) en Production.

---

## 4. Pipeline de Publicación Institucional

- **Publication command**: valida versión fuente y precondiciones; registra durablemente `execution`, `event`, `idempotency` y `outbox` sin escribir directamente en la proyección pública.
- **Outbox & Processor**: procesa mensajes elegibles (individual o por lotes acotados) y materializa la proyección en `jurisprudence_public.jurisprudence_published_records` únicamente cuando se cumplen las barreras de exposición.
- **Governance & Runtime Composition (`D3-B6`)**: `createJurisprudencePublicationExecutionRuntime` integra `EditorialCase`, `PublicationDossier`, `PublicationAuthorization`, `PublicationExecution` y `PublicProjection`. Su código está materializado y probado en suite de tests (`CODE_AVAILABLE` / `TESTED`), permaneciendo pendiente su verificación E2E viva completa del flujo administrativo de publicación dinámica.
