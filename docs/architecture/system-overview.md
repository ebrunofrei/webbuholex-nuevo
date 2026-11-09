# System Overview

Este documento describe la arquitectura vigente del sistema BúhoLex en el repositorio canónico `C:\Projects\Buholex-rev\WebBuholex` (rama `main`, `HEAD 3aa6842eba0bc07ce7bf38613ca425f19aebc4c5`), incorporando el cierre formal de `PKG2-P2` (Repositorio tipado de dispensas comerciales de Hermes).

---

## 1. Identidad de Marca, Plataforma y Motor Cognitivo

- **BúhoLex**: Plataforma digital jurídica e institucional.
- **Espacio Virtual Inteligente (EVII, `/app`)**: Área privada y autenticada de trabajo del usuario (proyectos, conversaciones, documentos).
- **MisharuDeep**: Identidad de cara al usuario del **agente jurídico cognitivo** (`/app/asistente/`).
- **Hermes**: Motor interno de razonamiento, despacho a proveedores, control de cuotas, transacciones multi-esquema y dispensas administrativas (`lib/hermes/`, `hermes_control`). Hermes **no** es la identidad visible del asistente de cara al cliente.
- **LitisBot**: Plataforma de litigio y LegalTech **independiente** (ADR-032). No forma parte de la experiencia directa de BúhoLex.

---

## 2. Tecnologías Principales

- **Frontend / Framework**: Next.js 15 (App Router), React 19, TypeScript.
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
- **Testing**: Vitest (pruebas unitarias e integración en memoria/arnés PostgreSQL) y Playwright (pruebas E2E de navegador autenticado).

---

## 3. Estado de Despliegue y Línea Base de Evidencia

- **Production (`https://www.buholex.com`)**: Despliegue activo y verificado correspondiente a la línea base pública `5763c5a`:
  - Home pública (`/`), `robots.txt`, `sitemap.xml`, documentos legales V1.0 (`/privacidad`, `/terminos`, `/cookies`), Libro de Reclamaciones V2 (`/libro-de-reclamaciones`), protección `HTTP 307` con `X-Robots-Tag: noindex, nofollow, noarchive` sobre `/app` y `/admin`, y Vercel Web Analytics recibiendo tráfico real.
- **Evolución del Repositorio hacia `HEAD 3aa6842`**:
  - Implementación completa del espacio de trabajo privado en base de datos (`workspace_private`, migraciones `0045` a `0054`).
  - Orquestación conversacional segura en tres fases (TX1 reserva atómica, TX2 despacho protegido con CAS lease, TX3 finalización con cifrado AES-256-GCM y compromiso de cuota).
  - Frontend autenticado de **MisharuDeep** en `/app/asistente` (`HermesAssistantInterface`) y gestor de **Proyectos** en `/app/proyectos` (`HermesProjectsManager`).
  - Esquema y roles de liquidación administrativa y dispensas comerciales dual-control (migraciones `0056` a `0058`).
  - Paquete `PKG2-P2` commiteado (`3aa6842`): repositorio tipado de dispensas comerciales (`hermes-commercial-waiver-repository.ts`), con 30 pruebas unitarias en memoria y gate físico aislado en PG17 previamente reportado como superado. Sin cableado al coordinador positivo ni endpoints HTTP.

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
  - `/app/asistente`: Interfaz de **MisharuDeep** con alternancia estricta de alcance (`general` vs `project`), descarte preventivo de borradores en cambio de contexto, y renderizado de mensajes descifrados.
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
