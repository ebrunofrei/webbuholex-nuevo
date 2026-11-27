# Security Boundaries

Este documento define las fronteras de seguridad, autenticación, autorización, aislamiento de datos, protección SEO de rutas privadas, controles cognitivos y seguridad de presentación Markdown vigentes en `C:\Projects\Buholex-rev\WebBuholex` al `HEAD b905eff9c73847acfae59a245fd990319b68c08e` (`b905eff` — evolución hacia EVII-04).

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

## 2. Autenticación, Autorización y Aislamiento por Sujeto

### 2.1 Proveedores de Identidad
- **Decisión arquitectónica vigente**: **Supabase Auth** es el proveedor canónico para la evolución de la plataforma (`f22c138`), mientras que **Auth0** permanece soportado por compatibilidad donde corresponda.
- **Tipos conceptuales en código**:
  - Sesión de workspace (`types/auth.ts`): `provider: "auth0" | "supabase" | null`
  - Configuración de autenticación (`types/authentication-configuration.ts`): `AuthenticationProviderKind = "auth0_oidc" | "supabase_auth"`

### 2.2 Autoridad de Autorización en PostgreSQL
- **PostgreSQL (`schema authorization`) continúa siendo la autoridad central de autorización** (`database/schema/authorization.ts`, `lib/authorization/authorization-resolver.ts`).
- **Prohibición de acoplamiento a `auth.uid()`**: no se introduce dependencia de `auth.uid()` como mecanismo central de autorización institucional. La resolución de operadores, capacidades (`complaints:read`, etc.) y roles se ejecuta en el servidor mediante roles dedicados (`SET LOCAL ROLE ...`).

### 2.3 Mapeo Canónico de Sujetos y Aislamiento en `workspace_private`
- Toda identidad externa se resuelve en `hermes_control.subject_identities` (`id` UUID, `provider`, `provider_subject_id`).
- El cliente **jamás** transmite su `subjectId`: el servidor extrae la identidad canónica desde la sesión autenticada (`extractHermesSubjectIdentity`).
- **Integridad referencial anti-suplantación**:
  - `workspace_private.projects`: anclado a `subject_id` con `UNIQUE(id, subject_id)`.
  - `workspace_private.conversations`: `FOREIGN KEY (project_id, subject_id) REFERENCES workspace_private.projects(id, subject_id) ON DELETE RESTRICT`. Impide físicamente vincular una conversación de un usuario a un proyecto de otro.
  - `workspace_private.messages`: `FOREIGN KEY (conversation_id, subject_id) REFERENCES workspace_private.conversations(id, subject_id) ON DELETE RESTRICT` y `FOREIGN KEY (operation_id, subject_id) REFERENCES hermes_control.analysis_operations(id, subject_id) ON DELETE RESTRICT`.

### 2.4 Cifrado Autenticado en Reposo (AES-256-GCM)
- Los mensajes conversacionales se persisten en `workspace_private.messages` **exclusivamente cifrados** (`lib/security/workspace-message-encryption.ts`).
- Prohibición estricta de columnas de texto plano (`no plaintext in database`).
- Envolvente criptográfico por fila: `key_version` (varchar), `algorithm` ("aes-256-gcm"), `nonce` (64 hex), `ciphertext` (text), `auth_tag` (64 hex).
- Clave de cifrado derivada desde `WORKSPACE_MESSAGE_ENCRYPTION_KEY` (32 bytes obligatorios).

### 2.5 Separación Estricta entre Cliente (`/app`) y Operador (`/admin`)
- **Área cliente (`/app` — Espacio Virtual Inteligente)**: Protegida por `middleware.ts` y `app/app/layout.tsx` (`requireWorkspaceSession("/app")`). Requiere sesión autenticada válida; no concede permisos de operador interno.
- **Área interna (`/admin` — Backoffice de Operadores)**: Protegida en `app/admin/layout.tsx`. Exige sesión autenticada **más** resolución de operador activo en PostgreSQL (`resolveAdminOperatorEligibility`). Una sesión de cliente jamás equivale a autorización de operador interno.

---

## 3. Aislamiento de Roles en PostgreSQL y Menor Privilegio

### 3.1 Roles Transaccionales NOLOGIN
El sistema opera mediante delegación estricta de privilegios con `SET LOCAL ROLE`:
- `workspace_coordinator_runtime`: Privilegio cruzado limitado a la coordinación transaccional de TX1 y TX3 entre `workspace_private` y `hermes_control`.
- `workspace_private_runtime`: Privilegios sobre entidades privadas del workspace.
- `hermes_control_runtime` / `hermes_control_admin_runtime`: Control de cuotas y liquidación administrativa.

### 3.2 Aislamiento de Roles de Dispensas Comerciales Dual-Control (Migración 0058)
- `hermes_waiver_requester_runtime`: `USAGE` sobre esquema `hermes_control`, cero privilegios de tabla en PKG-2-P1.
- `hermes_waiver_approver_runtime`: `USAGE` sobre esquema `hermes_control`, cero privilegios de tabla en PKG-2-P1.
- `hermes_control_audit_owner`: Rol propietario de `commercial_waiver_approvals_audit_fn()`. Posee privilegios mínimos exclusivos: `INSERT` sobre `commercial_waiver_approval_events` y `SELECT (id, operator_id)` sobre `administrative_resolutions`. Cero privilegios de `UPDATE` o `DELETE` sobre el ledger inmutable de auditoría.

