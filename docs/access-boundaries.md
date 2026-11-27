# Fronteras de acceso de BúhoLex

Este documento describe las fronteras de acceso entre la superficie pública, el Espacio Virtual Inteligente (`/app`) y el backoffice interno (`/admin`) al `HEAD b905eff9c73847acfae59a245fd990319b68c08e` (`b905eff` — evolución hacia EVII-04).

---

## 1. Nivel Público (`loginRequired: false`, `paymentRequired: false`)

Disponible públicamente en Production (`https://www.buholex.com`):
- Portada institucional (`/`), catálogo y fichas de Servicios (`/servicios`, `/servicios/[slug]`), Consulta Profesional (`/consulta-profesional`), Nosotros (`/nosotros`), Contacto (`/contacto`) y Explorar (`/explorar`).
- Buscador y detalle público de Jurisprudencia (`/jurisprudencia`, `/jurisprudencia/[slug]`, `/api/jurisprudence/search`).
- Documentos Legales V1.0 (`/privacidad`, `/terminos`, `/cookies` con timestamp congelado `2026-10-28T22:15:28-05:00`) y Libro de Reclamaciones V2 (`/libro-de-reclamaciones`, `POST /api/complaints`).
- Vistas informativas del espacio inteligente (`/espacio`, `/asistente`): orientación institucional preliminar sin LLMs ni consumo de cuota.

---

## 2. Nivel Autenticado de Cliente (`/app` — Espacio Virtual Inteligente)

- **Identidad de Producto y Denominaciones Técnicas**:
  - **MisharuDeep**: Agente jurídico cognitivo de BúhoLex, identidad funcional y comercial visible al usuario en `/app/asistente/`.
  - **Hermes (Denominación técnica heredada)**: Denominación de componentes de ejecución, control transaccional, cuotas, persistencia y operaciones administrativas (`lib/hermes/`, `hermes_control`), conservada por compatibilidad técnica y sujeta a refactorización progresiva hacia producción.
  - **LitisBot**: Plataforma LegalTech externa separada (ADR-032).
- **Autenticación real implementada**:
  - Soporte provider-neutral con **Supabase Auth** (proveedor canónico de evolución) y **Auth0** (compatibilidad), gestionado mediante `getWorkspaceSession()` y `middleware.ts`.
  - Mapeo canónico a identificador inmutable en `hermes_control.subject_identities`.
- **Rutas Operativas del Workspace**:
  - `/app/asistente`: **Sala de Deliberación de MisharuDeep** (`HermesAssistantInterface`). Manejo de ámbito dual (`general` vs `project`), sala a ancho completo, compositor ergonómico de 860px, panel contextual bajo demanda con aislamiento modal accesible (`aria-modal="true"`), descarte preventivo y diálogo de protección de borradores, renderizado Markdown CommonMark/GFM fiel (`MisharuRenderer`), envío atómico y recepción de mensajes cifrados con AES-256-GCM.
  - `/app/proyectos`: Gestión privada de proyectos/expedientes (`HermesProjectsManager`) con enlace de apertura en MisharuDeep.
- **Rutas con `WorkspacePlaceholder`**:
  - `/app` (`Inicio`), `/app/jurisprudencia`, `/app/documentos`, `/app/automatizaciones`, `/app/biblioteca`, `/app/productos`, `/app/servicios`, `/app/cuenta`.
- **Pipeline Transaccional (TX1 / TX2 / TX3)**:
  - Implementado mediante `PostgresWorkspaceConversationOrchestrator` y `PostgresWorkspaceCrossSchemaCoordinator`.
  - TX1: Reserva atómica de cuota y persistencia del mensaje de usuario cifrado en `workspace_private.messages`.
  - TX2: Despacho protegido con CAS lease at-most-once fuera de transacción.
  - TX3: Finalización atómica con cifrado AES-256-GCM, liquidación de cuota y liberación de lease.
  - Replay fiel de mensajes guardados sin re-ejecución del LLM.
- **Limitación en Producción/Staging**: El simulador conversacional (`SimulatedWorkspaceConversationProvider`) está restringido a entornos de desarrollo y tests locales; en producción y staging el sistema falla cerrado (`real_conversational_provider_missing`) hasta que se apruebe e integre un adaptador LLM real para workspace.
- **Interpretación Jurisprudencial con Hermes (`POST /api/jurisprudence/interpret`)**:
  - Operativo en código (`HERMES-PROD-A2` a `A3.1`) desde `/jurisprudencia/[slug]`. Grounding verbatim exacto, anclaje `A1.13B` y controles en `hermes_control`.

---

## 3. Nivel Operador Interno (`/admin` — Backoffice)

- Exclusivo para operadores internos autorizados en PostgreSQL (`schema authorization`).
- Protegido en `app/admin/layout.tsx` mediante sesión autenticada **más** resolución de operador activo (`resolveAdminOperatorEligibility`).
- **Superficies operativas**:
  - Gestión y revisión de reclamos (`/admin/reclamos`, `/admin/reclamos/[complaintId]`).
  - Liquidación administrativa de operaciones en `policy_pending` (`POST /api/admin/hermes/resolutions`).
  - Sandbox de pagos Culqi (`/admin/sandbox/culqi-token`).
- **Principio inmutable**: una sesión autenticada de cliente en `/app` jamás concede acceso ni equivale a autorización de operador interno en `/admin`.
