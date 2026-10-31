# Hermes Authenticated E2E Suite (EVII-01B.3J-F)

Suite reproducible de pruebas de extremo a extremo (E2E) en navegador real para el **Espacio Virtual Inteligente (Hermes)** de BúhoLex, validando la integración física de **Supabase Auth Local** y **PostgreSQL 17 Institucional**.

---

## 1. Arquitectura y Contratos Preservados

Esta suite verifica rigurosamente los contratos arquitectónicos de identidad y autorización:

- **AUTH-01**: Supabase Auth actúa como proveedor objetivo de autenticación.
- **AUTH-02**: Google OAuth permanece como mecanismo social previsto (pendiente en staging/producción).
- **AUTH-03**: Auth0 permanece intacto por compatibilidad retrospectiva.
- **AUTH-04**: PostgreSQL es la autoridad institucional inalterable de persistencia y autorización.
- **AUTH-05**: Ningún dominio Hermes o EVII utiliza `auth.uid()` como autoridad de negocio.
- **AUTH-06**: Los dominios privados resuelven `(provider, provider_subject_id)` server-side hacia un `subject_id` canónico e institucional.
- **AUTH-07**: Una sesión de `/app` jamás concede capacidades de operador sobre `/admin`.
- **Garantías Transaccionales Hermes**:
  - **TX1**: Persistencia de mensaje del usuario cifrado (AES-256-GCM) y registro de operación.
  - **TX2**: Lease atómico de concurrencia y despacho de ejecución con proveedor simulado.
  - **TX3**: Persistencia de respuesta de asistente y consolidación de cuota (`committed`).

---

## 2. Requisitos Previos e Infraestructura

Para ejecutar la suite, se requiere contar con los siguientes servicios locales:

1. **Stack Local de Supabase Auth**:
   - GoTrue respondiendo en `http://127.0.0.1:54321/auth/v1`
   - Clave pública anon predeterminada.
2. **PostgreSQL 17 Institucional**:
   - Escuchando en `127.0.0.1:54333` (Base de datos `hermes_test`).
   - Esquemas aplicados: `authorization`, `hermes_control`, `workspace_private`, `workspace_coordinator`.
3. **Servidor Next.js**:
   - Escuchando en `http://localhost:3005` (o puerto configurado).
   - Configurado con `AUTH_PROVIDER="supabase"`.

---

## 3. Variables de Entorno de Prueba

La suite lee las siguientes variables de entorno (con valores predeterminados para entorno local):

| Variable | Descripción | Valor por Defecto |
| :--- | :--- | :--- |
| `E2E_BASE_URL` | URL base de la aplicación Next.js | `http://localhost:3005` |
| `NEXT_PUBLIC_SUPABASE_URL` | Endpoint de Supabase local | `http://127.0.0.1:54321` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Clave anon para GoTrue | Clave demo estándar de Supabase CLI |
| `DATABASE_URL` | Cadena de conexión PostgreSQL | `postgres://test_admin:***@127.0.0.1:54333/hermes_test` |
| `E2E_ARTIFACTS_DIR` | Directorio de capturas visuales | `tests/e2e/artifacts` |
| `E2E_HEADLESS` | Modo sin interfaz gráfica | `true` (usar `false` para depuración) |
| `E2E_BROWSER_CHANNEL` | Canal del navegador Playwright | `chrome` |

---

## 4. Instrucciones de Ejecución

Desde la raíz del repositorio (`WebBuholex`):

```bash
# Ejecución directa con pnpm
pnpm test:e2e:hermes

# O mediante tsx directamente
pnpm exec tsx tests/e2e/hermes/hermes-authenticated-browser.e2e.ts
```

---

## 5. Cobertura de Controles E2E

1. **`CONTROL_01_ANONYMOUS_ACCESS_DENIED`**: Acceso anónimo a `/app` redirige 307 a `/iniciar-sesion`.
2. **`CONTROL_02_AUTHENTIC_SESSION_ACQUIRED`**: Emisión de sesión legítima por GoTrue y cookies SSR oficiales.
3. **`CONTROL_03_WORKSPACE_ACCESS_GRANTED`**: Acceso autenticado concedido a `/app`.
4. **`CONTROL_04_PROJECT_CREATION_UI`**: Creación de proyecto en `/app/proyectos`.
5. **`CONTROL_05_POSTGRES_PERSISTENCE_AND_CANONICAL_IDENTITY`**: Persistencia en `workspace_private.projects` y resolución server-side de `subject_id` canónico.
6. **`CONTROL_06_CONVERSATION_CREATION`**: Creación y persistencia de conversación en `/app/asistente`.
7. **`CONTROL_07_HERMES_SIMULATED_RESPONSE`**: Despacho de consulta y render de respuesta del asistente en UI.
8. **`CONTROL_08_TX1_TX2_TX3_GUARANTEES`**: Auditoría física en PostgreSQL de las 3 fases transaccionales.
9. **`CONTROL_09_HISTORY_REHYDRATION`**: Recuperación de historial descifrado tras recarga del navegador.
10. **`CONTROL_10_IDEMPOTENCY_VERIFIED`**: Persistencia exacta sin duplicados de turnos.
11. **`CONTROL_11_STRICT_AB_ISOLATION`**: Aislamiento HTTP y visual bidireccional entre Usuario A y Usuario B (404/403).
12. **`CONTROL_12_ADMIN_ROUTE_DENIAL`**: Denegación de acceso a `/admin` para usuarios ordinarios de `/app` (AUTH-07).
13. **`CONTROL_13_LOGOUT_AND_REVOCATION`**: Revocación de sesión y bloqueo de reingreso posterior.
14. **`CONTROL_14_ERROR_STATES_AND_QUOTAS`**: Verificación de cuota y revocación de entitlement en PostgreSQL.
15. **`CONTROL_15_RESPONSIVE_VISUAL_VALIDATION`**: Capturas responsive en resoluciones de escritorio, portátil y móvil.
16. **`TEARDOWN`**: Limpieza automática de datos y entidades de prueba creadas en PostgreSQL.
