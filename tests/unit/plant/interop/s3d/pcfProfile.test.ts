/** Plant 11 S3D M3: export_pcf with profile "s3d" and the S3D-PIP rules (SC-S3D-03; VC-S3D-10, 11, 12; FR-S3D-13; AC-08, 09, 10). */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { getS3d } from '@aec/plant/interop/s3d/model';
import { PIP_RULES } from '@aec/plant/interop/s3d/rules/pip';
import { ALL_S3D_RULES } from '@aec/plant/interop/s3d/rules/catalog';
import type { S3dRuleView, WrittenFile } from '@aec/plant/interop/s3d/rules/types';
import { ruleViewOf } from '@aec/plant/interop/s3d/views/objects';
import { nominalOf } from '@aec/plant/fabrication/pcf/pcfS3d';
import { s3dPcfStage } from '@aec/plant/fabrication/pcf/pcfS3dExport';
import { installS3dChecker } from '@aec/plant/interop/s3d/view';
import { runRules } from '@aec/plant/interop/s3d/rules/engine';
import { createEmptyDocument } from '@core/model/types';
import { apply, expectRefusal } from '../../../../helpers/commandAssertions';
import { routedPumpToVessel, withoutSpecs } from '../../piping/rteFixtures';
import { fixturePcf } from '../../fabrication/fabricationFixtures';
import { pcfData, pcfScene, SIZES } from './pcfProfileFixtures';
import { profileDocument, withTable } from './s3dFixtures';

const check = (scene: ReturnType<typeof pcfScene>): Array<{ code: string; severity: string; ids: string[] }> =>
  (
    execute(scene.doc, 'check_s3d_export', { routes: ['piping'] }).data as {
      findings: Array<{ code: string; severity: string; ids: string[] }>;
    }
  ).findings;

const rule = (id: string): (typeof PIP_RULES)[number] => {
  const found = PIP_RULES.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`no rule ${id}`);
  return found;
};

describe('export_pcf profile s3d (SC-S3D-03)', () => {
  const scene = pcfScene();
  const data = pcfData(scene);
  const file = data.files[0]!;

  it('writes the mapped spec, profile units and nominal bores (AC-08)', () => {
    expect(data.files).toHaveLength(1);
    expect(file.content).toContain('PIPING-SPEC 1C0031');
    expect(file.content).toContain('UNITS-BORE INCH');
    expect(file.content).toContain('UNITS-CO-ORDS MM');
    expect(file.content).toContain('UNITS-BOLT-DIA MM');
    expect(file.s3d.boreValues).toEqual(['4']);
    expect(file.content).toContain('END-POINT 0.0 0.0 1000.0 4 FL');
    expect(file.countsByType).toMatchObject({ ELBOW: 4, PIPE: 5 });
  });

  it('puts the commodity code on every component and builds the MATERIALS block from it', () => {
    expect(file.s3d.itemCodeCoverage).toBe('all');
    const components = file.content.split('\n').filter((line) => /^[A-Z-]+$/.test(line) && line !== 'MATERIALS');
    expect(file.content.match(/^ {4}ITEM-CODE /gm)).toHaveLength(components.length);
    expect(file.content).toContain('ITEM-CODE E90LR-1C0031');
    expect(file.content.slice(file.content.indexOf('MATERIALS'))).toContain('ITEM-CODE P-1C0031');
  });

  it('states the hand-off and re-parses with the import_pcf reader (L4, AC-10)', () => {
    expect(file.handoff).toBe(true);
    expect(file.s3d.findings.map((finding) => [finding.code, finding.severity])).toContainEqual(['S3D_PIP_HANDOFF', 'info']);
    expect(file.selfCheck).toEqual({ ok: true, parseError: null, mismatches: [], stable: true, countsByTypeEqual: true });
    const preview = execute(scene.doc, 'import_pcf', { text: file.content, preview: true }).data as {
      countsByType: Record<string, number>;
    };
    expect(preview.countsByType).toEqual(file.countsByType);
  });

  it('writes the sidecar <line>.s3dmap.csv with the short codes', () => {
    expect(file.s3d.sidecar.name).toBe('100-P-1001-CS150.s3dmap.csv');
    const rows = file.s3d.sidecar.content.trim().split('\n');
    expect(rows[0]).toBe('componentId,pcfType,endType,npd,s3dSpec,s3dShortCode,commodityCode');
    expect(rows).toHaveLength(16);
    expect(rows).toContain('run-9.1/elbow-1,ELBOW,BW,4,1C0031,90 Deg Direction Change,E90LR-1C0031');
    expect(file.content).not.toContain('90 Deg Direction Change');
  });

  it('is byte-identical twice and the plain export is unchanged (no s3d in a file without profile)', () => {
    expect(pcfData(pcfScene()).files[0]?.content).toBe(file.content);
    const plain = execute(scene.doc, 'export_pcf', { lineIds: [scene.line] }).data as { files: Array<Record<string, unknown>> };
    expect(plain.files[0]).not.toHaveProperty('s3d');
    expect(plain.files[0]?.['content']).toContain('PIPING-SPEC CS150');
    expect(plain.files[0]?.['content']).toContain('UNITS-BORE MM');
  });

  it('check_s3d_export is clean for the piping route (AC-08 precondition)', () => {
    const findings = check(scene);
    expect(findings.filter((finding) => finding.severity === 'error')).toEqual([]);
    expect(findings.map((finding) => finding.code)).toContain('S3D_PIP_HANDOFF');
  });
});

