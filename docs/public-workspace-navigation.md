# Navegación pública, de acceso, privada (`/app`) y backoffice (`/admin`)

Los menús de navegación son contratos independientes definidos en `data/navigation.ts`.

---

## 1. Contratos de Navegación Vigentes

### 1.1 `publicNavigation` (`PublicHeader`)
Se muestra en las rutas públicas institucionales (`/` vía home comercial, `/servicios`, `/nosotros`, `/consulta-profesional`, `/jurisprudencia`, `/asistente`, `/contacto`, `/explorar`, páginas legales y Libro de Reclamaciones).
- Elementos visibles: `Inicio` (`/`), `Servicios` (`/servicios`), `Nosotros` (`/nosotros`), `Consulta profesional` (`/consulta-profesional`), `Jurisprudencia` (`/jurisprudencia`), `Asistente` (`/asistente`), `Contacto` (`/contacto`).
- Elementos ocultos (`visibility: "hidden"`): `Legislación` (`/codigos`), `Manuales` (`/biblioteca`), `Plantillas` (`/plantillas`).

### 1.2 `authNavigation` (`AuthHeader`)
Se muestra en `/iniciar-sesion`. Incluye el retorno a información pública (`/`) sin mezclar el directorio público ni la navegación privada.

### 1.3 `workspaceNavigation` (`WorkspaceHeader` y `WorkspaceNavigation` en `/app`)
Pertenece exclusivamente al layout del **Espacio Virtual Inteligente (`/app`)**, bajo la convención canónica `trailingSlash: false`.
Consolidado formalmente en cinco ejes principales mediante **EVII-04-FRONTEND-01D**:

1. `Inicio` (`/app`): Dashboard privado y contextual del usuario (`visibility: "visible"`).
2. `MisharuDeep` (`/app/asistente`): Interfaz visible del asistente jurídico cognitivo de BúhoLex (`visibility: "visible"`).
3. `Proyectos` (`/app/proyectos`): Unidad persistente de gestión de trabajo jurídico (`visibility: "visible"`).
4. `Automatizaciones` (`/app/automatizaciones`): Capacidad futura de flujos jurídicos automatizados (`visibility: "reserved"`).
5. `Cuenta` (`/app/cuenta`): Preferencias, privacidad y seguridad de la cuenta (`visibility: "reserved"`).

*(Búsqueda global y Notificaciones permanecen visibles en la cabecera como controles deshabilitados, sin funcionalidad operativa actualmente).*

### 1.4 `adminNavigation` (`AdminShell` en `/admin`)
Pertenece exclusivamente al backoffice interno de operadores (`/admin`), filtrado dinámicamente según capacidades autorizadas en PostgreSQL (`resolveAuthorizedNavigation`):
- `Reclamos` (`/admin/reclamos`, `requiredCapability: "complaints:read"`).

---

## 2. Consolidación de Navegación Privada (`/app`) — EVII-04-FRONTEND-01D

### 2.1 Estado de Implementación
La navegación privada del Espacio Virtual Inteligente (`/app`) se encuentra implementada en código consolidada en cinco ejes funcionales canónicos.

> [!NOTE]
> **Alcance:** El Plan Maestro EVII se encuentra en desarrollo local progresivo y riguroso. La presente consolidación no declara el Plan Maestro íntegramente implementado.

### 2.2 Capacidades Actualmente Funcionales
- **Inicio (`/app`)**: Acceso al espacio de trabajo privado protegido por sesión.
- **MisharuDeep (`/app/asistente`)**: Interfaz del asistente jurídico cognitivo de BúhoLex, con gestión de conversaciones generales y vinculadas a proyectos, archivado, paginación histórica y protección de borradores. Las funcionalidades conversacionales se encuentran verificadas localmente mediante pruebas y proveedor simulado; la integración con un proveedor LLM real para staging y producción permanece pendiente.
- **Proyectos (`/app/proyectos`)**: Creación, listado y administración de proyectos de trabajo con aislamiento estricto de contexto.

### 2.3 Capacidades Reservadas (`visibility: "reserved"`)
- **Automatizaciones (`/app/automatizaciones`)**: Ruta privada protegida con placeholder declarativo sin funcionalidad simulada; señalizada visualmente mediante la insignia `Próximamente`.
- **Cuenta (`/app/cuenta`)**: Ruta privada protegida con placeholder declarativo sin datos ficticios; señalizada visualmente mediante la insignia `Próximamente`.

### 2.4 Rutas Secundarias Conservadas
Las rutas secundarias preexistentes se conservan íntegramente en el repositorio sin alteración de contratos, archivos, permisos ni rutas:
- `/app/jurisprudencia`: Módulo asistido en preparación (`WorkspacePlaceholder`).
- `/app/documentos`: Módulo de documentos privados en preparación (`WorkspacePlaceholder`).
- `/app/biblioteca`: Módulo de colecciones en preparación (`WorkspacePlaceholder`).
- `/app/herramientas`: Módulo de herramientas profesionales en preparación (`WorkspacePlaceholder`).
- `/app/productos`: Redirección interna segura a `/app/herramientas`.
- `/app/servicios`: Redirección segura a catálogo público `/servicios`.

### 2.5 Identidad y Límites Arquitecturales
- **BúhoLex**: Plataforma jurídica integral.
- **Hermes**: Sistema operativo cognitivo, orquestación, contratos y servicios de infraestructura interna backend (nombres, endpoints y servicios preservados sin renombrar).
- **MisharuDeep**: Identidad pública y visible del agente jurídico interactivo para el usuario.
