# Estado Actual de Servicios y Dirección de Verticales (`HEAD 5763c5a`)

## 1. Resumen Ejecutivo del Catálogo Público de Servicios
- **SERVICES_STATUS**: `DEPLOYED IN PRODUCTION (PUBLIC CATALOG)`
- **Dominio canónico**: `https://www.buholex.com/servicios` y `https://www.buholex.com/servicios/[slug]`
- **Indexación (`SEO-2A`, `591176d`)**: `/servicios` y todas las fichas activas (`/servicios/[slug]`) están incluidas en `app/sitemap.ts` y abiertas a rastreo en `robots.txt`.

---

## 2. Mapa de Archivos y Fuente de Verdad
- **Rutas**:
  - `app/servicios/page.tsx`
  - `app/servicios/[slug]/page.tsx`
- **Componentes**:
  - `components/services/service-catalog.tsx`
  - `components/services/service-detail.tsx`
  - `components/services/services-experience.tsx`
  - `components/services/commercial-blocks.tsx`
- **Datos (Fuente de verdad canónica)**:
  - `data/services.ts`
- **Imágenes**:
  - `public/services/details/*.webp` (24 imágenes verificadas físicamente)

---

## 3. Contrato Comercial y Desacoplamiento de Payments
Verificado en `data/services.ts`:
- **Modo de precio**: mayoritariamente `quote_required`
- **Requiere evaluación previa**: `true`
- **Pago inmediato (`allowsImmediatePayment`)**: `false` en todos los registros
- **CTAs activos**:
  - `/consulta-profesional?service=${service.slug}`
  - Enlace a WhatsApp corporativo (`buildServiceWhatsAppUrl(service.title)`)
- **Dependencia de Payments**: `DECLARATIVE_ONLY` (no invoca APIs de pagos, no ejecuta Culqi ni crea órdenes o sesiones de checkout).

---

## 4. Servicios en la Navegación Privada (`/app`)
Conforme a la dirección funcional preliminar aprobada para el **Espacio Virtual Inteligente (`/app`)**:
- **Servicios no necesita permanecer como ítem de navegación privada principal** dentro de `/app`.
- **Hermes** podrá derivar contextualmente al usuario hacia servicios profesionales de BúhoLex cuando el análisis, caso o proyecto lo requiera.

---

## 5. Reencuadre de `DEMAND-1`: Capacidades y Mercados Impulsados por Hermes

Cualquier referencia previa a `DEMAND-1` como una iniciativa exclusivamente de investigación SEO queda superada.

**`DEMAND-1` se define principalmente como la identificación de servicios, mercados y capacidades profesionales que Hermes pueda**:
- **crear**;
- **potenciar**;
- **automatizar**;
- **escalar**.

No debe interpretarse actualmente como mandato para fabricar decenas de páginas SEO estáticas.

### Verticales Preliminares Identificados (`DIRECCIÓN DE PRODUCTO` — No Implementados aún en Runtime)
- jurídico avanzado;
- jurisprudencia;
- contratación pública;
- derecho administrativo;
- auditoría inteligente;
- copiloto pericial;
- automatización jurídica;
- contabilidad inteligente;
- finanzas empresariales;
- finanzas patrimoniales;
- ciberseguridad;
- delitos informáticos;
- forensia digital;
- compliance;
- automatizaciones B2B;
- agentes profesionales;
- activos digitales;
- mercado de tokens.

---

## 6. Distinción Conceptual: Mercado Externo de Tokens / Activos Digitales

- **BúhoLex NO ha decidido emitir un token propio, ni tokenizar BúhoLex o LitisBot.**
- La oportunidad de negocio identificada en el vertical de activos digitales y mercado de tokens consiste en **explotar profesionalmente el mercado EXTERNO** de:
  - tokens;
  - criptoactivos;
  - activos digitales;
  - activos tokenizados.
- **Servicios potenciales futuros sobre dicho mercado externo**:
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
- Esta línea de servicios profesionales futuros es **conceptualmente independiente** del sistema interno de **créditos de consumo** de Hermes en el Espacio Virtual Inteligente.