describe('S3D PCF profile options', () => {
  it('moves the coordinates by the plant offset after the rotation, in the profile coordinate unit', () => {
    const turned = pcfData(pcfScene({ profile: { origin: { offsetM: [10, 20, 5], rotationDeg: 90, mode: 'site_placement' } } })).files[0]!;
    expect(turned.content).toContain('END-POINT 10000.0 20000.0 6000.0 4 FL');
    expect(turned.content).toContain('END-POINT 7000.0 26000.0 9000.0 4 FL');
    expect(turned.content).toContain('CENTRE-POINT 10000.0 20000.0 7500.0');
    const inch = pcfData(pcfScene({ profile: { pcf: { units: { bore: 'INCH', coords: 'INCH' } } } })).files[0]!;
    expect(inch.content).toContain('UNITS-CO-ORDS INCH');
    expect(inch.content).toContain('UNITS-BOLT-LENGTH INCH');
    expect(inch.content).toContain('END-POINT 0.0000 0.0000 39.3701 4 FL');
  });

  it('keeps the plant frame off without site_placement', () => {
    const none = pcfData(pcfScene({ profile: { origin: { offsetM: [10, 20, 5], rotationDeg: 90, mode: 'none' } } })).files[0]!;
    expect(none.content).toContain('END-POINT 0.0 0.0 1000.0 4 FL');
  });

  it('writes MM bores as DN and none or llull item codes on request', () => {
    const mm = pcfScene({
      profile: { units: { npdSystem: 'mm' }, pcf: { units: { bore: 'MM', coords: 'MM' }, itemCode: 'none' } },
      sizes: [{ s3dSpec: '1C0031', npdSystem: 'mm', npd: 100 }],
    });
    const out = pcfData(mm).files[0]!;
    expect(out.s3d.boreValues).toEqual(['100']);
    expect(out.s3d.itemCodeCoverage).toBe('none');
    expect(out.content).not.toContain('ITEM-CODE');
    expect(out.content).not.toContain('MATERIALS');
    const llull = pcfData(pcfScene({ profile: { pcf: { itemCode: 'llull' } } })).files[0]!;
    expect(llull.content).toContain('ITEM-CODE CS150-E90-LR-100');
    expect(llull.s3d.itemCodeCoverage).toBe('all');
  });

  it('writes the short code in the named attribute slot and flags a slot of the stress attributes', () => {
    const slot = pcfData(pcfScene({ profile: { pcf: { shortCodeAttribute: 'COMPONENT-ATTRIBUTE20' } } })).files[0]!;
    expect(slot.content).toContain('COMPONENT-ATTRIBUTE20 90 Deg Direction Change');
    const collide = pcfScene({ profile: { pcf: { shortCodeAttribute: 'COMPONENT-ATTRIBUTE5' } } });
    expect(execute(collide.doc, 'export_pcf', { lineIds: [collide.line], profile: 's3d' }).rejected).toBeUndefined();
    expect(check(collide).filter((finding) => finding.code === 'S3D_PCF_ATTR_COLLISION')).toHaveLength(1);
  });
});

