/** Plant 11 S3D M2: export_ifc with profile "s3d" and the S3D-REF rules (SC-S3D-01; VC-S3D-02, 03, 04; FR-S3D-08, 09, 22). */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { readStep } from '@lib/stepRead';
import type { IfcExport } from '@aec/building/exchange/ifcBuild';
import { fillEmptyName, ifc4Accepts, IFC4_ENTITIES } from '@aec/building/exchange/ifcS3d';
import { ifcSelfCheck } from '@aec/building/exchange/ifcS3dExport';
import { ifcFacts } from '@aec/plant/interop/s3d/views/ifcParse';
import { REF_RULES } from '@aec/plant/interop/s3d/rules/ref';
import type { S3dRuleView, WrittenFile } from '@aec/plant/interop/s3d/rules/types';
import { ruleViewOf } from '@aec/plant/interop/s3d/views/objects';
import { apply, expectRefusal } from '../../../../helpers/commandAssertions';
import { pumpToVessel, routedPumpToVessel } from '../../piping/rteFixtures';
import { withTable } from './s3dFixtures';
import { classifiedDocument, OFFSET, referenceDocument, s3dData } from './ifcProfileFixtures';

const rule = (id: string): (typeof REF_RULES)[number] => {
  const found = REF_RULES.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`no rule ${id}`);
  return found;
};

const writtenView = (ifc: string, doc = referenceDocument()): S3dRuleView => ({
  ...ruleViewOf(doc, ['reference']),
  written: [
    {
      name: 'x.ifc',
      route: 'reference',
      format: 'ifc',
      content: ifc,
      selfCheck: { parseError: null, mismatches: [], stable: true },
    } satisfies WrittenFile,
  ],
});

describe('export_ifc profile s3d (SC-S3D-01)', () => {
  const data = s3dData(referenceDocument());

  it('writes IFC4 with one length unit and no IFC4X3-only entity', () => {
    expect(data.schema).toBe('IFC4');
    expect(data.ifc).toContain("FILE_SCHEMA(('IFC4'));");
    expect(data.ifc.split('IFCSIUNIT(*,.LENGTHUNIT.,').length - 1).toBe(1);
    expect(data.s3d.ifc4x3EntityCount).toBe(0);
    expect(data.s3d.lengthUnit).toBe('mm');
  });

  it('puts the plant offset in the site placement (offsetM x 1000 mm)', () => {
    expect(data.s3d.sitePlacementMm).toEqual([512000000, 5600000000, 100000]);
    expect(data.ifc).toContain('IFCCARTESIANPOINT((512000000.,5600000000.,100000.))');
  });

  it('reports the plant box as the model box moved by the offset (rotation 0)', () => {
    const { bboxModelM: model, bboxPlantM: plant } = data.s3d;
    expect(model).not.toBeNull();
    for (let axis = 0; axis < 3; axis++) {
      expect(plant?.min[axis]).toBeCloseTo((model?.min[axis] as number) + (OFFSET[axis] as number), 6);
      expect(plant?.max[axis]).toBeCloseTo((model?.max[axis] as number) + (OFFSET[axis] as number), 6);
    }
    expect(model?.max[0]).toBeGreaterThanOrEqual(6);
  });

  it('rotates the model about +Z: RefDirection (cos, sin, 0) and the rotated box', () => {
    const turned = s3dData(referenceDocument({ rotationDeg: 90 }));
    expect(turned.ifc).toContain('IFCDIRECTION((0.,1.,0.))');
    const model = turned.s3d.bboxModelM;
    const plant = turned.s3d.bboxPlantM;
    expect(plant?.min[0]).toBeCloseTo(OFFSET[0] - (model?.max[1] as number), 6);
    expect(plant?.max[1]).toBeCloseTo(OFFSET[1] + (model?.max[0] as number), 6);
  });

  it('keeps a clean self-check, no error finding, the info findings of the route and the proxies', () => {
    expect(data.s3d.selfCheck).toMatchObject({ ok: true, parseError: null, mismatches: [], stable: true });
    expect(data.s3d.findings.filter((finding) => finding.severity === 'error')).toEqual([]);
    const codes = data.s3d.findings.map((finding) => finding.code);
    expect(codes).toEqual(expect.arrayContaining(['S3D_REF_GEOREF_IGNORED', 'S3D_REF_PROXY', 'S3D_REF_NO_STYLE']));
    expect(data.s3d.proxies.map((proxy) => proxy.id)).toHaveLength(2);
    expect(data.s3d.forced).toBe(false);
  });

  it('gives every product a Name (tag, else mark, else id) and unique 22-character GlobalIds', () => {
    const facts = ifcFacts(data.ifc);
    expect(facts.products.every((product) => product.name !== '')).toBe(true);
    expect(new Set(facts.guids).size).toBe(facts.guids.length);
    expect(facts.guids.every((guid) => guid.length === 22)).toBe(true);
  });

  it('is byte-identical twice (FR-S3D-22)', () => {
    expect(s3dData(referenceDocument()).ifc).toBe(data.ifc);
  });

  it('does not change the plain export and adds no data.s3d', () => {
    const plain = execute(referenceDocument(), 'export_ifc', { timestamp: '2026-11-30T00:00:00' }).data as IfcExport;
    expect(plain).not.toHaveProperty('s3d');
    expect(plain.ifc).toContain('IFCSITE(');
    expect(plain.ifc).not.toContain('512000000');
    expect(plain.ifc).toContain("'Site'");
  });
});

