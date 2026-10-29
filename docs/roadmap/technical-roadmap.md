# Technical Roadmap & Product Direction

Este documento registra el estado real del proyecto BúhoLex al `HEAD 5763c5a` (`5763c5aeeebbc91a52edca1cd33f03a78000967a`) en el repositorio canónico `C:\Projects\Buholex-rev\WebBuholex` (rama `main`), los hitos ya cerrados y verificados en Production, el estado actual de los carriles técnicos y la dirección funcional preliminar aprobada para el **Espacio Virtual Inteligente (`/app`)** y **Hermes**.

---

## 1. Estado General del Proyecto (`HEAD 5763c5a`)

- **Production está desplegado y verificado con éxito en el estado actual (`HEAD 5763c5a`)**:
  - **Proyecto Vercel**: `webbuholex-nuevo`
  - **Dominio canónico**: `https://www.buholex.com` (`trailingSlash: false`)
  - **Estado del deployment**: `Status: Ready` · `Environment: Production` · `Current deployment`
- **El desarrollo continúa de forma activa**:
  - Los carriles `L1 Legal / Privacy / Complaints`, `SEO-2A Crawlability Foundation`, `Documentos Legales V1.0`, producción pública básica y `Vercel Web Analytics` han sido desplegados y verificados.
  - **El objetivo prioritario siguiente** es completar el **Espacio Virtual Inteligente del usuario (`/app`)**, con **Hermes** como núcleo cognitivo (**Sistema Operativo Cognitivo**), hasta alcanzar un circuito operativo y monetizable de conversación, proyectos, documentos, consumo medido, créditos y pago/recarga, e incorporar posteriormente automatizaciones, agentes y verticales profesionales.

---

## 2. Hitos Cerrados y Verificados (No Reabrir sin Evidencia de Regresión)

| Hito / Gate | Estado | Commit / Evidencia Verificada |
| :--- | :--- | :--- |
| **L1 LEGAL / PRIVACY / COMPLAINTS** | `CLOSED` | `85ccd1a` (`feat: reconcile legal pages complaints and privacy analytics`) |
| **SEO-2A CRAWLABILITY FOUNDATION** | `CLOSED` | `591176d` (`feat: establish public crawlability and canonical seo foundation`) |
| **LEGAL DOCUMENTS V1.0** | `PUBLISHED` | `5763c5a` (`chore: publish legal document version 1.0`) — Privacidad, Términos y Cookies V1.0 |
| **LEGAL DATES GATE** | `CLOSED` | Timestamp oficial congelado `2026-10-28T22:15:28-05:00` en `publishedAt` y `effectiveAt` de los tres documentos |
| **VERCEL PRODUCTION DEPLOYMENT** | `PASS` | Deployment de `5763c5a` en `webbuholex-nuevo` (`https://www.buholex.com`) en estado `Ready` / `Current deployment` |
| **PUBLIC PRODUCTION SMOKE** | `PASS` | Verificados en vivo: `/`, `/robots.txt`, `/sitemap.xml`, `/privacidad`, `/terminos`, `/cookies`, `/libro-de-reclamaciones` |
| **PRIVATE ROUTE SEO PROTECTION** | `PASS` | `/app` y `/admin` responden `HTTP 307` hacia `/iniciar-sesion?returnTo=%2Fapp` y `/iniciar-sesion?returnTo=%2Fadmin` con `X-Robots-Tag: noindex, nofollow, noarchive` |
| **VERCEL WEB ANALYTICS** | `PASS` | Validado físicamente recibiendo tráfico en Production (primera verificación observada: `Visitors: 1`, `Page Views: 5` en `/`, `/cookies`, `/libro-de-reclamaciones`, `/privacidad`, `/terminos`; evidencia de operatividad, no métrica permanente) |

---

## 3. Estado Actual por Carriles Técnicos