describe('mapping findings (AC-09, VC-S3D-11)', () => {
  const noElbow = pcfScene({ components: (rows) => rows.filter((row) => row['pcfType'] !== 'ELBOW') });

  it('reports one S3D_PIP_COMPONENT_UNMAPPED per elbow with its part id', () => {
    const unmapped = check(noElbow).filter((finding) => finding.code === 'S3D_PIP_COMPONENT_UNMAPPED');
    expect(unmapped).toHaveLength(4);
    expect(unmapped.map((finding) => finding.ids[0])).toEqual(['run-9.1/elbow-1', 'run-9.1/elbow-2', 'run-9.1/elbow-3', 'run-9.1/elbow-4']);
    expect(unmapped.every((finding) => finding.severity === 'error')).toBe(true);
  });

  it('blocks the export, needs a reason to force, and a forced file carries no ITEM-CODE (all or none)', () => {
    const blocked = expectRefusal(noElbow.doc, 'export_pcf', { lineIds: [noElbow.line], profile: 's3d' }, 'S3D_EXPORT_BLOCKED');
    expect((blocked.error?.detail as { ruleIds: string[] }).ruleIds).toEqual(['S3D-PIP-06']);
    expectRefusal(noElbow.doc, 'export_pcf', { lineIds: [noElbow.line], profile: 's3d', force: true }, 'S3D_FORCE_REASON_MISSING');
    const forced = pcfData(noElbow, { force: true, forceReason: 'elbow row follows from the catalogue owner' });
    expect(forced.s3d).toMatchObject({ forced: true, forceReason: 'elbow row follows from the catalogue owner' });
    expect(forced.files[0]?.s3d.itemCodeCoverage).toBe('none');
    expect(forced.files[0]?.content).not.toContain('ITEM-CODE');
    expect(forced.files[0]?.selfCheck.ok).toBe(true);
  });

  it('reports a size that is not a row of the mapped spec', () => {
    const noFour = pcfScene({ sizes: SIZES.filter((row) => row.npd !== 4) });
    const findings = check(noFour).filter((finding) => finding.code === 'S3D_PIP_SIZE_NOT_IN_SPEC');
    expect(findings).toHaveLength(1);
    expect(findings[0]?.ids.length).toBeGreaterThan(0);
  });

  it('reports a spec without a spec row and the size rule stays quiet for it', () => {
    const doc = apply(pcfScene().doc, 'import_s3d_mapping', {
      table: 'spec',
      format: 'json',
      mode: 'apply',
      rows: [{ llullSpec: 'OTHER', s3dSpec: 'X' }],
    });
    const findings = (execute(doc, 'check_s3d_export', { routes: ['piping'] }).data as { findings: Array<{ code: string }> }).findings.map(
      (finding) => finding.code,
    );
    expect(findings).toContain('S3D_PIP_SPEC_UNMAPPED');
    expect(findings).not.toContain('S3D_PIP_SIZE_NOT_IN_SPEC');
  });

  it('refuses without a profile', () => {
    const scene = pcfScene();
    const bare = { ...scene.doc, plant: { ...scene.doc.plant, s3d: undefined } } as unknown as typeof scene.doc;
    expectRefusal(bare, 'export_pcf', { lineIds: [scene.line], profile: 's3d' }, 'S3D_PROFILE_MISSING');
  });
});

