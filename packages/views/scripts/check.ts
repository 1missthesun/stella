// `bun packages/views/scripts/check.ts <file.view.tsx>…`: checks views as the `view` tool does:
// compiles them as devices will, checks icon names and how they use the kit's props against its
// types (types/view.d.ts); for a view open on this device it then says how the file ran there.
// Prints each problem as `file:line:col message` and exits 1 if there are any.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compileView } from "../src/compile";
import { iconProblems } from "../src/icons";
import { awaitViewStatus } from "../src/files";
import { viewTypeProblems } from "../src/typecheck";

const files = process.argv.slice(2).map((f) => resolve(f));
if (files.length === 0) {
  console.error("usage: bun packages/views/scripts/check.ts <file.view.tsx>...");
  process.exit(2);
}

let problems = 0;
for (const file of files) {
  const compiled = compileView(readFileSync(file, "utf8"), file);
  if (!compiled.ok) {
    console.log(`${file}:${compiled.error.line ?? 1}:${compiled.error.column ?? 1} ${compiled.error.message}`);
    problems += 1;
  }
  for (const problem of iconProblems(readFileSync(file, "utf8"))) {
    console.log(`${file}:${problem.line}:1 ${problem.message}`);
    problems += 1;
  }
  for (const problem of await viewTypeProblems(readFileSync(file, "utf8"))) {
    console.log(`${file}:${problem.line}:1 ${problem.message}`);
    problems += 1;
  }
}

// A view open on this device has picked up the file by now or will in a moment: say how it ran.
if (problems === 0) {
  for (const file of files) {
    const status = await awaitViewStatus(file, readFileSync(file, "utf8"), 1500);
    if (!status) continue;
    if (status.problem) {
      console.log(`${file}: on screen, but ${status.problem.phase} failed: ${status.problem.message}`);
      problems += 1;
    } else console.log(`${file}: on screen (rendered in ${Math.round(status.renderMs ?? 0)} ms)`);
  }
}
if (problems === 0) console.log(`ok: ${files.length} view${files.length === 1 ? "" : "s"}`);
process.exit(problems === 0 ? 0 : 1);
