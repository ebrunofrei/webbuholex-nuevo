# System Overview

Este documento describe la arquitectura vigente del sistema BúhoLex en el repositorio canónico `C:\Projects\Buholex-rev\WebBuholex` (rama `main`, `HEAD b905eff9c73847acfae59a245fd990319b68c08e` — `b905eff`), incorporando el cierre formal del paquete de dispensas comerciales (`PKG2-P2`), la consolidación de la Sala de Deliberación (`F2-UX-I3-I3`) y el Renderizador Markdown GFM Fiel de Misharu (`F2-UX-I3-A3-R1`).

---

## 1. Identidad de Marca, Plataforma y Motor Cognitivo

- **BúhoLex**: Plataforma digital jurídica e institucional.
- **Espacio Virtual Inteligente (EVII, `/app`)**: Área privada y autenticada de trabajo del usuario (proyectos, conversaciones, documentos).
- **MisharuDeep**: Agente jurídico cognitivo de BúhoLex, identidad funcional y comercial visible al usuario dentro del Espacio Virtual Inteligente (`/app/asistente/`). Procesa consultas legales, contextualiza expedientes y formula argumentaciones preservando su autonomía discursiva.
- **Sala de Deliberación**: Entorno ergonómico de deliberación jurídica con ancho completo, compositor centrado de 860px, panel de contexto e historial bajo demanda accesible con `aria-modal="true"`, foco atrapado y backdrop, encabezado contextual con metadatos y guardia de procesamiento activo, y diálogo accesible de protección de borradores.
- **Hermes (Denominación técnica heredada)**: Denominación técnica de componentes de ejecución, control transaccional, cuotas, persistencia y operaciones administrativas (`lib/hermes/`, `hermes_control`). Se conserva por compatibilidad técnica y será objeto de refactorización progresiva en el proceso de preparación hacia producción; no constituye una segunda identidad de agente jurídico cognitivo ni un motor cognitivo independiente y permanente de MisharuDeep.
- **LitisBot**: Plataforma de litigio y LegalTech **independiente** (ADR-032). No forma parte de la experiencia directa de BúhoLex.

---

## 2. Tecnologías Principales

- **Frontend / Framework**: Next.js 15 (App Router), React 19, TypeScript.
- **Presentación Markdown GFM**: `react-markdown` (v10.1.0) y `remark-gfm` (v4.0.1) mediante compilación AST, saneamiento de enlaces HTTP/HTTPS en `safe-url.ts` (límite 2048 caracteres), imágenes inertes accesibles (evitando la carga automática de imágenes remotas no autorizadas desde la interfaz) y tablas responsive con scroll horizontal.
- **Base de Datos y Autoridad de Autorización**: PostgreSQL (alojado en Supabase), estructurado con esquemas y roles de privilegio mínimo:
  - `complaints_private`: Libro de reclamaciones y trazabilidad legal.
  - `authorization`: Catálogo de operadores internos, roles y asignación de capacidades.
  - `payments_private` / `payment_quotes`: Cotizaciones y órdenes de pago (Culqi).
  - `jurisprudence_internal`: Ingestión editorial, expedientes y autorización de publicación.
  - `jurisprudence_public`: Proyección pública optimizada y rate limits por HMAC.
  - `hermes_control`: Mapeo canónico de sujetos, entitlements, contabilidad de cuotas, leases de concurrencia, operaciones de análisis, resoluciones administrativas y dispensas comerciales.
  - `workspace_private`: Proyectos privados, hilos conversacionales y mensajes cifrados.
