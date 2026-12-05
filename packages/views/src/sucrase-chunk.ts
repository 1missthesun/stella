/// <reference path="./sucrase-parser.d.ts" />
// What compiling a View takes from Sucrase: its transform, and its parser for the row-site pass
// (src/rows.ts). The desktop host and the runtime's bytecode build make this file their lazy
// sucrase chunk, so both load together on the first View compile.
export { transform } from "sucrase";
export { parse } from "sucrase/dist/parser";
