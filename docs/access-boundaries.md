# Fronteras de acceso de BúhoLex

Este documento describe las fronteras de acceso entre la superficie pública, el Espacio Virtual Inteligente (`/app`) y el backoffice interno (`/admin`) al `HEAD 5763c5a`.

---

## 1. Nivel Público (`loginRequired: false`, `paymentRequired: false`)

Disponible públicamente en Production (`https://www.buholex.com`):
- Portada institucional (`/`), catálogo y fichas de Servicios (`/servicios`, `/servicios/[slug]`), Consulta Profesional (`/consulta-profesional`), Nosotros (`/nosotros`), Contacto (`/contacto`) y Explorar (`/explorar`).
- Buscador y detalle público de Jurisprudencia (`/jurisprudencia`, `/jurisprudencia/[slug]`, `/api/jurisprudence/search`).
- Documentos Legales V1.0 (`/privacidad`, `/terminos`, `/cookies` con timestamp congelado `2026-10-28T22:15:28-05:00`) y Libro de Reclamaciones V2 (`/libro-de-reclamaciones`, `POST /api/complaints`).
- Vistas informativas del espacio inteligente (`/espacio`, `/asistente`).

---

## 2. Nivel Autenticado de Cliente (`/app` y Capacidades de Hermes)

- **Autenticación real implementada**:
  - Soporte provider-neutral con **Supabase Auth** (proveedor elegido para evolución) y **Auth0** (compatibilidad), gestionado mediante `getWorkspaceSession()` y `middleware.ts`.
- **Análisis Jurisprudencial con Hermes (`POST /api/jurisprudence/interpret`)**:
  - Operativo en código (`HERMES-PROD-A2` a `A3.1`) desde `/jurisprudencia/[slug]` ("Analizar con Búho").
  - Exige sesión autenticada (`401 authentication_required` para anónimos), preservación segura de intención (`/jurisprudencia/<slug>?intent=analyze`) y verificación de controles en PostgreSQL (`hermes_control`: elegibilidad/cuota en `subject_entitlements` y `subject_quota_usage`, idempotencia por `Idempotency-Key`, deduplicación en vuelo, lease de concurrencia y techo diario de llamadas).
- **Espacio Virtual Inteligente (`/app`) — En Desarrollo Activo**:
  - Protegido en Production (`HTTP 307` hacia `/iniciar-sesion?returnTo=%2Fapp` con `X-Robots-Tag: noindex, nofollow, noarchive`).
  - Al `HEAD 5763c5a`, las diez rutas funcionales principales del workspace declaradas en `workspaceNavigation` —`Inicio`, `Asistente`, `Proyectos`, `Jurisprudencia asistida`, `Documentos`, `Automatizaciones`, `Biblioteca`, `Productos`, `Servicios` y `Cuenta`— renderizan `WorkspacePlaceholder`. El árbol `/app` contiene además rutas especiales de compatibilidad/guard que no son `WorkspacePlaceholder`.
  - El circuito completo de **Hermes V1** dentro de `/app` (`usuario autenticado → Hermes → conversación → adjuntos/documentos → análisis → consumo medido → créditos/saldo → pago o recarga → nueva utilización`) constituye el frente prioritario pendiente de completar.

---

## 3. Nivel Operador Interno (`/admin`)

- Exclusivo para operadores internos autorizados en PostgreSQL (`schema authorization`).
- Protegido en `app/admin/layout.tsx` mediante sesión autenticada **más** `resolveAdminOperatorEligibility`.
- Nunca se confunde la sesión autenticada de un cliente de `/app` con la autorización de un operador interno de `/admin`.
