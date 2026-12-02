/**
 * The one host-tool mechanism: a host tool (exchange / FE / library / native transport: not a registry command, it runs behind a host port in
 * `server/`) is declared like a command, from ONE zod params object. Its JSON schema comes from the registry's own `toParamsSchema` and its calls
 * are checked by the same object (`z.looseObject`, as `defineCommand`): no hand-written schema, no ad-hoc argument checks.
 */
import { commandError } from '@core/commands/noop';
import { formatIssues, issuePaths, toParamsSchema, z } from '@core/commands/schema';
import type { ParamsSchema } from '@core/commands/types';
import { isRecord } from '@lib/isRecord';
import type { CommandOutcome } from './restProtocol';
import type { ToolDefinition } from './tools';

type ToolAnnotations = NonNullable<ToolDefinition['annotations']>;

/** Inclusive JSON Schema bounds of a top-level number param. */
interface NumberRange {
  readonly minimum?: number;
  readonly maximum?: number;
}

/** A host tool's answer: the command-bus shape without `changed` (the host adds it). */
type HostToolOutcome = Omit<CommandOutcome, 'changed'>;

type HostToolParse<P> = { readonly ok: true; readonly params: P } | { readonly ok: false; readonly outcome: HostToolOutcome };

interface HostToolSpec<S extends z.ZodObject> {
  readonly name: string;
  readonly description: string;
  readonly params: S;
  readonly annotations?: ToolAnnotations;
  /**
   * Advertised range of a top-level number param (JSON Schema `minimum` / `maximum`): `ParamSpec` derives no bounds from zod. The runner
   * clamps into it (or the zod object enforces it); it is never a second validation.
   */
  readonly ranges?: Readonly<Partial<Record<Extract<keyof S['shape'], string>, NumberRange>>>;
  /** Extends the derived schema, e.g. with the `paramsSchema` of the registry command the tool wraps (read when the definition is built). */
  readonly extendSchema?: (own: ParamsSchema) => ParamsSchema;
  /** Code of the invalid-params refusal (default CMD_INVALID_PARAMS, the registry's); a tool family keeps its own (CFD_PARAM_INVALID, ...). */
  readonly invalidCode?: string;
}

export interface HostTool<P> {
  readonly name: string;
  /** The catalog entry. Built on each call: an extended schema reads the registry, so call it after the plugins are installed. */
  definition(): ToolDefinition;
  /**
   * The call's params checked against the zod object; undeclared keys are kept (a wrapped command checks its own). Absent or non-object args are `{}`.
   * @failure a param fails the schema -> `<name> <invalidCode>: invalid params — <path>: …` (data.code, error.paths), nothing run
   */
  parse(raw: unknown): HostToolParse<P>;
}

function withRanges(schema: ParamsSchema, ranges: Readonly<Record<string, NumberRange | undefined>>): ParamsSchema {
  const properties = { ...schema.properties };
  for (const [key, range] of Object.entries(ranges)) {
    const spec = properties[key];
    if (spec !== undefined && range !== undefined) properties[key] = { ...spec, ...range };
  }
  return { ...schema, properties };
}

/** Declare a host tool from one zod params object (every property `.describe()`d, as for a command). */
export function defineHostTool<S extends z.ZodObject>(spec: HostToolSpec<S>): HostTool<z.output<S> & Readonly<Record<string, unknown>>> {
  const validator = z.looseObject(spec.params.shape);
  const code = spec.invalidCode ?? 'CMD_INVALID_PARAMS';
  const own = (): ParamsSchema => withRanges(toParamsSchema(spec.params), spec.ranges ?? {});
  toParamsSchema(spec.params); // a property without .describe() fails at declaration, like defineCommand
  return {
    name: spec.name,
    definition: () => ({
      name: spec.name,
      description: spec.description,
      inputSchema: spec.extendSchema === undefined ? own() : spec.extendSchema(own()),
      ...(spec.annotations !== undefined && Object.keys(spec.annotations).length > 0 ? { annotations: spec.annotations } : {}),
    }),
    parse: (raw) => {
      const checked = validator.safeParse(isRecord(raw) ? raw : {}, { reportInput: true });
      if (checked.success) return { ok: true, params: checked.data as z.output<S> & Readonly<Record<string, unknown>> };
      const paths = issuePaths(checked.error);
      return {
        ok: false,
        outcome: {
          summary: `${spec.name} ${code}: invalid params — ${formatIssues(checked.error)}; nothing was run.`,
          affected: [],
          isError: true,
          data: { code },
          error: commandError(
            code,
            `Fix the params at ${paths.map((path) => '`' + path + '`').join(', ')}; the schema of the tool: \`llull describe ${spec.name}\`.`,
            [],
            paths,
          ),
        },
      };
    },
  };
}
