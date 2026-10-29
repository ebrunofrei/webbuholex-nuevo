# System Overview

Este documento describe la arquitectura vigente del sistema BúhoLex en el repositorio canónico `C:\Projects\Buholex-rev\WebBuholex` (rama `main`, `HEAD 5763c5a` — `5763c5aeeebbc91a52edca1cd33f03a78000967a`) y su dirección funcional aprobada para el desarrollo del **Espacio Virtual Inteligente (`/app`)** y **Hermes**.

---

## 1. Tecnologías Principales

- **Frontend / Framework**: Next.js 15 (App Router), React 19, TypeScript.
- **Base de Datos y Autoridad de Autorización**: PostgreSQL (alojado en Supabase), estructurado con esquemas y roles de privilegio mínimo (`complaints_private`, `jurisprudence_internal`, `jurisprudence_public`, `hermes_control`, `authorization`, `payments_private`).
- **Proveedores de Autenticación**: **Supabase Auth** (proveedor elegido para evolución) y **Auth0** (conservado por compatibilidad donde corresponda), bajo los contratos tipados `provider: "auth0" | "supabase"` y `AuthenticationProviderKind = "auth0_oidc" | "supabase_auth"`.
- **ORM / Query Builder**: Drizzle ORM.
- **Validación Estructural**: Zod.
- **Analítica Pública**: Vercel Web Analytics (`@vercel/analytics/react`).
- **Testing**: Vitest.

---

## 2. Estado de Despliegue (`HEAD 5763c5a`)

- **Production**: **ACTIVO Y VERIFICADO** desde el commit `5763c5a` (`chore: publish legal document version 1.0`).
  - **Proyecto Vercel**: `webbuholex-nuevo`
  - **Dominio canónico**: `https://www.buholex.com` (`trailingSlash: false`)
  - **Estado verificado**: `Status: Ready` · `Environment: Production` · `Current deployment`
  - **Alcance verificado en Production**: home pública (`/`), `robots.txt`, `sitemap.xml`, Política de Privacidad V1.0 (`/privacidad`), Términos y Condiciones V1.0 (`/terminos`), Aviso de Cookies V1.0 (`/cookies`) —los tres con timestamp congelado `2026-10-28T22:15:28-05:00`—, Libro de Reclamaciones V2 (`/libro-de-reclamaciones`), protección de `/app` y `/admin` (`HTTP 307` redirect hacia `/iniciar-sesion?returnTo=%2Fapp` y `/iniciar-sesion?returnTo=%2Fadmin` con cabecera `X-Robots-Tag: noindex, nofollow, noarchive`), y **Vercel Web Analytics** recibiendo tráfico real (primera verificación operativa observada: `Visitors: 1`, `Page Views: 5` en `/`, `/cookies`, `/libro-de-reclamaciones`, `/privacidad` y `/terminos`, registrada como evidencia de activación operativa y no como métrica permanente).
- **Estado de Evolución de la Plataforma**: **EN DESARROLLO ACTIVO**. El deployment en Production corresponde al corte funcional alcanzado en `5763c5a` y no significa que la plataforma esté terminada. El objetivo prioritario siguiente es completar el **Espacio Virtual Inteligente (`/app`)** y **Hermes** hasta alcanzar un circuito operativo y monetizable completo.

---

## 3. Zonas y Fronteras del Sistema

### 3.1 Zona Pública (`https://www.buholex.com`)
Interfaces accesibles sin autenticación orientadas a adquisición, información institucional, catálogo de servicios y cumplimiento normativo:
- Portada institucional (`/`), Servicios (`/servicios`, `/servicios/[slug]`), Consulta Profesional (`/consulta-profesional`), Nosotros (`/nosotros`), Contacto (`/contacto`), Explorar (`/explorar`) y vista informativa del Asistente (`/asistente`, `/espacio`).
- Superficie de cumplimiento legal (`L1`): Privacidad V1.0 (`/privacidad`), Términos V1.0 (`/terminos`), Cookies V1.0 (`/cookies`) y Libro de Reclamaciones V2 (`/libro-de-reclamaciones` + `POST /api/complaints`).
- Fundamento de crawlability (`SEO-2A`): `robots.txt` (`Allow: /`, `Disallow: /app/, /admin/, /editorial/, /api/, /auth/`) y `sitemap.xml` público.

