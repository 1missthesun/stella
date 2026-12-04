// Lint for the desktop app's interface code (ui/). Run with `bun run lint` from the repo root.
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
          paths: [
            {
              name: "electron",
              message: "Electron is retired; Rune UI talks to main only through window.desktop.",
            },
          ],
          patterns: [
            {
              group: ["**/runtime/protocol/schemas*"],
              message: "Protocol schemas are runtime-internal. Import from runtime/protocol/index.js instead.",
            },
            {
              group: ["**/main/**", "../main/**", "../../main/**", "../../../main/**"],
              message: "UI modules must not import desktop-rune/main directly; use window.desktop and typed events.",
            },
          ],
        },
      ],
      "no-restricted-properties": [
        "error",
        {
          object: "window",
          property: "electron",
          message: "Electron is retired; use window.desktop instead.",
        },
      ],
    },
  },
  {
    files: ["ui/looks/**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
);
