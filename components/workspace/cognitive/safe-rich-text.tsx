import React from "react";
import styles from "./cognitive-message.module.css";

/**
 * Validates that a URL is safe for rendering as a clickable link.
 * Strictly permits only 'http:' and 'https:' protocols.
 * Disallows whitespace, ASCII control characters, protocol-relative '//', and unsafe protocols.
 */
export function isSafeUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl || typeof rawUrl !== "string") {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return false;
  }

  // Reject strings with whitespace or ASCII control characters (0-32, 127) without regex
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 32 || code === 127) {
      return false;
    }
  }

  // Reject protocol-relative URLs
  if (trimmed.startsWith("//")) {
    return false;
  }

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export interface HeadingBlock {
  readonly type: "heading";
  readonly level: number;
  readonly content: string;
}

export interface BlockquoteBlock {
  readonly type: "blockquote";
  readonly content: string;
}

export interface UnorderedListBlock {
  readonly type: "unordered-list";
  readonly items: readonly string[];
}

export interface OrderedListBlock {
  readonly type: "ordered-list";
  readonly items: readonly string[];
}

export interface ParagraphBlock {
  readonly type: "paragraph";
  readonly content: string;
}

export type RichTextBlock =
  | HeadingBlock
  | BlockquoteBlock
  | UnorderedListBlock
  | OrderedListBlock
  | ParagraphBlock;

/**
 * Parses raw text into bounded semantic blocks:
 * Headings (#, ##, ###), Blockquotes (>), Unordered Lists (-, *), Ordered Lists (1.), and Paragraphs.
 */
export function parseBlocks(rawText: string): readonly RichTextBlock[] {
  if (!rawText || rawText.trim().length === 0) {
    return [];
  }

  const normalized = rawText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");

  const blocks: RichTextBlock[] = [];
  let currentParagraph: string[] = [];
  let currentBlockquote: string[] = [];
  let currentUlItems: string[] = [];
  let currentOlItems: string[] = [];

  const flushCurrent = () => {
    if (currentParagraph.length > 0) {
      blocks.push({
        type: "paragraph",
        content: currentParagraph.join("\n"),
      });
      currentParagraph = [];
    }
    if (currentBlockquote.length > 0) {
      blocks.push({
        type: "blockquote",
        content: currentBlockquote.join("\n"),
      });
      currentBlockquote = [];
    }
    if (currentUlItems.length > 0) {
      blocks.push({
        type: "unordered-list",
        items: [...currentUlItems],
      });
      currentUlItems = [];
    }
    if (currentOlItems.length > 0) {
      blocks.push({
        type: "ordered-list",
        items: [...currentOlItems],
      });
      currentOlItems = [];
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      flushCurrent();
      continue;
    }

    // Heading check: # Heading, ## Heading, etc.
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line);
    if (headingMatch && headingMatch[1] && headingMatch[2]) {
      flushCurrent();
      blocks.push({
        type: "heading",
        level: headingMatch[1].length,
        content: headingMatch[2].trim(),
      });
      continue;
    }

    // Blockquote check: > quote
    const quoteMatch = /^>\s?(.*)$/.exec(line);
    if (quoteMatch) {
      if (currentParagraph.length > 0 || currentUlItems.length > 0 || currentOlItems.length > 0) {
        flushCurrent();
      }
      currentBlockquote.push(quoteMatch[1] ?? "");
      continue;
    }

    // Unordered list: - item or * item
    const ulMatch = /^\s*[-*]\s+(.+)$/.exec(line);
    if (ulMatch && ulMatch[1]) {
      if (currentParagraph.length > 0 || currentBlockquote.length > 0 || currentOlItems.length > 0) {
        flushCurrent();
      }
      currentUlItems.push(ulMatch[1].trim());
      continue;
    }

    // Ordered list: 1. item or 1) item
    const olMatch = /^\s*(\d+)[\.)]\s+(.+)$/.exec(line);
    if (olMatch && olMatch[2]) {
      if (currentParagraph.length > 0 || currentBlockquote.length > 0 || currentUlItems.length > 0) {
        flushCurrent();
      }
      currentOlItems.push(olMatch[2].trim());
      continue;
    }

    // Regular line in paragraph
    if (currentBlockquote.length > 0 || currentUlItems.length > 0 || currentOlItems.length > 0) {
      flushCurrent();
    }
    currentParagraph.push(line);
  }

  flushCurrent();
  return blocks;
}

const INLINE_TOKEN_REGEX = /(\*\*([^*]+)\*\*|__([^_]+)__|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*([^*\n]+)\*|_([^_\n]+)_)/g;

function renderPlainTextWithBreaks(plainText: string, keyPrefix: string): React.ReactNode {
  const parts = plainText.split("\n");
  if (parts.length === 1) {
    return plainText;
  }
  return parts.map((part, i) => (
    <React.Fragment key={`${keyPrefix}-br-${i}`}>
      {part}
      {i < parts.length - 1 && <br />}
    </React.Fragment>
  ));
}

