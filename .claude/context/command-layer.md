# CONTEXT: command layer (exact signatures)

Ground-truth reference for `packages/core/src/commands` (`@core/commands/*`). Mirror these
signatures exactly. Engine (root of `commands/`): `types.ts` (contracts), `schema.ts`
(`defineCommand`, `commandCatalog`), `context.ts`, `execute.ts`, `commandTable.ts`, `registry.ts`,
`guard.ts`; commands live in feature folders, each with a `catalog.ts`. Helpers:
`entity/entityOps.ts`, `entity/commitEntity.ts`; ids in `packages/core/src/lib/id.ts`; plugins in `packages/core/src/plugins/`.

## Command skeleton (copy this)

```ts
import type { CommandResult } from './types';
import { defineCommand, z, vec3 } from './schema'; // plugins: '@core/commands/schema'

/**
 * @affects modifies 1 entity
 * @failure missing id -> no-op, affected:[]
 */
export const fooThing = defineCommand({
  name: 'foo_thing',
  description: 'One line, imperative, says what the op does to the document.',
  annotations: { idempotent: true }, // readOnly / destructive / idempotent / metaHistory / requiresKernel
  params: z.object({
    id: z.string().describe('Target entity id'),
    amount: z.number().describe('How much, in document units; must be > 0'),
    offset: vec3('Optional [x, y, z] offset. Defaults to [0, 0, 0].').optional(),
  }),
  run: (doc, { id, amount, offset = [0, 0, 0] }, ctx): CommandResult => {
    const target = doc.entities[id];
    if (!target) return { document: doc, summary: `No entity ${id}.`, affected: [] };
    // build NEW doc; ids via nextId(prefix) from @lib/id; kernel via ctx.kernel
  },
});
```

## Contracts (`types.ts`)

```ts
interface CommandResult {
  document: CadDocument;   // next state (new object; SAME reference for queries/no-ops)
  summary: string;         // human + AI feedback; specific & factual
  affected: string[];      // ids created/changed, deterministic order
  data?: unknown;          // structured value for read-only/query commands
}

interface CommandDefinition<P> {
  readonly name: string;              // snake_case; == AI / CLI tool name
  readonly description: string;       // shown to humans + AI
  readonly paramsSchema: ParamsSchema; // DERIVED by defineCommand — never hand-written
  readonly paramsValidator?: ZodType;  // set by defineCommand; execute validates with it
  readonly run: (doc: CadDocument, params: P, ctx: ExecutionContext) => CommandResult; // ctx always passed
  readonly annotations?: CommandAnnotations;
}

interface CommandAnnotations {
  readonly readOnly?: boolean;        // same doc back (execute refuses CMD_READONLY_MUTATED), affected [], data
  readonly destructive?: boolean;     // tool annotation `destructive`
  readonly idempotent?: boolean;      // tool annotation `idempotent`
  readonly metaHistory?: boolean;     // execute appends no FeatureStep (history edits,
                                      // load_document, set_parameter/delete_parameter)
  readonly requiresKernel?: boolean;  // execute/replay refuse while ctx.kernel is null
}

interface ParamsSchema { type: 'object'; properties: Record<string, ParamSpec>; required: string[] }
type ParamType = 'number' | 'integer' | 'string' | 'boolean' | 'array' | 'object';
interface ParamSpec {                 // description written FOR an agent; assume no code access
  type: ParamType; description: string;
  enum?: readonly (string | number)[]; items?: ParamItemSpec;
  properties?: Record<string, ParamSpec>; required?: readonly string[];
}
```

## Defining a command (`schema.ts`)

