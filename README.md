# BúhoLex v2

BúhoLex es una plataforma jurídica y profesional digital desarrollada por EMCCON. Se estructura en una superficie pública institucional e informativa, un backoffice interno de operadores (`/admin`) y el **Espacio Virtual Inteligente (`/app`)**, cuyo núcleo cognitivo progresivo es **Hermes**.

- **Repositorio canónico**: `C:\Projects\Buholex-rev\WebBuholex`
- **Rama canónica**: `main`
- **HEAD actual documentado**: `5763c5aeeebbc91a52edca1cd33f03a78000967a` (`5763c5a` — `chore: publish legal document version 1.0`)
- **Dominio canónico de Production**: `https://www.buholex.com` (Proyecto Vercel: `webbuholex-nuevo`)

---

## 1. Estado General del Proyecto y de Production (`HEAD 5763c5a`)

BúhoLex dispone de un **deployment activo y verificado en Production** correspondiente al estado funcional alcanzado al `HEAD 5763c5a` (`chore: publish legal document version 1.0`).

Los carriles **Legal / Privacy / Complaints (`L1`)**, **SEO-2A (Crawlability Foundation)**, **Documentos Legales V1.0**, **producción pública básica** y **Vercel Web Analytics** han sido desplegados y verificados físicamente en Production.

**La plataforma continúa en desarrollo activo.** El deployment actual en Production no significa que toda la plataforma BúhoLex esté concluida: el **objetivo prioritario siguiente** es completar el **Espacio Virtual Inteligente del usuario (`/app`)**, con **Hermes** como núcleo cognitivo (**Sistema Operativo Cognitivo**), hasta alcanzar un circuito operativo y monetizable de conversación, proyectos, documentos, consumo medido, créditos y pago/recarga, e incorporar posteriormente automatizaciones, agentes y verticales profesionales.

### Verificación Física de Production (`5763c5a`)
- **Proyecto Vercel**: `webbuholex-nuevo`
- **Dominio canónico**: `https://www.buholex.com` (`trailingSlash: false`)
- **Estado del deployment**: `Status: Ready` · `Environment: Production` · `Current deployment`
- **Superficies públicas y técnicas verificadas en Production**:
  - Home pública (`/`);
  - `robots.txt` (`Allow: /`, `Disallow: /app/, /admin/, /editorial/, /api/, /auth/`, `Host: https://www.buholex.com`, `Sitemap: https://www.buholex.com/sitemap.xml`);
  - `sitemap.xml`;
  - Política de Privacidad V1.0 (`/privacidad`, timestamp congelado `2026-10-28T22:15:28-05:00`);
  - Términos y Condiciones V1.0 (`/terminos`, timestamp congelado `2026-10-28T22:15:28-05:00`);
  - Aviso de Cookies V1.0 (`/cookies`, timestamp congelado `2026-10-28T22:15:28-05:00`);
  - Libro de Reclamaciones V2 (`/libro-de-reclamaciones`);
  - Protección de `/app`: `HTTP 307` redirect a `/iniciar-sesion?returnTo=%2Fapp` con cabecera `X-Robots-Tag: noindex, nofollow, noarchive`;
  - Protección de `/admin`: `HTTP 307` redirect a `/iniciar-sesion?returnTo=%2Fadmin` con cabecera `X-Robots-Tag: noindex, nofollow, noarchive`;
  - **Vercel Web Analytics**: validado físicamente recibiendo tráfico en Production (evidencia de primera verificación operativa: `Visitors: 1`, `Page Views: 5` en `/`, `/cookies`, `/libro-de-reclamaciones`, `/privacidad` y `/terminos`; cifras registradas únicamente como evidencia de activación operativa, no como métricas permanentes).

---

## 2. Hitos Cerrados (No Reabrir sin Evidencia de Regresión)

