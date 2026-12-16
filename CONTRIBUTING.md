# Contributing

Thanks for improving Symlab FSM.

## Development setup

Use Node 22 or newer and install the locked dependencies:

```sh
npm ci
npm run check
```

`npm run check` builds the package, typechecks every target, lints readability and JSDoc rules, checks import layers
and cycles, checks formatting, runs the full test suite, runs the memory benchmark and clicks through the browser lab.

## Changes

- Keep the public API in `index.ts` as the only entry point; internal modules live under `core/`, `model/`,
  `describe/`, and `runtime/`.
- Imports only go downwards through the documented layers; `npm run check:imports` and ESLint enforce this.
- Keep code readable: small functions, flat control flow, full names, documented exports, no `any` or unexplained
  non-null assertions.
- Add or update tests for behavior changes. Guarantee tests live under `tests/guarantees/`; type-level checks live in
  `tests/types.test.ts`; the frozen public runtime surface is checked in `tests/public-api.test.ts`.
- Update `CHANGELOG.md` for user-visible changes.
- Do not commit generated files (`dist/`, `example/lab/app.js`), or local/private notes.

## Release checklist

1. Update the version and `CHANGELOG.md`.
2. Run `npm run check` and `npm pack --dry-run`.
3. Verify the packed tarball in a clean consumer project.
4. Tag the release (`vX.Y.Z`) and publish to npm with public access.
