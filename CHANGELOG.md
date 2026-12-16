# Changelog

All notable changes to `@fhr-den/symlab-fsm` are documented here. The project follows
[Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-16

### Added

- Stable v1 public API exported from `@fhr-den/symlab-fsm`: builders, `machine`, `follower`, description helpers,
  clocks, receipt stores, and typed `Result`/`FsmError` contracts.
- MIT license and `license` package metadata.
- Release documentation: support and versioning policy, `CHANGELOG.md`, `SECURITY.md`, and `CONTRIBUTING.md`.
- Public runtime API freeze test.
- CI quality gate on Node 22 and 24, including packed-tarball smoke tests in a clean consumer project.

### Changed

- Prepublish builds emit ESM JavaScript, declarations and source maps under `dist/`.
- README quick start imports from the published package entry point.
- Package metadata now includes repository, homepage, bugs, keywords, engines, and `sideEffects: false`.

## [0.1.1] - 2026-12-16

### Added

- MIT license and package license metadata.
- Package metadata cleanup for the public npm registry.

## [0.1.0] - 2026-12-16

### Added

- Initial scoped release as `@fhr-den/symlab-fsm`.
- UML state machine engine with six runtime guarantees, five-minute microwave example, browser teaching lab,
  TypeScript checks and quality tooling.
