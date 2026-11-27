# Technical Roadmap & Product Direction

Este documento registra el estado real del proyecto BúhoLex al `HEAD b905eff9c73847acfae59a245fd990319b68c08e` (`b905eff` — evolución hacia EVII-04) en el repositorio canónico `C:\Projects\Buholex-rev\WebBuholex` (rama `main`), los hitos ya cerrados y verificados en Production, el estado actual de los carriles técnicos y la evolución ejecutada del **Espacio Virtual Inteligente (EVII, `/app`)**, el agente **MisharuDeep**, la **Sala de Deliberación** y el motor interno **Hermes**.

---

## 1. Estado General del Proyecto (`HEAD b905eff`)

- **Production desplegado y verificado (`HEAD 5763c5a`)**:
  - **Proyecto Vercel**: `webbuholex-nuevo`
  - **Dominio canónico**: `https://www.buholex.com` (`trailingSlash: false`)
  - **Estado verificado**: `Ready` · `Current deployment`
  - Carriles públicos verificados: `L1 Legal / Privacy / Complaints`, `SEO-2A Crawlability Foundation`, `Documentos Legales V1.0`, y analítica en vivo.
- **Evolución del Repositorio hacia `HEAD 3aa6842`**:
  - Implementación y cierre de las fases **EVII-01A** (Fundación PostgreSQL `workspace_private`), **EVII-01B** (Mensajes cifrados AES-256-GCM, orquestador transaccional TX1/TX2/TX3, APIs de proyectos/conversaciones, cliente Hermes), y **EVII-04** (Interfaz de **MisharuDeep** en `/app/asistente` y gestor de proyectos en `/app/proyectos`).
  - Liquidación administrativa de operaciones ambiguas (`0056`, `hermes_control.administrative_resolutions`).
  - Fundación relacional y aislamiento de roles para dispensas comerciales dual-control (`0057` y `0058`).
  - Paquete `PKG2-P2` commiteado (`3aa6842`): repositorio tipado de dispensas comerciales (`hermes-commercial-waiver-repository.ts`).

---

## 2. Hitos Cerrados y Verificados

| Hito / Gate | Estado | Commit / Evidencia Verificada |
| :--- | :--- | :--- |
| **L1 LEGAL / PRIVACY / COMPLAINTS** | `CLOSED` | `85ccd1a` (`feat: reconcile legal pages complaints and privacy analytics`) |
| **SEO-2A CRAWLABILITY FOUNDATION** | `CLOSED` | `591176d` (`feat: establish public crawlability and canonical seo foundation`) |
| **LEGAL DOCUMENTS V1.0** | `PUBLISHED` | `5763c5a` (`chore: publish legal document version 1.0`) — Privacidad, Términos y Cookies V1.0 |
| **LEGAL DATES GATE** | `CLOSED` | Timestamp oficial congelado `2026-10-28T22:15:28-05:00` en documentos legales |
| **VERCEL PRODUCTION DEPLOYMENT** | `PASS` | Deployment de `5763c5a` en `webbuholex-nuevo` (`https://www.buholex.com`) en estado `Ready` |
| **PUBLIC PRODUCTION SMOKE** | `PASS` | Verificados en vivo: `/`, `/robots.txt`, `/sitemap.xml`, `/privacidad`, `/terminos`, `/cookies`, `/libro-de-reclamaciones` |
| **PRIVATE ROUTE SEO PROTECTION** | `PASS` | `/app` y `/admin` con `HTTP 307` hacia login + `X-Robots-Tag: noindex, nofollow, noarchive` |
| **VERCEL WEB ANALYTICS** | `PASS` | Validado físicamente recibiendo tráfico en Production |
| **EVII-01A (WORKSPACE PRIVATE FOUNDATION)** | `CLOSED` | `3dc97d3` — Esquema `workspace_private` y tabla `projects` (migración `0045`) |
| **EVII-01B.1 (ENCRYPTED MESSAGES)** | `CLOSED` | `48e2fdc` — Mensajes cifrados con AES-256-GCM y clave versionada (migración `0046`) |
| **EVII-01B.2 (OPERATION BINDING)** | `CLOSED` | `81161d5` — Enlace de mensajes a `hermes_control.analysis_operations` (migración `0047`) |
| **EVII-01B.3A–D (TRANSACTION COORDINATOR & TX1/TX2/TX3)** | `CLOSED` | `9691955` a `40c3f63` — Coordinador multi-esquema, reserva atómica TX1, despacho protegido CAS TX2 y finalización TX3 (migraciones `0048`–`0052`) |
| **EVII-01B.3E–H (WORKSPACE APIS & CLIENT)** | `CLOSED` | `e1f7463` a `226fd5f` — Replay fiel, APIs de conversación, gestión de proyectos y estado de ciclo de vida (migraciones `0053`–`0054`) |
| **EVII-01B.3I–J (BROWSER E2E & ROBUSTNESS)** | `CLOSED` | `346b35d` a `7176176` — Integración frontend, aceptación de sujetos y suite E2E de navegador autenticado |
| **EVII-04 (MISHARUDEEP ASSISTANT INTERFACE)** | `CLOSED` | `ca78609` — Interfaz de **MisharuDeep** en `/app/asistente` (`HermesAssistantInterface`), dual context y descarte preventivo |
| **HERMES ADMIN RESOLUTIONS (D6-B6-B)** | `CLOSED` | `73982ef` a `8ed7370` — Resoluciones administrativas para operaciones ambiguas (migraciones `0055`–`0056`) |
| **HERMES COMMERCIAL WAIVER ROLE ISOLATION (PKG-2-P1)** | `CLOSED` | `49c3481`, `d37531e` — Migraciones `0057` y `0058`: dual-control y roles aislados `hermes_waiver_*` |
| **HERMES COMMERCIAL WAIVER REPOSITORY (PKG-2-P2)** | `COMMITTED / LAB-VERIFIED` | `3aa6842` — `lib/hermes/control/hermes-commercial-waiver-*` y suite de tests (30 unit tests en memoria pasando) |
| **EVII-04 SUB-HITO (SALA DE DELIBERACIÓN RESPONSIVE — F2-UX-I3-I3)** | `CLOSED` | `31c174d` — Sala de ancho completo, compositor 860px, encabezado contextual compacto y panel accesible bajo demanda (`aria-modal="true"`) |
| **EVII-04 SUB-HITO (RENDERIZADOR MARKDOWN GFM FIEL — F2-UX-I3-A3-R1)** | `CLOSED` | `b905eff` — `MisharuRenderer`: autonomía argumentativa, compilación AST `react-markdown` + `remark-gfm`, `safe-url.ts`, imágenes inertes y 27 pruebas dedicadas pasando |
| **EVII-04 (FASE INTEGRAL SALA DE DELIBERACIÓN)** | `PENDING CRITERIA` | La fase integral permanece sujeta a sus criterios de aceptación finales y gates de integración |