- **Proveedores de Autenticación**: **Supabase Auth** (proveedor canónico de evolución) y **Auth0** (soporte por compatibilidad), bajo contratos tipados (`provider: "auth0" | "supabase"`, `AuthenticationProviderKind = "auth0_oidc" | "supabase_auth"`).
- **Criptografía en Reposo**: Cifrado autenticado **AES-256-GCM** para todos los mensajes conversacionales en `workspace_private.messages` (cero texto plano).
- **ORM / Query Builder**: Drizzle ORM.
- **Validación Estructural**: Zod.
- **Analítica Pública**: Vercel Web Analytics (`@vercel/analytics/react`).
- **Testing**: Vitest (230 pruebas unitarias e integración en el subsistema de deliberación pasando en memoria/arnés PostgreSQL) y Playwright (pruebas E2E de navegador autenticado).

---

## 3. Estado de Despliegue y Línea Base de Evidencia

- **Production (`https://www.buholex.com`)**: Despliegue activo y verificado correspondiente a la línea base pública `5763c5a`:
  - Home pública (`/`), `robots.txt`, `sitemap.xml`, documentos legales V1.0 (`/privacidad`, `/terminos`, `/cookies`), Libro de Reclamaciones V2 (`/libro-de-reclamaciones`), protección `HTTP 307` con `X-Robots-Tag: noindex, nofollow, noarchive` sobre `/app` y `/admin`, y Vercel Web Analytics recibiendo tráfico real.
- **Evolución del Repositorio hacia `HEAD b905eff`**:
  - Implementación completa del espacio de trabajo privado en base de datos (`workspace_private`, migraciones `0045` a `0054`).
  - Orquestación conversacional segura en tres fases (TX1 reserva atómica, TX2 despacho protegido con CAS lease, TX3 finalización con cifrado AES-256-GCM y compromiso de cuota).
  - Paquete `PKG2-P2` commiteado (`3aa6842`): repositorio tipado de dispensas comerciales (`hermes-commercial-waiver-repository.ts`), con 30 pruebas unitarias en memoria y gate físico aislado en PG17 previamente reportado como superado. Sin cableado al coordinador positivo ni endpoints HTTP.
  - Consolidación de la Sala de Deliberación commiteada (`31c174d` — F2-UX-I3-I3): diseño a ancho completo, compositor centrado de 860px, encabezado contextual compacto con guardia de navegación en procesamiento activo, panel contextual bajo demanda con aislamiento modal `aria-modal="true"` y protección de borradores como hito frontal concreto dentro de EVII-04.
  - Renderizador Markdown GFM Fiel de Misharu commiteado (`b905eff` — F2-UX-I3-A3-R1): autonomía argumentativa sin plantillas rígidas impuestas en la UI, compilación AST con `react-markdown` y `remark-gfm`, sanitización de URLs con `safe-url.ts`, imágenes inertes, tablas GFM y 27 pruebas dedicadas aprobadas como hito de presentación concreto dentro de EVII-04.
  - **Distinción de estado y fases**: El cierre de código a nivel local (`CODE_COMMITTED` / `IMPLEMENTED LOCAL CODE`) no equivale a disponibilidad activa en `STAGING_VERIFIED` ni en `PRODUCTION_ENABLED`. EVII-04 como fase integral permanece pendiente de sus criterios de aceptación finales, y EVII-03 permanece sujeto a la reconciliación del adaptador conversacional real para staging/producción.

---

## 4. Zonas y Fronteras del Sistema

### 4.1 Zona Pública (`https://www.buholex.com`)
- Portada institucional (`/`), Servicios (`/servicios`, `/servicios/[slug]`), Consulta Profesional (`/consulta-profesional`), Nosotros (`/nosotros`), Contacto (`/contacto`), Explorar (`/explorar`).
- Orientación institucional preliminar (`/asistente` e `/espacio`): vistas informativas sin ejecución de modelos ni consumo de saldo.
- Cumplimiento normativo (`L1`): Privacidad, Términos, Cookies V1.0 y Libro de Reclamaciones V2.
- Crawlability pública (`SEO-2A`): `robots.txt` y `sitemap.xml`.

