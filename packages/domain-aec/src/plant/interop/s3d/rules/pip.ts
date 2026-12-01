/** S3D-PIP-nn rules (plant 11 S3D, TECHNICAL_SPEC §6): the PCF hand-off, from the line views and the written text. */

import { distance3 } from '@lib/vec3';
import type { NetworkComponent } from '../../../fabrication/model';
import { borePoints, componentRowOf, endTypeOf, isMappedType, nominalOf, s3dSpecOf, sizeRowOf } from '../../../fabrication/pcf/pcfS3d';
import { rowText } from '../view';
import { pcfLineViews, type PcfLineView } from '../views/pcfLines';
import { metaOf, writtenPcfs } from '../views/pcfWritten';
import { defineRule } from './define';
import type { S3dGrade, S3dHit, S3dLayer, S3dRule, S3dRuleView } from './types';
import type { S3dSeverity } from '../model';

const LISTED = 50;
const HEADER_KEYS = ['ISOGEN-FILES', 'UNITS-BORE', 'UNITS-CO-ORDS', 'UNITS-BOLT-DIA', 'UNITS-BOLT-LENGTH'] as const;
const FITTING_TYPES: ReadonlySet<string> = new Set([
  'ELBOW',
  'BEND',
  'TEE',
  'OLET',
  'REDUCER-CONCENTRIC',
  'REDUCER-ECCENTRIC',
  'FLANGE',
  'FLANGE-BLIND',
  'VALVE',
  'CAP',
]);

interface Spec {
  readonly n: number;
  readonly code: string;
  readonly layer: S3dLayer;
  readonly severity: S3dSeverity;
  readonly grade: S3dGrade;
  readonly sources?: readonly string[];
  readonly fixHint: string;
  readonly check: S3dRule['check'];
}

const rule = (spec: Spec): S3dRule =>
  defineRule({
    id: `S3D-PIP-${String(spec.n).padStart(2, '0')}`,
    code: spec.code,
    routes: ['piping'],
    layer: spec.layer,
    severity: spec.severity,
    grade: spec.grade,
    ...(spec.sources === undefined ? {} : { sources: spec.sources }),
    fixHint: spec.fixHint,
    check: spec.check,
  });

const perLine =
  (check: (line: PcfLineView, view: S3dRuleView) => readonly S3dHit[]): S3dRule['check'] =>
  (view) =>
    pcfLineViews(view).flatMap((line) => check(line, view));

const mapped = (line: PcfLineView): NetworkComponent[] => line.components.filter(isMappedType);

const listed = (what: string, line: PcfLineView, ids: readonly string[], paths: readonly string[] = []): readonly S3dHit[] =>
  ids.length === 0
    ? []
    : [
        {
          ids: ids.slice(0, LISTED),
          paths: [line.key, ...paths],
          message: `line ${line.key}: ${ids.length} component(s) ${what}: ${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ', ...' : ''}`,
        },
      ];

const skeyOf = (view: S3dRuleView, line: PcfLineView, component: NetworkComponent): string | undefined =>
  component.skey ?? (rowText(componentRowOf(view.s3d, component, line.catalogueKeys.get(component.id)), 'skey') || undefined);

/** Counts of END-POINT / CENTRE-POINT / BRANCH1-POINT a type needs: `[ends min, ends max, centre, branch]`. */
const GEOMETRY: Readonly<Record<string, readonly [number, number, boolean, boolean]>> = {
  PIPE: [2, 2, false, false],
  ELBOW: [2, 2, true, false],
  BEND: [2, 2, true, false],
  TEE: [2, 2, true, true],
  OLET: [0, 0, true, true],
  'REDUCER-CONCENTRIC': [2, 2, false, false],
  'REDUCER-ECCENTRIC': [2, 2, false, false],
  FLANGE: [1, 2, false, false],
  'FLANGE-BLIND': [1, 2, false, false],
  GASKET: [1, 2, false, false],
  VALVE: [2, 2, false, false],
  CAP: [1, 1, false, false],
};

