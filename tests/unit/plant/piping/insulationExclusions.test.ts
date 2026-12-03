/** Insulation exclusion rules per component class (S3P-M11, S3P-PIP-15): the line data, refusals, the clash envelope, the takeoff and the isometric legend. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { classInsulationMm, exclusionNote, insulationClassOf } from '@aec/plant/piping/insulation';
import { exclusionProblem } from '@aec/plant/piping/insulationBounds';
import { pipingClashBodies } from '@aec/plant/piping/clashBodies';
import { pipingErrors } from '@aec/plant/piping/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { addTie, cs150Document } from './rteFixtures';

const base = { service: 'HO', sequence: '4001', spec: 'CS150', dn: 100, designTempC: 180 };
const withRules = (exclusions: unknown[]): Record<string, unknown> => ({ ...base, insulation: { code: 'H', thickness: 50, exclusions } });

function routed(exclusions: unknown[]): { doc: CadDocument; lineId: string; runId: string } {
  const a = addTie(cs150Document(), 'TP-X1', [0, 0, 3000], [1, 0, 0], { dn: 100 });
  const b = addTie(a.doc, 'TP-X2', [6000, 0, 3000], [-1, 0, 0], { dn: 100 });
  const created = ok(b.doc, 'create_pipeline', withRules(exclusions));
  const lineId = created.affected[0] as string;
  const doc = apply(created.document, 'route_pipe', {
    lineId,
    from: { portId: a.id },
    to: { portId: b.id },
    inline: [{ type: 'valveGate', tag: 'XV-1', at: { leg: 0, centreDistance: 3000 } }],
  });
  return { doc, lineId, runId: doc.plant?.piping?.runOrder[0] as string };
}

interface Row {
  outerAreaM2: number;
  pipeLengthMm: number;
  classes?: Array<{ class: string; count: number; thicknessMm: number; areaM2: number }>;
}
const rowOf = (doc: CadDocument): Row => data<{ insulation: Row[] }>(doc, 'piping_takeoff', {}).insulation[0] as Row;

describe('insulation exclusion rules', () => {
  it('classes and defaults: pipe and elbow at the line thickness, everything else bare, a rule overrides', () => {
    const insulation = {
      code: 'H',
      thicknessMm: 50,
      source: 'explicit' as const,
      exclusions: [
        { class: 'valve' as const, thicknessMm: 25 },
        { class: 'pipe' as const, thicknessMm: 0 },
      ],
    };
    expect(classInsulationMm(insulation, 'elbow')).toBe(50);
    expect(classInsulationMm(insulation, 'flange')).toBe(0);
    expect(classInsulationMm(insulation, 'valve')).toBe(25);
    expect(classInsulationMm(insulation, 'pipe')).toBe(0);
    expect(classInsulationMm(undefined, 'pipe')).toBe(0);
    expect(insulationClassOf({ kind: 'inline' })).toBe('instrument');
    expect(exclusionNote(insulation)).toBe('valve 25 mm, pipe bare');
    expect(exclusionNote({ ...insulation, exclusions: [] })).toBeNull();
  });

  it('create_pipeline stores the rules; bad rules are refused with RTE_INSULATION_INVALID and the schema', () => {
    const doc = ok(cs150Document(), 'create_pipeline', withRules([{ class: 'valve', thicknessMm: 0 }]));
    expect(doc.document.plant?.piping?.lines[doc.affected[0] as string]?.insulation?.exclusions).toEqual([
      { class: 'valve', thicknessMm: 0 },
    ]);
    expectPure(cs150Document(), () => execute(cs150Document(), 'create_pipeline', withRules([{ class: 'valve', thicknessMm: 0 }])));
    expectRefusal(
      cs150Document(),
      'create_pipeline',
      withRules([
        { class: 'valve', thicknessMm: 0 },
        { class: 'valve', thicknessMm: 5 },
      ]),
      'RTE_INSULATION_INVALID',
      'insulation.exclusions',
    );
    expectRefusal(cs150Document(), 'create_pipeline', withRules([{ class: 'valve', thicknessMm: -1 }]), 'CMD_INVALID_PARAMS');
    expectRefusal(cs150Document(), 'create_pipeline', withRules([{ class: 'gizmo', thicknessMm: 1 }]), 'CMD_INVALID_PARAMS');
    expect(exclusionProblem([{ class: 'valve', thicknessMm: 5000 }])).toContain('1000');
  });

  it('load validation matches the command bounds', () => {
    const made = ok(cs150Document(), 'create_pipeline', withRules([{ class: 'valve', thicknessMm: 0 }]));
    const piping = JSON.parse(JSON.stringify(made.document.plant?.piping)) as { lines: Record<string, Record<string, unknown>> };
    const line = Object.values(piping.lines)[0] as Record<string, Record<string, unknown>>;
    expect(pipingErrors(piping)).toEqual([]);
    for (const bad of [
      [{ class: 'valve', thicknessMm: 2000 }],
      [{ class: 'x', thicknessMm: 1 }],
      'no',
      [
        { class: 'valve', thicknessMm: 1 },
        { class: 'valve', thicknessMm: 2 },
      ],
    ]) {
      (line['insulation'] as Record<string, unknown>)['exclusions'] = bad;
      expect(pipingErrors(piping)).toEqual([expect.stringContaining('exclusions')]);
    }
  });

  it('update_pipeline replaces the rules, keeps them when the insulation is re-read, and clears them with a plain insulation', () => {
    const s = routed([{ class: 'valve', thicknessMm: 0 }]);
    const kept = ok(s.doc, 'update_pipeline', {
      lineId: s.lineId,
      designTempC: 90,
      insulation: { code: 'H', thickness: 'fromSpec', exclusions: [{ class: 'flange', thicknessMm: 20 }] },
    });
    expect(kept.document.plant?.piping?.lines[s.lineId]?.insulation?.exclusions).toEqual([{ class: 'flange', thicknessMm: 20 }]);
    const reread = ok(kept.document, 'update_pipeline', { lineId: s.lineId, designTempC: 150 });
    expect(reread.document.plant?.piping?.lines[s.lineId]?.insulation?.exclusions).toEqual([{ class: 'flange', thicknessMm: 20 }]);
    const cleared = ok(reread.document, 'update_pipeline', { lineId: s.lineId, insulation: { code: 'H', thickness: 40 } });
    expect(cleared.document.plant?.piping?.lines[s.lineId]?.insulation?.exclusions).toBeUndefined();
    expectRefusal(
      s.doc,
      'update_pipeline',
      {
        lineId: s.lineId,
        insulation: {
          code: 'H',
          thickness: 40,
          exclusions: [
            { class: 'valve', thicknessMm: 1 },
            { class: 'valve', thicknessMm: 2 },
          ],
        },
      },
      'RTE_INSULATION_INVALID',
    );
  });

  it('takeoff: a bare class has a zero area, an insulated valve gets face-to-face length x pi x (OD + 2 t); lines without rules keep the old row', () => {
    const bare = routed([{ class: 'valve', thicknessMm: 0 }]);
    const insulated = routed([{ class: 'valve', thicknessMm: 30 }]);
    const none = routed([]);
    expect(rowOf(none.doc).classes).toBeUndefined();
    expect(rowOf(bare.doc).classes?.find((row) => row.class === 'valve')).toMatchObject({ count: 1, thicknessMm: 0, areaM2: 0 });
    const valve = rowOf(insulated.doc).classes?.find((row) => row.class === 'valve');
    expect(valve?.thicknessMm).toBe(30);
    expect(valve?.areaM2).toBeGreaterThan(0);
    expect(rowOf(insulated.doc).outerAreaM2).toBeCloseTo(rowOf(none.doc).outerAreaM2, 9);
  });

  it('a bare pipe class removes the pipe area and the clash envelope of the pipe; an insulated valve adds an envelope body', () => {
    const noPipe = routed([{ class: 'pipe', thicknessMm: 0 }]);
    expect(rowOf(noPipe.doc)).toMatchObject({ outerAreaM2: 0, pipeLengthMm: 0 });
    expect(rowOf(routed([{ class: 'pipe', thicknessMm: 20 }]).doc).outerAreaM2).toBeCloseTo(
      (Math.PI * (0.1143 + 0.04) * rowOf(routed([]).doc).pipeLengthMm) / 1000,
      6,
    );
    const envelopes = (doc: CadDocument): string[] =>
      pipingClashBodies(doc)
        .filter((body) => body.kind === 'envelope')
        .map((body) => body.id);
    expect(envelopes(noPipe.doc).filter((id) => id.includes('/pipe-'))).toEqual([]);
    expect(envelopes(routed([]).doc).filter((id) => id.includes('/valve-'))).toEqual([]);
    expect(envelopes(routed([{ class: 'valve', thicknessMm: 30 }]).doc).filter((id) => id.includes('/valve-'))).toHaveLength(1);
  });

  it('the isometric title block prints the exclusions', () => {
    const s = routed([{ class: 'valve', thicknessMm: 0 }]);
    const iso = JSON.stringify(data<unknown>(s.doc, 'export_isometric', { lineId: s.lineId }));
    expect(iso).toContain('INSULATION: H 50 mm; valve bare');
  });
});
