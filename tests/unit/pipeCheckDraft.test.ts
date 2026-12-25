/** The guided pipe check: a line-list entry becomes a complete stress model; what only the code table knows is asked, never filled in. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import {
  openEnds,
  pipeCheckActions,
  pipeCheckProblem,
  pipeLabel,
  pipesOf,
  type PipeCheckDraft,
} from '@ui/panels/pipeStress/pipeCheckDraft';
import { buildStressModel } from '@aec/plant/stress/model/build';
import { analyzed, baseDoc, withPipe } from './plant/stress/m3Fixtures';

/** A 6 m header with a 2 m branch at its middle. */
function tee(): CadDocument {
  const header = withPipe(
    baseDoc(),
    [
      [0, 0, 3000],
      [6000, 0, 3000],
    ],
    168.3,
    { dn: 150 },
  ).doc;
  return withPipe(
    header,
    [
      [3000, 0, 3000],
      [3000, 2000, 3000],
    ],
    114.3,
  ).doc;
}

const draftFor = (doc: CadDocument, patch: Partial<PipeCheckDraft> = {}): PipeCheckDraft => ({
  pipes: pipesOf(doc, 'pipes'),
  edition: 'B31.3-2022',
  tempC: 120,
  pressureBar: 10,
  contents: 'water',
  densityKgM3: undefined,
  material: 'carbon',
  youngsGPa: undefined,
  expansionPerMK: undefined,
  coldMPa: 138,
  hotMPa: 138,
  wallMm: 6,
  fixOpenEnds: true,
  ...patch,
});

function built(doc: CadDocument, draft: PipeCheckDraft): { document: CadDocument; modelId: string } {
  const { document, summary } = execute(doc, 'build_project', { actions: pipeCheckActions(draft) });
  const modelId = document.plant?.stress?.modelOrder[0];
  if (modelId === undefined) throw new Error(summary);
  return { document, modelId };
}

describe('pipe check set-up', () => {
  it('fixes only the ends that meet no other pipe', () => {
    const pipes = pipesOf(tee(), 'pipes');
    expect(pipes.map(pipeLabel)).toEqual(['DN150, 6 m', 'Ø114.3 mm, 2 m']);
    expect(openEnds(pipes)).toEqual([
      { pipeId: pipes[0]!.id, atMm: 0 },
      { pipeId: pipes[0]!.id, atMm: 6000 },
      { pipeId: pipes[1]!.id, atMm: 2000 },
    ]);
  });

  it('gives a model that is analysed at once, with the numbers typed', () => {
    const doc = tee();
    const { document, modelId } = built(doc, draftFor(doc));
    const model = document.plant?.stress?.models[modelId];
    expect(model?.conditions).toMatchObject({
      fluidDensityKgM3: 1000,
      missingWallMm: 6,
      material: { ShMPa: 138, youngsModulusMPa: 203000 },
    });
    const result = analyzed(document, modelId);
    expect(result.status).not.toBe('incomplete');
    expect(result.cases.map(({ type }) => type)).toEqual(['SUS', 'OPE', 'EXP']);
  });

  it('a typed wall goes to the pipes without one: a pipe that knows its wall keeps it', () => {
    const doc = tee();
    const [header, branch] = pipesOf(doc, 'pipes').map(({ id }) => id);
    const element = doc.building!.elements[header!]!;
    if (element.category !== 'pipe') throw new Error('not a pipe');
    const known: CadDocument = {
      ...doc,
      building: {
        ...doc.building!,
        elements: { ...doc.building!.elements, [header!]: { ...element, spec: { classId: 'CS150', odMm: 168.3, wallMm: 7.11 } as never } },
      },
    };
    expect(pipesOf(known, 'pipes').map(({ wallMm }) => wallMm)).toEqual([7.11, null]);
    const { document, modelId } = built(known, draftFor(known, { wallMm: 12 }));
    const system = buildStressModel(document, document.plant!.stress!.models[modelId]!);
    if (!('walls' in system)) throw new Error(JSON.stringify(system));
    expect([...system.walls]).toEqual([
      [header, 7.11],
      [branch, 12],
    ]);
  });

  it('one wall for all pipes and one for those without a wall are not given together', () => {
    const doc = tee();
    const { document, modelId } = built(doc, draftFor(doc));
    const { material, temperatures } = document.plant!.stress!.models[modelId]!.conditions!;
    const params = { modelId, material, temperatures, wallMm: 6, missingWallMm: 7 };
    expect(execute(document, 'set_pipe_operating_conditions', params).summary).toContain('leave out missingWallMm');
  });

  it('another metal brings its own stiffness and expansion; a gas has no weight', () => {
    const doc = tee();
    const { document, modelId } = built(
      doc,
      draftFor(doc, { material: 'other', youngsGPa: 195, expansionPerMK: 17, contents: 'gas', fixOpenEnds: false }),
    );
    const model = document.plant?.stress?.models[modelId];
    expect(model?.restraints).toEqual([]);
    expect(model?.conditions?.fluidDensityKgM3).toBe(0);
    expect(model?.conditions?.material.youngsModulusMPa).toBe(195000);
    expect(model?.conditions?.material.thermal).toEqual({ meanCtePerK: expect.closeTo(17e-6, 12) as number });
  });

  it('says what is missing and never fills in a code value', () => {
    const doc = tee();
    const problem = (patch: Partial<PipeCheckDraft>): string | null => pipeCheckProblem(draftFor(doc, patch));
    expect(problem({})).toBeNull();
    expect(problem({ pipes: [] })).toContain('Tick the pipes');
    expect(problem({ edition: '' })).toContain('edition');
    expect(problem({ tempC: undefined })).toContain('temperature');
    expect(problem({ pressureBar: -1 })).toContain('pressure');
    expect(problem({ contents: 'other' })).toContain('density');
    expect(problem({ wallMm: undefined })).toContain('wall');
    expect(problem({ material: 'other' })).toContain('stiffness');
    expect(problem({ material: 'other', youngsGPa: 195 })).toContain('expansion');
    expect(problem({ hotMPa: undefined })).toContain('allowable stresses');
  });
});
