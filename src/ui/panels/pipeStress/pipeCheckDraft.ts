// A first pipe stress check in the words of a line list: which pipes, how hot, what pressure, what is inside. Pure: from that draft to the one
// `build_project` that makes the model, fixes its open ends, and gives it conditions and the usual load cases.

import { PIPE_CODE_EDITIONS, pipeCentreline, type SourcePipe } from '@aec/index';
import type { CadDocument, Vec3 } from '@core/model/types';
import { add3, distance3, dot3, scale3, sub3 } from '@lib/vec3';
import type { CommandAction } from '@ui/studies/studyMaterials';

export type PipeKind = 'pipes' | 'runs';
/** What fills the pipe: water, a gas (its weight is left out), or a liquid of stated density. */
export type Contents = 'water' | 'gas' | 'other';
export type PipeMaterial = 'carbon' | 'other';

export interface PipeCheckDraft {
  readonly pipes: readonly SourcePipe[];
  readonly edition: string;
  readonly tempC: number | undefined;
  readonly pressureBar: number | undefined;
  readonly contents: Contents;
  readonly densityKgM3: number | undefined;
  readonly material: PipeMaterial;
  /** Stiffness and mean expansion, typed for a material that is not carbon steel. */
  readonly youngsGPa: number | undefined;
  readonly expansionPerMK: number | undefined;
  readonly coldMPa: number | undefined;
  readonly hotMPa: number | undefined;
  /** Asked only when a pipe carries no wall. */
  readonly wallMm: number | undefined;
  readonly fixOpenEnds: boolean;
}

export const EDITIONS: readonly string[] = PIPE_CODE_EDITIONS;
const WATER_KG_M3 = 1000;
/** Young's modulus of carbon steel at room temperature, MPa (ASME B31.3 App. C, as the command's own example). */
const CARBON_STEEL_MPA = 203000;
/** Pipe ends this close are joined: the tolerance of `create_stress_model`. */
const JOINED_MM = 1;

/** The pipes of one kind that have a centreline. */
export function pipesOf(doc: CadDocument, kind: PipeKind): SourcePipe[] {
  const ids =
    kind === 'runs'
      ? Object.keys(doc.plant?.piping?.runs ?? {})
      : Object.values(doc.building?.elements ?? {}).flatMap((element) => (element.category === 'pipe' ? [element.id] : []));
  return ids.flatMap((id) => {
    const pipe = pipeCentreline(doc, kind, id);
    return typeof pipe === 'string' ? [] : [pipe];
  });
}

function lengthMm({ points }: SourcePipe): number {
  return points.slice(1).reduce((sum, point, index) => sum + distance3(points[index] ?? point, point), 0);
}

export const pipeLabel = (pipe: SourcePipe): string =>
  `${pipe.dn === null ? `Ø${Number(pipe.odMm.toFixed(1))} mm` : `DN${pipe.dn}`}, ${Number((lengthMm(pipe) / 1000).toFixed(2))} m`;

function distanceToPipe(point: Vec3, { points }: SourcePipe): number {
  return Math.min(
    ...points.slice(1).map((end, index) => {
      const start = points[index] ?? end;
      const along = sub3(end, start);
      const length2 = dot3(along, along);
      const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, dot3(sub3(point, start), along) / length2));
      return distance3(point, add3(start, scale3(along, t)));
    }),
  );
}

export interface OpenEnd {
  readonly pipeId: string;
  readonly atMm: number;
}

/** Ends that meet no other pipe of the check. */
export function openEnds(pipes: readonly SourcePipe[]): OpenEnd[] {
  return pipes.flatMap((pipe) => {
    const others = pipes.filter((other) => other !== pipe);
    return [
      { point: pipe.points[0], atMm: 0 },
      { point: pipe.points.at(-1), atMm: lengthMm(pipe) },
    ].flatMap(({ point, atMm }) =>
      point === undefined || others.some((other) => distanceToPipe(point, other) <= JOINED_MM) ? [] : [{ pipeId: pipe.id, atMm }],
    );
  });
}

export const wallMissing = (pipes: readonly SourcePipe[]): boolean => pipes.some(({ wallMm }) => wallMm === null);

const positive = (value: number | undefined): value is number => value !== undefined && value > 0;

/** What is still missing, as an instruction; null = ready. */
export function pipeCheckProblem(draft: PipeCheckDraft): string | null {
  if (draft.pipes.length === 0) return 'Tick the pipes to check.';
  if (draft.edition === '') return 'Choose the piping code and its edition: the one your project is built to.';
  if (draft.tempC === undefined) return 'Give the operating temperature.';
  if (draft.pressureBar === undefined || draft.pressureBar < 0) return 'Give the pressure (0 = none).';
  if (draft.contents === 'other' && !positive(draft.densityKgM3)) return 'Give the density of the contents.';
  if (wallMissing(draft.pipes) && !positive(draft.wallMm)) return 'Give the wall thickness of the pipes that do not carry one.';
  if (draft.material === 'other' && !positive(draft.youngsGPa)) return 'Give the stiffness of the pipe material.';
  if (draft.material === 'other' && !positive(draft.expansionPerMK)) return 'Give the thermal expansion of the pipe material.';
  if (!positive(draft.coldMPa) || !positive(draft.hotMPa)) return 'Give the two allowable stresses from the material table of the code.';
  return null;
}

const densityOf = ({ contents, densityKgM3 = 0 }: PipeCheckDraft): number =>
  contents === 'water' ? WATER_KG_M3 : contents === 'gas' ? 0 : densityKgM3;

/** Model, fixed ends, conditions and load cases: one undo step. Only for a draft without a problem. */
export function pipeCheckActions(draft: PipeCheckDraft): CommandAction[] {
  const { pipes, edition, tempC = 0, pressureBar = 0, material, youngsGPa = 0, expansionPerMK = 0, coldMPa, hotMPa, wallMm } = draft;
  const modelId = '$check';
  const steel = material === 'carbon';
  return [
    { command: 'create_stress_model', as: 'check', params: { name: 'Pipe check', pipeIds: pipes.map(({ id }) => id), rule: edition } },
    ...(draft.fixOpenEnds ? openEnds(pipes) : []).map((at) => ({
      command: 'add_stress_restraint',
      params: { modelId, at, kind: 'anchor' },
    })),
    {
      command: 'set_pipe_operating_conditions',
      params: {
        modelId,
        temperatures: [{ name: 'T1', tempC }],
        pressures: [{ name: 'P1', gaugeBar: pressureBar }],
        fluidDensityKgM3: densityOf(draft),
        ...(wallMissing(pipes) ? { missingWallMm: wallMm } : {}),
        material: {
          youngsModulusMPa: steel ? CARBON_STEEL_MPA : youngsGPa * 1000,
          ShMPa: hotMPa,
          ScMPa: coldMPa,
          thermal: steel ? { table: 'carbon-steel-c1' } : { meanCtePerK: expansionPerMK * 1e-6 },
        },
      },
    },
    { command: 'set_stress_load_cases', params: { modelId, preset: 'b31.3-default' } },
  ];
}
