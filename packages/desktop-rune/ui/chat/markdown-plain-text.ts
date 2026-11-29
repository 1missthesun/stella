// Plain text for chat Markdown (paragraphs separated by a blank line, other blocks by a line break,
// table cells by tabs, no Markdown syntax). Uses Bun 1.4+'s native Rust `Bun.markdown.render` on
// desktop Rune (zero micromark/mdast bundle cost, ~20x faster) with a pure-TS fallback for web.

type Piece = { text: string } | { breaks: number };

function joinPieces(pieces: Piece[]): string {
  let out = "";
  let pending = 0;
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]!;
    if ("breaks" in piece) {
      pending = Math.max(pending, piece.breaks);
      continue;
    }
    if (out && pending) out += "\n".repeat(pending);
    out += piece.text;
    pending = 0;
  }
  return out;
}

type BunMarkdownRender = (
  source: string,
  callbacks: Record<string, (children: string, meta?: any) => string>,
  options?: Record<string, boolean>,
) => string;

function bunMarkdownPlainText(render: BunMarkdownRender, source: string): string {
  const pieces: Piece[] = [];
  const block = (breaks: number, text?: string) => {
    pieces.push({ breaks });
    if (text !== undefined) pieces.push({ text });
    pieces.push({ breaks });
  };
  render(
    source,
    {
      paragraph: (children) => {
        block(2, children);
        return "";
      },
      heading: (children) => {
        block(1, children);
        return "";
      },
      code: (children) => {
        block(1, children.replace(/\n$/, ""));
        return "";
      },
      hr: () => {
        block(1);
        return "";
      },
      table: (children) => {
        block(1, children.replace(/\n$/, ""));
        return "";
      },
      thead: (children) => children,
      tbody: (children) => children,
      tr: (children) => `${children.replace(/\t$/, "")}\n`,
      th: (children) => `${children}\t`,
      td: (children) => `${children}\t`,
      list: () => {
        pieces.push({ breaks: 1 });
        return "";
      },
      listItem: (children) => {
        block(1, children);
        return "";
      },
      blockquote: (children) => children,
      codespan: (children) => children,
      strong: (children) => children,
      emphasis: (children) => children,
      strikethrough: (children) => children,
      link: (children) => children,
      image: () => "",
      html: () => "",
      softbreak: () => "\n",
      hardbreak: () => "\n",
      text: (children) => children,
    },
    { tables: true, strikethrough: true, tasklists: true },
  );
  return joinPieces(pieces);
}

/** Lightweight browser fallback when Bun.markdown is unavailable. */
function fallbackPlainText(source: string): string {
  return source
    .replace(/```[^\n]*\n([\s\S]*?)```/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[ \t]*(?:[-*+]|\d+\.)\s+/gm, "")
    .replace(/(\*\*|__|\*|_|~~)(.*?)\1/g, "$2")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The text a browser's `innerText` gives for chat Markdown as Streamdown draws it: paragraphs
 * apart by a blank line, other blocks by a line break, table cells by tabs, no Markdown syntax.
 */
export function markdownPlainText(source: string): string {
  const render = (globalThis as { Bun?: { markdown?: { render?: BunMarkdownRender } } }).Bun?.markdown?.render;
  if (typeof render === "function") return bunMarkdownPlainText(render, source);
  return fallbackPlainText(source);
}