---

## 4. Frontera de Crawlability Pública y Protección de Rutas Privadas (`SEO-2A`)

- **`robots.txt` (`app/robots.ts`)**:
  - `Allow: /`
  - `Disallow`: `/app/`, `/admin/`, `/editorial/`, `/api/`, `/auth/`
  - `Host`: `https://www.buholex.com`
  - `Sitemap`: `https://www.buholex.com/sitemap.xml`
- **Cabeceras de no-indexación en rutas privadas (`middleware.ts` y layouts privados)**:
  - Toda respuesta en `/app`, `/admin`, `/editorial`, `/api` y `/auth` incluye `X-Robots-Tag: noindex, nofollow, noarchive`.
- **Invariante de seguridad**: `robots.txt` optimiza el presupuesto de rastreo (*crawl budget*) y **nunca debe tratarse como mecanismo de seguridad**. La protección real reside en la autenticación y autorización server-side.

---

## 5. Matriz de Controles de Seguridad en el Runtime Actual

| Vector / Superficie | Estado al `HEAD b905eff` | Descripción y Evidencia en Código |
| :--- | :--- | :--- |
| **SQL Injection** | `CURRENT_CONTROL` | Consultas parametrizadas con Drizzle ORM y transacciones con roles dedicados (`SET LOCAL ROLE ...`) fail-closed en `database/roles.ts`. |
| **XSS** | `CURRENT_CONTROL` | Escape nativo de React; JSON-LD seguro en `app/layout.tsx`; recibo HTML de reclamaciones con escape estricto. |
| **Markdown Injection / HTML no autorizado** | `CURRENT_CONTROL` | `MisharuRenderer` no habilita plugins de raw HTML; toda etiqueta se procesa como texto plano y es escapada por React en el AST. |
| **URL Spoofing / Esquemas Inseguros en Markdown** | `CURRENT_CONTROL` | Módulo `safe-url.ts`: rechazo de longitud > 2048, espacios internos, controles ASCII, URLs relativas y esquemas ajenos a `http:` y `https:`. |
| **Carga de Imágenes Remotas No Autorizadas** | `CURRENT_CONTROL` | Interceptación de nodos `img` en `MisharuRenderer`: reemplazo por marcador textual accesible (`span.inertImage`) sin peticiones HTTP desde la interfaz del usuario; evita llamadas no autorizadas desde el cliente (no constituye protección perimetral general contra SSRF en backend). |
| **Open Redirect (`returnTo`)** | `CURRENT_CONTROL` | `sanitizeSafeReturnTo` valida estrictamente contra lista blanca de prefijos `/app`, `/admin` y `/jurisprudencia/<slug>?intent=analyze`, fallando cerrado a `/app`. |
| **Aislamiento Multi-Tenant / Cross-Subject** | `CURRENT_CONTROL` | Identidad canónica en `hermes_control.subject_identities`; claves foráneas compuestas `(id, subject_id)` en `workspace_private` que rechazan físicamente enlaces inter-sujeto. |
| **Cifrado de Mensajes en Reposo** | `CURRENT_CONTROL` | AES-256-GCM obligatorio en `workspace_private.messages`. Cero texto plano de conversaciones en base de datos. |
| **Despacho Concurrente a Proveedor (At-Most-Once)** | `CURRENT_CONTROL` | Despacho TX2 fuera de transacción con CAS lease y marca `provider_dispatch_started`. Protegido contra doble cobro o inferencias duplicadas. |
| **Drain-Discard de Respuestas Canceladas** | `CURRENT_CONTROL` | TX3 evalúa si la conversación o proyecto fue archivado o eliminado durante el vuelo del modelo; liquida el consumo en cuota pero omite almacenar/exponer el mensaje. |
| **Aislamiento de Simulador Conversacional** | `CURRENT_CONTROL` | `SimulatedWorkspaceConversationProvider` restringido a desarrollo y tests locales; prohibido por política estricta en producción y staging (`resolveWorkspaceConversationProviderPolicy`). |
| **Rate Limiting y Control de Costos en Hermes** | `CURRENT_CONTROL` | Rate limit por IP hasheada con HMAC-SHA256 (sin almacenar IPs), más control en `hermes_control` (concurrencia, límites diarios UTC y cuotas por período). |
| **Grounding y Citas Verbatim en Jurisprudencia** | `CURRENT_CONTROL` | `JurisprudenceInterpretationOrchestrator` exige correspondencia verbatim exacta y anclaje numérico de palabras `A1.13B` sobre el texto canónico oficial. |
| **Audit Ledger Inmutable de Dispensas** | `CURRENT_CONTROL` | Trigger `commercial_waiver_approvals_audit_fn` con propiedad transferida a `hermes_control_audit_owner`. Cero permisos de UPDATE/DELETE en `commercial_waiver_approval_events`. |
| **Body Size Limits** | `CURRENT_CONTROL` | `POST /api/workspace/conversation` limita body a 64 KB; `POST /api/admin/hermes/resolutions` limita body a 64 KB; `POST /api/jurisprudence/interpret` limita body a 2 KB y texto canónico a 100 KB. |
