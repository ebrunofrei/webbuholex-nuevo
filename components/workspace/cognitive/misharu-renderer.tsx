import React, { memo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { isSafeUrl } from "./safe-url";
import styles from "./cognitive-message.module.css";

export interface MisharuRendererProps {
  /**
   * The raw argumentative Markdown text emitted by Misharu.
   * Preserved faithfully without synthetic categorizations or re-ordering.
   */
  readonly text: string;

  /**
   * Optional additional class name for the wrapper container.
   */
  readonly className?: string | undefined;
}

/**
 * Custom component mapping for faithful, safe, and accessible CommonMark/GFM rendering.
 *
 * Heading Hierarchy Decision (Section III - EVII-04):
 * - In the Deliberation Room, the outer container header level 2 is "Sala de Deliberación".
 * - To preserve visual and accessible hierarchy without collisions, Markdown heading levels map:
 *   # (h1) -> <h3> (Heading 3)
 *   ## (h2) -> <h4> (Heading 4)
 *   ### (h3) -> <h5> (Heading 5)
 *   #### (h4) -> <h6> (Heading 6)
 *   ##### (h5) -> <div role="heading" aria-level={7}> (Heading 7 - WAI-ARIA)
 *   ###### (h6) -> <div role="heading" aria-level={8}> (Heading 8 - WAI-ARIA)
 * - All six Markdown levels are distinctly represented semantically without collapsing into h6.
 * - Textual title contents and sequence are strictly preserved without injecting legal templates.
 */
const misharuComponents: Components = {
  h1: ({ children, ...props }) => (
    <h3 className={styles.heading3} {...props}>
      {children}
    </h3>
  ),
  h2: ({ children, ...props }) => (
    <h4 className={styles.heading4} {...props}>
      {children}
    </h4>
  ),
  h3: ({ children, ...props }) => (
    <h5 className={styles.heading5} {...props}>
      {children}
    </h5>
  ),
  h4: ({ children, ...props }) => (
    <h6 className={styles.heading6} {...props}>
      {children}
    </h6>
  ),
  h5: ({ children, ...props }) => (
    <div
      role="heading"
      aria-level={7}
      className={styles.heading5}
      {...props}
    >
      {children}
    </div>
  ),
  h6: ({ children, ...props }) => (
    <div
      role="heading"
      aria-level={8}
      className={styles.heading6}
      {...props}
    >
      {children}
    </div>
  ),
  p: ({ children, ...props }) => (
    <p className={styles.paragraph} {...props}>
      {children}
    </p>
  ),
  blockquote: ({ children, ...props }) => (
    <blockquote className={styles.blockquote} {...props}>
      {children}
    </blockquote>
  ),
  ul: ({ children, ...props }) => (
    <ul className={styles.unorderedList} {...props}>
      {children}
    </ul>
  ),
  ol: ({ children, ...props }) => (
    <ol className={styles.orderedList} {...props}>
      {children}
    </ol>
  ),
  li: ({ children, className, ...props }) => (
    <li className={`${styles.listItem} ${className ?? ""}`.trim()} {...props}>
      {children}
    </li>
  ),
  input: (props) => {
    if (props.type === "checkbox") {
      return (
        <input
          type="checkbox"
          disabled
          checked={props.checked}
          className={styles.taskCheckbox}
          aria-hidden="true"
          readOnly
        />
      );
    }
    return <input {...props} disabled readOnly />;
  },
  hr: () => <hr className={styles.horizontalRule} />,
  table: ({ children, ...props }) => (
    <div
      className={styles.tableWrapper}
      tabIndex={0}
      role="region"
      aria-label="Tabla de datos o análisis comparativo"
    >
      <table className={styles.table} {...props}>
        {children}
      </table>
    </div>
  ),
  thead: ({ children, ...props }) => (
    <thead className={styles.tableHeader} {...props}>
      {children}
    </thead>
  ),
  tbody: ({ children, ...props }) => <tbody {...props}>{children}</tbody>,
  tr: ({ children, ...props }) => (
    <tr className={styles.tableRow} {...props}>
      {children}
    </tr>
  ),
  th: ({ children, style, ...props }) => (
    <th className={styles.tableHeaderCell} style={style} scope="col" {...props}>
      {children}
    </th>
  ),
  td: ({ children, style, ...props }) => (
    <td className={styles.tableCell} style={style} {...props}>
      {children}
    </td>
  ),
  pre: ({ children, ...props }) => (
    <div className={styles.codeBlockWrapper}>
      <pre className={styles.codeBlockPre} tabIndex={0} {...props}>
        {children}
      </pre>
    </div>
  ),
  code: ({ className, children, ...props }) => {
    // If inside a pre tag or with language identifier, use block styling
    const isBlockCode = Boolean(className?.includes("language-"));
    if (isBlockCode) {
      return (
        <code className={`${styles.codeBlockCode} ${className ?? ""}`.trim()} {...props}>
          {children}
        </code>
      );
    }
    return (
      <code className={styles.inlineCode} {...props}>
        {children}
      </code>
    );
  },
  a: ({ href, children }) => {
    // Section VI: Enforce strict URL security policy
    if (!href || !isSafeUrl(href)) {
      // Neutralize dangerous / non-http(s) links safely as plain text
      return (
        <span className={styles.unsafeLinkText}>
          [{children}]({href ?? ""})
        </span>
      );
    }
    return (
      <a
        href={href.trim()}
        target="_blank"
        rel="noopener noreferrer"
        className={styles.safeLink}
      >
        {children}
      </a>
    );
  },
  img: ({ alt }) => {
    // Section VI rule 7: Do not load untrusted external images automatically
    return (
      <span className={styles.inertImage} aria-label={`Referencia visual: ${alt ?? "imagen"}`}>
        [Imagen: {alt ?? "referencia"}]
      </span>
    );
  },
};

/**
 * Faithful, AST-based Markdown GFM renderer for Misharu.
 * Strictly CommonMark/GFM compliant, secure against XSS, and non-intrusive.
 */
export const MisharuRenderer = memo(function MisharuRenderer({
  text,
  className,
}: MisharuRendererProps) {
  if (!text || text.trim().length === 0) {
    return null;
  }

  return (
    <div className={`${styles.richTextContainer} ${className ?? ""}`.trim()}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => url}
        components={misharuComponents}
      >
        {text}
      </Markdown>
    </div>
  );
});

export default MisharuRenderer;
