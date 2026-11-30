import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

const extensions = [gfm()];
const mdastExtensions = [gfmFromMarkdown()];

/** Markdown with GitHub's extensions to an mdast tree: what `unified().use(remarkParse).use(remarkGfm).parse` returns, without the processor or the Markdown writer remark-gfm brings along. */
export const parseMarkdown = (text: string): ReturnType<typeof fromMarkdown> => fromMarkdown(text, { extensions, mdastExtensions });
