# Misharu Faithful Markdown Renderer Architecture (F2-UX-I3-A3-R1)

Este documento define la arquitectura técnica, los principios de seguridad, el modelo de componentes y la suite de pruebas del subsistema de renderizado Markdown CommonMark/GFM fiel de **MisharuDeep** en la **Sala de Deliberación** de BúhoLex (Espacio Virtual Inteligente — EVII-04).

- **Repositorio**: `C:\Projects\Buholex-rev\WebBuholex`
- **Rama canónica**: `main`
- **Commit de integración**: `b905eff9c73847acfae59a245fd990319b68c08e` (`b905eff` — `feat(workspace): add faithful Misharu GFM markdown renderer`)
- **Estado de código**: `COMMITTED`
- **Gobernanza**: EVII-04 / Plan Maestro EVII V1.4 (Continuidad 27/11/2026)

---

## 1. Función y Propósito de `MisharuRenderer`

`MisharuRenderer` (`components/workspace/cognitive/misharu-renderer.tsx`) es el componente de presentación de texto enriquecido encargado de transformar de manera segura, fiel y determinista las respuestas argumentativas de MisharuDeep en elementos de interfaz de usuario.

Sustituye el enfoque anterior de formateo rígido basado en expresiones regulares y plantillas fijas, permitiendo que las argumentaciones jurídicas complejas (análisis dogmático, fundamentos casatorios, citas normativas, transcripciones de fallos, tablas comparativas y listas analíticas) se expresen con naturalidad y precisión tipográfica.

---

## 2. Dependencias y Ecosistema: `react-markdown` y `remark-gfm`

El subsistema utiliza componentes desacoplados y probados de la comunidad técnica:
- **`react-markdown` (v10.1.0)**: Motor React que compila Markdown a un árbol de sintaxis abstracta (AST) e invoca componentes React personalizados para cada nodo sintáctico, sin inyectar HTML en bruto (`dangerouslySetInnerHTML`).
- **`remark-gfm` (v4.0.1)**: Plugin de extensión para GitHub Flavored Markdown (GFM), habilitando soporte para:
  - Tablas (`| Columna 1 | Columna 2 |`).
  - Listas de tareas (`- [x] Conforme`, `- [ ] Pendiente`).
  - Tachado (`~~derogado~~`).
  - Autolinks y literales URL.

Ambas dependencias se encuentran registradas en `package.json` y fijadas en `pnpm-lock.yaml`.

---

## 3. Interpretación Mediante Árbol de Sintaxis Abstracta (AST)

A diferencia de los analizadores basados en `innerHTML` o reemplazo de cadenas por regex:
1. La entrada textual en Markdown se convierte en un AST mediante el parser `remark`.
2. Cada nodo del AST (`heading`, `paragraph`, `table`, `link`, `code`, `list`, `image`, etc.) se mapea de forma determinista a un componente funcional React declarado en la propiedad `components` de `ReactMarkdown`.
3. Ningún fragmento textual se evalúa como código ejecutable. La salida es un árbol de elementos virtuales de React completamente tipado y sanitizado.

---

## 4. Libertad Estructural del Contenido Argumentativo

El renderizador consagra el principio arquitectónico de **autonomía argumentativa**:
- **Sin plantillas universales forzadas**: El frontend no impone una estructura uniforme (p. ej., exigir artificialmente "1. Advertencia, 2. Hechos, 3. Conclusión") a todas las respuestas de MisharuDeep.
- **Flexibilidad jurídica**: El asistente tiene plena libertad para adaptar la estructura formal de su razonamiento a la naturaleza del caso (un informe dogmático, un esquema de plazos procesales, un análisis de contradicción jurisprudencial o una minuta ejecutiva).
- El renderizador respeta fielmente la jerarquía, el orden y los bloques que el agente decide generar.

---

## 5. Integración con `CognitiveMessageCard`

`CognitiveMessageCard` (`components/workspace/cognitive/cognitive-message-card.tsx`) es la tarjeta visual que encapsula cada mensaje en la Sala de Deliberación:
- Para mensajes de rol `assistant` (MisharuDeep), delega el contenido textual del turno en `MisharuRenderer`.
- Mantiene la separación estricta entre el cuerpo argumentativo Markdown y los metadatos institucionales complementarios:
  - Header de turno: avatar de MisharuDeep, timestamp y modelo.
  - Footer de turno: estado de reconciliación jurisprudencial (`reconciliationStatus`), badges de citas con procedencia auténtica (`verified`, `provisional`, `unmatched`), acciones de copia y feedback.

---

## 6. Wrapper Retrocompatible `SafeRichText`