const pointKey = (xyz: readonly number[]): string => xyz.map((value) => value.toFixed(1)).join(' ');

/** `type|end 1|end 2|...|centre` with coordinates to 0.1 mm ('' when there is no centre). */
const KEY_OF = (component: NetworkComponent): string => {
  let key = component.type;
  for (const end of component.ends) key += `|${pointKey(end.xyz)}`;
  return `${key}|${component.centre === undefined ? '' : pointKey(component.centre)}`;
};

const degenerate = new WeakMap<PcfLineView, { readonly zero: readonly string[]; readonly duplicate: readonly string[] }>();

/** S3D-PIP-11 of a line, once per line view (views are per document): zero-length pipes, and components that repeat an earlier one's type and points. */
function degenerateOf(line: PcfLineView): { readonly zero: readonly string[]; readonly duplicate: readonly string[] } {
  const known = degenerate.get(line);
  if (known !== undefined) return known;
  const zero = line.components.filter((component) => {
    const [start, end] = component.ends;
    return component.type === 'PIPE' && start !== undefined && end !== undefined && distance3(start.xyz, end.xyz) < 0.05;
  });
  const seen = new Set<string>();
  const duplicate = line.components.filter((component) => {
    if (component.ends.length === 0 && component.centre === undefined) return false;
    const key = KEY_OF(component);
    const again = seen.has(key);
    seen.add(key);
    return again;
  });
  const result = { zero: zero.map((component) => component.id), duplicate: duplicate.map((component) => component.id) };
  degenerate.set(line, result);
  return result;
}

