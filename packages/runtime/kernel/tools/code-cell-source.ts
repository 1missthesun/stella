/**
 * Models write each `code` call as a fresh program (OpenCode's and Codex's code modes run every call that way), so
 * a later cell often declares `const result` again. In one REPL scope that is a SyntaxError before any of the cell
 * runs. Cells keep their bindings here, so a cell's top-level `const` and `let` declare with `var`, which a later
 * cell may declare again. Only declarations at the cell's top level change: never one inside a block, function,
 * string, template literal, comment or regular expression.
 */

const IDENTIFIER_PART = /[A-Za-z0-9_$\u0080-￿]/;
const DECLARATION_START = /[A-Za-z_$\u0080-￿{[]/;
// After one of these, a `/` begins a regular expression rather than a division.
const REGEX_AFTER_CHAR = new Set(["", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^"]);
const REGEX_AFTER_WORD = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);

export const cellDeclarationsAsVar = (code: string): string => {
  const edits: { at: number; length: number }[] = [];
  // Brace depth at which each open template literal's `${` began; the literal resumes when its `}` closes.
  const templates: number[] = [];
  let depth = 0;
  let lastSignificant = "";
  let lastWord = "";
  let i = 0;
  const n = code.length;

  const skipString = (quote: string) => {
    i++;
    while (i < n && code[i] !== quote && code[i] !== "\n") i += code[i] === "\\" ? 2 : 1;
    i++;
  };
  // Reads template text up to its closing backtick, or up to a `${`, which hands back to code at a new depth.
  const readTemplate = () => {
    while (i < n) {
      const ch = code[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "`") {
        i++;
        return;
      }
      if (ch === "$" && code[i + 1] === "{") {
        i += 2;
        templates.push(depth);
        depth++;
        return;
      }
      i++;
    }
  };

  while (i < n) {
    const ch = code[i]!;
    const next = code[i + 1];
    if (ch === "/" && next === "/") {
      while (i < n && code[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = code.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      skipString(ch);
      lastSignificant = ch;
      lastWord = "";
      continue;
    }
    if (ch === "`") {
      i++;
      readTemplate();
      lastSignificant = "`";
      lastWord = "";
      continue;
    }
    if (ch === "/") {
      if (REGEX_AFTER_CHAR.has(lastSignificant) || REGEX_AFTER_WORD.has(lastWord)) {
        i++;
        let inClass = false;
        while (i < n && code[i] !== "\n") {
          const c = code[i];
          if (c === "\\") {
            i += 2;
            continue;
          }
          if (c === "[") inClass = true;
          else if (c === "]") inClass = false;
          else if (c === "/" && !inClass) break;
          i++;
        }
        i++;
        while (i < n && /[a-z]/i.test(code[i]!)) i++;
        lastSignificant = "/";
        lastWord = "";
        continue;
      }
      i++;
      lastSignificant = "/";
      lastWord = "";
      continue;
    }
    if (ch === "{" || ch === "(" || ch === "[") {
      depth++;
      i++;
      lastSignificant = ch;
      lastWord = "";
      continue;
    }
    if (ch === "}" || ch === ")" || ch === "]") {
      depth = Math.max(0, depth - 1);
      i++;
      if (ch === "}" && templates.length > 0 && templates[templates.length - 1] === depth) {
        templates.pop();
        readTemplate();
        lastSignificant = "`";
      } else lastSignificant = ch;
      lastWord = "";
      continue;
    }
    if (IDENTIFIER_PART.test(ch)) {
      const start = i;
      while (i < n && IDENTIFIER_PART.test(code[i]!)) i++;
      const word = code.slice(start, i);
      const before = start > 0 ? code[start - 1]! : "";
      if (depth === 0 && (word === "const" || word === "let") && before !== "." && !IDENTIFIER_PART.test(before)) {
        let j = i;
        while (j < n && /\s/.test(code[j]!)) j++;
        if (j > i && j < n && DECLARATION_START.test(code[j]!) && !(word === "let" && /^(in|of|instanceof)\b/.test(code.slice(j)))) {
          edits.push({ at: start, length: word.length });
        }
      }
      lastWord = word;
      lastSignificant = word[word.length - 1]!;
      continue;
    }
    if (!/\s/.test(ch)) {
      lastSignificant = ch;
      lastWord = "";
    }
    i++;
  }

  if (edits.length === 0) return code;
  let out = "";
  let from = 0;
  for (const edit of edits) {
    out += `${code.slice(from, edit.at)}var`;
    from = edit.at + edit.length;
  }
  return out + code.slice(from);
};
