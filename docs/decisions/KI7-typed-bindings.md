# KI7: typed command bindings

Status: accepted. Goal: callers (UI dispatch, scripts, tests) call commands with compile-time-checked name and params instead of
`dispatch(name: string, params: unknown)`.

## Audit

- `defineCommand` returns `CommandDefinition<z.output<S>>`: the `name` is a plain `string` and the catalogs are erased by `commandCatalog()` to
  `CommandDefinition<unknown>`. The registry therefore carries no name -> params type, and core command files are off-limits to this change.
  Static derivation (`typeof` the catalogs) is not possible without changing `defineCommand` to keep the name literal, which would also need a
  host-level module importing every plugin's command list (hosts may only use plugins through `index.ts`).
- Plugins install at runtime (`installDefaultPlugins`), so only the live registry knows the full set.

## Decision: generated `CommandMap` (option b)

`npm run bindings` writes `packages/protocol/src/bindings/` from `listCommands()` with the default plugins installed:

- Each command's zod validator -> `z.toJSONSchema(io: 'input')` (not the lossy agent `paramsSchema`: tuples, unions, optional / defaulted fields
  stay exact) -> TS type (`scripts/commandBindings.ts`). Arrays and tuples are `readonly`, so the document's `Vec3` fits.
- One file per toolset (stable key: adding a command touches one file; a group over 400 commands splits in name order, keeping every file under the 500-line lint cap), joined by `commandMap.ts` (`interface CommandMap`). Prettier ignores the folder. Merge conflicts there: re-run `npm run bindings`.
- Optional keys are `k?: T | undefined` (zod's input type, valid under exactOptionalPropertyTypes); a command without params is `Record<string, never>` and its `params` argument is optional; `$defs` become named aliases.
- `tests/unit/contract/commandBindings.test.ts` fails when the committed files are stale (like `featuresDoc`); regenerate with `npm run bindings`.

Callers:

- `executeTyped(doc, name, params, ctx?)` (`@protocol/typedCommands`): same `execute` path.
- `dispatchTyped(name, params, options?)` / `asTypedDispatch(dispatch)` (`@ui/store/typedDispatch`): the same store `dispatch`, typed view.
  Migrated: `selectionActions.ts`, `LayersPanel.tsx`, `NamedViews.tsx`.
- Untyped `execute` / `dispatch(name: string, ...)` stay for computed names, plans, saved histories and the CLI.
- `tests/unit/typedCommands.test.ts` pins the contract with `@ts-expect-error` (run by `typecheck:tests`).

## Limits

The types are input-side and structural: refinements (ranges, `.refine`) and cross-field rules are still checked at runtime by `execute`.
Adding or changing a command needs `npm run bindings`; the staleness test says so.