### 4.2 Área Privada del Cliente (`/app` — Espacio Virtual Inteligente)
- Protegida por `middleware.ts` y `app/app/layout.tsx` (`requireWorkspaceSession("/app")`), con redirección `HTTP 307` hacia `/iniciar-sesion?returnTo=%2Fapp` y cabecera `X-Robots-Tag: noindex, nofollow, noarchive`.
- **Rutas operativas en código**:
  - `/app/asistente`: **Sala de Deliberación de MisharuDeep** (`HermesAssistantInterface`). Experiencia a ancho completo con compositor ergonómico centrado de 860px, autoexpansión vertical, panel contextual bajo demanda con aislamiento modal accesible (`aria-modal="true"`, foco atrapado y backdrop), diálogo accesible de protección de borradores, alternancia estricta de alcance (`general` vs `project`), y renderizador Markdown GFM fiel (`MisharuRenderer`, ver [docs/architecture/misharu-markdown-renderer-architecture.md](misharu-markdown-renderer-architecture.md)).
  - `/app/proyectos`: Gestor de proyectos privados (`HermesProjectsManager`), enlace directo a MisharuDeep y archivo de expedientes.
- **Rutas con `WorkspacePlaceholder`**: `/app` (`Inicio`), `/app/jurisprudencia`, `/app/documentos`, `/app/automatizaciones`, `/app/biblioteca`, `/app/productos`, `/app/servicios`, `/app/cuenta`.
- **Rutas de guardia/compatibilidad**: `/app/reclamos/*` y `/app/admin/sandbox/culqi-token` (evalúan permisos server-side y redirigen a `/admin/*`).

### 4.3 Área Interna de Operadores (`/admin` — Backoffice)
- Aislada estrictamente del workspace del cliente.
- Requiere sesión autenticada (`requireWorkspaceSession("/admin")`) **más** resolución de operador activo en PostgreSQL (`resolveAdminOperatorEligibility` sobre `authorization`).
- Funcionalidades: gestión de reclamos (`/admin/reclamos`), resoluciones administrativas de Hermes (`POST /api/admin/hermes/resolutions`) y sandbox de pagos (`/admin/sandbox/culqi-token`).
- **Principio inmutable**: una sesión de usuario de `/app` jamás otorga privilegios de operador en `/admin`.

### 4.4 Jurisprudencia
1. **Carril A — Jurisprudencia Pública**: fuente indexable y motor SEO (`/jurisprudencia`, `/jurisprudencia/[slug]`), con piloto real ingerido en producción (`1417-2005-AA/TC`).
2. **Carril B — Interpretación Jurisprudencial Hermes**: endpoint autenticado `POST /api/jurisprudence/interpret` sobre resoluciones públicas publicadas, con grounding verbatim, binding `A1.13B` y deduplicación en `hermes_control`.

### 4.5 Owl y Hermes (Gobernanza Cognitiva)
- **Owl**: Admisión estructural preliminar (`POST /api/owl/admission`) sin persistencia ni LLM real.
- **Hermes**: Motor de control transaccional, rate limiting, reserva de cuotas y coordinación multi-esquema entre `workspace_private` y `hermes_control`.
- **Gobernanza Cognitiva Inmutable**:
  - `Untrusted content never becomes system policy`
  - `LLM proposes` · `Application verifies` · `Domain decides` · `Guards permit or reject`
  - `LLM citation != verified citation`


---

## 4. Principios Arquitectónicos Transversales

- **Separación de Dominio / Aplicación / Infraestructura**: fronteras explícitas entre contratos de dominio, servicios de aplicación y adaptadores PostgreSQL/HTTP.
- **Seguridad y Gobernanza Cognitiva**:
  - `Untrusted content never becomes system policy`
  - `LLM proposes` · `Application verifies` · `Domain decides` · `Guards permit or reject`
  - `LLM citation != verified citation`
- **Feature Switches y Controles Fail-Closed**: las capacidades sensibles del runtime y los límites de ejecución (`hermes_control`, publicación jurisprudencial, autorización de operadores) operan en modo fail-closed ante ausencia de configuración o falta de elegibilidad.
