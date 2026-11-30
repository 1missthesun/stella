// The web build's ui/chat/markdown-inline-text.ts: no Bun, so the label's text comes from mdast.
import { parseMarkdown } from "../../../../ui/chat/parse-markdown";

type Node = { type: string; value?: string; children?: Node[] };

const textOf = (node: Node): string => (node.type === "text" || node.type === "inlineCode" ? (node.value ?? "") : (node.children ?? []).map(textOf).join(""));

const asInline = (raw: string): string => {
  const s = raw.trimStart();
  if (/^(?:#{1,6}(?:\s|$)|>|[-+*](?:\s|$)|`{3,}[^`]*$|~{3,}|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/.test(s)) return `\\${s}`;
  return s.replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2");
};

export function markdownInlineText(raw: string): string {
  return textOf(parseMarkdown(asInline(raw)) as Node);
}