describe('imported and legacy lines', () => {
  const imported = (): ReturnType<typeof pcfScene> => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'import_pcf', { text: fixturePcf() });
    doc = apply(doc, 'set_s3d_profile', { profile: {} });
    doc = withTable(doc, 'spec', [{ llullSpec: 'A1A', s3dSpec: '1C0031' }]);
    doc = withTable(doc, 'size', SIZES);
    doc = withTable(doc, 'component', [
      { pcfType: 'PIPE', endType: '*', llullKey: '*', s3dShortCode: 'Pipe', commodityCode: 'P' },
      { pcfType: 'ELBOW', endType: '*', llullKey: '*', s3dShortCode: 'Elbow', commodityCode: 'E' },
      { pcfType: 'TEE', endType: '*', llullKey: '*', s3dShortCode: 'Tee', commodityCode: 'T' },
      { pcfType: 'FLANGE', endType: '*', llullKey: '*', s3dShortCode: 'Flange', commodityCode: 'F' },
    ]);
    return { doc, line: 'L-101' };
  };

  it('writes a stored line with the mapped spec and the profile units; WELD records keep no commodity code', () => {
    const out = pcfData(imported()).files[0]!;
    expect(out.content).toContain('PIPING-SPEC 1C0031');
    expect(out.content).toContain('UNITS-BORE INCH');
    expect(out.content).toMatch(
      /WELD\n {4}COMPONENT-IDENTIFIER 3\n {4}END-POINT [^\n]+\n {4}END-POINT [^\n]+\n {4}SKEY WS\n {4}ERECTION-ITEM\n/,
    );
    expect(out.s3d.itemCodeCoverage).toBe('all');
  });

  it('an imported line without a PIPING-SPEC needs no spec row', () => {
    const base = imported();
    const doc = apply(base.doc, 'import_pcf', { text: fixturePcf().replace('    PIPING-SPEC A1A\n', ''), lineIdOverride: 'L-Z' });
    const findings = rule('S3D-PIP-05').check(ruleViewOf(doc, ['piping']));
    expect(findings.filter((finding) => (finding.paths ?? []).includes('L-Z'))).toEqual([]);
  });

  it('a legacy pipe has no spec: no spec finding, the missing component rows block it, a forced export lists the legacy warning', () => {
    let doc = apply(profileDocument(), 'add_pipe_run', {
      points: [
        [0, 0, 400],
        [2000, 0, 400],
        [2000, 1500, 400],
      ],
      dn: 100,
      line: 'L-7',
    });
    doc = withTable(doc, 'spec', [{ llullSpec: 'X', s3dSpec: 'Y' }]);
    const blocked = expectRefusal(doc, 'export_pcf', { lineIds: ['L-7'], profile: 's3d' }, 'S3D_EXPORT_BLOCKED');
    expect((blocked.error?.detail as { ruleIds: string[] }).ruleIds).toEqual(['S3D-PIP-06']);
    const forced = execute(doc, 'export_pcf', { lineIds: ['L-7'], profile: 's3d', force: true, forceReason: 'legacy pipe' });
    const codes = (forced.data as { s3d: { findings: Array<{ code: string }> } }).s3d.findings.map((finding) => finding.code);
    expect(codes).not.toContain('S3D_PIP_SPEC_UNMAPPED');
    expect(codes).toEqual(expect.arrayContaining(['S3D_PIP_LEGACY', 'S3D_PIP_COMPONENT_UNMAPPED']));
  });
});

