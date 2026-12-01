/** S3D-GEN-nn rules (plant 11 S3D, TECHNICAL_SPEC §6): profile, units, coordinates, names, export control, mapping use, self-check results. */

import { DOCUMENT_UNITS, type CadDocument } from '@core/model/types';
import { exportGate, type ExportGate } from '@core/model/exportGate';
import { maxOf } from '@lib/arrayExtrema';
import { isRecord } from '@lib/isRecord';
import { TABLE_COLUMNS, type MappingTableKind } from '../model';
import { modelExtentM, plantExtentM } from '../views/extent';
import { s3dNames } from '../views/names';
import { equipmentOf, routedLinesOf, steelMembersOf } from '../views/objects';
import { defineRule } from './define';
import type { S3dHit, S3dRoute, S3dRule, S3dRuleView, WrittenFile } from './types';

const SUBJECTS: readonly S3dRoute[] = ['reference', 'steel', 'piping', 'equipment'];
const ROUTES_ALL: readonly S3dRoute[] = ['reference', 'steel', 'piping', 'equipment', 'pid'];
const round = (value: number): number => Math.round(value * 1000) / 1000;

const writtenHits = (view: S3dRuleView, bad: (file: WrittenFile) => string | null): S3dHit[] =>
  (view.written ?? []).flatMap((file) => {
    const message = bad(file);
    return message === null ? [] : [{ ids: [file.name], paths: [file.name], message }];
  });

const dataGates = new WeakMap<CadDocument, ExportGate>();

/** The export-control gate of a document for a data export (S3D-GEN-09), once per document: it scans every entity. */
function dataGateOf(doc: CadDocument): ExportGate {
  const gate = dataGates.get(doc) ?? exportGate(doc, 'data');
  dataGates.set(doc, gate);
  return gate;
}

function coordinateHits(view: S3dRuleView): S3dHit[] {
  const profile = view.s3d?.profile;
  const model = profile === undefined ? null : modelExtentM(view.doc, view.scope);
  if (profile === undefined || model === null) return [];
  const plant = plantExtentM(model, profile.origin);
  const largest = maxOf([...plant.min, ...plant.max].map(Math.abs));
  return largest > profile.coordinateLimitM
    ? [
        {
          paths: ['profile.origin.offsetM', 'profile.coordinateLimitM'],
          message: `plant coordinates reach ${round(largest)} m, beyond coordinateLimitM ${profile.coordinateLimitM} m`,
        },
      ]
    : [];
}

function suspectUnitHits(view: S3dRuleView): S3dHit[] {
  const profile = view.s3d?.profile;
  const model = profile === undefined ? null : modelExtentM(view.doc, view.scope);
  if (profile === undefined || model === null) return [];
  const sizeM = maxOf(model.max.map((value, axis) => value - (model.min[axis] ?? 0)));
  const sizeUnits = profile.units.length === 'mm' ? sizeM * 1000 : sizeM;
  return sizeUnits < 10 || sizeUnits > 1e7
    ? [
        {
          paths: ['profile.units.length'],
          message: `the model extent is ${round(sizeUnits)} ${profile.units.length}: a mm / m mix-up is likely`,
        },
      ]
    : [];
}

function originHits(view: S3dRuleView): S3dHit[] {
  const profile = view.s3d?.profile;
  const model = profile === undefined ? null : modelExtentM(view.doc, view.scope);
  if (profile === undefined || model === null || profile.origin.offsetM.some((value) => value !== 0)) return [];
  const farthest = maxOf(model.min.map(Math.abs));
  return farthest > 1000
    ? [
        {
          paths: ['profile.origin.offsetM'],
          message: `the offset is zero but the model reaches ${round(farthest)} m from its origin: state where the model sits in the plant`,
        },
      ]
    : [];
}