| Hito / Gate | Estado | Referencia / Evidencia |
| :--- | :--- | :--- |
| **L1 LEGAL / PRIVACY / COMPLAINTS** | `CLOSED` | Reconciliación legal, Libro de Reclamaciones V2 y analítica (`85ccd1a`) |
| **SEO-2A CRAWLABILITY FOUNDATION** | `CLOSED` | `robots.txt`, `sitemap.xml`, `X-Robots-Tag` y canonicals (`591176d`) |
| **LEGAL DOCUMENTS V1.0** | `PUBLISHED` | Privacidad, Términos y Cookies V1.0 (`5763c5a`) |
| **LEGAL DATES GATE** | `CLOSED` | `publishedAt` y `effectiveAt` congelados en `2026-10-28T22:15:28-05:00` (`5763c5a`) |
| **VERCEL PRODUCTION DEPLOYMENT** | `PASS` | `webbuholex-nuevo` (`https://www.buholex.com`) en estado `Ready` (`5763c5a`) |
| **PUBLIC PRODUCTION SMOKE** | `PASS` | Verificación física de rutas públicas, documentos legales y Libro de Reclamaciones |
| **PRIVATE ROUTE SEO PROTECTION** | `PASS` | `/app` y `/admin` con `HTTP 307` + `X-Robots-Tag: noindex, nofollow, noarchive` |
| **VERCEL WEB ANALYTICS** | `PASS` | Tráfico real verificado en Production (`/` y páginas legales/reclamos) |

---

## 3. Estado por Carriles del Sistema

### 3.1 Espacio Virtual Inteligente (`/app`) y Hermes (Prioridad Activa Principal)
- **Estado**: `EN DESARROLLO ACTIVO` (frente funcional prioritario).
- **Decisión funcional aprobada**: **Hermes** evolucionará progresivamente como el **Sistema Operativo Cognitivo** del Espacio Virtual Inteligente (`/app`), manteniendo la complejidad técnica detrás de una experiencia centrada en conversación, proyectos, documentos, conocimiento, jurisprudencia, herramientas, automatizaciones, agentes y futuras capacidades profesionales.
- **Implementado al `HEAD 5763c5a` en este repositorio**:
  - Frontera de autenticación y guard de `/app` (`middleware.ts`, `app/app/layout.tsx`) y separación estricta respecto de `/admin`.
  - Shell privado autenticado (`WorkspaceShell`: `WorkspaceHeader` + `WorkspaceNavigation` alimentado desde `workspaceNavigation` en `data/navigation.ts`).
  - Estado específico por ruta bajo `app/app/**`:
    - Renderizan `WorkspacePlaceholder` las 10 rutas de navegación del workspace: `/app` (`Inicio`), `/app/asistente` (`Asistente`), `/app/proyectos` (`Proyectos`), `/app/jurisprudencia` (`Jurisprudencia asistida`), `/app/documentos` (`Documentos`), `/app/automatizaciones` (`Automatizaciones`), `/app/biblioteca` (`Biblioteca`), `/app/productos` (`Productos`), `/app/servicios` (`Servicios`) y `/app/cuenta` (`Cuenta`).
    - Las rutas `/app/reclamos`, `/app/reclamos/[complaintId]` y `/app/admin/sandbox/culqi-token` no renderizan `WorkspacePlaceholder`: son rutas de compatibilidad que verifican autorización server-side de operador y redirigen hacia `/admin/*` o `/app` (con `notFound()` fuera de `preview`/`development` en el caso del sandbox de Culqi).
  - **Hermes — Análisis Jurisprudencial Autenticado (`HERMES-PROD-A2` a `A3.1`)**: endpoint `POST /api/jurisprudence/interpret`, adaptador OpenAI, orquestador con grounding verbatim y `A1.13B` reference binding, preservación segura de `returnTo` (`/jurisprudencia/<slug>?intent=analyze`), panel frontend real en `/jurisprudencia/[slug]` y capa de control PostgreSQL `hermes_control` (`0041`–`0043`) con idempotencia por operación, deduplicación en vuelo, leases de concurrencia, techo diario de llamadas y cron reconciliador.
- **Pendiente de implementar en `WebBuholex`**:
  - Conversación persistente multi-turno y reconciliación/integración de `ConversationState` (`A0.4B`) con Hermes V1;
  - Persistencia y gestión operativa de Proyectos y Documentos en `/app` (reconciliando antecedentes `CP4.87–CP4.88` / `CP4.*`);
  - Circuito económico completo: consumo medido → créditos/saldo (desacoplados de tokens brutos de proveedor) → pago/recarga → reutilización;
  - Evolución de la navegación privada hacia el esquema preliminar aprobado (`Inicio`, `Hermes`, `Proyectos`, `Automatizaciones`, `Cuenta`).
- **Siguiente paso de planificación**: elaborar el **Plan Maestro de Implementación del Espacio Virtual Inteligente y Hermes** únicamente después de ejecutar una **auditoría técnica READ-ONLY específica del repositorio** que reconcilie visión funcional vs. realidad del código.

