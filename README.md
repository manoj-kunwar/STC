# STC — Schema Template Construct

**Model-first data platform compiler.** Describe your data platform as a model — the things you keep data about, their attributes, and how they connect — and STC generates the physical tables, keys and Databricks DDL from it.

STC can be used from a terminal (`stc`) or from a visual canvas inside VS Code. Both edit the same `*.model.json` file, so you can mix the two workflows.

## Features

- **Canonical model format** — deterministic `*.model.json` with a published JSON Schema and stable IDs.
- **Validation and diagnostics** — typed operations, problem codes with fixes, and a strict rule that invalid files are never written.
- **Physical layer generation** — logical models are compiled to physical tables and columns, including keys, relationships, history and subtypes.
- **Generators** — compile Databricks DDL and import existing Databricks DDL or Unity Catalog tables.
- **CLI (`stc`)** — `init`, `add`, `validate`, `show`, `apply`, `rename`, `set`, `diff`, `merge`, `physicalize`, `compile`, `import` and more.
- **VS Code extension and canvas** — visually build and edit models, inspect the generated tables and compile DDL from the Command Palette.
- **Companion packages** — `@stc/dq` for data-quality expectations and scenarios, and `@stc/noosphere` for ontology support.

## Repository layout

| Path | What it contains |
|---|---|
| `packages/schema` | JSON Schema definitions for models, registries, ontologies, DQ and operations |
| `packages/core` | Pure TypeScript model logic: validation, serialization, diff, merge, physicalization |
| `packages/cli` | The `stc` command-line binary |
| `packages/canvas` | React + Vite canvas rendered inside a VS Code webview |
| `packages/vscode` | VS Code extension and custom editor for `*.model.json` |
| `packages/generators` | Compile targets, Databricks DDL generation and imports |
| `packages/dq` | Data-quality expectations and scenarios |
| `packages/noosphere` | Ontology concepts, validation and seed data |
| `examples/retail-lending` | Fictional retail-lending sample model |
| `docs` | Specification, architecture notes and the user guide |
| `briefs` | Phase briefs and acceptance criteria |
| `tools` | Repository checks, including SQL parsing checks for generated DDL |

## Requirements

- [Git](https://git-scm.com/)
- [Node.js](https://nodejs.org/) 22.12 or later
- [pnpm](https://pnpm.io/) — the pinned version is in `package.json` (`packageManager`). Without a global install, use `npx pnpm@10.34.10`.

## Getting started

```bash
git clone https://github.com/manoj-kunwar/STC.git
cd STC
pnpm install
pnpm -r build
```

### Use the CLI

```bash
alias stc="node $PWD/packages/cli/dist/bin.js"

stc --help
stc init Lending
stc validate lending.model.json
```

`stc <command> --help` lists the options for a command, and the [CLI README](packages/cli/README.md) documents every command with example output.

### Use the canvas in VS Code

```bash
code --extensionDevelopmentPath="$PWD/packages/vscode" ~/my-models
```

Then run **STC: New Model** or **STC: Open the Sample…** from the Command Palette. For a guided walkthrough, start with the [user guide](docs/guide/README.md).

## Development commands

```bash
pnpm install
pnpm -r build        # build every package
pnpm -r test         # run the full test suite
pnpm -r lint         # lint every package
```

Run checks for a single package or a single test file:

```bash
pnpm --filter @stc/core test
pnpm --filter @stc/core exec vitest run test/golden.test.ts
```

Regenerate the generated DDL parse check (CI also runs this):

```bash
python tools/check-ddl.py
```

See [`CLAUDE.md`](CLAUDE.md) for repository conventions and [`package.json`](package.json) for all scripts.

## Documentation

- [User guide](docs/guide/README.md) — getting started, how-to guides, concepts and reference
- [Specification](docs/SPEC.md) — source of truth for behaviour and decisions
- [Architecture](docs/ARCHITECTURE.md) — how the packages fit together
- [CLI reference](packages/cli/README.md)
- [Canvas README](packages/canvas/README.md)
- [VS Code extension README](packages/vscode/README.md)
- [DQ README](packages/dq/README.md)

## Status

STC is under active development. The schema, core, CLI, canvas, VS Code extension, generators and DQ/ontology packages are built and covered by tests; follow the briefs and the specification for what is planned next.

## License

Released under the [MIT License](LICENSE).
