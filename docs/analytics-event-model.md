# Analítica Web y Modelo de Eventos

Este documento describe el estado real de la analítica web en Production y el contrato de eventos de dominio en `C:\Projects\Buholex-rev\WebBuholex` al `HEAD 5763c5a`.

---

## 1. Vercel Web Analytics en Production (`PASS` / Operativo)

- **Implementación**: `<Analytics />` de `@vercel/analytics/react` montado en el layout raíz [`app/layout.tsx`](../app/layout.tsx) (incorporado en `85ccd1a` y desplegado en Production en `5763c5a`).
- **Estado en Production (`https://www.buholex.com`, proyecto `webbuholex-nuevo`)**:
  - Físicamente validado recibiendo tráfico real en Production (`VERCEL WEB ANALYTICS = PASS`).
  - **Evidencia de primera verificación operativa observada**:
    - `Visitors: 1`
    - `Page Views: 5`
    - Páginas observadas en la verificación inicial: `/`, `/cookies`, `/libro-de-reclamaciones`, `/privacidad` y `/terminos`.
  - *(Nota documental: dichos números se registran exclusivamente como evidencia histórica de que Analytics quedó operativo en Production, no como métricas permanentes del producto).*
- **Privacidad y Cookies**:
  - Vercel Web Analytics opera sin cookies de rastreo de terceros ni perfiles publicitarios, en concordancia con el Aviso de Cookies V1.0 (`/cookies`, timestamp congelado `2026-10-28T22:15:28-05:00`).
  - Las categorías de cookies opcionales (personalización y publicidad) permanecen desactivadas.

---

## 2. Catálogo de Eventos de Dominio (`data/analytics-events.ts` — `modeled_only`)

Los eventos específicos de producto definidos en `data/analytics-events.ts` conservan estado `modeled_only` (contratos tipados sin emisor personalizado conectado todavía):

- `portal_public_enter`
- `portal_intelligent_enter`
- `legal_panel_open`
- `legal_policy_open`
- `public_resource_open`
- `jurisprudence_open`
- `manual_open`
- `product_view`
- `service_view`
- `assistant_cta_open`
- `signup_start`
- `login_start`
- `premium_feature_intent`
- `jurisprudence_search`
- `jurisprudence_result_open`
- `official_source_open`
- `jurisprudence_filter_apply`
- `jurisprudence_assistant_intent`
- `quick_read_intent`
- `compare_intent`
- `applicability_intent`
- `signup_from_jurisprudence`
- `premium_analysis_intent`

### Invariantes de Privacidad para Eventos Futuros
Todos los contratos en `data/analytics-events.ts` declaran `sendsToThirdParties: false` y `permitsLegalQueryContent: false`. Nunca debe registrarse en analítica el texto de una consulta jurídica, conversaciones con Hermes, documentos privados, nombres de clientes, estrategia jurídica ni expedientes cargados.
