import { parseHtml, type HtmlNode } from "./html/parser.js";

export { htmlToMarkdown } from "./html/markdown.js";

const SKIPPED_HTML_ELEMENTS = new Set([
  "head",
  "script",
  "style",
  "template",
  "noscript",
  "svg",
  "canvas",
]);
const BLOCK_HTML_ELEMENTS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "td",
  "th",
  "tr",
  "ul",
]);

export const htmlToText = (html: string): string => {
  const chunks: string[] = [];
  const visit = (node: HtmlNode) => {
    if (node.type === "text") {
      chunks.push(node.value);
      return;
    }
    if (SKIPPED_HTML_ELEMENTS.has(node.tag)) return;
    const isBlock = BLOCK_HTML_ELEMENTS.has(node.tag);
    if (isBlock) chunks.push("\n");
    for (const child of node.children) visit(child);
    if (isBlock) chunks.push("\n");
  };
  visit(parseHtml(html));
  return chunks
    .join("")
    .replace(/ /g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};