### 3.1 Carril Legal, Privacidad y Libro de Reclamaciones (`L1` — `CLOSED`)
- **Documentos Legales V1.0**: publicados en `/privacidad`, `/terminos` y `/cookies` con timestamp congelado `2026-10-28T22:15:28-05:00` (no debe modificarse ni reemplazarse por fechas dinámicas).
- **Libro de Reclamaciones V2**: operativo con payload V2, `truthfulnessConfirmed` obligatorio, privacidad presentada informativamente sin consentimiento ficticio, versiones legales y `submittedAt` server-authoritative, receipt HTML descargable/imprimible, idempotencia sin usar `idempotencyKey` como credencial de acceso, no captura de IP/User-Agent, `legalContext` protegido en snapshot, calendario nacional de feriados actualizado e histórico V1 preservado. El envío real de correo electrónico no está implementado físicamente todavía.

### 3.2 Carril SEO-2A (`CLOSED`)
- `robots.txt` expone `Allow: /`, `Disallow: /app/, /admin/, /editorial/, /api/, /auth/`, `Host: https://www.buholex.com` y `Sitemap: https://www.buholex.com/sitemap.xml`.
- Las rutas privadas llevan `X-Robots-Tag: noindex, nofollow, noarchive` y su seguridad real depende de autenticación/autorización server-side (nunca de `robots.txt`).
- La apertura de crawlability pública no implica que toda página dinámica futura esté ya indexable o SEO-ready; la jurisprudencia dinámica mantiene trabajo posterior pendiente.

### 3.3 Carril Autenticación y Áreas Privadas (`/app` y `/admin`)
- **Supabase Auth** (`f22c138`) es el proveedor elegido para evolución; **Auth0** permanece por compatibilidad (`provider: "auth0" | "supabase"`, `config: "auth0_oidc" | "supabase_auth"`).
- **PostgreSQL (`schema authorization`)** se mantiene como autoridad central de autorización institucional (`3cde264`, `8b16999`), sin dependencia conceptual de `auth.uid()` como mecanismo central de autorización.
- `/app` corresponde al **Espacio Virtual Inteligente** del cliente; `/admin` corresponde al backoffice interno de operadores.

### 3.4 Carril Jurisprudencia (Dos Carriles Diferenciados)
1. **Jurisprudencia Pública (Adquisición SEO y Fuente Oficial)**:
   - Fases `J1-E` a `J1-G.8`, `J2-A.2G`, `J2-A.2J`, `J2-A.2K-F2`, `J2-A.3`, `J2-WEB-HYGIENE-A1`, `J2-WEB-PROVENANCE-P1/D1/D2` y composición `D3-B6` cerradas en código.
   - **Ingesta canónica en Production (`e4bb9fa`)**: implementada en `lib/jurisprudence/jurisprudence-production-ingestion.ts` y `scripts/jurisprudence-ingest-production.ts`, con un piloto real ya ingerido en Production (`1417-2005-AA/TC`).
   - La publicación dinámica general y la validación E2E viva completa del workflow institucional de governance/publication runtime conservan trabajo pendiente.
2. **Jurisprudencia dentro de Hermes**:
   - **Implementado en código (`HERMES-PROD-A2` a `A3.1`)**: endpoint autenticado `POST /api/jurisprudence/interpret` por slug público, con grounding verbatim exacto, `A1.13B` reference binding, preservación segura de `returnTo` (`/jurisprudencia/<slug>?intent=analyze`), panel en `/jurisprudencia/[slug]` y capa PostgreSQL `hermes_control` (`0041`–`0043`).
   - **Dirección futura**: Hermes podrá consultar jurisprudencia como herramienta/RAG integrada dentro del Espacio Virtual Inteligente (`/app`), sin confundir dicha capacidad con la página pública de jurisprudencia.