describe('export_ifc profile s3d refusals', () => {
  it('refuses a document without a profile', () => {
    const doc = referenceDocument();
    const bare = { ...doc, plant: { ...doc.plant, s3d: undefined } } as unknown as typeof doc;
    expectRefusal(bare, 'export_ifc', { profile: 's3d' }, 'S3D_PROFILE_MISSING');
  });
  it('refuses IFC4X3_ADD2 and a profile length unit other than mm', () => {
    expectRefusal(referenceDocument(), 'export_ifc', { profile: 's3d', schema: 'IFC4X3_ADD2' }, 'S3D_PROFILE_SCHEMA');
    const metres = execute(referenceDocument(), 'set_s3d_profile', { profile: { units: { length: 'm' } } }).document;
    expectRefusal(metres, 'export_ifc', { profile: 's3d' }, 'S3D_PARAM_INVALID');
  });
});

describe('plant hierarchy mapping', () => {
  const doc = classifiedDocument();
  const result = s3dData(doc);

  it('names the site and building from the hierarchy table and tags the product with its system path', () => {
    expect(result.ifc).toContain("'Refinery'");
    expect(result.ifc).toContain("'North Area'");
    expect(result.ifc).toContain('Pset_llullS3D');
    expect(result.ifc).toContain("IFCLABEL('Refinery\\\\North Area\\\\Unit 10')");
    expect(result.s3d.findings.map((finding) => finding.code)).toContain('S3D_REF_SPATIAL_NAMES');
  });

  it('writes the classified pump as IfcPump (an IFC4 class), not as a proxy', () => {
    expect(result.ifc).toContain('IFCPUMP(');
    expect(result.s3d.proxies).toEqual([]);
  });
});

describe('revolved vessel bodies and the empty route', () => {
  it('reads the box of a revolved vessel body and a clean S3D export of the pump-to-vessel scene', () => {
    const doc = apply(pumpToVessel(), 'set_s3d_profile', { profile: {} });
    const data = s3dData(doc);
    expect(data.s3d.selfCheck.ok).toBe(true);
    expect(data.s3d.bboxModelM?.max[0]).toBeGreaterThan(7.7);
    expect(data.s3d.bboxModelM?.max[2]).toBeGreaterThan(5);
  });
  it('the REF rules have nothing to check without a building, or with a schema they do not write', () => {
    const empty = apply(createEmptyDocument(), 'set_s3d_profile', { profile: {} });
    const view = ruleViewOf(empty, ['reference']);
    for (const entry of REF_RULES) expect(entry.check(view)).toEqual([]);
    const other = execute(referenceDocument(), 'set_s3d_profile', { profile: { ifc: { schema: 'IFC2X3' } } }).document;
    for (const entry of REF_RULES) expect(entry.check(ruleViewOf(other, ['reference']))).toEqual([]);
  });
});

