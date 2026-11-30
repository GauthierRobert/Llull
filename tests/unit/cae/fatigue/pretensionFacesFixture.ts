/** Fixture of the pretension-cut fatigue tests (PHY-06 M3b): the fatigue grid with a bolt cut at x = 1 and chosen stresses on the two faces of every cut node. */
import type { FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { copiesOf, pretensionResultMap } from '@cae/contact/pretensionDeck';
import { isEvaluationFailure } from '@cae/fatigue/evaluate';
import { fatigueFieldInput, type FatigueFieldInput } from '@cae/fatigue/feField';
import { analysisInputHash } from '@cae/hash/inputHash';
import { meshSummary, resultsSummary } from '@cae/results/summary';
import { caseOf, withCase } from '@cae/shared/access';
import { must } from '../contact/support';
import { feFatigue, type FeFatigue } from './feFixtures';

const SOURCE = { citation: 'synthetic test fixture', locator: 'tests/unit/cae/fatigue/pretensionFaces' };
const STEPS = 40;
export const alternating = Array.from({ length: STEPS }, (_, index) => (index % 2 === 0 ? 1 : -1));
const ones = Array.from({ length: STEPS }, () => 1);

export interface Faces {
  /** [LC1 sxx, LC2 sxx] of the low side (the mesh node) and of the high side (the copy). */
  readonly low: readonly [number, number];
  readonly high: readonly [number, number];
}

export interface Built {
  readonly f: FeFatigue;
  readonly doc: CadDocument;
  readonly caseId: string;
  readonly input: FatigueFieldInput;
  readonly results: FeResultsArtifact;
  readonly copies: ReadonlyMap<number, readonly number[]>;
}

/** The fatigue fixture with a bolt cut at x = 1, a case of two histories (alternating on LC1, constant on LC2) and the given sxx on the two faces of every cut node. */
export function build(
  meanStress: string,
  faces: Faces,
  mutate: (values: Record<string, readonly number[]>, step: number, copies: ReadonlyMap<number, readonly number[]>) => void = () =>
    undefined,
): Built {
  const f = feFatigue();
  const entityId = f.mesh.blocks[0]?.entityId ?? '';
  const analysis = caseOf(f.doc, f.analysisId);
  if (analysis === undefined) throw new Error('no analysis');
  const bolt = {
    id: 'bp-1.1',
    name: 't',
    entityId,
    section: { point: [1, 0.5, 0.5], normal: [1, 0, 0] },
    preload: { kind: 'force', value: 1 },
    preloadStepId: 's',
    lockAfter: true,
  } as const;
  let doc = withCase(f.doc, { ...analysis, pretension: { bolts: { [bolt.id]: bolt }, order: [bolt.id] } });
  const history = (name: string, values: number[]): string => {
    const made = must(doc, 'define_load_history', {
      name,
      kind: 'load_factor',
      unit: '-',
      data: { form: 'series', values },
      source: SOURCE,
    });
    doc = made.doc;
    return made.affected[0] ?? '';
  };
  const [alt, one] = [history('alt', alternating), history('one', ones)];
  const created = must(doc, 'create_fatigue_case', {
    name: 'faces',
    method: 'stress_life',
    analysisId: f.analysisId,
    mapping: [
      { loadCase: 'LC1', historyId: alt, scale: 1 },
      { loadCase: 'LC2', historyId: one, scale: 1 },
    ],
    material: { recordId: 'steel', modelId: 'sn1' },
    meanStress,
    measure: { component: 'sxx' },
    locations: { mode: 'hotspots', count: 3 },
    requiredLife: { value: 1000, unit: 'blocks' },
    factors: { scatter: { value: 3, source: 'test' }, marginalBand: 0.5 },
  });
  doc = created.doc;
  const plan = pretensionResultMap(doc, f.analysisId, f.mesh);
  if (plan === null) throw new Error('the cut does not hold on the fatigue grid');
  const copies = copiesOf(plan);
  const steps = f.results.steps.map((step, index) => {
    const values: Record<string, readonly number[]> = Object.fromEntries(f.mesh.nodes.map(([id]) => [String(id), [0, 0, 0, 0, 0, 0]]));
    for (const [node, list] of copies) {
      values[String(node)] = [faces.low[index] ?? 0, 0, 0, 0, 0, 0];
      for (const copy of list) values[String(copy)] = [faces.high[index] ?? 0, 0, 0, 0, 0, 0];
    }
    mutate(values, index, copies);
    return { ...step, fields: { ...step.fields, STRESS: { components: step.fields['STRESS']?.components ?? [], values } } };
  });
  const results: FeResultsArtifact = { ...f.results, inputHash: analysisInputHash(doc, f.analysisId, 'full'), steps };
  const meshHash = f.store.put(f.mesh);
  const resultsHash = f.store.put(results);
  const meshed = must(doc, 'record_fe_mesh', { analysisId: f.analysisId, summary: meshSummary(f.mesh, meshHash) }, f.ctx);
  doc = must(
    meshed.doc,
    'record_fea_results',
    { analysisId: f.analysisId, summary: resultsSummary(meshed.doc, f.analysisId, f.mesh, results, resultsHash) },
    f.ctx,
  ).doc;
  const caseId = created.affected[0] ?? '';
  const input = fatigueFieldInput(doc, caseId, f.store);
  if (isEvaluationFailure(input)) throw new Error(input.message);
  return { f, doc, caseId, input, results, copies };
}