### 3.5 Carril Espacio Virtual Inteligente (`/app`), `ConversationState` y Proyectos/Documentos
- **Rutas bajo `app/app/**` en `WebBuholex` (`HEAD 5763c5a`)**: protegidas por sesión autenticada y envueltas en `WorkspaceShell` (`app/app/layout.tsx`). Las 10 rutas de navegación del workspace (`/app`, `/app/asistente`, `/app/proyectos`, `/app/jurisprudencia`, `/app/documentos`, `/app/automatizaciones`, `/app/biblioteca`, `/app/productos`, `/app/servicios` y `/app/cuenta`) renderizan actualmente `WorkspacePlaceholder`, mientras que `/app/reclamos`, `/app/reclamos/[complaintId]` y `/app/admin/sandbox/culqi-token` son rutas server-side de compatibilidad/redirección hacia `/admin/*` o `/app`.
- **Reconciliación de `A0.4B — ConversationState Transaction`**:
  - Conectado conceptualmente con **Hermes V1** dentro del Espacio Virtual Inteligente.
  - En `WebBuholex` (`5763c5a`) está implementada y verificada la máquina de estados e idempotencia de operaciones de análisis jurisprudencial en PostgreSQL (`hermes_control.analysis_operations`: `Idempotency-Key`, `reserved` → `provider_dispatch_started`, `outcome_unknown`, lease fencing y cron reconciliador).
  - El modelo `ConversationState` multi-turno con/sin adjuntos descrito en nuestros antecedentes funcionales —`userMessageId` server-side, `CONVERSATION_SAVED`, claim CAS → `PROVIDER_STARTED`, `executionToken`, replay `SAVED` sin repetir reasoning, `409 outcome unknown` y cifrado V2 / no plaintext Mongo— no ha sido localizado en el working tree actual ni en el historial Git disponible del repositorio canónico al `HEAD 5763c5a`. Su procedencia e implementación física no están acreditadas por el repositorio actual. Debe conservarse únicamente como antecedente sujeto a reconciliación durante la auditoría previa al Plan Maestro de Hermes V1.
- **Reconciliación de Proyectos y Documentos (`CP4.87–CP4.88 / CP4.*`)**:
  - La dirección funcional aprobada es `Proyecto → memoria/contexto → conversaciones → documentos → resultados → automatizaciones futuras`.
  - El antecedente conocido sobre archivos de caso/proyecto —`archive/restore`, tarjetas archivadas compactas, `pending` por documento, `useCaseDocuments`, `useArchivedCaseDocuments` y trabajo posterior identificado como `CP4.*`— no ha sido localizado en el working tree actual ni en el historial Git disponible del repositorio canónico al `HEAD 5763c5a`. El commit de referencia `031f4c1` tampoco existe en las refs Git disponibles. Por tanto, debe conservarse exclusivamente como antecedente funcional sujeto a reconciliación durante la auditoría previa al Plan Maestro, sin asumir que existe código recuperable o migrable.
- **Circuito Económico Pendiente de Completar**:
  - `usuario autenticado → Hermes → conversación → adjuntos/documentos → análisis → consumo medido → créditos/saldo → pago o recarga → nueva utilización`.
  - Los créditos visibles al usuario permanecerán desacoplados de tokens OpenAI/NVIDIA, costo interno de proveedor y conteo bruto de tokens. Ni la wallet ni el billing de recarga de créditos están operativos aún en el código actual.

---

## 4. Reencuadre de `DEMAND-1` y Distinción del Mercado de Tokens / Activos Digitales

### 4.1 Reencuadre de `DEMAND-1`
`DEMAND-1` **no debe interpretarse como una investigación exclusivamente SEO ni como mandato para fabricar decenas de páginas SEO**. Queda redefinido principalmente como la **identificación de servicios, mercados y capacidades que Hermes pueda**:
- crear;
- potenciar;
- automatizar;
- escalar.

