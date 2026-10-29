# Security Boundaries

Este documento define las fronteras de seguridad, autenticación, autorización, protección SEO de rutas privadas y controles cognitivos vigentes en `C:\Projects\Buholex-rev\WebBuholex` al `HEAD 5763c5a`.

---

## 1. Principios Inmutables de Confianza y Contexto Cognitivo

- `Correlation ID != authorization`
- `Correlation ID != user isolation`
- `Correlation ID != tenant isolation`
- `User text = untrusted data`
- `Retrieved jurisprudence = untrusted model context`
- `Retrieved documents = untrusted model context`
- `Untrusted content never becomes system policy`
- `robots.txt != security mechanism`
- `Authenticated customer session != internal operator authorization`

---

## 2. Autenticación, Autorización y Separación de Áreas (`/app` vs `/admin`)

### 2.1 Proveedores de Identidad
- **Decisión arquitectónica vigente**: **Supabase Auth** es el proveedor elegido para la evolución de la plataforma (`f22c138`), mientras que **Auth0** permanece soportado por compatibilidad donde corresponda.
- **Tipos conceptuales en código**:
  - Sesión de workspace (`types/auth.ts`): `provider: "auth0" | "supabase" | null`
  - Configuración de autenticación (`types/authentication-configuration.ts`): `AuthenticationProviderKind = "auth0_oidc" | "supabase_auth"`

### 2.2 Autoridad de Autorización en PostgreSQL
- **PostgreSQL (`schema authorization`) continúa siendo la autoridad central de autorización** (`database/schema/authorization.ts`, `lib/authorization/authorization-resolver.ts`).
- **Prohibición de acoplamiento a `auth.uid()`**: no se introduce dependencia conceptual de `auth.uid()` (ni de políticas RLS acopladas implícitamente al JWT del proveedor) como mecanismo central de autorización institucional. La resolución de operadores, capacidades (`complaints:read`, `complaints:respond`, etc.) y roles jurisprudenciales ocurre en el servidor contra PostgreSQL mediante roles de base de datos dedicados (`SET LOCAL ROLE ...`).

### 2.3 Separación Estricta entre Área Cliente (`/app`) y Área Interna (`/admin`)
- **Área cliente (`/app` — Espacio Virtual Inteligente)**:
  - Protegida por `middleware.ts` y `app/app/layout.tsx` (`requireWorkspaceSession("/app")`).
  - Requiere sesión autenticada válida; no exige ni concede permisos de operador interno (`8b16999`).
- **Área interna (`/admin` — Backoffice de Operadores)**:
  - Aislada en su propio árbol de rutas y layout (`app/admin/layout.tsx`, `3cde264`).
  - Exige primero sesión autenticada (`requireWorkspaceSession("/admin")`) y acto seguido verifica elegibilidad de operador activo y capacidades en PostgreSQL (`resolveAdminOperatorEligibility`). Si un usuario autenticado carece de autorización de operador, es redirigido fuera de `/admin`.

---

## 3. Frontera de Crawlability Pública y Protección de Rutas Privadas (`SEO-2A`)

El hito `SEO-2A` (`591176d`, verificado en Production en `https://www.buholex.com`) corrigió el bloqueo global de indexación previo y estableció las siguientes reglas:

- **`robots.txt` (`app/robots.ts`)**:
  - `Allow: /`
  - `Disallow`: `/app/`, `/admin/`, `/editorial/`, `/api/`, `/auth/`
  - `Host`: `https://www.buholex.com`
  - `Sitemap`: `https://www.buholex.com/sitemap.xml`
- **Cabeceras de no-indexación en rutas privadas (`middleware.ts` y layouts privados)**:
  - Toda respuesta en `/app`, `/admin`, `/editorial`, `/api` y `/auth` incluye `X-Robots-Tag: noindex, nofollow, noarchive`.
- **Verificación física en Production (`5763c5a`)**:
  - `GET /app` → `HTTP 307` redirect a `/iniciar-sesion?returnTo=%2Fapp` con `X-Robots-Tag: noindex, nofollow, noarchive`.
  - `GET /admin` → `HTTP 307` redirect a `/iniciar-sesion?returnTo=%2Fadmin` con `X-Robots-Tag: noindex, nofollow, noarchive`.