export const PIP_RULES: readonly S3dRule[] = [
  rule({
    n: 1,
    code: 'S3D_PIP_HANDOFF',
    layer: 'meta',
    severity: 'info',
    grade: 'C',
    sources: ['S1', 'S39'],
    fixHint:
      'nothing to fix: hand the PCF and its .s3dmap.csv sidecar to the Smart 3D piping workflow (converter or loader); it is not a native import',
    check: perLine((line) => [
      {
        ids: [line.id],
        paths: [line.key],
        message: `PCF of line ${line.key} is a hand-off file for a PCF converter, not a native Smart 3D import`,
      },
    ]),
  }),
  rule({
    n: 2,
    code: 'S3D_PCF_HEADER',
    layer: 'L0',
    severity: 'error',
    grade: 'A',
    sources: ['S30', 'S33'],
    fixHint: 'report a writer bug: the PCF header must name ISOGEN-FILES and the four length units (UNITS-WEIGHT with a WEIGHT record)',
    check: (view) =>
      writtenPcfs(view).flatMap((pcf) => {
        const missing = [...HEADER_KEYS, ...(pcf.hasWeight ? ['UNITS-WEIGHT'] : [])].filter((key) => !pcf.header.includes(key));
        return missing.length === 0 ? [] : [{ paths: [pcf.file.name], message: `${pcf.file.name}: header lacks ${missing.join(', ')}` }];
      }),
  }),
  rule({
    n: 3,
    code: 'S3D_PCF_FOREIGN',
    layer: 'L0',
    severity: 'error',
    grade: 'B',
    sources: ['S36'],
    fixHint: 'write one PCF per pipe line (export_pcf does): a file holds exactly one PIPELINE-REFERENCE',
    check: (view) =>
      writtenPcfs(view).flatMap((pcf) => {
        const expected = metaOf(pcf.file).lineId;
        const wrong = pcf.pipelines.length !== 1 || (expected !== undefined && pcf.pipelines[0] !== expected);
        return wrong
          ? [
              {
                paths: [pcf.file.name],
                message: `${pcf.file.name}: ${pcf.pipelines.length} PIPELINE-REFERENCE record(s) (${pcf.pipelines.join(', ')}), expected exactly one${expected === undefined ? '' : ` (${expected})`}`,
              },
            ]
          : [];
      }),
  }),
  rule({
    n: 4,
    code: 'S3D_PCF_GEOMETRY',
    layer: 'L0',
    severity: 'error',
    grade: 'A',
    sources: ['S30', 'S31'],
    fixHint: 'report a writer bug: each component type needs its END-POINT, CENTRE-POINT and BRANCH1-POINT records',
    check: (view) =>
      writtenPcfs(view).flatMap((pcf) => {
        const bad = (pcf.read?.components ?? []).filter((component) => {
          const need = GEOMETRY[component.type];
          if (need === undefined) return false;
          const ends = component.ends.length;
          return (
            ends < need[0] || ends > need[1] || (component.centre !== undefined) !== need[2] || (component.branch !== undefined) !== need[3]
          );
        });
        return bad.length === 0
          ? []
          : [
              {
                ids: bad.slice(0, LISTED).map((component) => component.id),
                paths: [pcf.file.name],
                message: `${pcf.file.name}: ${bad.length} component(s) with the wrong END / CENTRE / BRANCH1 point records`,
              },
            ];
      }),
  }),
  rule({
    n: 5,
    code: 'S3D_PIP_SPEC_UNMAPPED',
    layer: 'L3',
    severity: 'error',
    grade: 'L',
    sources: ['S36', 'S39'],
    fixHint: 'import_s3d_mapping table spec with a row llullSpec -> s3dSpec for the line spec',
    check: perLine((line, view) =>
      line.spec !== '' && s3dSpecOf(view.s3d, line.spec) === ''
        ? [
            {
              ids: [line.id],
              paths: [line.key, 'PIPING-SPEC'],
              message: `line ${line.key}: spec "${line.spec}" has no row in the spec table`,
            },
          ]
        : [],
    ),
  }),
  rule({
    n: 6,
    code: 'S3D_PIP_COMPONENT_UNMAPPED',
    layer: 'L3',
    severity: 'error',
    grade: 'L',
    sources: ['S37'],
    fixHint: 'import_s3d_mapping table component with a row (pcfType, endType, llullKey or *) -> s3dShortCode',
    check: perLine((line, view) =>
      mapped(line)
        .filter((component) => componentRowOf(view.s3d, component, line.catalogueKeys.get(component.id)) === null)
        .map((component) => ({
          ids: [component.id],
          paths: [line.key, component.id],
          message: `${component.type} ${component.id} (end ${endTypeOf(component) || 'none'}${line.catalogueKeys.has(component.id) ? `, ${line.catalogueKeys.get(component.id)}` : ''}) has no row in the component table`,
        })),
    ),
  }),
  rule({
    n: 7,
    code: 'S3D_PIP_SIZE_NOT_IN_SPEC',
    layer: 'L3',
    severity: 'error',
    grade: 'L',
    sources: ['S14', 'S37'],
    fixHint: 'import_s3d_mapping table size with a row (s3dSpec, npdSystem, npd) for each size the line uses',
    check: perLine((line, view) => {
      const s3d = view.s3d;
      const spec = s3dSpecOf(s3d, line.spec);
      if (s3d === null || line.spec === '' || spec === '') return [];
      const system = s3d.profile.units.npdSystem;
      const missing = new Map<string, string[]>();
      for (const component of mapped(line))
        for (const point of borePoints(component)) {
          const nominal = nominalOf(point.boreMm, system);
          if (nominal !== null && sizeRowOf(s3d, spec, system, nominal) === null)
            missing.set(nominal.text, [...(missing.get(nominal.text) ?? []), component.id]);
        }
      return [...missing].map(([size, ids]) => ({
        ids: [...new Set(ids)].slice(0, LISTED),
        paths: [line.key, `size ${size}`],
        message: `line ${line.key}: nominal size ${size} (${system === 'in' ? 'NPS' : 'DN'}) is not a size of spec ${spec}: ${new Set(ids).size} component(s)`,
      }));
    }),
  }),
  rule({
    n: 8,
    code: 'S3D_PIP_SKEY_MISSING',
    layer: 'L2',
    severity: 'warning',
    grade: 'B',
    sources: ['S36', 'S38'],
    fixHint: 'confirm the SKEY in the component table (column skey) or in the catalogue: llull never invents one',
    check: perLine((line, view) =>
      listed(
        'carry no SKEY',
        line,
        line.components
          .filter((component) => FITTING_TYPES.has(component.type) && skeyOf(view, line, component) === undefined)
          .map((component) => component.id),
      ),
    ),
  }),
  rule({
    n: 9,
    code: 'S3D_PCF_ITEMCODE_PARTIAL',
    layer: 'L0',
    severity: 'error',
    grade: 'B',
    sources: ['S32'],
    fixHint: 'give every component a commodity code (component table column commodityCode) or write none (profile.pcf.itemCode "none")',
    check: (view) =>
      writtenPcfs(view).flatMap((pcf) => {
        const components = (pcf.read?.components ?? []).filter(isMappedType);
        const without = components.filter((component) => component.itemCode === undefined);
        return without.length === 0 || without.length === components.length
          ? []
          : [
              {
                ids: without.slice(0, LISTED).map((component) => component.id),
                paths: [pcf.file.name],
                message: `${pcf.file.name}: ITEM-CODE on ${components.length - without.length} of ${components.length} components (all or none)`,
              },
            ];
      }),
  }),
  rule({
    n: 10,
    code: 'S3D_PIP_OPEN_END',
    layer: 'L1',
    severity: 'warning',
    grade: 'L',
    fixHint: 'connect the free end to a nozzle, tie-in or battery limit (route_pipe to a port), or cap it',
    check: perLine((line) => listed('end on a free connection point', line, [...new Set(line.openEnds.map((end) => end.partId))])),
  }),
  rule({
    n: 11,
    code: 'S3D_PIP_DEGENERATE',
    layer: 'L1',
    severity: 'error',
    grade: 'L',
    fixHint: 'remove the zero-length pipe or the duplicated component',
    check: perLine((line) => {
      const { zero, duplicate } = degenerateOf(line);
      return [...listed('are zero-length pipes', line, zero), ...listed('duplicate another component', line, duplicate)];
    }),
  }),
  rule({
    n: 12,
    code: 'S3D_PIP_BORE_INCONSISTENT',
    layer: 'L1',
    severity: 'error',
    grade: 'L',
    fixHint: 'a reducer joins two sizes, a tee branch is not larger than its run, every other component has equal ends',
    check: perLine((line) => {
      const bad = line.components.filter((component) => {
        const [first, second] = component.ends;
        if (first === undefined || second === undefined) return false;
        const equal = Math.abs(first.boreMm - second.boreMm) < 0.01;
        if (component.type.startsWith('REDUCER')) return equal;
        if (component.type === 'TEE') return !equal || (component.branch !== undefined && component.branch.boreMm > first.boreMm + 0.01);
        return !equal;
      });
      return listed(
        'have inconsistent bores',
        line,
        bad.map((component) => component.id),
      );
    }),
  }),
  rule({
    n: 13,
    code: 'S3D_PCF_BORE_NOT_NOMINAL',
    layer: 'L2',
    severity: 'error',
    grade: 'L',
    sources: ['S14'],
    fixHint:
      'use sizes that pair a DN with an NPS (nominal-size table) and make profile.pcf.units.bore match profile.units.npdSystem (INCH with in, MM with mm)',
    check: perLine((line, view) => {
      const profile = view.s3d?.profile;
      if (profile === undefined) return [];
      const system = profile.units.npdSystem;
      const unitsAgree = (profile.pcf.units.bore === 'INCH') === (system === 'in');
      const bad = mapped(line).filter((component) => borePoints(component).some((point) => nominalOf(point.boreMm, system) === null));
      return [
        ...(unitsAgree
          ? []
          : [
              {
                paths: [line.key, 'UNITS-BORE'],
                message: `profile.pcf.units.bore ${profile.pcf.units.bore} does not carry the NPD system "${system}"`,
              },
            ]),
        ...listed(
          `have a bore that is no nominal size in "${system}"`,
          line,
          bad.map((component) => component.id),
        ),
      ];
    }),
  }),
  rule({
    n: 14,
    code: 'S3D_PCF_UNITS',
    layer: 'L2',
    severity: 'warning',
    grade: 'B',
    sources: ['S5'],
    fixHint: 'write the PCF in the units of profile.pcf.units',
    check: (view) =>
      writtenPcfs(view).flatMap((pcf) => {
        const units = view.s3d?.profile.pcf.units;
        const found = pcf.read?.units;
        return units === undefined || found === undefined || (found.bore === units.bore && found.coords === units.coords)
          ? []
          : [
              {
                paths: [pcf.file.name],
                message: `${pcf.file.name}: UNITS-BORE ${found.bore} / UNITS-CO-ORDS ${found.coords}, the profile has ${units.bore} / ${units.coords}`,
              },
            ];
      }),
  }),
  rule({
    n: 15,
    code: 'S3D_PIP_SUPPORTS',
    layer: 'L2',
    severity: 'warning',
    grade: 'B',
    sources: ['S36'],
    fixHint: 'SUPPORT records may not import: model supports in Smart 3D, or export without includeSupports',
    check: (view) => {
      const written = writtenPcfs(view);
      if (written.length > 0)
        return written.flatMap((pcf) => {
          const supports = (pcf.read?.components ?? []).filter((component) => component.type === 'SUPPORT');
          return supports.length === 0
            ? []
            : [
                {
                  ids: supports.slice(0, LISTED).map((component) => component.id),
                  paths: [pcf.file.name],
                  message: `${pcf.file.name}: ${supports.length} SUPPORT record(s) (may not import)`,
                },
              ];
        });
      return pcfLineViews(view).flatMap((line) =>
        listed(
          'are SUPPORT records (may not import)',
          line,
          line.components.filter((component) => component.type === 'SUPPORT').map((component) => component.id),
        ),
      );
    },
  }),
  rule({
    n: 16,
    code: 'S3D_PCF_ATTR_COLLISION',
    layer: 'L1',
    severity: 'error',
    grade: 'L',
    fixHint: 'name a COMPONENT-ATTRIBUTE slot above 10 (stress attributes use 1 to 10) or leave shortCodeAttribute empty',
    check: (view) => {
      const slot = /^COMPONENT-ATTRIBUTE(\d+)$/.exec(view.s3d?.profile.pcf.shortCodeAttribute ?? '')?.[1];
      if (slot === undefined || Number(slot) < 1 || Number(slot) > 10) return [];
      const files = writtenPcfs(view);
      const used = files.length === 0 || files.some((pcf) => metaOf(pcf.file).stressModelUsed === true);
      return used
        ? [
            {
              paths: ['profile.pcf.shortCodeAttribute'],
              message: `COMPONENT-ATTRIBUTE${slot} is one of the stress attributes 1-10 that export_pcf writes with stressModelId`,
            },
          ]
        : [];
    },
  }),
  rule({
    n: 17,
    code: 'S3D_PIP_LEGACY',
    layer: 'L1',
    severity: 'warning',
    grade: 'L',
    fixHint: 're-route the line with a spec (convert_pipe_run) to place real fittings',
    check: perLine((line) =>
      line.kind === 'legacy'
        ? listed(
            'are fittings derived from a polyline, not placed by a spec',
            line,
            line.components.filter((component) => component.derived === true).map((component) => component.id),
          )
        : [],
    ),
  }),
  rule({
    n: 18,
    code: 'S3D_PIP_NOT_DERIVED',
    layer: 'L1',
    severity: 'error',
    grade: 'L',
    fixHint: 'fix the run named by the RTE_* source code (check_piping), then export again',
    check: perLine((line) =>
      line.failures.map((failure) => ({
        ids: [line.id, failure.runId, ...failure.ids],
        paths: [line.key],
        sourceCode: failure.code,
        message: `line ${line.key}: run ${failure.runId} no longer derives (${failure.code}): ${failure.message}`,
      })),
    ),
  }),
];
