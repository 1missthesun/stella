// The `view` tool's `helper`: a desktop App's local companion script, saved beside the App's file as
// `<slug>.helper.py` (Python 3) or `<slug>.helper.ts` (Bun). The Rune desktop's views host runs it on
// 127.0.0.1 while the App is open (packages/desktop-rune/host/views/view-helpers.ts).
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { VIEW_FILE_RE } from "@stella/views/paths";

export type ViewHelperArgs = { language: "python" | "bun"; source: string };

const EXTENSIONS = ["py", "ts", "js", "mjs"] as const;
const SYNTAX_MARK = "@@stella-helper-check@@ ";
const extensionOf = (language: ViewHelperArgs["language"]) => (language === "python" ? "py" : "ts");
const helperPath = (viewFile: string, ext: string) => `${viewFile.replace(VIEW_FILE_RE, "")}.helper.${ext}`;

export const viewHelperOf = (value: unknown): ViewHelperArgs | { error: string } => {
  const v = (value ?? {}) as { language?: unknown; source?: unknown };
  if (v.language !== "python" && v.language !== "bun") return { error: 'helper.language is "python" or "bun".' };
  if (typeof v.source !== "string" || !v.source.trim()) return { error: "helper.source is the whole script." };
  if (Buffer.byteLength(v.source, "utf8") > 512 * 1024) return { error: "helper.source is over 512 KB." };
  return { language: v.language, source: v.source };
};

export const viewHelperExists = async (viewFile: string): Promise<boolean> => {
  for (const ext of EXTENSIONS) if (await fs.access(helperPath(viewFile, ext)).then(() => true, () => false)) return true;
  return false;
};

const run = (command: string, args: string[], input: string): Promise<{ ok: boolean; output: string; missing: boolean }> =>
  new Promise((resolve) => {
    const child = execFile(command, args, { timeout: 15_000, windowsHide: true, maxBuffer: 256 * 1024 }, (error, stdout, stderr) => {
      const missing = (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
      resolve({ ok: !error, output: `${stdout}${stderr}`.trim(), missing });
    });
    child.stdin?.end(input);
  });

/** What stops the helper being saved, or null: a syntax problem in the script, or (setup) this computer can't run its language.
 * Python is parsed by the computer's Python 3; TypeScript by Bun's transpiler. */
export async function checkViewHelper(helper: ViewHelperArgs): Promise<{ setup: boolean; message: string } | null> {
  if (helper.language === "python") {
    const [command, ...pre] = process.platform === "win32" ? ["py", "-3"] : ["python3"];
    const check = [
      "import ast, sys",
      "try:",
      "    ast.parse(sys.stdin.read(), '<helper>')",
      "except SyntaxError as e:",
      "    print(f'{MARK}line {e.lineno}: {e.msg}' + (f'\\n    {e.text.rstrip()}' if e.text else ''))",
      "    sys.exit(1)",
      "print(MARK + 'ok')",
    ].join("\n").replaceAll("MARK", JSON.stringify(SYNTAX_MARK));
    const parsed = await run(command!, [...pre, "-c", check], helper.source);
    if (parsed.missing) return { setup: true, message: "Python 3 isn't installed on this computer: write the helper for bun instead." };
    const at = parsed.output.indexOf(SYNTAX_MARK);
    if (at < 0) {
      // Python itself didn't run (a broken shim or install): the script was never read.
      const tail = parsed.output.split("\n").slice(-4).join("\n");
      return { setup: true, message: `python3 couldn't run on this computer${tail ? `:\n${tail}` : "."}` };
    }
    const verdict = parsed.output.slice(at + SYNTAX_MARK.length);
    return parsed.ok && verdict.startsWith("ok") ? null : { setup: false, message: verdict.split("\n").slice(0, 6).join("\n") };
  }
  const bun = (globalThis as { Bun?: { Transpiler: new (o: { loader: string }) => { transformSync(s: string): string } } }).Bun;
  if (!bun) return null;
  try {
    new bun.Transpiler({ loader: "ts" }).transformSync(helper.source);
    return null;
  } catch (error) {
    return { setup: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/** The helper saved beside a view's file, as the `view` tool's `helper` takes it, or null. */
export async function readViewHelper(viewFile: string): Promise<ViewHelperArgs | null> {
  for (const ext of EXTENSIONS) {
    const source = await fs.readFile(helperPath(viewFile, ext), "utf8").catch(() => null);
    if (source !== null) return { language: ext === "py" ? "python" : "bun", source };
  }
  return null;
}

/** Writes the helper beside the App's file (replacing one in another language); `putBack` undoes it. */
export async function writeViewHelper(viewFile: string, helper: ViewHelperArgs): Promise<{ name: string; putBack: () => Promise<void> }> {
  const target = helperPath(viewFile, extensionOf(helper.language));
  const before = new Map<string, string>();
  for (const ext of EXTENSIONS) {
    const file = helperPath(viewFile, ext);
    const text = await fs.readFile(file, "utf8").catch(() => null);
    if (text !== null) before.set(file, text);
    if (file !== target && text !== null) await fs.rm(file, { force: true });
  }
  await fs.writeFile(`${target}.tmp`, helper.source, "utf8");
  await fs.rename(`${target}.tmp`, target);
  return {
    name: path.basename(target),
    putBack: async () => {
      await fs.rm(target, { force: true });
      for (const [file, text] of before) await fs.writeFile(file, text, "utf8");
    },
  };
}
