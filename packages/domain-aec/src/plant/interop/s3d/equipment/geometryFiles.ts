/**
 * One STEP AP242 file per equipment tag at the equipment's local datum (plant 11 S3D, TECHNICAL_SPEC §5.8): the equipment is re-evaluated in its own
 * frame (plan location 0, angle 0, level elevation 0, nozzles included) and written through `export_step_ap242` composed from the registry.
 * @invariant kernel-optional: without `ctx.kernel` no file is written and every tag is reported as skipped (S3D-EQP-11); a refusal of the STEP writer skips that tag only
 */

import { sha256Hex } from '@lib/sha256';
import { isRecord } from '@lib/isRecord';
import type { CadDocument, Entity } from '@core/model/types';
import type { CommandLookup, ExecutionContext } from '@core/commands/types';
import { getBuilding } from '../../../../building/model';
import { evaluateEquipment } from '../../../../industrial/evaluate';
import type { EquipmentView } from './equipmentView';
import { GEOMETRY_FOLDER, geometryFileName } from './fileNames';

export interface GeometryFile {
  readonly tag: string;
  /** Package-relative path `equipment/geometry/<name>.stp`. */
  readonly name: string;
  readonly content: string;
  readonly sha256: string;
  readonly bytes: number;
  /** Solids the writer wrote and the entities the equipment evaluates to. */
  readonly solidCount: number;
  readonly expected: number;
  readonly skippedEntities: readonly string[];
  readonly faceted: readonly string[];
}

export interface GeometrySkip {
  readonly tag: string;
  readonly reason: string;
}

export interface GeometryOutcome {
  readonly kernel: boolean;
  readonly files: readonly GeometryFile[];
  readonly skipped: readonly GeometrySkip[];
}

export interface GeometryOptions {
  readonly timestamp: string;
  readonly forbiddenCharacters: string;
  /** The caller's `confirmExportControlled`, forwarded to `export_step_ap242`. */
  readonly confirm?: unknown;
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];

/** The equipment's entities in its local frame (location 0, angle 0, level elevation 0). */
function localEntities(doc: CadDocument, view: EquipmentView): Entity[] {
  const level = getBuilding(doc).levels[view.element.levelId];
  if (level === undefined) return [];
  return evaluateEquipment({ ...view.element, location: [0, 0], angle: 0 }, { ...level, elevation: 0 });
}

function writeOne(
  doc: CadDocument,
  view: EquipmentView,
  step: NonNullable<ReturnType<CommandLookup>>,
  ctx: ExecutionContext,
  options: GeometryOptions,
): GeometryFile | GeometrySkip {
  const entities = localEntities(doc, view);
  if (entities.length === 0) return { tag: view.tag, reason: 'the equipment has no solid geometry' };
  const ids = entities.map((entity) => entity.id);
  const local: CadDocument = { ...doc, entities: Object.fromEntries(entities.map((entity) => [entity.id, entity])), order: ids };
  const name = `${GEOMETRY_FOLDER}/${geometryFileName(view.tag, options.forbiddenCharacters)}`;
  const result = step.run(
    local,
    {
      entityIds: ids,
      fileName: name.split('/').at(-1),
      timestamp: options.timestamp,
      ...(options.confirm === undefined ? {} : { confirmExportControlled: options.confirm }),
    },
    ctx,
  );
  const data: unknown = result.data;
  if (result.rejected === true || !isRecord(data) || typeof data['step'] !== 'string')
    return { tag: view.tag, reason: result.error?.code ?? result.summary };
  const content = data['step'];
  return {
    tag: view.tag,
    name,
    content,
    sha256: sha256Hex(content),
    bytes: new TextEncoder().encode(content).length,
    solidCount: typeof data['solidCount'] === 'number' ? data['solidCount'] : 0,
    expected: ids.length,
    skippedEntities: strings(data['skipped']),
    faceted: strings(data['faceted']),
  };
}

/** The geometry files of `views` (kernel from `ctx`, writer from `lookup`); never throws. */
export function geometryFiles(
  doc: CadDocument,
  ctx: ExecutionContext | undefined,
  lookup: CommandLookup,
  views: readonly EquipmentView[],
  options: GeometryOptions,
): GeometryOutcome {
  const step = lookup('export_step_ap242');
  if (ctx === undefined || ctx.kernel === null || step === undefined)
    return {
      kernel: false,
      files: [],
      skipped: views.map((view) => ({
        tag: view.tag,
        reason: step === undefined ? 'export_step_ap242 is not registered' : 'no geometry kernel',
      })),
    };
  const files: GeometryFile[] = [];
  const skipped: GeometrySkip[] = [];
  for (const view of views) {
    const written = writeOne(doc, view, step, ctx, options);
    if ('content' in written) files.push(written);
    else skipped.push(written);
  }
  return { kernel: true, files, skipped };
}
