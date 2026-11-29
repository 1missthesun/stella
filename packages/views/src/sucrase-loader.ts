// Isolated re-export so Bun desktop host and runtime bytecode builds can lazy-load sucrase
// on first View compilation without affecting browser or mobile bundlers.
import { transform } from "sucrase";

export const loadSucraseTransform = () => transform;
