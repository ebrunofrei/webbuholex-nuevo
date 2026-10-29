# Navegación pública, de acceso, privada (`/app`) y backoffice (`/admin`)

Los menús de navegación son contratos independientes definidos en `data/navigation.ts`.

---

## 1. Contratos Implementados al `HEAD 5763c5a`

### 1.1 `publicNavigation` (`PublicHeader`)
Se muestra en las rutas públicas institucionales (`/` vía home comercial, `/servicios`, `/nosotros`, `/consulta-profesional`, `/jurisprudencia`, `/asistente`, `/contacto`, `/explorar`, páginas legales y Libro de Reclamaciones).
- Elementos visibles: `Inicio` (`/`), `Servicios` (`/servicios`), `Nosotros` (`/nosotros`), `Consulta profesional` (`/consulta-profesional`), `Jurisprudencia` (`/jurisprudencia`), `Asistente` (`/asistente`), `Contacto` (`/contacto`).
- Elementos ocultos (`visibility: "hidden"`): `Legislación` (`/codigos`), `Manuales` (`/biblioteca`), `Plantillas` (`/plantillas`).

### 1.2 `authNavigation` (`AuthHeader`)
Se muestra en `/iniciar-sesion`. Incluye el retorno a información pública (`/`) sin mezclar el directorio público ni la navegación privada.

### 1.3 `workspaceNavigation` (`WorkspaceHeader` y `WorkspaceNavigation` en `/app`)
Pertenece exclusivamente al layout del **Espacio Virtual Inteligente (`/app`)**, bajo la convención de enrutamiento canónico `trailingSlash: false`:
En la navegación privada existen diez rutas funcionales principales (`visible` o `reserved`):
1. `Inicio` (`/app`)
2. `Asistente` (`/app/asistente`)
3. `Proyectos` (`/app/proyectos`)
4. `Jurisprudencia asistida` (`/app/jurisprudencia`)
5. `Documentos` (`/app/documentos`)
6. `Automatizaciones` (`/app/automatizaciones`)
7. `Biblioteca` (`/app/biblioteca`)
8. `Productos` (`/app/productos`)
9. `Servicios` (`/app/servicios`)
10. `Cuenta` (`/app/cuenta`)

### 1.4 `adminNavigation` (`AdminShell` en `/admin`)
Pertenece exclusivamente al backoffice interno de operadores (`/admin`), filtrado dinámicamente según capacidades autorizadas en PostgreSQL (`resolveAuthorizedNavigation`):
- `Reclamos` (`/admin/reclamos`, `requiredCapability: "complaints:read"`).

---

## 2. Dirección Funcional Preliminar Aprobada para la Navegación Privada (`/app`)

> [!NOTE]
> **Estado: DIRECCIÓN FUNCIONAL PRELIMINAR APROBADA (PENDIENTE DE IMPLEMENTACIÓN EN CÓDIGO).**
> Esta reestructuración consolida el rol de **Hermes** como Sistema Operativo Cognitivo del Espacio Virtual Inteligente y se ejecutará dentro de las fases que defina el futuro Plan Maestro.

### 2.1 Evolución Propuesta del Menú Principal de `/app`
La dirección funcional preliminar propone simplificar los diez ítems actuales hacia cinco ejes principales:

1. **Inicio**
2. **Hermes**
3. **Proyectos**
4. **Automatizaciones**
5. **Cuenta**

*(Búsqueda global y Notificaciones podrán mantenerse en la cabecera del Espacio Virtual Inteligente).*

### 2.2 Interpretación Funcional por Sección
- **Inicio**: dashboard útil y contextual de la actividad del usuario.
- **Asistente → evoluciona a Hermes**: núcleo cognitivo e interfaz principal de interacción y orquestación.
- **Proyectos**: unidad persistente de trabajo (`Proyecto → memoria/contexto → conversaciones → documentos → resultados → automatizaciones futuras`).
- **Jurisprudencia asistida**: pasa a ser una capacidad integrada de Hermes, sin obligación de permanecer como ítem de navegación principal separado.
- **Documentos**: preferentemente integrados dentro de proyectos y conversaciones con Hermes.
- **Automatizaciones**: se mantiene como capacidad diferenciada y visible en la navegación principal.
- **Biblioteca**: pasa a operar preferentemente como fuente interna/RAG de Hermes.
- **Productos**: no requiere permanecer en la navegación privada principal.
- **Servicios**: no requiere permanecer en la navegación privada principal; Hermes podrá derivar contextualmente a servicios profesionales cuando corresponda.
- **Cuenta**: concentrará perfil, plan, créditos, consumo, facturación, métodos de pago, seguridad, privacidad, preferencias y conexiones.
