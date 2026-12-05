// Isolated re-export so Bun desktop host and runtime bytecode builds can lazy-load sucrase
// on first View compilation without affecting browser or mobile bundlers. Builds that swap this
// file for a lazy facade load `sucrase-chunk.ts` and give both functions.
import { parse, transform } from "./sucrase-chunk";

export const loadSucraseTransform = () => transform;
export const loadSucraseParse = () => parse;