Para preservar la compatibilidad con componentes y pruebas existentes:
- `components/workspace/cognitive/safe-rich-text.tsx` actúa como fachada retrocompatible delegando directamente en `MisharuRenderer`.
- Reexporta las utilidades `isSafeUrl` y `MAX_SAFE_URL_LENGTH` desde `safe-url.ts`.
- Su interfaz real declarada en código comprende exclusivamente:
  ```typescript
  export interface SafeRichTextProps {
    readonly text: string;
  }
  ```
- No contempla propiedades no declaradas como `content`, `className` o `allowHtml`.

---

## 7. Módulo de Seguridad de URLs: `safe-url.ts`

La validación de enlaces externos se aísla en el módulo de utilidad pura [safe-url.ts](../../components/workspace/cognitive/safe-url.ts):
- Exporta la constante `MAX_SAFE_URL_LENGTH = 2048`.
- Exporta la función determinista `isSafeUrl(url: string | null | undefined): boolean`.

---

## 8. Política de URLs HTTP/HTTPS y Límites de Longitud

La función `isSafeUrl` aplica una política de validación en cinco niveles:
1. **Límite de longitud**: Rechaza cadenas cuya longitud tras saneamiento supere los 2048 caracteres (`trimmed.length > MAX_SAFE_URL_LENGTH`).
2. **Saneamiento de extremos**: Aplica `trim()` inicial para validar cadenas con espacios en los bordes.
3. **Rechazo de espacios internos y controles**: Verifica que ningún carácter tenga código ASCII `≤ 32` ni sea el carácter de control `127` (DEL).
4. **Rechazo de esquemas no autorizados**:
   - Deniega esquemas como `javascript:`, `data:`, `vbscript:`, `file:`.
   - Deniega URLs relativas al protocolo (`//...`).
   - Deniega URLs relativas sin esquema (`/app/...`, `jurisprudencia/...`).
5. **Esquema canónico obligatorio**: Requiere que la URL pertenezca unívocamente al protocolo `http:` o `https:` al ser instanciada con el constructor estándar `new URL(trimmed)`.

En `misharu-renderer.tsx`, el componente para enlaces `<a>` sanea el atributo `href` con `href={href.trim()}`, añade `target="_blank"` y `rel="noopener noreferrer"`. Si la URL no es segura según `isSafeUrl`, se renderiza como texto plano sin hipervínculo interactivo.

---

## 9. Tratamiento Inerte de Imágenes

Para evitar la carga automática de imágenes remotas no autorizadas desde la interfaz del usuario:
- `MisharuRenderer` intercepta las etiquetas Markdown `![alt](url)` a través del componente personalizado `img`.
- En lugar de montar un elemento `<img>` que desencadene peticiones de red hacia servidores externos, renderiza un contenedor inerte accesible:
  ```tsx
  img: ({ alt }) => {
    // Do not load untrusted external images automatically
    return (
      <span className={styles.inertImage} aria-label={`Referencia visual: ${alt ?? "imagen"}`}>
        [Imagen: {alt ?? "referencia"}]
      </span>
    );
  },
  ```
- Este control mitiga la exposición de datos del navegador del cliente y previene llamadas externas no deseadas desde el frontend. No constituye una protección perimetral general contra SSRF en los servidores backend.

---

## 10. Neutralización de HTML No Autorizado

- `MisharuRenderer` no incluye plugins de parseo de HTML en bruto (como `rehype-raw`).
- Toda etiqueta HTML que aparezca en el texto fuente (ej. `<script>`, `<iframe>`, `<div>`, `<object>`) es tratada por el motor AST como texto plano y es escapada por React antes de su inserción en el DOM virtual.
- Esto mitiga riesgos de inyección de script o mutación no autorizada del DOM en la capa de presentación.

---

## 11. Jerarquía Semántica de Encabezados

Para mantener una correlación lógica con los encabezados estructurales existentes (donde la cabecera institucional contiene `<h1>` y el título de la Sala de Deliberación contiene `<h2>`):
- Los encabezados del contenido del asistente inician en el nivel 3 y se proyectan armónicamente:

| Nivel Markdown | Elemento DOM Renderizado | Nivel de Accesibilidad | Justificación Semántica |
| :--- | :--- | :--- | :--- |
| `# Encabezado 1` | `<h3>` | 3 | Subsección directa de la Sala |
| `## Encabezado 2` | `<h4>` | 4 | Subapartado dogmático |
| `### Encabezado 3` | `<h5>` | 5 | Fundamento o considerando |
| `#### Encabezado 4` | `<h6>` | 6 | Párrafo analítico o acápite |
| `##### Encabezado 5` | `<div role="heading" aria-level={7}>` | 7 | Cita interna o glosa |
| `###### Encabezado 6` | `<div role="heading" aria-level={8}>` | 8 | Detalle subordinado |

