// Lint for the desktop app's TypeScript (carried over from the old desktop-ui config, which covered
// the interface code now in ui/). Run with `bun run lint` from the repo root.
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/*.gen.ts", "**/*.generated.ts", "demo/**", "engine/**"] },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [tseslint.configs.recommended],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-useless-assignment": "off",
      "preserve-caught-error": "off",
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/runtime/protocol/schemas*"],
              message: "Protocol schemas are runtime-internal. Import from runtime/protocol/index.js instead.",
            },
          ],
        },
      ],
    },
  },
);
