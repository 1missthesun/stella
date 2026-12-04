/**
 * Ask Stella's own file search: every page stella.sh lists in /llms.txt
 * (product docs, how-to guides, comparisons, pricing, What's New), searched in
 * the browser, and any of them read as markdown from this same site.
 */

type Page = { title: string; path: string; summary: string; words: string[] };

const LINE = /^- \[([^\]]+)\]\((https:\/\/stella\.sh\/[^)\s]*)\)(?::\s*(.*))?$/u;
const STOP = new Set(
  "a an and are as at be by can could do does for from how i in is it me my of on or so stella the to use using what when with you your".split(" "),
);
const MAX_PAGE_CHARS = 9_000;

let pages: Promise<Page[]> | null = null;

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/u)
    .filter((word) => word.length > 1 && !STOP.has(word));

/** The site's path for a stella.sh link, or null for anything else. */
export const sitePath = (url: string): string | null => {
  try {
    const parsed = new URL(url, "https://stella.sh");
    if (parsed.hostname !== "stella.sh" && parsed.origin !== location.origin) return null;
    return parsed.pathname;
  } catch {
    return null;
  }
};

const loadPages = (): Promise<Page[]> =>
  (pages ??= fetch("/llms.txt")
    .then((response) => (response.ok ? response.text() : Promise.reject(new Error(`HTTP ${response.status}`))))
    .then((text) => {
      const found: Page[] = [];
      for (const line of text.split("\n")) {
        const match = line.trim().match(LINE);
        if (!match) continue;
        const path = sitePath(match[2]!);
        if (!path) continue;
        const summary = (match[3] ?? "").trim();
        found.push({ title: match[1]!, path, summary, words: words(`${match[1]} ${match[1]} ${summary} ${path.replace(/[/.-]/gu, " ")}`) });
      }
      return found;
    })
    .catch((error: unknown) => {
      pages = null;
      throw error;
    }));

/** Pages about `query`, best first, as lines the model reads. */
export async function searchSite(query: string): Promise<string> {
  const all = await loadPages();
  const terms = [...new Set(words(query))];
  if (terms.length === 0) return "Search with a few words about the topic.";
  const scored = all
    .map((page) => {
      let score = 0;
      for (const term of terms) {
        const hits = page.words.filter((word) => word === term || (term.length > 3 && word.startsWith(term))).length;
        if (hits > 0) score += 1 + Math.min(hits, 3) * 0.25;
      }
      return { page, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);
  if (scored.length === 0) return `No stella.sh page matches "${query}".`;
  return scored
    .map(({ page }) => `- [${page.title}](https://stella.sh${page.path})${page.summary ? `: ${page.summary}` : ""}`)
    .join("\n");
}

/** One stella.sh page as markdown, clipped to what an answer needs. */
export async function readPage(url: string): Promise<string> {
  const path = sitePath(url);
  if (!path) return "Only stella.sh pages can be read here.";
  const candidates = path.endsWith(".md") || path.endsWith(".txt") ? [path] : [`${path.replace(/\/$/u, "") || "/index"}.md`, path];
  for (const candidate of candidates) {
    const response = await fetch(candidate, { headers: { accept: "text/markdown, text/plain" } }).catch(() => null);
    if (!response?.ok) continue;
    const type = response.headers.get("content-type") ?? "";
    if (type.includes("text/html")) continue;
    const text = await response.text();
    return text.length > MAX_PAGE_CHARS ? `${text.slice(0, MAX_PAGE_CHARS)}\n\n[…page continues]` : text;
  }
  return `There is no page at https://stella.sh${path}.`;
}
