// The texts the view type checker reads (src/typecheck.ts), as strings: Bun and esbuild load them
// with text imports. Plain JS with a .d.ts beside it, so TypeScript never pulls these declaration
// files (the views' globals, an ES5 lib) into the programs that build Stella itself.
import es5 from "typescript/lib/lib.es5.d.ts" with { type: "text" };
import kit from "../types/view.d.ts" with { type: "text" };
import habits from "../types/habits.d.ts" with { type: "text" };

export const ES5_LIB = es5;
export const KIT_TYPES = kit;
export const HABIT_TYPES = habits;