```ts
defineCommand<S extends z.ZodObject>(spec: {
  name: string; description: string; params: S; annotations?: CommandAnnotations;
  run: (doc: CadDocument, params: z.output<S>, ctx: ExecutionContext) => CommandResult;
}): CommandDefinition<z.output<S>>
// paramsSchema = toParamsSchema(params); paramsValidator = z.looseObject(params.shape)
// (unknown keys preserved so recorded/legacy params still run).
// Throws at definition time if any property lacks .describe().

vec2(desc) / vec3(desc)               // exact [x, y] / [x, y, z] tuples
looseVec2(desc) / looseVec3(desc)     // typed Vec2/Vec3, any number[] at runtime
untypedArray(desc)                    // z.array(z.any()), no `items` advertised
tolerant(schema)                      // advertised, never rejects (schema.catch); run keeps fallback
toParamsSchema(schema): ParamsSchema; formatIssues(error: z.ZodError): string
export { z }                          // import z from './schema' (plugins: '@core/commands/schema')
```

## Execution context (interface in `types.ts`, helpers in `context.ts`)

```ts
interface ExecutionContext {
  readonly kernel: GeometryKernel | null;   // installed kernel (caches shapes by recipe key itself)
  readonly ids: IdSource;                   // mints every id the command creates
  readonly registry: CommandLookup;         // (name) => CommandDefinition | undefined
  readonly projectDepth: number;            // build_project nesting guard
  readonly recipeDepth: number;             // instantiate_recipe nesting guard
  readonly stepKey?: string;                // feature step currently running
  readonly replayCache: ReplayCache | null; // replay prefix cache; null disables
}
defaultContext(): ExecutionContext    // installed kernel + counter ids + getCommand + cache
currentContext(): ExecutionContext    // innermost running execute's ctx, else defaultContext()
runInContext<T>(ctx, fn: () => T): T
```

- Commands read the kernel from `ctx.kernel` only; never `getGeometryKernel()` or a concrete
  kernel. A command that runs other commands uses `ctx.registry` / `execute(..., ctx)`.
- `setGeometryKernel(k)` (`@core/geometry/kernel`) is called ONLY by composition roots
  (`src/main.tsx`, `server/src/kernel/geometryKernel.ts`) and tests.

## Registry API (`registry.ts` — re-exports `execute.ts` + `commandTable.ts`)

```ts
listCommands(): ReadonlyArray<CommandDefinition<unknown>>   // core + installed plugins
getCommand(name: string): CommandDefinition<unknown> | undefined
execute(doc, commandName, params, ctx = currentContext()): CommandResult
toToolSchemas(): ToolDefinition[]   // { name; description; inputSchema: ParamsSchema;
                                    //   annotations?: { readOnly?; destructive?; idempotent? } } — host tools share the shape
```

`execute` pipeline (every command is wrapped by `guardCommand` at registration):
1. Unknown name ⇒ `{ document: doc, summary: 'Unknown command: X', affected: [] }`.
2. `requiresKernel` && `ctx.kernel === null` ⇒ no-op, "geometry kernel not available" summary.
3. Non-object params ⇒ `{}`; 2-number `position` padded to `[x, y, 0]`; prototype-key ids rejected.
4. `paramsValidator.safeParse` fails ⇒ no-op, `<name> rejected: invalid params — <path>: <msg> (got …)`.
5. `run` throws ⇒ no-op, `<name> failed: <reason>; document unchanged.`
6. Derivation guards (plugin `guards`) / corrupt entities (NaN, bad position) ⇒ no-op rejection.
6b. `readOnly` command returned a different document ⇒ change discarded, rejected `CMD_READONLY_MUTATED`.
7. Mutating (not `readOnly`/`metaHistory`, not nested in a step) and doc changed ⇒ append
   `FeatureStep { id: 'step-<n>', name, params, suppressed: false, affected }`, bump `nextStepNumber`.

Registration: core — list the const in its feature folder's `catalog.ts`
(`commandCatalog(...)`); `registry.ts` registers every catalog (a contract test fails on an
exported command no catalog lists). Domain — list it in its domain's `catalog.ts` (e.g. `packages/domain-aec/src/<domain>/catalog.ts`, `packages/domain-aero/src/<plugin>/`,
`packages/plm/src/catalog.ts`; consumed by that domain's `plugin.ts`; the package `index.ts` exports the plugins); `installPlugin` appends
them (name clash throws). `toToolSchemas()` length MUST equal `listCommands()` length (test-guarded), and its
output is snapshotted (`tests/unit/contract/__snapshots__`).