function nameCharHits(view: S3dRuleView): S3dHit[] {
  const profile = view.s3d?.profile;
  if (profile === undefined) return [];
  const forbidden = [...profile.naming.forbiddenCharacters];
  const bad = new Map<string, { ids: Set<string>; paths: Set<string>; why: string }>();
  for (const name of s3dNames(view.doc, view.scope)) {
    if (!name.routes.some((route) => view.routes.includes(route))) continue;
    const found = forbidden.filter((character) => name.text.includes(character));
    const why =
      name.text !== name.text.trim()
        ? 'has a leading or trailing space'
        : found.length > 0
          ? `contains ${found.map((c) => `"${c}"`).join(' ')}`
          : '';
    if (why === '') continue;
    const entry = bad.get(name.text) ?? { ids: new Set<string>(), paths: new Set<string>(), why };
    entry.ids.add(name.id);
    entry.paths.add(name.path);
    bad.set(name.text, entry);
  }
  return [...bad.entries()].map(([text, entry]) => ({
    ids: [...entry.ids],
    paths: [...entry.paths],
    message: `name "${text}" ${entry.why}`,
  }));
}

function nameLengthHits(view: S3dRuleView): S3dHit[] {
  const limit = view.s3d?.profile.naming.maxNameLength;
  if (limit === undefined) return [];
  const long = new Map<string, { ids: Set<string>; paths: Set<string> }>();
  for (const name of s3dNames(view.doc, view.scope)) {
    if (name.text.length <= limit || !name.routes.some((route) => view.routes.includes(route))) continue;
    const entry = long.get(name.text) ?? { ids: new Set<string>(), paths: new Set<string>() };
    entry.ids.add(name.id);
    entry.paths.add(name.path);
    long.set(name.text, entry);
  }
  return [...long.entries()].map(([text, entry]) => ({
    ids: [...entry.ids],
    paths: [...entry.paths],
    message: `name "${text}" has ${text.length} characters, more than maxNameLength ${limit}`,
  }));
}

/** Values of the model that each mapping table is keyed by, for the routes that use it (S3D-GEN-10). */
function usedKeys(view: S3dRuleView, kind: MappingTableKind): ReadonlySet<string> | null {
  const has = (route: S3dRoute): boolean => view.routes.includes(route);
  const members = has('steel') ? steelMembersOf(view.doc, view.scope) : [];
  switch (kind) {
    case 'section':
      return has('steel') ? new Set(members.map((member) => member.profile)) : null;
    case 'material':
      return has('steel') ? new Set(members.map((member) => member.material)) : null;
    case 'member_type':
      return has('steel') ? new Set(members.map((member) => member.role)) : null;
    case 'spec':
      return has('piping') ? new Set(routedLinesOf(view.doc, view.scope).map((line) => line.spec)) : null;
    case 'equipment_class': {
      if (!has('equipment')) return null;
      const data = view.doc.plant?.data;
      const equipmentIds = new Set(equipmentOf(view.doc, view.scope).map((element) => element.id));
      return new Set(
        (data?.objectOrder ?? []).flatMap((id) => {
          const object = data?.objects[id];
          return object !== undefined && object.target.kind === 'buildingElement' && equipmentIds.has(object.target.id)
            ? [object.className]
            : [];
        }),
      );
    }
    default:
      return null;
  }
}

function unusedRowHits(view: S3dRuleView): S3dHit[] {
  if (view.s3d === null) return [];
  const hits: S3dHit[] = [];
  for (const [kind, table] of Object.entries(view.s3d.tables) as [
    MappingTableKind,
    NonNullable<S3dRuleView['s3d']>['tables'][MappingTableKind],
  ][]) {
    const used = usedKeys(view, kind);
    if (used === null || table === undefined) continue;
    const keyColumn = TABLE_COLUMNS[kind].keys[0] ?? '';
    const unused = table.rows.map((row) => String(row[keyColumn])).filter((key) => key !== '*' && !used.has(key));
    if (unused.length > 0)
      hits.push({
        paths: [`tables.${kind}`],
        message: `${unused.length} ${kind} row(s) are never used by the exported objects: ${unused.slice(0, 5).join(', ')}${unused.length > 5 ? ', ...' : ''}`,
      });
  }
  return hits;
}