**Verticales preliminares identificados (DIRECCIÓN DE PRODUCTO — NO IMPLEMENTADOS)**:
1. Jurídico avanzado;
2. Jurisprudencia;
3. Contratación pública;
4. Derecho administrativo;
5. Auditoría inteligente;
6. Copiloto pericial;
7. Automatización jurídica;
8. Contabilidad inteligente;
9. Finanzas empresariales;
10. Finanzas patrimoniales;
11. Ciberseguridad;
12. Delitos informáticos;
13. Forensia digital;
14. Compliance;
15. Automatizaciones B2B;
16. Agentes profesionales;
17. Activos digitales;
18. Mercado de tokens.

### 4.2 Mercado Externo de Tokens y Activos Digitales vs. Créditos Internos de Hermes
- **BúhoLex NO ha decidido emitir un token propio, ni tokenizar BúhoLex o LitisBot.**
- La oportunidad identificada consiste en explotar profesionalmente el **mercado EXTERNO** de tokens, criptoactivos, activos digitales y activos tokenizados mediante futuros servicios y capacidades asistidas por Hermes:
  - due diligence;
  - tokenomics;
  - compliance PSAV;
  - AML/KYC;
  - fiscalidad;
  - fraude cripto;
  - forensia blockchain;
  - seguridad de wallets;
  - smart contracts;
  - tokenización de activos;
  - gobernanza;
  - controversias.
- Este vertical de servicios sobre el mercado externo de activos digitales es **completamente distinto** del sistema interno de **créditos de consumo** de Hermes dentro del Espacio Virtual Inteligente.

---

## 5. Hoja de Ruta Funcional Preliminar de Hermes (Dirección Preliminar)

> [!WARNING]
> **Importante**: La secuencia siguiente documenta la **DIRECCIÓN FUNCIONAL PRELIMINAR** aprobada de producto. **NO constituye todavía el Plan Maestro técnico definitivo** ni representa tickets o fases cerradas de implementación.

- **HERMES V1 (Producto monetizable mínimo)**:
  - conversación persistente;
  - proyectos;
  - documentos/adjuntos;
  - jurisprudencia como herramienta;
  - consumo medido;
  - créditos;
  - pago/recarga;
  - derivación profesional.
- **HERMES V1.5**:
  - memoria estructurada;
  - herramientas;
  - primeras automatizaciones;
  - inteligencia de costos/modelos.
- **HERMES V2 (Asistente profesional multidisciplinario)**:
  - jurídico avanzado;
  - copiloto pericial;
  - contabilidad;
  - finanzas;
  - auditoría.
- **HERMES V2.5**:
  - ciberseguridad;
  - delitos informáticos;
  - forensia digital.
- **HERMES V3**:
  - agentes profesionales;
  - orquestación;
  - soluciones B2B;
  - verticales avanzados;
  - activos digitales / mercado de tokens.

---

## 6. Siguiente Paso de Planificación: Plan Maestro Pendiente

El siguiente paso formal de planificación será elaborar el:

**PLAN MAESTRO DE IMPLEMENTACIÓN DEL ESPACIO VIRTUAL INTELIGENTE Y HERMES**

Dicho Plan Maestro se elaborará **ÚNICAMENTE DESPUÉS** de realizar una **auditoría técnica READ-ONLY específica**. La futura auditoría READ-ONLY utilizará el repositorio canónico `C:\Projects\Buholex-rev\WebBuholex` y cualquier antecedente documental expresamente suministrado como contexto; no debe presuponer la existencia de código recuperable en repositorios externos o retirados.

El futuro Plan Maestro deberá reconciliar **VISIÓN FUNCIONAL vs. REALIDAD DEL CÓDIGO** y establecer fases ejecutables reales con definiciones precisas de:
- objetivo y alcance;
- dependencias;
- arquitectura y contratos;
- persistencia;
- seguridad y privacidad;
- monetización (consumo medido, créditos, pagos/recargas);
- pruebas unitarias, integración y E2E;
- observabilidad y rollback;
- criterios de aceptación.