## Plugins (`plugins/plugin.ts`, `plugins/host.ts`)

```ts
interface CadPlugin {
  readonly name: string; readonly toolset: string;
  readonly commands: ReadonlyArray<CommandDefinition<unknown>>;
  readonly guards?: ReadonlyArray<DerivationGuard>;   // commands/derivation.ts
  readonly document?: DocumentExtension;               // validate / derivedEntityIds / restore
  readonly retiredCommands?: Readonly<Record<string, RetiredCommandRewrite>>; // migrated on load
}
installPlugin(plugin): void   // idempotent per name; src/app/plugins.ts installDefaultPlugins()
onPluginInstalled(listener); pluginGuards(); pluginRetiredCommands(); documentExtensions();
derivedEntityIds(doc): Set<string>; pluginToolNames(toolset): string[]
interface DerivationGuard { readonly domain: string; check(previous, next): string | null }
```

## Purity helper pattern (`entity/entityOps.ts`, `entity/commitEntity.ts`)

```ts
function withEntity(doc: CadDocument, entity: Entity): CadDocument {
  return { ...doc, entities: { ...doc.entities, [entity.id]: entity }, order: [...doc.order, entity.id] };
}
// The usual create-command tail: append one entity and report it as the created id.
function commitEntity(doc: CadDocument, entity: Entity, summary: string): CommandResult;
```

Commands to imitate: `add_box` (`solids/basic.ts`), `set_units` (`document/units.ts`),
`extrude_profile` / `revolve_profile` (`solids/profile.ts`), `boolean` (`brep/boolean.ts`, kernel),
`measure_distance` (`inspect/measureDistanceAngle.ts`, query), a building command in `packages/domain-aec/src`.

- Create: build entity with `nextId(prefix)` from `@lib/id` (scoped to the step's id source),
  `layerId: DEFAULT_LAYER_ID`.
- Mutate-in-place semantics: clone the target with a spread, return new `entities` map.
- Delete: clone map, `delete`, also filter `order` and `selection`.
- Missing-id ⇒ return input doc unchanged, `affected: []`, descriptive `summary`.
- Query: `annotations: { readOnly: true }`, same doc reference, `affected: []`, value in `data`.

## IDs (`@lib/id`)

```ts
interface IdSource { next(prefix: string): string }
nextId(prefix = 'e'): string            // mints from the active source (the running step's)
stepIdSource(stepKey): IdSource         // `${prefix}-${stepKey}.${k}` — replay re-mints identical ids
counterIdSource: IdSource               // outside a step: `${prefix}-${base36 time}-${base36 counter}`
withIdSource(source, fn); stepKeyOf('step-12') === '12'
```

No id-counter reset exists; tests rely on step-scoped determinism.

## History & regeneration

- `replayHistory(base, history, getCommand, warnings?, onStep?)` (`history/replay.ts`): replays live steps
  from an empty doc keeping document-level state; reuses `ctx.replayCache` prefixes
  (`history/replayCache.ts`); refuses when a live step `requiresKernel` and no kernel is installed.
- `set_parameter` / `delete_parameter` (`metaHistory`) → `regenerateParameterDependents`
  (`history/dependents.ts`): replays only when a step's `=expr` params read a changed parameter.

## How the surfaces consume this (do not bypass)

- UI: `store.dispatch(name, params)` → with the backend connected (desktop app) `POST /command` (server `execute`, result arrives on
  `/live`) or, while the backend is unreachable, local `execute` → swap doc → undo snapshot (no outbox: LC1 step 6).
- CLI (`server/src/cli` + `packages/protocol`): `llull list / describe` read the registry (`listCommands` / `getCommand` → `paramsSchema`, `cli/catalog.ts`), `llull search` reads
  `toToolSchemas()` (plus the host tools, same `ToolDefinition` shape);
  `llull exec` / `run` call `execute` in-process on a document file, or `POST /command` on the local backend, which runs
  `execute` on the shared live document and broadcasts a `command` event.