describe('strict SKEY and the self-check', () => {
  it('refuses a component without SKEY when the profile is strict (ISO_SKEY_MISSING), not when it is not', () => {
    const base = pcfScene({
      profile: { pcf: { strictSkey: true } },
      components: (rows) => rows.map((row) => ({ ...row, skey: row['skey'] === 'ELBW' ? '' : (row['skey'] ?? '') })),
    });
    expect(execute(base.doc, 'export_pcf', { lineIds: [base.line], profile: 's3d' }).rejected).toBeUndefined();
    const stripped = pcfScene({ profile: { pcf: { strictSkey: true } }, components: (rows) => rows.map(({ skey: _skey, ...row }) => row) });
    const doc = apply(stripped.doc, 'import_pcf', { text: fixturePcf().replace(/ {4}SKEY ELBW\n/g, ''), lineIdOverride: 'L-9' });
    const result = execute(doc, 'export_pcf', { lineIds: ['L-9'], profile: 's3d' });
    expect(result.rejected).toBe(true);
    expect(result.error?.code).toBe('ISO_SKEY_MISSING');
    const lax = apply(doc, 'set_s3d_profile', { profile: { pcf: { strictSkey: false } } });
    const codes = execute(lax, 'check_s3d_export', { routes: ['piping'] }).data as { findings: Array<{ code: string }> };
    expect(codes.findings.map((finding) => finding.code)).toContain('S3D_PIP_SKEY_MISSING');
  });

  it('refuses with S3D_SELFCHECK_FAILED when the text read back disagrees with the writer', () => {
    const scene = pcfScene();
    const s3d = getS3d(scene.doc)!;
    const injected = 'X\nVALVE\n    END-POINT 0.0 0.0 0.0 100 FL\n    END-POINT 0.0 0.0 1.0 100 FL';
    const data = {
      lineId: 'L-X',
      header: { 'ISOGEN-FILES': 'ISOGEN.FLS' },
      units: { bore: 'MM' as const, coords: 'MM' as const },
      attributes: { 'PIPING-SPEC': 'CS150', 'INSULATION-SPEC': injected },
      components: [],
      materials: [],
      unknownRecords: [],
    };
    const outcome = s3dPcfStage(scene.doc, s3d, [{ data, id: 'L-X', stem: 'L-X', catalogueKeys: new Map() }], {
      includeMaterials: true,
      force: true,
      forceReason: 'x',
      stressModelUsed: false,
      scope: new Set(['L-X']),
      confirm: undefined,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.refusal.error?.code).toBe('S3D_SELFCHECK_FAILED');
  });
});

describe('stage self-check refusals and run failures', () => {
  const stage = (attributes: Record<string, string>, lineId = 'L-X'): ReturnType<typeof s3dPcfStage> => {
    const scene = pcfScene();
    const data = {
      lineId,
      header: { 'ISOGEN-FILES': 'ISOGEN.FLS' },
      units: { bore: 'MM' as const, coords: 'MM' as const },
      attributes,
      components: [],
      materials: [],
      unknownRecords: [],
    };
    return s3dPcfStage(
      scene.doc,
      getS3d(scene.doc) as NonNullable<ReturnType<typeof getS3d>>,
      [{ data, id: 'L-X', stem: 'L-X', catalogueKeys: new Map() }],
      { includeMaterials: true, force: true, forceReason: 'x', stressModelUsed: false, scope: new Set(['L-X']), confirm: undefined },
    );
  };
  it('refuses a text the import_pcf reader cannot parse', () => {
    const outcome = stage({ 'PIPING-SPEC': 'A\tB' });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.refusal.summary).toMatch(/ISO_PCF_TAB|self-check/);
  });
  it('refuses a PIPELINE-REFERENCE that reads back differently, even when the rules are not installed', () => {
    installS3dChecker(() => []);
    try {
      const outcome = stage({ 'PIPING-SPEC': 'A' }, 'L-X\n    REVISION Q');
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.refusal.error?.code).toBe('S3D_SELFCHECK_FAILED');
        expect(outcome.refusal.summary, outcome.refusal.summary).toMatch(/PIPELINE-REFERENCE/);
      }
    } finally {
      installS3dChecker((view, layers) => runRules(ALL_S3D_RULES, view, { layers }));
    }
  });
  it('refuses a spec that reads back differently', () => {
    const outcome = stage({ 'PIPING-SPEC': 'A\n    PIPING-SPEC B' });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.refusal.error?.code).toBe('S3D_SELFCHECK_FAILED');
  });
  it('reports a run that no longer derives as S3D_PIP_NOT_DERIVED with the RTE code', () => {
    const { doc, line } = routedPumpToVessel();
    const broken = withoutSpecs(doc);
    const profiled = apply(broken, 'set_s3d_profile', { profile: {} });
    const findings = (
      execute(profiled, 'check_s3d_export', { routes: ['piping'] }).data as { findings: Array<{ code: string; sourceCode?: string }> }
    ).findings;
    const hit = findings.find((finding) => finding.code === 'S3D_PIP_NOT_DERIVED');
    expect(hit?.sourceCode).toMatch(/^RTE_/);
    expectRefusal(profiled, 'export_pcf', { lineIds: [line], profile: 's3d' }, 'RTE_SPEC_UNKNOWN');
  });
});