Esta jerarquía facilita la navegación semántica estructurada, verificada en el DOM mediante `@testing-library/react` (`getByRole("heading", { level: N })`).

---

## 12. Tablas GFM y Presentación Responsive

Las tablas comparativas de jurisprudencia o plazos procesales se estructuran mediante etiquetas semánticas `<table>`, `<thead>`, `<tbody>`, `<tr>`, `<th>`, `<td>`:
- **Envoltorio con scroll horizontal**: El componente `table` se encapsula dentro de `<div className={styles.tableWrapper}>` con propiedad CSS `overflow-x: auto` y `-webkit-overflow-scrolling: touch`.
- **Comportamiento en pantallas estrechas**: En dispositivos móviles, las tablas no distorsionan el ancho del compositor ni de la Sala de Deliberación; se desplazan horizontalmente de forma suave.
- **Tipografía y contraste**: Celdas con tipografía tabular legible, bordes tenues y soporte nativo para temas claro y oscuro (`[data-theme="dark"]`).

---

## 13. Conservación de Citas y Procedencia

El renderizado fiel de Markdown convive estrechamente con el sistema de trazabilidad de fuentes jurídicas:
- Las citas a expedientes (p. ej., `Casación N.° 1234-2022-LIMA`, `STC Exp. N.° 01417-2005-AA/TC`) se mantienen textuales en el cuerpo de la argumentación.
- Los metadatos de reconciliación post-TX3 son preservados por `CognitiveMessageCard`, mostrando los badges de validación oficial al pie de la tarjeta (`verified`, `unmatched`, `provisional`).
- Ninguna regla de formato Markdown distorsiona o trunca las cadenas literales de citas normativas o resoluciones.

---

## 14. Pruebas Automatizadas

La suite dedicada de pruebas reside en [tests/misharu-faithful-markdown-renderer.test.tsx](../../tests/misharu-faithful-markdown-renderer.test.tsx) y comprende **27 pruebas exhaustivas**:
1. Jerarquía semántica h1 ➔ `<h3>` hasta h6 ➔ `<div role="heading" aria-level={8}>`.
2. Renderizado de párrafos con saltos de línea suaves.
3. Listas ordenadas y no ordenadas.
4. Listas de tareas GFM (checkboxes interactivos/deshabilitados).
5. Tablas GFM completas con encabezados y celdas alineadas.
6. Bloques de código con delimitador de lenguaje.
7. Bloques de citas (*blockquotes*) jurídicas.
8. Enlaces seguros HTTP y HTTPS.
9. Rechazo y degradación a texto de esquemas inseguros (`javascript:`, `data:`).
10. Neutralización inerte de etiquetas `<img>`.
11. Escapado seguro de HTML en bruto.
12. Formato en línea: negrita, cursiva, tachado (`~~del~~`).
13. Preservación tipográfica de caracteres jurídicos (`§`, `¶`, `°`, `«`, `»`, `⚖`, `🏛`).
14. Validación de `isSafeUrl`: longitud máxima (2048), excedente (2049), espacios internos, caracteres de control, URLs relativas y de protocolo.
15. **Prueba determinista de volumen extenso (Prueba 20)**: Genera y renderiza un documento jurídico sintético cuya longitud de cadena supera los 40,960 caracteres JavaScript (`expect(largeDocument.length).toBeGreaterThan(40960)`). Verifica en el entorno de pruebas `jsdom` que el montaje del árbol virtual se complete por debajo de un umbral determinista local de 500 ms (tiempo medido en arnés local: ~312 ms). Esta prueba opera como criterio de control de calidad local y no debe extrapolarse como una garantía universal de rendimiento en navegadores productivos bajo condiciones diversas de hardware y carga.

---

## 15. Limitaciones de Verificación Visual

- **Entorno de ejecución de pruebas**: La suite automatizada se ejecuta bajo Vitest con entorno `jsdom`. `jsdom` valida la estructura del DOM, atributos, roles de accesibilidad y eventos, pero no ejecuta cálculo de layout geométrico ni composición en GPU.
- **Verificación visual en navegadores reales**: Las propiedades visuales finas (como el scroll horizontal de `tableWrapper`, el ancho máximo de 860px del compositor, y el contraste en dark mode) deben corroborarse mediante pruebas E2E en Playwright (`tests/e2e/hermes/hermes-authenticated-browser.e2e.ts`) o inspección humana en navegadores basados en Chromium/WebKit antes del despliegue a producción.
