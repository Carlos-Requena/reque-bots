import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/dist-types/**",
      "**/node_modules/**",
      "**/coverage/**",
      "apps/client/src-tauri/**",
      "vendor/**"
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    files: [
      "packages/**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}",
      "apps/**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}"
    ],
    linterOptions: {
      noInlineConfig: true
    }
  },
  {
    files: ["scripts/**/*.{js,mjs,cjs}"],
    languageOptions: {
      globals: {
        Buffer: "readonly",
        URL: "readonly",
        console: "readonly",
        fetch: "readonly",
        process: "readonly",
        setTimeout: "readonly"
      }
    }
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" }
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }
      ]
    }
  }
);
