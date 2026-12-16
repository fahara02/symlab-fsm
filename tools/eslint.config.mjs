/**
 * Lint for people: these rules are about how easily a newcomer can read the code,
 * not about style trivia (Prettier handles layout).
 *
 *   Small pieces         a function fits on one screen; a file reads in one sitting
 *   Flat logic           little nesting, few branches, no nested ternaries
 *   Clear names          no one-letter names; types PascalCase, values camelCase
 *   Honest interfaces    exported functions say what they return and are documented
 *   No escape hatches    no `any`, no non-null assertions without a reason
 */
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import jsdoc from "eslint-plugin-jsdoc";

const readability = {
  "max-lines-per-function": ["error", { max: 40, skipBlankLines: true, skipComments: true }],
  "max-lines": ["error", { max: 450, skipBlankLines: true, skipComments: true }],
  complexity: ["error", 8],
  "max-depth": ["error", 3],
  "max-params": ["error", 4],
  "max-nested-callbacks": ["error", 3],
  "no-nested-ternary": "error",
  "no-else-return": ["error", { allowElseIf: false }],
  "no-lonely-if": "error",
  eqeqeq: "error",
  // One import line per module (types inline: `import { ok, type Result }`).
  "no-duplicate-imports": "error",
  "prefer-const": "error",
  "no-param-reassign": ["error", { props: false }],
  // x and y stay: for coordinates they are the clearest names there are.
  "id-length": ["error", { min: 2, exceptions: ["a", "b", "x", "y", "_"], properties: "never" }],
  curly: ["error", "multi-line"],
};

const typescript = {
  "@typescript-eslint/no-explicit-any": "error",
  "@typescript-eslint/no-non-null-assertion": "error",
  "@typescript-eslint/explicit-module-boundary-types": "error",
  "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
  "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
  // Inside a class: its data, how it is made, what it offers, then how it works.
  "@typescript-eslint/member-ordering": [
    "error",
    {
      default: [
        "signature",
        "static-field",
        "instance-field",
        "constructor",
        ["public-get", "public-set"],
        "public-method",
        ["#private-get", "private-get"],
        ["#private-method", "private-method"],
      ],
    },
  ],
  "@typescript-eslint/naming-convention": [
    "error",
    { selector: "typeLike", format: ["PascalCase"] },
    { selector: "variable", format: ["camelCase", "UPPER_CASE", "PascalCase"] },
    { selector: "function", format: ["camelCase"] },
  ],
};

const documentation = {
  // Every export says what it is for: functions, classes, interfaces and types alike.
  "jsdoc/require-jsdoc": [
    "error",
    {
      publicOnly: true,
      require: { FunctionDeclaration: true, ClassDeclaration: true },
      contexts: ["TSInterfaceDeclaration", "TSTypeAliasDeclaration"],
      checkConstructors: false,
      enableFixer: false,
    },
  ],
  "jsdoc/no-multi-asterisks": "error",
};

/** A layer may not import from the layers above it: folders, or a single file such as `result.js`. */
function layer(files, above) {
  const patterns = above.map((name) => ({
    group: [name.endsWith(".js") ? `**/${name}` : `**/${name}/**`],
    message: `This group may not import from ${name}: a group imports only from the groups below it (README, "How the code is organised").`,
  }));
  return { files: [files], rules: { "no-restricted-imports": ["error", { patterns }] } };
}

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/lab/app.js", "dist/**", "tools/**", "_oldcode/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    plugins: { jsdoc },
    languageOptions: { parserOptions: { projectService: false } },
    rules: { ...readability, ...typescript, ...documentation },
  },
  // The layers: a group imports only from the groups below it, never sideways or upwards.
  // (tools/check-imports.mjs checks the same rule, and that no files import each other in a loop.)
  //
  //   core/support <- core <- core/data <- model <- describe <- runtime/contracts <- runtime/time
  //                                         <- runtime/receipts <- runtime/engine <- runtime/build
  layer("core/support/**/*.ts", ["result.js", "data", "model", "describe", "runtime"]),
  layer("core/*.ts", ["data", "model", "describe", "runtime"]),
  layer("core/data/**/*.ts", ["model", "describe", "runtime"]),
  layer("model/**/*.ts", ["describe", "runtime"]),
  layer("describe/**/*.ts", ["runtime"]),
  layer("runtime/contracts/**/*.ts", ["time", "receipts", "engine", "build"]),
  layer("runtime/time/**/*.ts", ["receipts", "engine", "build"]),
  layer("runtime/receipts/**/*.ts", ["engine", "build"]),
  layer("runtime/engine/**/*.ts", ["build"]),
  {
    // Tests tell a story step by step: longer bodies are fine, documentation is in the test names.
    files: ["**/*.test.ts", "tests/**/*.ts"],
    rules: {
      "max-lines-per-function": ["error", { max: 60, skipBlankLines: true, skipComments: true }],
      "max-lines": "off",
      "jsdoc/require-jsdoc": "off",
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/explicit-module-boundary-types": "off",
      "@typescript-eslint/ban-ts-comment": ["error", { "ts-expect-error": "allow-with-description" }],
    },
  },
);