### 3.2 Autenticación, Autorización y Separación `/app` vs `/admin`
- **Proveedor de evolución**: **Supabase Auth** (`f22c138`), manteniendo **Auth0** por compatibilidad donde corresponda.
- **Contratos de tipos vigentes**: `provider: "auth0" | "supabase"` (`types/auth.ts`) y `AuthenticationProviderKind = "auth0_oidc" | "supabase_auth"` (`types/authentication-configuration.ts`).
- **Autoridad de autorización**: PostgreSQL (`schema authorization`) continúa siendo la autoridad de autorización institucional (`3cde264`, `8b16999`). No se introduce dependencia conceptual de `auth.uid()` como mecanismo central de autorización.
- **Separación de áreas**: `/app` es el área privada del cliente (Espacio Virtual Inteligente); `/admin` es el backoffice interno de operadores. Una sesión autenticada de cliente nunca equivale a autorización de operador interno.

### 3.3 Legal, Privacidad y Libro de Reclamaciones (`L1`)
- **Documentos Legales V1.0 (`PUBLISHED`)**: `/privacidad`, `/terminos` y `/cookies` publicados con timestamp oficial congelado `2026-10-28T22:15:28-05:00` para `publishedAt` y `effectiveAt` (`lib/legal/legal-documents.ts`).
- **Libro de Reclamaciones V2 (`CLOSED` en código y desplegado)**: payload V2, `truthfulnessConfirmed` obligatorio, privacidad presentada informativamente (sin consentimiento ficticio), versiones legales y `submittedAt` server-authoritative, constancia/receipt HTML descargable e imprimible, idempotencia (sin usar `idempotencyKey` como credencial de acceso), no captura de IP/User-Agent, `legalContext` protegido en snapshot, calendario nacional de feriados actualizado e histórico V1 preservado. El envío real de correo electrónico no está físicamente implementado todavía.

### 3.4 SEO-2A y Crawlability Pública
- **Estado**: `CLOSED` y verificado en Production (`591176d`).
- **Configuración canónica**: host `https://www.buholex.com`, `trailingSlash: false`, `robots.txt` con `Allow: /` y `Disallow: /app/, /admin/, /editorial/, /api/, /auth/`, `sitemap.xml` público, y cabeceras `X-Robots-Tag: noindex, nofollow, noarchive` en prefijos privados (`/app`, `/admin`, `/editorial`, `/api`, `/auth`).
- **Nota de seguridad**: `robots.txt` optimiza crawl budget y **no es un mecanismo de seguridad**; la protección real depende de autenticación y autorización server-side. La apertura de crawlability pública tampoco implica que toda página dinámica futura esté ya indexable o SEO-ready.

### 3.5 Jurisprudencia (Dos Carriles Diferenciados)
1. **Carril A — Jurisprudencia Pública**: fuente pública/indexable y futuro motor de adquisición SEO (`/jurisprudencia`, `/jurisprudencia/[slug]`). Incluye pipeline de ingesta canónica de producción (`e4bb9fa`, `scripts/jurisprudence-ingest-production.ts`) con un piloto real ya ingerido en Production (`1417-2005-AA/TC`). La publicación dinámica general y la verificación física completa del workflow institucional de governance/publication runtime mantienen trabajo pendiente.
2. **Carril B — Jurisprudencia dentro de Hermes**: capacidad cognitiva autenticada (`POST /api/jurisprudence/interpret` hoy operativo sobre slugs públicos publicados) y dirección futura en la que Hermes consultará jurisprudencia como herramienta/RAG integrada dentro del Espacio Virtual Inteligente.

### 3.6 Servicios y Reencuadre de `DEMAND-1`
- **Catálogo público (`/servicios`, `/servicios/[slug]`)**: desplegado en Production con fuente en `data/services.ts` y modalidad `quote_required` (`allowsImmediatePayment: false`).
- **Reencuadre de `DEMAND-1`**: redefinido principalmente como identificación de servicios, mercados y capacidades que Hermes pueda crear, potenciar, automatizar y escalar (no como mandato para fabricar decenas de páginas SEO). Incluye la exploración del mercado **externo** de tokens, criptoactivos y activos digitales para servicios profesionales futuros (sin emitir un token propio de BúhoLex ni confundirlo con los créditos internos de consumo de Hermes).

---

## 4. Entorno e Instalación Local