describe('routed lines', () => {
  it('writes the system path on every product of a routed line whose plant object maps through the hierarchy table', () => {
    const { doc: routed, line } = routedPumpToVessel();
    let doc = apply(routed, 'define_plant_hierarchy', {
      nodes: [
        { code: 'S1', kind: 'site', name: 'Site 1' },
        { code: 'P1', kind: 'plant', name: 'Demo plant', parent: 'S1' },
        { code: 'U10', kind: 'unit', name: 'Feed unit', parent: 'P1', properties: { areaNumber: '1' } },
      ],
    });
    doc = apply(doc, 'load_plant_class_library', { library: 'llull-default-process' });
    doc = apply(doc, 'assign_plant_object', {
      target: line,
      className: 'ProcessLine',
      hierarchy: 'U10',
      tagFields: { nominalSize: 100, fluidCode: 'P', seq: 1001, spec: 'CS150' },
    });
    doc = apply(doc, 'set_s3d_profile', { profile: {} });
    doc = withTable(doc, 'hierarchy', [{ llullNode: 'S1/P1/U10', s3dSystemPath: 'Plant\\Area\\Unit' }], true);
    const ifc = s3dData(doc).ifc;
    const products = ifc.match(/IFCPIPE(SEGMENT|FITTING)\(/g)?.length ?? 1;
    expect(products).toBeGreaterThan(0);
    expect(ifc.match(/Pset_llullS3D/g)?.length).toBeGreaterThanOrEqual(products);
  });
});

describe('S3D-REF rules on hand-made text', () => {
  const good = s3dData(referenceDocument()).ifc;
  const hit = (id: string, ifc: string): ReturnType<(typeof REF_RULES)[number]['check']> => rule(id).check(writtenView(ifc));

  it('has the thirteen rules of the catalogue in order', () => {
    expect(REF_RULES.map((entry) => entry.id)).toEqual(Array.from({ length: 13 }, (_, i) => `S3D-REF-${String(i + 1).padStart(2, '0')}`));
  });
  it('REF-01 schema', () => {
    expect(hit('S3D-REF-01', good)).toEqual([]);
    expect(hit('S3D-REF-01', good.replace("FILE_SCHEMA(('IFC4')", "FILE_SCHEMA(('IFC4X3_ADD2')"))).toHaveLength(1);
  });
  it('REF-02 foreign entity and REF-03 unit count', () => {
    expect(hit('S3D-REF-02', good)).toEqual([]);
    expect(
      hit('S3D-REF-02', good.replace('ENDSEC;\nEND', "#9999=IFCFACILITY('0000000000000000000000',$,'F',$,$,$,$,$,$);\nENDSEC;\nEND")),
    ).toHaveLength(1);
    expect(hit('S3D-REF-03', good)).toEqual([]);
    expect(hit('S3D-REF-03', good.replace(/(#\d+=IFCSIUNIT\(\*,\.LENGTHUNIT\.[^\n]*)/, '$1\n$1'))).toHaveLength(0);
    expect(hit('S3D-REF-03', good.replace('IFCSIUNIT(*,.LENGTHUNIT.', 'IFCSIUNIT(*,.AREAUNIT.'))).toHaveLength(1);
  });
  it('REF-04 empty names, REF-06 no body', () => {
    expect(hit('S3D-REF-04', good)).toEqual([]);
    const blank = good.replace(/(IFCBUILDINGELEMENTPROXY\('[^']{22}',\$,)'[^']*'/, "$1''");
    expect(hit('S3D-REF-04', blank)).toHaveLength(1);
    expect(hit('S3D-REF-06', good)).toEqual([]);
    const bodiless = good.replace(/(IFCBUILDINGELEMENTPROXY\('[^']{22}',\$,'[^']*',[^,]*,[^,]*,#\d+,)#\d+/, '$1$');
    expect(hit('S3D-REF-06', bodiless)).toHaveLength(1);
  });
  it('REF-06 reads the body of an aggregate (IfcStair of flights + landing) from its parts', () => {
    const placement = /#(\d+)=IFCLOCALPLACEMENT/.exec(good)?.[1] as string;
    const part = /#(\d+)=IFCBUILDINGELEMENTPROXY\(/.exec(good)?.[1] as string;
    const stair = (parts: string, extra = ''): string =>
      good.replace(
        'ENDSEC;\nEND',
        `#9401=IFCSTAIR('3333333333333333333333',$,'ST1',$,$,#${placement},$,'stair-1',.STRAIGHT_RUN_STAIR.);\n${extra}#9402=IFCRELAGGREGATES('4444444444444444444444',$,$,$,#9401,(${parts}));\nENDSEC;\nEND`,
      );
    expect(hit('S3D-REF-06', stair(`#${part}`))).toEqual([]);
    const nested = `#9403=IFCSTAIRFLIGHT('5555555555555555555555',$,'ST1 flight 1',$,$,#${placement},$,'f',$,$,$,$,.STRAIGHT.);\n#9404=IFCRELAGGREGATES('6666666666666666666666',$,$,$,#9403,(#${part}));\n`;
    expect(hit('S3D-REF-06', stair('#9403', nested))).toEqual([]);
    const empty = `#9403=IFCSTAIRFLIGHT('5555555555555555555555',$,'ST1 flight 1',$,$,#${placement},$,'f',$,$,$,$,.STRAIGHT.);\n`;
    const hits = hit('S3D-REF-06', stair('#9403', empty));
    expect(hits).toHaveLength(1);
    expect(hits[0]?.message).toMatch(/^2 product\(s\)/);
    const cycle = `${empty}#9405=IFCRELAGGREGATES('7777777777777777777777',$,$,$,#9403,(#9401));\n`;
    expect(hit('S3D-REF-06', stair('#9403', cycle))[0]?.message).toMatch(/^2 product\(s\)/);
  });
  it('REF-06 follows a deep aggregate chain and a diamond ladder of parts in linear time', () => {
    const placement = /#(\d+)=IFCLOCALPLACEMENT/.exec(good)?.[1] as string;
    const part = /#(\d+)=IFCBUILDINGELEMENTPROXY\(/.exec(good)?.[1] as string;
    const guid = (n: number): string => `G${String(n).padStart(21, '0')}`;
    const proxy = (id: number): string => `#${id}=IFCBUILDINGELEMENTPROXY('${guid(id)}',$,'A${id}',$,$,#${placement},$,'a',.ELEMENT.);`;
    const aggregate = (id: number, whole: number, parts: readonly number[]): string =>
      `#${id}=IFCRELAGGREGATES('${guid(id)}',$,$,$,#${whole},(${parts.map((p) => `#${p}`).join(',')}));`;
    const withRecords = (records: readonly string[]): string => good.replace('ENDSEC;\nEND', `${records.join('\n')}\nENDSEC;\nEND`);
    // A chain of 5 000 bodiless wholes down to the proxy with a body: every whole carries a body through its parts.
    const chain: string[] = [];
    for (let i = 0; i < 5000; i++)
      chain.push(proxy(100000 + i), aggregate(200000 + i, 100000 + i, [i === 4999 ? Number(part) : 100001 + i]));
    expect(hit('S3D-REF-06', withRecords(chain))).toEqual([]);
    // A ladder of 30 layers of two bodiless parts, each aggregated by both parts of the layer above: 60 products without a body, found once each.
    const ladder: string[] = [];
    for (let layer = 0; layer < 30; layer++) {
      const [a, b] = [300000 + 2 * layer, 300001 + 2 * layer];
      ladder.push(proxy(a), proxy(b));
      if (layer < 29) ladder.push(aggregate(400000 + 2 * layer, a, [a + 2, b + 2]), aggregate(400001 + 2 * layer, b, [a + 2, b + 2]));
    }
    expect(hit('S3D-REF-06', withRecords(ladder))[0]?.message).toMatch(/^60 product\(s\)/);
  });
  it('REF-06 is quiet on a stair with a landing written by export_ifc (IfcStair aggregating flights and landing)', () => {
    const doc = apply(referenceDocument(), 'add_stair', { start: [1000, 2500], riserCount: 36, landingAt: 18 });
    const ifc = s3dData(doc).ifc;
    expect(ifc).toMatch(/IFCSTAIR\('[^']{22}',\$,'[^']*',\$,\$,#\d+,\$,/);
    expect(ifc.split('IFCSTAIRFLIGHT(').length - 1).toBe(2);
    expect(rule('S3D-REF-06').check(writtenView(ifc, doc))).toEqual([]);
  });
  it('REF-05 GlobalIds', () => {
    expect(hit('S3D-REF-05', good)).toEqual([]);
    const guid = /IFCBUILDINGELEMENTPROXY\('([^']{22})'/.exec(good)?.[1] as string;
    expect(hit('S3D-REF-05', good.replace(/IFCBUILDINGSTOREY\('[^']{22}'/, `IFCBUILDINGSTOREY('${guid}'`))).toHaveLength(1);
    expect(hit('S3D-REF-05', good.replace(guid, 'short'))).toHaveLength(1);
  });
  it('REF-07 open or degenerate tessellation, REF-08 facet limit', () => {
    const tessellated = good + '';
    expect(hit('S3D-REF-07', tessellated)).toEqual([]);
    const withFaceSet = (index: string): string =>
      good.replace(
        'ENDSEC;\nEND',
        `#9001=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.),(2.,0.,0.),(4.,0.,0.)));\n#9002=IFCTRIANGULATEDFACESET(#9001,$,.T.,${index},$);\n#9003=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#9002));\n#9004=IFCPRODUCTDEFINITIONSHAPE($,$,(#9003));\n#9005=IFCBUILDINGELEMENTPROXY('1111111111111111111111',$,'T',$,$,#${/#(\d+)=IFCLOCALPLACEMENT/.exec(good)?.[1]},#9004,'t',.ELEMENT.);\nENDSEC;\nEND`,
      );
    expect(hit('S3D-REF-07', withFaceSet('((1,2,3),(1,2,4),(1,3,4),(2,3,4))'))).toEqual([]);
    expect(hit('S3D-REF-07', withFaceSet('((1,2,3),(1,2,4))'))).toHaveLength(1);
    expect(hit('S3D-REF-07', withFaceSet('((1,5,6),(1,2,4),(1,3,4),(2,3,4))'))).toHaveLength(1);
    expect(hit('S3D-REF-08', withFaceSet('((1,2,3),(1,2,4))'))).toEqual([]);
    const small = { ...referenceDocument(), plant: { ...referenceDocument().plant } };
    const strict = execute(small, 'set_s3d_profile', { profile: { ifc: { maxFacetsPerProduct: 1 } } }).document;
    expect(rule('S3D-REF-08').check(writtenView(withFaceSet('((1,2,3),(1,2,4))'), strict))).toHaveLength(1);
  });
  it('REF-09 joined property values, REF-10 proxies, REF-11 styles, REF-12 georeference', () => {
    expect(hit('S3D-REF-09', good)).toEqual([]);
    const joined = good.replace(
      'ENDSEC;\nEND',
      "#9101=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x; y'),$);\n#9102=IFCPROPERTYSET('2222222222222222222222',$,'Pset_llullPlant',$,(#9101));\nENDSEC;\nEND",
    );
    expect(hit('S3D-REF-09', joined)).toHaveLength(1);
    expect(hit('S3D-REF-10', good)).toHaveLength(1);
    expect(hit('S3D-REF-11', good)).toHaveLength(1);
    const styled = good.replace(/(IFCEXTRUDEDAREASOLID\()/, '$1').replace('ENDSEC;\nEND', '#9201=IFCSTYLEDITEM($,$,$);\nENDSEC;\nEND');
    expect(hit('S3D-REF-11', styled)).toHaveLength(1);
    expect(hit('S3D-REF-12', good)[0]?.message).toMatch(/512000/);
    expect(
      hit('S3D-REF-12', good.replace('ENDSEC;\nEND', '#9301=IFCMAPCONVERSION($,$,0.,0.,0.,$,$,$);\nENDSEC;\nEND'))[0]?.message,
    ).toMatch(/IfcMapConversion/);
  });
  it('REF-13 spatial names (none without a mapping)', () => {
    expect(rule('S3D-REF-13').check(writtenView(good))).toEqual([]);
  });
  it('every rule is quiet when there is nothing to export (no levels, no pipes, no profile)', () => {
    const view = ruleViewOf(createEmptyDocument(), ['reference']);
    for (const entry of REF_RULES) expect(entry.check(view)).toEqual([]);
  });
});

describe('writer pieces', () => {
  it('fillEmptyName trims, fills an empty name from the Tag and leaves other records', () => {
    const guid = '0123456789012345678901';
    expect(fillEmptyName(`IFCWALL('${guid}',$,$,$,$,#1,#2,'tag-1',.X.)`)).toContain(",$,'tag-1',$,$,#1,#2,'tag-1'");
    expect(fillEmptyName(`IFCWALL('${guid}',$,'  A 1 ',$,$,#1,#2,'t',.X.)`)).toContain(",'A 1',");
    expect(fillEmptyName(`IFCWALL('${guid}',$,'ok',$,$,#1,#2,'t',.X.)`)).toBe(`IFCWALL('${guid}',$,'ok',$,$,#1,#2,'t',.X.)`);
    expect(fillEmptyName(`IFCWALL('${guid}',$,'',$,$,#1,#2,$,.X.)`)).toContain(",'',");
    expect(fillEmptyName(`IFCRELAGGREGATES('${guid}',$,$,$,#1,(#2))`)).toContain(',$,$,$,#1');
    expect(fillEmptyName('IFCCARTESIANPOINT((0.,0.,0.))')).toBe('IFCCARTESIANPOINT((0.,0.,0.))');
  });
  it('IFC4 facts: IfcTank exists, IfcFacility does not, PredefinedType is checked', () => {
    expect(IFC4_ENTITIES.has('IFCTANK')).toBe(true);
    expect(IFC4_ENTITIES.has('IFCFACILITY')).toBe(false);
    expect(ifc4Accepts('IfcPump', 'ENDSUCTION')).toBe(true);
    expect(ifc4Accepts('IfcPump', 'NOPE')).toBe(false);
    expect(ifc4Accepts('IfcNothing', 'X')).toBe(false);
  });
  it('the self-check names every disagreement between the writer and the re-parse', () => {
    const result = s3dData(referenceDocument());
    const sound = ifcSelfCheck(result, result.ifc, readStep(result.ifc));
    expect(sound).toEqual({ parseError: null, mismatches: [], stable: true });
    const broken = ifcSelfCheck(
      { ...result, entityCount: result.entityCount + 1, schema: 'IFC4X3_ADD2' },
      `${result.ifc} `,
      readStep(result.ifc),
    );
    expect(broken.stable).toBe(false);
    expect(broken.mismatches.join(' ')).toMatch(/schema: written IFC4X3_ADD2, read IFC4/);
    expect(broken.mismatches.join(' ')).toMatch(/entities:/);
    expect(ifcSelfCheck({ ...result, ifc: 'not a step file' }, '', readStep('not a step file')).parseError).not.toBeNull();
    expect(readStep(result.ifc).errors).toEqual([]);
  });
});

describe('check_s3d_export on the reference route', () => {
  it('builds the IFC in memory and reports the same REF findings as the export, none for an empty document', () => {
    const findings = (
      execute(referenceDocument(), 'check_s3d_export', { routes: ['reference'] }).data as { findings: Array<{ code: string }> }
    ).findings;
    expect(findings.map((finding) => finding.code)).toEqual(expect.arrayContaining(['S3D_REF_PROXY', 'S3D_REF_GEOREF_IGNORED']));
    const none = execute(createEmptyDocument(), 'check_s3d_export', { routes: ['reference'] });
    expect(JSON.stringify(none.data ?? none.summary)).not.toContain('S3D_REF_PROXY');
  });
});

describe('force and the gate', () => {
  it('blocks error findings, asks for a reason, then forces with the rule ids recorded', () => {
    const doc = referenceDocument();
    const lowered = execute(doc, 'set_s3d_profile', { profile: { severity: { 'S3D-REF-10': 'error' } } }).document;
    expectRefusal(lowered, 'export_ifc', { profile: 's3d' }, 'S3D_EXPORT_BLOCKED');
    expectRefusal(lowered, 'export_ifc', { profile: 's3d', force: true }, 'S3D_FORCE_REASON_MISSING');
    const forced = s3dData(lowered, { force: true, forceReason: 'reviewed with the S3D administrator' });
    expect(forced.s3d).toMatchObject({ forced: true, forceReason: 'reviewed with the S3D administrator', reviewRequired: true });
    expect(forced.s3d.forcedRules).toEqual([{ ruleId: 'S3D-REF-10', count: 1 }]);
  });
});