### 3.2 Área Privada del Cliente (`/app` — Espacio Virtual Inteligente)
- Corresponde al **Espacio Virtual Inteligente** del usuario autenticado y constituye el **principal frente funcional pendiente**.
- Protegida en `middleware.ts` y `app/app/layout.tsx` (`requireWorkspaceSession("/app")`) con redirección `HTTP 307` hacia `/iniciar-sesion?returnTo=%2Fapp` y cabecera `X-Robots-Tag: noindex, nofollow, noarchive`.
- Al `HEAD 5763c5a`, el layout privado (`app/app/layout.tsx`) renderiza el shell autenticado `WorkspaceShell` (`WorkspaceHeader` + `WorkspaceNavigation` alimentado desde `workspaceNavigation` en `data/navigation.ts`), con la siguiente clasificación exacta por ruta bajo `app/app/**`:
  - **Vistas `WorkspacePlaceholder`**: `/app` (`Inicio`), `/app/asistente` (`Asistente`), `/app/proyectos` (`Proyectos`), `/app/jurisprudencia` (`Jurisprudencia asistida`), `/app/documentos` (`Documentos`), `/app/automatizaciones` (`Automatizaciones`), `/app/biblioteca` (`Biblioteca`), `/app/productos` (`Productos`), `/app/servicios` (`Servicios`) y `/app/cuenta` (`Cuenta`).
  - **Rutas server-side de compatibilidad y redirección** (no renderizan `WorkspacePlaceholder`): `/app/reclamos` y `/app/reclamos/[complaintId]` (verifican `authorizeAdminComplaintsRead()` y redirigen a `/admin/reclamos*` o `/app`), y `/app/admin/sandbox/culqi-token` (responde `notFound()` fuera de `preview`/`development`, verifica `authorizeAdminPaymentsWrite()` y redirige a `/admin/sandbox/culqi-token` o `/app`).

### 3.3 Área Interna de Operadores (`/admin` — Backoffice)
- Aislada estrictamente del workspace del cliente (`3cde264`, `8b16999`).
- Protegida mediante sesión autenticada (`requireWorkspaceSession("/admin")`) **más** resolución de elegibilidad de operador en PostgreSQL (`resolveAdminOperatorEligibility` sobre `schema authorization`).
- **Principio inmutable**: una sesión autenticada de cliente nunca equivale a autorización de operador interno; la autoridad central de autorización reside en PostgreSQL, sin depender conceptualmente de `auth.uid()`.

### 3.4 Jurisprudencia (Dos Carriles Diferenciados)
1. **Carril A — Jurisprudencia Pública**: fuente pública/indexable y futuro motor de adquisición SEO (`/jurisprudencia`, `/jurisprudencia/[slug]`). Cuenta con ingesta canónica de producción implementada (`e4bb9fa`, `lib/jurisprudence/jurisprudence-production-ingestion.ts`) y un piloto real ya ingerido en Production (`1417-2005-AA/TC`). La publicación dinámica general y la verificación física completa del workflow institucional de governance/publication runtime mantienen trabajo pendiente.
2. **Carril B — Jurisprudencia dentro de Hermes**: capacidad cognitiva autenticada implementada en `POST /api/jurisprudence/interpret` (sobre slugs de la proyección pública con controles en `hermes_control`) y dirección futura para que Hermes consulte jurisprudencia como herramienta/RAG integrada dentro del Espacio Virtual Inteligente.

### 3.5 Owl y Hermes (Núcleo Cognitivo del Espacio Virtual Inteligente)
- **Estado implementado al `HEAD 5763c5a`**:
  - **Owl**: admisión estructural simulada en `POST /api/owl/admission` (sin LLM real ni persistencia de conversación).
  - **Hermes (`HERMES-PROD-A2` a `A3.1`)**: runtime real de interpretación jurisprudencial autenticada (`POST /api/jurisprudence/interpret`), adaptador OpenAI (`lib/hermes/adapters/openai-hermes-adapter.ts`), orquestador con grounding verbatim y `A1.13B` reference binding, preservación segura de intención (`/jurisprudencia/<slug>?intent=analyze`) y capa de control PostgreSQL `hermes_control` (`0041`–`0043`) con idempotencia por operación, deduplicación activa, leases de concurrencia, techo diario de llamadas y cron reconciliador.
- **Dirección funcional aprobada**:
  - **Hermes NO será simplemente un chatbot ni una página aislada**: será progresivamente el **Sistema Operativo Cognitivo** del Espacio Virtual Inteligente (`/app`).
  - La complejidad técnica quedará detrás de Hermes para que el usuario interactúe principalmente con conversación, proyectos, documentos, conocimiento, jurisprudencia, herramientas, automatizaciones, agentes y futuras capacidades profesionales.
  - Ver detalle y clasificación estricta `EXISTENTE` / `PARCIAL` / `PLANEADO` en [docs/architecture/owl-hermes-architecture.md](owl-hermes-architecture.md).

---

## 4. Principios Arquitectónicos Transversales

- **Separación de Dominio / Aplicación / Infraestructura**: fronteras explícitas entre contratos de dominio, servicios de aplicación y adaptadores PostgreSQL/HTTP.
- **Seguridad y Gobernanza Cognitiva**:
  - `Untrusted content never becomes system policy`
  - `LLM proposes` · `Application verifies` · `Domain decides` · `Guards permit or reject`
  - `LLM citation != verified citation`
- **Feature Switches y Controles Fail-Closed**: las capacidades sensibles del runtime y los límites de ejecución (`hermes_control`, publicación jurisprudencial, autorización de operadores) operan en modo fail-closed ante ausencia de configuración o falta de elegibilidad.