/**
 * Parses inline formatting safely into React nodes.
 * Supports strong (**text** or __text__), emphasis (*text* or _text_), code (`code`), and safe links ([label](url)).
 * If a link has an unsafe protocol, renders the link segment safely as plain text.
 */
export function parseInline(text: string, keyPrefix: string): React.ReactNode[] {
  if (!text) {
    return [];
  }

  const result: React.ReactNode[] = [];
  let lastIndex = 0;
  INLINE_TOKEN_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  let tokenIndex = 0;

  while ((match = INLINE_TOKEN_REGEX.exec(text)) !== null) {
    const matchStart = match.index;
    const matchEnd = INLINE_TOKEN_REGEX.lastIndex;

    // Push text before match
    if (matchStart > lastIndex) {
      const plainText = text.substring(lastIndex, matchStart);
      result.push(renderPlainTextWithBreaks(plainText, `${keyPrefix}-t-${tokenIndex++}`));
    }

    const matchedStr = match[0];

    if (
      (matchedStr.startsWith("**") && matchedStr.endsWith("**")) ||
      (matchedStr.startsWith("__") && matchedStr.endsWith("__"))
    ) {
      const innerText = matchedStr.slice(2, -2);
      result.push(
        <strong key={`${keyPrefix}-s-${tokenIndex++}`}>
          {innerText}
        </strong>
      );
    } else if (matchedStr.startsWith("`") && matchedStr.endsWith("`")) {
      const codeText = matchedStr.slice(1, -1);
      result.push(
        <code key={`${keyPrefix}-c-${tokenIndex++}`} className={styles.inlineCode}>
          {codeText}
        </code>
      );
    } else if (matchedStr.startsWith("[") && matchedStr.endsWith(")")) {
      const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(matchedStr);
      if (linkMatch && linkMatch[1] && linkMatch[2] && isSafeUrl(linkMatch[2])) {
        result.push(
          <a
            key={`${keyPrefix}-a-${tokenIndex++}`}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className={styles.safeLink}
          >
            {linkMatch[1]}
          </a>
        );
      } else {
        // Unsafe or unparseable: render safely as plain text
        result.push(
          <span key={`${keyPrefix}-u-${tokenIndex++}`}>
            {matchedStr}
          </span>
        );
      }
    } else if (
      (matchedStr.startsWith("*") && matchedStr.endsWith("*")) ||
      (matchedStr.startsWith("_") && matchedStr.endsWith("_"))
    ) {
      const innerText = matchedStr.slice(1, -1);
      result.push(
        <em key={`${keyPrefix}-e-${tokenIndex++}`}>
          {innerText}
        </em>
      );
    } else {
      result.push(
        <span key={`${keyPrefix}-txt-${tokenIndex++}`}>
          {matchedStr}
        </span>
      );
    }

    lastIndex = matchEnd;
  }

  if (lastIndex < text.length) {
    result.push(
      renderPlainTextWithBreaks(text.substring(lastIndex), `${keyPrefix}-end`)
    );
  }

  return result;
}

export interface SafeRichTextProps {
  readonly text: string;
}

/**
 * Safe, bounded rich text renderer for MisharuDeep assistant orientation text.
 * Strictly interprets basic markdown constructs without dangerouslySetInnerHTML,
 * raw HTML, or unsafe URL schemes.
 */
export function SafeRichText({ text }: SafeRichTextProps) {
  if (!text || text.trim().length === 0) {
    return null;
  }

  const blocks = parseBlocks(text);

  return (
    <div className={styles.richTextContainer}>
      {blocks.map((block, index) => {
        const key = `block-${index}`;
        switch (block.type) {
          case "heading": {
            if (block.level === 1) {
              return (
                <h3 key={key} className={styles.heading3}>
                  {parseInline(block.content, `${key}-h3`)}
                </h3>
              );
            }
            if (block.level === 2) {
              return (
                <h4 key={key} className={styles.heading4}>
                  {parseInline(block.content, `${key}-h4`)}
                </h4>
              );
            }
            if (block.level === 3) {
              return (
                <h5 key={key} className={styles.heading5}>
                  {parseInline(block.content, `${key}-h5`)}
                </h5>
              );
            }
            return (
              <h6 key={key} className={styles.heading6}>
                {parseInline(block.content, `${key}-h6`)}
              </h6>
            );
          }
          case "blockquote":
            return (
              <blockquote key={key} className={styles.blockquote}>
                {parseInline(block.content, `${key}-bq`)}
              </blockquote>
            );
          case "unordered-list":
            return (
              <ul key={key} className={styles.unorderedList}>
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-item-${itemIdx}`} className={styles.listItem}>
                    {parseInline(item, `${key}-item-${itemIdx}`)}
                  </li>
                ))}
              </ul>
            );
          case "ordered-list":
            return (
              <ol key={key} className={styles.orderedList}>
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-item-${itemIdx}`} className={styles.listItem}>
                    {parseInline(item, `${key}-item-${itemIdx}`)}
                  </li>
                ))}
              </ol>
            );
          case "paragraph":
            return (
              <p key={key} className={styles.paragraph}>
                {parseInline(block.content, `${key}-p`)}
              </p>
            );
        }
      })}
    </div>
  );
}
