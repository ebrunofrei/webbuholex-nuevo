# Guard de rutas del workspace (`/app`) y backoffice (`/admin`)

Este documento registra el comportamiento vigente de protección de rutas privadas en `C:\Projects\Buholex-rev\WebBuholex` al `HEAD b905eff9c73847acfae59a245fd990319b68c08e` (`b905eff` — evolución hacia EVII-04).

---

## 1. Rutas del Espacio Virtual Inteligente (`/app`)

- **Distinción entre navegación privada y árbol físico de rutas**:
  - Las diez rutas de `workspaceNavigation` (`data/navigation.ts`) son las rutas funcionales representadas en la navegación privada del workspace. **No constituyen una lista exhaustiva de todas las rutas físicamente presentes bajo `app/app/**`.**
- **Protección de sesión**:
  - `middleware.ts` y `app/app/layout.tsx` (`requireWorkspaceSession("/app")`) exigen sesión autenticada válida (`provider: "auth0" | "supabase"`).
  - Sin sesión autenticada, toda solicitud redirige con `HTTP 307` a `/iniciar-sesion?returnTo=<ruta-interna-saneada>`.
- **Clasificación exacta de rutas bajo `app/app/**` al `HEAD b905eff`**:
  1. **A. Rutas funcionales operativas con componentes dedicados (NO `WorkspacePlaceholder`)**:
     - `/app/asistente`: Renderiza la **Sala de Deliberación de MisharuDeep** (`HermesAssistantInterface`). Ofrece experiencia a ancho completo con compositor centrado de 860px, encabezado contextual compacto con guardia de procesamiento activo, panel de contexto e historial bajo demanda accesible (`aria-modal="true"`), alternancia de contexto (`general` vs `project`), diálogo accesible de protección de borradores, renderizador Markdown GFM fiel (`MisharuRenderer`), envío atómico y recepción de mensajes cifrados en reposo.
     - `/app/proyectos`: Renderiza `HermesProjectsManager` para administración de proyectos privados y enlace directo hacia MisharuDeep (`/app/asistente?projectId=...`).
  2. **B. Rutas principales con `WorkspacePlaceholder`**:
     - `/app` (`Inicio`)
     - `/app/jurisprudencia` (`Jurisprudencia asistida`)
     - `/app/documentos` (`Documentos`)
     - `/app/automatizaciones` (`Automatizaciones`)
     - `/app/biblioteca` (`Biblioteca`)
     - `/app/productos` (`Productos`)
     - `/app/servicios` (`Servicios`)
     - `/app/cuenta` (`Cuenta`)
  3. **C. Rutas especiales en `/app` — Guards de compatibilidad/redirección (NO `WorkspacePlaceholder`)**:
     - `/app/reclamos`
     - `/app/reclamos/[complaintId]`
     - Son redirecciones server-side de compatibilidad/autorización que evalúan `authorizeAdminComplaintsRead()` y redirigen a la ruta correspondiente `/admin/reclamos...` o devuelven al usuario a `/app`.
  4. **D. Ruta especial de preview/development — NO `WorkspacePlaceholder`**:
     - `/app/admin/sandbox/culqi-token`
     - Es una ruta server-side de guard/compatibilidad que:
       - devuelve `notFound()` fuera de `preview`/`development` tal como está implementada;
       - verifica la autorización correspondiente de admin/payments (`authorizeAdminPaymentsWrite()`);
       - redirige a `/admin/sandbox/culqi-token` o `/app` según corresponda.
- **Identidades y Separación**:
  - **MisharuDeep**: Agente de cara al cliente en `/app/asistente`.
  - **Hermes**: Motor transaccional y de razonamiento interno (`lib/hermes/`, `hermes_control`).
  - **LitisBot**: Producto independiente (ADR-032).
- **Prioridad de desarrollo**:
  - Tras consolidar la interfaz de MisharuDeep en `/app/asistente` y Proyectos en `/app/proyectos`, el frente prioritario es la habilitación de un adaptador LLM real para conversaciones de producción/staging (reemplazando el simulador de desarrollo), seguido de la integración del circuito de créditos/billetera monetizable.

---

## 2. Rutas del Backoffice Interno (`/admin`)

- **Rutas actuales bajo `/admin`**: `/admin`, `/admin/reclamos`, `/admin/reclamos/[complaintId]` y `/admin/sandbox/culqi-token` (con redirecciones de compatibilidad desde `/app/reclamos/*` y `/app/admin/*`).
- **Doble puerta de seguridad (`app/admin/layout.tsx`)**:
  1. Requiere sesión autenticada (`requireWorkspaceSession("/admin")`).
  2. Exige elegibilidad activa de operador interno en PostgreSQL (`resolveAdminOperatorEligibility`). Un cliente autenticado sin permisos de operador en PostgreSQL no puede acceder a `/admin`.

---

## 3. Protección SEO de Rutas Privadas y Evidencia en Production (`5763c5a`)

- En `middleware.ts`, los prefijos privados (`/app`, `/admin`, `/editorial`, `/api`, `/auth`) reciben siempre la cabecera `X-Robots-Tag: noindex, nofollow, noarchive`.
- En Production (`https://www.buholex.com`, deployment `5763c5a`), se verificaron físicamente las respuestas:
  - `/app` → `HTTP 307` redirect a `/iniciar-sesion?returnTo=%2Fapp` con `X-Robots-Tag: noindex, nofollow, noarchive`.
  - `/admin` → `HTTP 307` redirect a `/iniciar-sesion?returnTo=%2Fadmin` con `X-Robots-Tag: noindex, nofollow, noarchive`.
- **Invariante de seguridad**: la protección real depende de autenticación y autorización en servidor; `robots.txt` (`Disallow: /app/, /admin/, ...`) es únicamente una directiva de crawl budget y no un mecanismo de seguridad.