- **Entorno**: Node.js 22+, pnpm 11+, Next.js 15, React 19, TypeScript, PostgreSQL/Supabase, Drizzle ORM, Zod, Vitest.

```bash
pnpm install
pnpm dev
```

### Comandos de Validación
```bash
pnpm lint          # Verificación de código estático
pnpm typecheck     # Verificación de tipos TypeScript
pnpm test          # Pruebas unitarias y de integración
pnpm build         # Construcción del bundle de producción
```

---

## 5. Reglas Git / Gravity (Obligatorio)

El agente de IA (Gravity):
- Audita, implementa, prueba, corrige o documenta según lo expresamente autorizado.
- **Deja los cambios únicamente en el working tree** para revisión humana.
- **NUNCA ejecuta** `git add`, `git commit` ni `git push` sin autorización explícita.
- **NO debe mutar** infraestructura de STAGING ni de PRODUCTION, bases de datos, Vercel, Supabase, Auth0, Culqi, migraciones remotas ni configuración de entorno salvo que la instrucción autorice expresamente esa acción exacta.
- **NO altera** `.env` ni secretos, ni limpia artefactos históricos/scratch fuera de alcance.

El flujo humano obligatorio es:
1. Revisar el reporte de Gravity.
2. `git status`
3. `git diff`
4. Staging manual selectivo.
5. `git diff --cached`
6. `git diff --check`
7. Ejecutar las pruebas requeridas (`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` según corresponda).
8. `commit` manual.

**NUNCA USAR `git add .` (`NEVER USE git add .`)**

---

## 6. Documentación Técnica Canónica (Fuentes de Verdad)

- Resumen del Sistema: [docs/architecture/system-overview.md](docs/architecture/system-overview.md)
- Arquitectura Owl, Hermes y Espacio Virtual Inteligente: [docs/architecture/owl-hermes-architecture.md](docs/architecture/owl-hermes-architecture.md)
- Fronteras de Seguridad, Auth y SEO-2A: [docs/architecture/security-boundaries.md](docs/architecture/security-boundaries.md)
- Arquitectura de Autenticación y Áreas Privadas: [docs/auth-boundary-architecture.md](docs/auth-boundary-architecture.md)
- Guard de Rutas Privadas (`/app` y `/admin`): [docs/workspace-route-guard.md](docs/workspace-route-guard.md)
- Navegación Pública, de Acceso, Privada (`/app`) y Backoffice (`/admin`): [docs/public-workspace-navigation.md](docs/public-workspace-navigation.md)
- Fronteras de Acceso del Producto: [docs/access-boundaries.md](docs/access-boundaries.md)
- Roadmap Técnico y Dirección Funcional Preliminar de Hermes: [docs/roadmap/technical-roadmap.md](docs/roadmap/technical-roadmap.md)
- Arquitectura de Jurisprudencia: [docs/architecture/jurisprudence-architecture.md](docs/architecture/jurisprudence-architecture.md)
- Estado Detallado de Jurisprudencia: [docs/jurisprudence/current-status.md](docs/jurisprudence/current-status.md)
- Ingestión Oficial de Jurisprudencia: [docs/jurisprudence/official-ingestion.md](docs/jurisprudence/official-ingestion.md)
- Pipeline de Publicación de Jurisprudencia: [docs/jurisprudence/publication-pipeline.md](docs/jurisprudence/publication-pipeline.md)
- Estado Detallado de Servicios y Reencuadre `DEMAND-1`: [docs/services/current-status.md](docs/services/current-status.md)
- Libro de Reclamaciones y Release Productivo (`L1`): [docs/complaints-production-release.md](docs/complaints-production-release.md)
- Analítica Web y Modelo de Eventos: [docs/analytics-event-model.md](docs/analytics-event-model.md)
- Freezes y Diseños Específicos de Hermes:
  - [docs/hermes/HERMES-PROD-A2-FREEZE.md](docs/hermes/HERMES-PROD-A2-FREEZE.md)
  - [docs/hermes/HERMES-PROD-A2.4-FREEZE.md](docs/hermes/HERMES-PROD-A2.4-FREEZE.md)
  - [docs/hermes/HERMES-PROD-A2.5-DESIGN.md](docs/hermes/HERMES-PROD-A2.5-DESIGN.md)
  - [docs/hermes/HERMES-PROD-A3.1-CONTROLS-DESIGN.md](docs/hermes/HERMES-PROD-A3.1-CONTROLS-DESIGN.md)