- **Invariante de seguridad**: `robots.txt` optimiza exclusivamente el presupuesto de rastreo (*crawl budget*) y **nunca debe documentarse ni tratarse como mecanismo de seguridad**. La seguridad real de `/app`, `/admin` y `/api` depende de los guards de autenticación y autorización server-side.

---

## 4. Estado de Controles de Seguridad en el Runtime Actual

| Vector / Superficie | Estado al `HEAD 5763c5a` | Descripción y Evidencia en Código |
| :--- | :--- | :--- |
| **SQL injection** | `CURRENT_CONTROL` | Consultas parametrizadas con Drizzle ORM y cambios de rol transaccionales (`SET LOCAL ROLE ...`) fail-closed en `database/roles.ts`. |
| **XSS** | `CURRENT_CONTROL` | Escape estándar de React; JSON-LD en `app/layout.tsx` escapa `<` (`\u003c`); recibo HTML de reclamos (`lib/complaints/complaint-receipt.ts`) aplica escape HTML estricto. |
| **Open Redirect en Login (`returnTo`)** | `CURRENT_CONTROL` | `sanitizeSafeReturnTo` (`lib/auth/return-to.ts`) autoriza únicamente `/app`, `/app/*`, `/admin`, `/admin/*` y `/jurisprudencia/<slug>?intent=analyze`, fallando cerrado a `/app`. |
| **Autenticación y Autorización HTTP en Hermes** | `CURRENT_CONTROL` | `POST /api/jurisprudence/interpret` verifica `WorkspaceSession` autenticada antes de leer el body, validar origen, resolver el slug público o consumir rate limit (`lib/jurisprudence/jurisprudence-interpret-http-handler.ts`). |
| **Aislamiento de Identificadores Canónicos** | `CURRENT_CONTROL` | El endpoint público de interpretación acepta exclusivamente `{ slug }` y resuelve solo contra `jurisprudence_public.jurisprudence_published_records`; nunca expone `recordId` ni `recordVersion`. |
| **Rate Limiting y Control de Costos/Concurrencia en Hermes** | `CURRENT_CONTROL` | Rate limit por sujeto (IP con HMAC-SHA256, sin guardar IP en texto plano) y global (`PostgresJurisprudenceRateLimiter`), más capa `hermes_control` (idempotencia por operación, deduplicación activa, leases con `pg_advisory_xact_lock`, techo diario UTC y cuotas por período). |
| **Grounding y Citas Alucinadas (`Hallucinated citations`)** | `CURRENT_CONTROL` (Jurisprudencia) | `JurisprudenceInterpretationOrchestrator` exige que toda cita de soporte sea subcadena exacta (tras normalización de espacios) del texto canónico y aplica `A1.13B` word-boundary numeric anchor binding. En Owl general (`/api/owl/admission`) continúa simulado. |
| **Protección de Secretos y Diagnósticos** | `CURRENT_CONTROL` | `OPENAI_API_KEY` y secretos HMAC se resuelven únicamente server-side; los logs de diagnóstico de Hermes emiten eventos estructurados sin filtrar prompts, políticas ni claves. |
| **Privacidad en Libro de Reclamaciones V2** | `CURRENT_CONTROL` | No captura IP ni User-Agent; `idempotencyKey` hasheada con HMAC separada de la credencial de acceso (`privateToken`); `legalContext` inmutable dentro del snapshot canónico (`lib/complaints/create-complaint.ts`). |
| **Body Size Limits** | `CURRENT_CONTROL` | `POST /api/jurisprudence/interpret` limita el body a 2048 bytes y el texto canónico fuente a 100,000 caracteres; `POST /api/owl/admission` mantiene límite HTTP de 98,304 bytes y 12,000 caracteres. |
| **Ejecución Conversacional Multi-Turno y Adjuntos en `/app`** | `FUTURE_REQUIREMENT` | Pendiente de implementación y reconciliación en el Plan Maestro de EVII / Hermes V1 (validación de adjuntos, aislamiento por proyecto/conversación y cifrado en reposo). |