---

## 3. Estado Actual por Carriles Técnicos

### 3.1 Identidades y Separación Conceptual
- **MisharuDeep**: Agente jurídico cognitivo de BúhoLex, identidad funcional y comercial visible al usuario dentro del Espacio Virtual Inteligente (`/app/asistente/`).
- **Hermes (Denominación técnica heredada)**: Denominación técnica de componentes de ejecución, control transaccional, cuotas, persistencia y operaciones administrativas (`lib/hermes/`, `hermes_control`). Se conserva por compatibilidad técnica y será objeto de refactorización progresiva cuando corresponda intervenir dichos componentes en la preparación para producción; su presencia en el código representa compatibilidad técnica, no una segunda identidad de agente jurídico cognitivo ni un motor cognitivo independiente y permanente de MisharuDeep.
- **BúhoLex**: Plataforma jurídica institucional y Espacio Virtual Inteligente (`/app`).
- **LitisBot**: Plataforma LegalTech externa separada (ADR-032).

### 3.2 Carril Espacio Virtual Inteligente (`/app`)
- **Implementado en código**:
  - `/app/asistente`: **Sala de Deliberación de MisharuDeep** (`HermesAssistantInterface`). Experiencia visual a ancho completo, compositor ergonómico centrado de 860px, encabezado contextual compacto con guardia de navegación en procesamiento activo, panel contextual bajo demanda con aislamiento modal accesible (`aria-modal="true"`, foco atrapado, compensación de scroll), diálogo accesible de protección de borradores, renderizador Markdown GFM fiel (`MisharuRenderer`, AST, `safe-url.ts`, imágenes inertes, tablas responsive) y suite de 230 pruebas pasando. Carga de hilos por proyecto o generales, envío atómico, recepción y descifrado de mensajes, reintentos idempotentes y descarte seguro en cambio de ámbito.
  - `/app/proyectos`: Gestión privada de expedientes/proyectos (`HermesProjectsManager`) con enlace de apertura en MisharuDeep.
  - Pipeline de orquestación TX1/TX2/TX3 con garantías at-most-once y descarte de respuestas canceladas (*drain-discard*).
- **Rutas con `WorkspacePlaceholder`**: `/app` (`Inicio`), `/app/jurisprudencia`, `/app/documentos`, `/app/automatizaciones`, `/app/biblioteca`, `/app/productos`, `/app/servicios`, `/app/cuenta`.
- **Bloqueo de Proveedor en Producción/Staging**: `SimulatedWorkspaceConversationProvider` está aislado para desarrollo local y tests. Producción y Staging fallan cerrado (`real_conversational_provider_missing`) hasta que se apruebe e integre un adaptador LLM real para conversaciones.
- **Billetera y Recarga Pendientes**: La contabilidad técnica opera mediante `subject_entitlements` y `subject_quota_usage` en `hermes_control`. La billetera visible al usuario con recarga de saldo/créditos monetizables permanece pendiente de diseño e implementación.

### 3.3 Carril Administrativo y Dispensas Comerciales (Hermes Admin)
- Resoluciones administrativas operativas en backend (`POST /api/admin/hermes/resolutions`) para liquidar estados `policy_pending` (`confirm_consumed`, `confirm_unconsumed`, `waive_commercial`).
- Fundación dual-control y roles PostgreSQL NOLOGIN completada en migraciones `0057` y `0058`.
- Repositorio tipado `HermesCommercialWaiverRepository` commiteado en `3aa6842` (`PKG2-P2`, cerrado en Git tras revisión de código).
- Exposición HTTP para flujo dual-control de dispensas comerciales (`PKG-3`) permanece pendiente de autorización independiente.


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