describe('S3D-PIP rules on hand-made views', () => {
  const file = (content: string, meta?: unknown): WrittenFile => ({
    name: 'L.pcf',
    route: 'piping',
    format: 'pcf',
    content,
    selfCheck: { parseError: null, mismatches: [], stable: true },
    ...(meta === undefined ? {} : { meta }),
  });
  const viewOf = (content: string, meta?: unknown): S3dRuleView => ({
    ...ruleViewOf(pcfScene().doc, ['piping']),
    written: [file(content, meta)],
  });
  const good = pcfData(pcfScene()).files[0]!.content;

  it('has the eighteen rules of the catalogue, all on the piping route', () => {
    expect(PIP_RULES.map((entry) => entry.id)).toEqual(Array.from({ length: 18 }, (_, i) => `S3D-PIP-${String(i + 1).padStart(2, '0')}`));
    expect(ALL_S3D_RULES.filter((entry) => entry.id.startsWith('S3D-PIP')).every((entry) => entry.routes.join() === 'piping')).toBe(true);
  });
  it('PIP-02 header, PIP-03 one pipeline, PIP-04 geometry records, PIP-09 item code coverage', () => {
    expect(rule('S3D-PIP-02').check(viewOf(good))).toEqual([]);
    expect(rule('S3D-PIP-02').check(viewOf(good.replace('UNITS-BOLT-DIA MM\n', '')))).toHaveLength(1);
    expect(rule('S3D-PIP-03').check(viewOf(good, { lineId: '100-P-1001-CS150' }))).toEqual([]);
    expect(rule('S3D-PIP-03').check(viewOf(`${good}PIPELINE-REFERENCE B\n`))).toHaveLength(1);
    expect(rule('S3D-PIP-03').check(viewOf(good, { lineId: 'other' }))).toHaveLength(1);
    expect(rule('S3D-PIP-04').check(viewOf(good))).toEqual([]);
    expect(rule('S3D-PIP-04').check(viewOf(good.replace(/ {4}CENTRE-POINT [^\n]+\n/, '')))).toHaveLength(1);
    expect(rule('S3D-PIP-09').check(viewOf(good))).toEqual([]);
    expect(
      rule('S3D-PIP-09').check(viewOf(good.replace(' ITEM-CODE P-1C0031\n', '\n').replace(/ {4}ITEM-CODE P-1C0031\n/, ''))),
    ).toHaveLength(1);
  });
  it('PIP-14 units and PIP-15 supports', () => {
    expect(rule('S3D-PIP-14').check(viewOf(good))).toEqual([]);
    expect(rule('S3D-PIP-14').check(viewOf(good.replace('UNITS-BORE INCH', 'UNITS-BORE MM')))).toHaveLength(1);
    expect(rule('S3D-PIP-15').check(viewOf(good))).toEqual([]);
    const support = `${good.slice(0, good.indexOf('MATERIALS'))}SUPPORT\n    COMPONENT-IDENTIFIER 99\n    CO-ORDS 0.0 0.0 0.0\n${good.slice(good.indexOf('MATERIALS'))}`;
    expect(rule('S3D-PIP-15').check(viewOf(support))).toHaveLength(1);
  });
  it('PIP-16 attribute slot without a stress model in the file', () => {
    const doc = pcfScene({ profile: { pcf: { shortCodeAttribute: 'COMPONENT-ATTRIBUTE3' } } }).doc;
    const view: S3dRuleView = { ...ruleViewOf(doc, ['piping']), written: [file(good, { stressModelUsed: false })] };
    expect(rule('S3D-PIP-16').check(view)).toEqual([]);
    expect(rule('S3D-PIP-16').check({ ...view, written: [file(good, { stressModelUsed: true })] })).toHaveLength(1);
  });
  it('every rule is quiet on a document without piping', () => {
    const view = ruleViewOf(profileDocument(), ['piping']);
    for (const entry of PIP_RULES) expect(entry.check(view)).toEqual([]);
  });
  it('nominal sizes: DN pairs with NPS in inches and is the DN in mm', () => {
    expect(nominalOf(100, 'in')?.text).toBe('4');
    expect(nominalOf(40, 'in')).toMatchObject({ text: '1.5', key: '1-1/2' });
    expect(nominalOf(100, 'mm')?.text).toBe('100');
    expect(nominalOf(97, 'in')).toBeNull();
    expect(nominalOf(99.5, 'mm')).toBeNull();
  });
});
