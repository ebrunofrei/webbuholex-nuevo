# Guard de rutas del workspace (`/app`) y backoffice (`/admin`)

Este documento registra el comportamiento vigente de protección de rutas privadas en `C:\Projects\Buholex-rev\WebBuholex` al `HEAD 5763c5a`.

---

## 1. Rutas del Espacio Virtual Inteligente (`/app`)

- **Distinción entre navegación privada y árbol físico de rutas**:
  - Las diez rutas de `workspaceNavigation` son las rutas funcionales representadas en la navegación privada del workspace. **No constituyen una lista exhaustiva de todas las rutas físicamente presentes bajo `app/app/**`.**
- **Protección de sesión**:
  - `middleware.ts` y `app/app/layout.tsx` (`requireWorkspaceSession("/app")`) exigen sesión autenticada válida (`provider: "auth0" | "supabase"`).
  - Sin sesión autenticada, toda solicitud redirige con `HTTP 307` a `/iniciar-sesion?returnTo=<ruta-interna-saneada>`.
- **Clasificación exacta de rutas bajo `app/app/**` al `HEAD 5763c5a`**:
  1. **A. Rutas principales del workspace — `WorkspacePlaceholder`**:
     - `/app`
     - `/app/asistente`
     - `/app/proyectos`
     - `/app/jurisprudencia`
     - `/app/documentos`
     - `/app/automatizaciones`
     - `/app/biblioteca`
     - `/app/productos`
     - `/app/servicios`
     - `/app/cuenta`
  2. **B. Rutas especiales en `/app` — NO `WorkspacePlaceholder`**:
     - `/app/reclamos`
     - `/app/reclamos/[complaintId]`
     - Son redirecciones server-side de compatibilidad/autorización que evalúan `authorizeAdminComplaintsRead()` y redirigen a la ruta correspondiente `/admin/reclamos...` o de vuelta a `/app`.
  3. **C. Ruta especial de preview/development — NO `WorkspacePlaceholder`**:
     - `/app/admin/sandbox/culqi-token`
     - Es una ruta server-side de guard/compatibilidad que:
       - devuelve `notFound()` fuera de `preview`/`development` tal como está implementada;
       - verifica la autorización correspondiente de admin/payments (`authorizeAdminPaymentsWrite()`);
       - redirige a `/admin/sandbox/culqi-token` o `/app` según corresponda.
- **Prioridad de desarrollo**:
  - Completar la operatividad de las rutas principales de `/app` (el **Espacio Virtual Inteligente** con **Hermes** como núcleo cognitivo) es el objetivo prioritario del desarrollo activo actual.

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
