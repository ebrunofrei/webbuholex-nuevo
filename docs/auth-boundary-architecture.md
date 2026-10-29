# Arquitectura de la frontera de autenticación y autorización

Este documento describe la arquitectura real de autenticación, sesión y autorización vigente en `C:\Projects\Buholex-rev\WebBuholex` al `HEAD 5763c5a`.

---

## 1. Proveedores de Identidad y Evolución (`Supabase Auth` y `Auth0`)

- **Decisión arquitectónica vigente**:
  - **Supabase Auth** es el proveedor elegido para la evolución de la plataforma (`f22c138` — `feat: add provider-neutral Supabase authentication foundation`).
  - **Auth0** permanece integrado por compatibilidad donde corresponda.
- **Tipos conceptuales vigentes en el código**:
  - En `types/auth.ts` (`WorkspaceSession`):
    - `status: "authenticated" | "unauthenticated" | "loading" | "not_configured"`
    - `provider: "auth0" | "supabase" | null`
  - En `types/authentication-configuration.ts`:
    - `AuthenticationProviderKind = "auth0_oidc" | "supabase_auth"`

---

## 2. Autoridad de Autorización: PostgreSQL (Sin Dependencia Central en `auth.uid()`)

- **PostgreSQL (`schema authorization`) continúa siendo la autoridad central de autorización** (`database/schema/authorization.ts`, `database/repositories/authorization.repository.ts`, `lib/authorization/authorization-resolver.ts`).
- **Invariante arquitectónico**: no se introduce dependencia conceptual de `auth.uid()` como mecanismo central de autorización institucional. La identidad autenticada del proveedor (`provider` + `providerSubjectId`) se vincula explícitamente a los registros internos (`authorization.external_identity_bindings` para operadores, `hermes_control.subject_identities` para sujetos de Hermes), y los privilegios de base de datos se ejecutan bajo roles PostgreSQL dedicados (`SET LOCAL ROLE ...`).

---

## 3. Separación Estricta entre Área Cliente (`/app`) y Área Interna (`/admin`)

### 3.1 Área Cliente (`/app` — Espacio Virtual Inteligente)
- `/app` corresponde al **Espacio Virtual Inteligente** del usuario y constituye el principal frente funcional pendiente de la plataforma.
- Capas de protección:
  1. `middleware.ts` intercepta `/app` y `/app/*` antes del render, verificando sesión según el proveedor activo (`supabase` o `auth0`).
  2. `app/app/layout.tsx` ejecuta `requireWorkspaceSession("/app")` como defensa server-side redundante e inyecta metadata `robots: { index: false, follow: false, noarchive: true }`.
  3. `SiteFrame` aísla el shell privado del shell público.
- Una sesión autenticada de cliente habilita el ingreso a `/app` y está completamente desacoplada de la elegibilidad de operador interno (`8b16999`).

### 3.2 Área Interna (`/admin` — Backoffice de Operadores)
- `/admin` corresponde al área operativa interna (`3cde264`).
- Capas de protección en `app/admin/layout.tsx`:
  1. Ejecuta `requireWorkspaceSession("/admin")` (si no hay sesión autenticada, redirige a `/iniciar-sesion?returnTo=%2Fadmin`).
  2. Evalúa en servidor `resolveAdminOperatorEligibility(session, repository)` contra PostgreSQL (`schema authorization`).
  3. Si el usuario autenticado no es un operador interno autorizado (`eligibility.kind !== "authorized"`), redirige fuera de `/admin` hacia `/app`.
- **Regla crítica**: nunca confundir sesión autenticada del cliente con autorización de operador interno.

---

## 4. Sanitización de `returnTo` y Verificación Física en Production (`5763c5a`)

- **`sanitizeSafeReturnTo` (`lib/auth/return-to.ts`)**:
  - Admite exclusivamente destinos internos seguros: `/app`, `/app/*`, `/admin`, `/admin/*` y `/jurisprudencia/<VALID_PUBLIC_SLUG>?intent=analyze`.
  - Rechaza URLs absolutas, rutas protocol-relative, esquemas peligrosos, barras invertidas, dot-segments e inyección de identificadores canónicos, fallando cerrado a `/app`.
- **Comportamiento verificado físicamente en Production (`https://www.buholex.com`, `HEAD 5763c5a`)**:
  - `GET /app` → `HTTP 307` redirect a `/iniciar-sesion?returnTo=%2Fapp` con `X-Robots-Tag: noindex, nofollow, noarchive`.
  - `GET /admin` → `HTTP 307` redirect a `/iniciar-sesion?returnTo=%2Fadmin` con `X-Robots-Tag: noindex, nofollow, noarchive`.