const TABLE_ROUTES: Readonly<Record<MappingTableKind, S3dRoute>> = {
  spec: 'piping',
  component: 'piping',
  size: 'piping',
  section: 'steel',
  material: 'steel',
  member_type: 'steel',
  codelist: 'equipment',
  equipment_class: 'equipment',
  hierarchy: 'equipment',
};

function unverifiedTableHits(view: S3dRuleView): S3dHit[] {
  if (view.s3d === null) return [];
  return Object.values(view.s3d.tables).flatMap((table) =>
    table !== undefined && table.unverified && table.rows.length > 0 && view.routes.includes(TABLE_ROUTES[table.kind])
      ? [
          {
            paths: [`tables.${table.kind}`],
            message: `the ${table.kind} table (${table.source.name}) is unverified: its names were not checked against the Smart 3D catalogue`,
          },
        ]
      : [],
  );
}

export const GEN_RULES: readonly S3dRule[] = [
  defineRule({
    id: 'S3D-GEN-01',
    code: 'S3D_PROFILE_MISSING',
    routes: ROUTES_ALL,
    layer: 'L1',
    severity: 'error',
    grade: 'L',
    fixHint: "set_s3d_profile with the client's values (or {} for the defaults)",
    check: (view) => (view.s3d === null ? [{ paths: ['plant.s3d.profile'], message: 'no S3D profile is set in the document' }] : []),
  }),
  defineRule({
    id: 'S3D-GEN-02',
    code: 'S3D_UNITS_UNDECLARED',
    routes: ROUTES_ALL,
    layer: 'L1',
    severity: 'error',
    grade: 'L',
    sources: ['S12'],
    fixHint: 'set the document length unit (set_document_units) and make the writer declare its unit',
    check: (view) => [
      ...((DOCUMENT_UNITS as readonly string[]).includes(String(view.doc.units))
        ? []
        : [{ paths: ['units'], message: 'the document length unit is unknown' }]),
      ...writtenHits(view, (file) =>
        isRecord(file.meta) && file.meta['unitDeclared'] === false ? `${file.name} does not declare its length unit` : null,
      ),
    ],
  }),
  defineRule({
    id: 'S3D-GEN-03',
    code: 'S3D_COORD_LARGE',
    routes: SUBJECTS,
    layer: 'L2',
    severity: 'warning',
    grade: 'C',
    sources: ['S10', 'S16'],
    fixHint: 'set profile.origin.offsetM so the model sits near the origin of the plant frame, or raise coordinateLimitM',
    check: coordinateHits,
  }),
  defineRule({
    id: 'S3D-GEN-04',
    code: 'S3D_UNITS_SUSPECT',
    routes: ROUTES_ALL,
    layer: 'L1',
    severity: 'warning',
    grade: 'C',
    fixHint: 'check the document unit and profile.units.length: the extent is below 10 or above 10^7 length units',
    check: suspectUnitHits,
  }),
  defineRule({
    id: 'S3D-GEN-05',
    code: 'S3D_ORIGIN_UNDECLARED',
    routes: SUBJECTS,
    layer: 'L2',
    severity: 'info',
    grade: 'C',
    fixHint: 'set profile.origin.offsetM to the position of the llull origin in the plant frame',
    check: originHits,
  }),
  defineRule({
    id: 'S3D-GEN-06',
    code: 'S3D_NAME_CHARS',
    routes: ROUTES_ALL,
    layer: 'L2',
    severity: 'error',
    grade: 'L',
    fixHint: 'rename the object (no leading or trailing space, none of profile.naming.forbiddenCharacters)',
    check: nameCharHits,
  }),
  defineRule({
    id: 'S3D-GEN-07',
    code: 'S3D_NAME_LENGTH',
    routes: ROUTES_ALL,
    layer: 'L2',
    severity: 'warning',
    grade: 'C',
    sources: ['S53'],
    fixHint: 'shorten the name or raise profile.naming.maxNameLength to the project standard',
    check: nameLengthHits,
  }),
  defineRule({
    id: 'S3D-GEN-08',
    code: 'S3D_ID_UNSTABLE',
    routes: ROUTES_ALL,
    layer: 'L4',
    severity: 'error',
    grade: 'L',
    fixHint: 'report a writer bug: two writes of the same document gave different ids',
    check: (view) =>
      writtenHits(view, (file) => (file.selfCheck.stable ? null : `${file.name}: a second write gave different bytes or ids`)),
  }),
  defineRule({
    id: 'S3D-GEN-09',
    code: 'MAT_EXPORT_CONTROLLED',
    routes: ROUTES_ALL,
    layer: 'L1',
    severity: 'error',
    grade: 'L',
    fixHint: 'hand over to a human (export-control officer); confirm with confirmExportControlled',
    check: (view) => {
      const gate = view.exportControlConfirmed === true ? { controlled: false as const } : dataGateOf(view.doc);
      return gate.controlled
        ? [
            {
              ids: gate.ids,
              message: `the document uses export-controlled material(s) ${gate.ids.join(', ')} and the export is not confirmed`,
            },
          ]
        : [];
    },
  }),
  defineRule({
    id: 'S3D-GEN-10',
    code: 'S3D_MAP_UNUSED',
    routes: ROUTES_ALL,
    layer: 'L3',
    severity: 'info',
    grade: 'L',
    fixHint: 'drop the unused rows, or ignore: an unused row costs nothing',
    check: unusedRowHits,
  }),
  defineRule({
    id: 'S3D-GEN-11',
    code: 'S3D_MAP_UNVERIFIED',
    routes: ROUTES_ALL,
    layer: 'L3',
    severity: 'warning',
    grade: 'L',
    fixHint: 'import the table from the client catalogue export (import_s3d_mapping with unverified false) or have the names verified',
    check: unverifiedTableHits,
  }),
  defineRule({
    id: 'S3D-GEN-12',
    code: 'S3D_SELFCHECK_PARSE',
    routes: ROUTES_ALL,
    layer: 'L4',
    severity: 'error',
    grade: 'L',
    unforceable: true,
    fixHint: 'report a writer bug; nothing was written',
    check: (view) =>
      writtenHits(view, (file) =>
        file.selfCheck.parseError === null ? null : `${file.name} does not re-parse: ${file.selfCheck.parseError}`,
      ),
  }),
  defineRule({
    id: 'S3D-GEN-13',
    code: 'S3D_SELFCHECK_MISMATCH',
    routes: ROUTES_ALL,
    layer: 'L4',
    severity: 'error',
    grade: 'L',
    unforceable: true,
    fixHint: 'report a writer bug; nothing was written',
    check: (view) =>
      writtenHits(view, (file) =>
        file.selfCheck.mismatches.length === 0
          ? null
          : `${file.name}: ${file.selfCheck.mismatches.length} re-parsed value(s) differ from the model: ${file.selfCheck.mismatches.slice(0, 3).join('; ')}`,
      ),
  }),
  defineRule({
    id: 'S3D-GEN-14',
    code: 'S3D_FORCED',
    routes: ROUTES_ALL,
    layer: 'meta',
    severity: 'info',
    grade: 'L',
    fixHint: 'resolve the forced error findings and export again without force',
    check: (view) =>
      (view.forcedRules ?? []).length === 0
        ? []
        : [
            {
              ids: (view.forcedRules ?? []).map((forced) => forced.ruleId),
              message: `the export was forced past ${(view.forcedRules ?? []).map((forced) => `${forced.ruleId} x${forced.count}`).join(', ')}`,
            },
          ],
  }),
  defineRule({
    id: 'S3D-GEN-15',
    code: 'S3D_SEVERITY_OVERRIDDEN',
    routes: ROUTES_ALL,
    layer: 'meta',
    severity: 'info',
    grade: 'L',
    fixHint: 'remove the override from profile.severity to restore the default severity',
    check: () => [],
  }),
];
