/**
 * S3D-EQP-nn rules (plant 11 S3D, TECHNICAL_SPEC §6): equipment, nozzles, codelists, geometry files and the catalog pack structure. They read the
 * equipment views (`equipment/equipmentView.ts`) and, for L0 / L4, the written geometry files (`written`, route equipment).
 */

import { isRecord } from '@lib/isRecord';
import { readCsv } from '@lib/csvRead';
import { npdListed } from '../equipment/codelists';
import { equipmentViews, type EquipmentView, type NozzleView } from '../equipment/equipmentView';
import { directionProblem } from '../equipment/frame';
import { geometryFileName } from '../equipment/fileNames';
import { nozzleCodelists } from '../equipment/sheets';
import { lookupRow } from '../view';
import { defineRule } from './define';
import type { S3dHit, S3dRule, S3dRuleView, WrittenFile } from './types';

const EQUIPMENT: S3dRule['routes'] = ['equipment'];

/** The name of the pseudo file the package hands the rules to say which geometry files were skipped (S3D-EQP-11): not a file of the package. */
export const GEOMETRY_INTENT_NAME = 'equipment/geometry';

const viewsCache = new WeakMap<S3dRuleView, readonly EquipmentView[]>();

function viewsOf(view: S3dRuleView): readonly EquipmentView[] {
  if (view.s3d === null) return [];
  const cached = viewsCache.get(view);
  if (cached !== undefined) return cached;
  const made = equipmentViews(view.doc, view.s3d, view.scope);
  viewsCache.set(view, made);
  return made;
}

const nozzlesOf = (view: S3dRuleView): { equipment: EquipmentView; nozzle: NozzleView }[] =>
  viewsOf(view).flatMap((equipment) => equipment.nozzles.map((nozzle) => ({ equipment, nozzle })));

const nozzlePath = (nozzle: NozzleView, field: string): string => `nozzles[${nozzle.portId}].${field}`;

function untaggedHits(view: S3dRuleView): S3dHit[] {
  return viewsOf(view)
    .filter((equipment) => equipment.tag.trim() === '')
    .map((equipment) => ({
      ids: [equipment.id],
      paths: [`${equipment.id}.mark`],
      message: `equipment ${equipment.id} has neither a plant tag nor an equipment mark`,
    }));
}

function classHits(view: S3dRuleView): S3dHit[] {
  return viewsOf(view).flatMap((equipment): S3dHit[] => {
    if (equipment.className === '')
      return [
        {
          ids: [equipment.id],
          paths: [`${equipment.tag}.class`],
          message: `equipment ${equipment.tag} has no plant class: unclassified equipment cannot be mapped to a Smart 3D equipment class`,
          fixHint: 'assign_plant_object with a className, then add an equipment_class row for the class',
        },
      ];
    return lookupRow(view.s3d, 'equipment_class', { llullClass: equipment.className }) === null
      ? [
          {
            ids: [equipment.id],
            paths: [`${equipment.tag}.class`],
            message: `equipment ${equipment.tag} has plant class ${equipment.className}, which has no equipment_class row`,
          },
        ]
      : [];
  });
}

function npdHits(view: S3dRuleView): S3dHit[] {
  const system = view.s3d?.profile.units.npdSystem;
  if (system === undefined) return [];
  return nozzlesOf(view).flatMap(({ nozzle }): S3dHit[] =>
    nozzle.npdPaired && npdListed(view.s3d, system, nozzle.npdValue, nozzle.npdKey)
      ? []
      : [
          {
            ids: [nozzle.portId],
            paths: [nozzlePath(nozzle, 'npd')],
            message: nozzle.npdPaired
              ? `nozzle ${nozzle.portId} is NPD ${nozzle.npd} (${system}), which is not a row of the size table`
              : `nozzle ${nozzle.portId} is DN ${nozzle.dn}, which has no nominal size in the NPD system "${system}"`,
          },
        ],
  );
}

const CODELIST_FIELDS = [
  ['endPreparation', 'EndPreparation'],
  ['pressureRating', 'PressureRating'],
  ['flowDirection', 'FlowDirection'],
  ['npdUnit', 'NpdUnit'],
] as const;

function codelistHits(view: S3dRuleView): S3dHit[] {
  const { s3d } = view;
  if (s3d === null) return [];
  return nozzlesOf(view).flatMap(({ nozzle }) => {
    const lists = nozzleCodelists(s3d, nozzle);
    return CODELIST_FIELDS.flatMap(([field, codelist]): S3dHit[] =>
      lists[field].found
        ? []
        : [
            {
              ids: [nozzle.portId],
              paths: [nozzlePath(nozzle, field)],
              message: `nozzle ${nozzle.portId}: the ${codelist} codelist has no row for ${field === 'endPreparation' ? nozzle.facing : field === 'pressureRating' ? nozzle.rating : field === 'flowDirection' ? nozzle.flow : view.s3d?.profile.units.npdSystem}`,
            },
          ],
    );
  });
}

const DEFAULT_FIELDS = [
  ['endPractice', 'EndPractice'],
  ['scheduleThickness', 'ScheduleThickness'],
  ['endStandard', 'EndStandard'],
] as const;

function defaultedHits(view: S3dRuleView): S3dHit[] {
  const { s3d } = view;
  if (s3d === null) return [];
  return nozzlesOf(view).flatMap(({ nozzle }): S3dHit[] => {
    const names = DEFAULT_FIELDS.map(([, codelist]) => codelist);
    const lists = nozzleCodelists(s3d, nozzle);
    const missing = DEFAULT_FIELDS.filter(([field]) => !lists[field].found).map(([, codelist]) => codelist);
    return [
      {
        ids: [nozzle.portId],
        paths: DEFAULT_FIELDS.map(([field]) => nozzlePath(nozzle, field)),
        message:
          missing.length === 0
            ? `nozzle ${nozzle.portId}: ${names.join(', ')} are the codelist defaults, llull holds no value for them`
            : `nozzle ${nozzle.portId}: ${names.join(', ')} are not held by llull and ${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} no default row (cell left empty)`,
      },
    ];
  });
}

function directionHits(view: S3dRuleView): S3dHit[] {
  return nozzlesOf(view).flatMap(({ nozzle }): S3dHit[] => {
    const problem = directionProblem(nozzle.direction, nozzle.secondary);
    return problem === null
      ? []
      : [{ ids: [nozzle.portId], paths: [nozzlePath(nozzle, 'direction')], message: `nozzle ${nozzle.portId}: ${problem}` }];
  });
}

const conventionHits = (view: S3dRuleView): S3dHit[] =>
  nozzlesOf(view).length === 0
    ? []
    : [
        {
          paths: ['profile.equipment.nozzleDirection'],
          message: 'nozzle directions are outward unit vectors at the flange face (profile.equipment.nozzleDirection)',
        },
      ];

const flowHits = (view: S3dRuleView): S3dHit[] =>
  nozzlesOf(view)
    .filter(({ nozzle }) => !nozzle.flowDerived)
    .map(({ nozzle }) => ({
      ids: [nozzle.portId],
      paths: [nozzlePath(nozzle, 'flowDirection')],
      message: `nozzle ${nozzle.portId}: the flow direction cannot be derived (no connected line, or lines of both directions), written as "both"`,
    }));

function fileNameHits(view: S3dRuleView): S3dHit[] {
  const forbidden = view.s3d?.profile.naming.forbiddenCharacters ?? '';
  const byName = new Map<string, { name: string; group: EquipmentView[] }>();
  for (const equipment of viewsOf(view)) {
    const name = geometryFileName(equipment.tag, forbidden);
    const known = byName.get(name.toLowerCase());
    if (known === undefined) byName.set(name.toLowerCase(), { name, group: [equipment] });
    else known.group.push(equipment);
  }
  return [...byName.values()]
    .filter(({ group }) => group.length > 1)
    .map(({ name, group }) => ({
      ids: group.map((equipment) => equipment.id),
      paths: group.map((equipment) => `${equipment.tag}.tag`),
      message: `tags ${group.map((equipment) => equipment.tag).join(', ')} give the same geometry file name ${name}`,
    }));
}

const stringList = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);

function writtenOf(view: S3dRuleView, prefix: string): WrittenFile[] {
  return (view.written ?? []).filter((file) => file.name.startsWith(prefix));
}

function openGeometryHits(view: S3dRuleView): S3dHit[] {
  return writtenOf(view, `${GEOMETRY_INTENT_NAME}/`).flatMap((file): S3dHit[] => {
    const meta = isRecord(file.meta) ? file.meta : {};
    const skipped = stringList(meta['skippedEntities']);
    const faceted = stringList(meta['faceted']);
    const solids = typeof meta['solidCount'] === 'number' ? meta['solidCount'] : 0;
    const expected = typeof meta['expected'] === 'number' ? meta['expected'] : 0;
    return skipped.length === 0 && faceted.length === 0 && solids >= expected
      ? []
      : [
          {
            ids: [file.name],
            paths: [file.name],
            message: `${file.name}: ${solids} of ${expected} bodies are exact solids${skipped.length > 0 ? `; not written: ${skipped.join(', ')}` : ''}${faceted.length > 0 ? `; written faceted: ${faceted.join(', ')}` : ''}`,
          },
        ];
  });
}

function noKernelHits(view: S3dRuleView): S3dHit[] {
  const intent = (view.written ?? []).find((file) => file.name === GEOMETRY_INTENT_NAME);
  const meta = isRecord(intent?.meta) ? intent.meta : {};
  const skipped = Array.isArray(meta['skipped']) ? meta['skipped'].filter(isRecord) : [];
  return skipped.length === 0
    ? []
    : [
        {
          ids: skipped.map((entry) => String(entry['tag'])),
          paths: [GEOMETRY_INTENT_NAME],
          message: `${skipped.length} geometry file(s) were not written: ${skipped
            .map((entry) => `${String(entry['tag'])} (${String(entry['reason'])})`)
            .slice(0, 5)
            .join('; ')}`,
        },
      ];
}

const noSatHits = (view: S3dRuleView): S3dHit[] => {
  const shaped = viewsOf(view).filter(
    (equipment) => lookupRow(view.s3d, 'equipment_class', { llullClass: equipment.className })?.['mode'] === 'imported_shape',
  );
  return shaped.length === 0
    ? []
    : [
        {
          ids: shaped.map((equipment) => equipment.id),
          paths: ['profile.equipment.geometry'],
          message: `${shaped.length} equipment use Place Imported Shape, which needs an ACIS SAT file: llull writes STEP AP242 and needs an external conversion`,
        },
      ];
};

const DELETE_REPLACE = /delete[\s_-]*(and)?[\s_-]*replace/i;

function bulkloadModeHits(view: S3dRuleView): S3dHit[] {
  const profile = view.s3d?.profile.equipment;
  const hits: S3dHit[] = [];
  if (profile !== undefined && profile.catalogMode === 'catalog_pack' && profile.bulkloadMode !== 'append')
    hits.push({
      paths: ['profile.equipment.bulkloadMode'],
      message: `the catalog pack is set to ${profile.bulkloadMode}: Append is the only bulkload mode llull writes`,
    });
  for (const file of writtenOf(view, 'catalog/'))
    if (DELETE_REPLACE.test(file.content))
      hits.push({
        ids: [file.name],
        paths: [file.name],
        message: `${file.name} asks for Delete-and-Replace, which wipes existing catalog entries`,
      });
  return hits;
}

/** Rows of a catalog sheet (CSV) between its `Start` and `End` markers: the markers must exist, in order, and part numbers (first column) must be unique. */
function sheetStructureHits(file: WrittenFile): S3dHit[] {
  const read = readCsv(file.content);
  if (!read.ok) return [{ ids: [file.name], paths: [file.name], message: `${file.name} does not parse as CSV: ${read.message}` }];
  const marks = read.rows.map((row) => (row[0] ?? '').trim());
  const start = marks.indexOf('Start');
  const end = marks.indexOf('End');
  if (start < 0 || end < start)
    return [{ ids: [file.name], paths: [file.name], message: `${file.name} needs a Start row before an End row` }];
  const numbers = read.rows.slice(start + 1, end).map((row) => (row[1] ?? '').trim());
  const duplicate = numbers.find((number, index) => number !== '' && numbers.indexOf(number) !== index);
  return duplicate === undefined
    ? []
    : [{ ids: [file.name], paths: [file.name], message: `${file.name} repeats part number ${duplicate}` }];
}

function bulkloadStructureHits(view: S3dRuleView): S3dHit[] {
  const files = writtenOf(view, 'catalog/');
  const order = files.find((file) => file.name === 'catalog/LOAD_ORDER.txt');
  const hits: S3dHit[] = [];
  if (order !== undefined) {
    const lines = order.content.split('\n').map((line) => line.toLowerCase());
    const lastCodelist = lines.map((line, index) => (line.includes('codelist') ? index : -1)).reduce((a, b) => Math.max(a, b), -1);
    const firstPart = lines.findIndex((line) => line.includes('part') && !line.includes('codelist'));
    if (firstPart >= 0 && lastCodelist > firstPart)
      hits.push({
        ids: [order.name],
        paths: [order.name],
        message: 'LOAD_ORDER.txt lists a part workbook before a codelist workbook: codelists load first',
      });
  }
  return [...hits, ...files.filter((file) => file.format === 'csv').flatMap(sheetStructureHits)];
}

export const EQP_RULES: readonly S3dRule[] = [
  defineRule({
    id: 'S3D-EQP-01',
    code: 'S3D_EQP_UNTAGGED',
    routes: EQUIPMENT,
    layer: 'L1',
    severity: 'error',
    grade: 'L',
    fixHint: 'give the equipment a mark (add_equipment mark) or a plant tag (assign_plant_object)',
    check: untaggedHits,
  }),
  defineRule({
    id: 'S3D-EQP-02',
    code: 'S3D_EQP_CLASS_UNMAPPED',
    routes: EQUIPMENT,
    layer: 'L3',
    severity: 'error',
    grade: 'L',
    fixHint: 'assign_plant_object a plant class, then import_s3d_mapping table equipment_class with a row (llullClass, mode) for it',
    check: classHits,
  }),
  defineRule({
    id: 'S3D-EQP-03',
    code: 'S3D_EQP_NPD',
    routes: EQUIPMENT,
    layer: 'L3',
    severity: 'error',
    grade: 'L',
    sources: ['S14'],
    fixHint: 'import_s3d_mapping table size with a row (s3dSpec, npdSystem, npd) for the nozzle size, or change the nozzle DN',
    check: npdHits,
  }),
  defineRule({
    id: 'S3D-EQP-04',
    code: 'S3D_EQP_CODELIST',
    routes: EQUIPMENT,
    layer: 'L3',
    severity: 'error',
    grade: 'L',
    sources: ['S44'],
    fixHint: 'import_s3d_mapping table codelist with a row (codelist, llullValue, s3dValue) for the missing value',
    check: codelistHits,
  }),
  defineRule({
    id: 'S3D-EQP-05',
    code: 'S3D_EQP_FIELD_DEFAULTED',
    routes: EQUIPMENT,
    layer: 'L3',
    severity: 'warning',
    grade: 'L',
    fixHint:
      'review the codelist default rows (isDefault) of EndPractice, ScheduleThickness and EndStandard: llull does not hold these values',
    check: defaultedHits,
  }),
  defineRule({
    id: 'S3D-EQP-06',
    code: 'S3D_EQP_NOZZLE_DIR',
    routes: EQUIPMENT,
    layer: 'L1',
    severity: 'error',
    grade: 'L',
    fixHint: 'fix the nozzle location direction (add_nozzle): it must be a non-zero vector',
    check: directionHits,
  }),
  defineRule({
    id: 'S3D-EQP-07',
    code: 'S3D_EQP_DIR_CONVENTION',
    routes: EQUIPMENT,
    layer: 'L2',
    severity: 'info',
    grade: 'B',
    sources: ['S14'],
    fixHint: 'tell the Smart 3D administrator the nozzle direction convention (manifest conventions.nozzleDirection)',
    check: conventionHits,
  }),
  defineRule({
    id: 'S3D-EQP-08',
    code: 'S3D_EQP_FLOW_UNKNOWN',
    routes: EQUIPMENT,
    layer: 'L2',
    severity: 'warning',
    grade: 'B',
    sources: ['S44'],
    fixHint:
      'route a line to the nozzle (route_pipe from / to the port) so its flow direction follows, or set the FlowDirection in Smart 3D',
    check: flowHits,
  }),
  defineRule({
    id: 'S3D-EQP-09',
    code: 'S3D_EQP_FILE_NAME',
    routes: EQUIPMENT,
    layer: 'L1',
    severity: 'error',
    grade: 'L',
    sources: ['S14'],
    fixHint: 'rename one of the equipment so the sanitised geometry file names differ',
    check: fileNameHits,
  }),
  defineRule({
    id: 'S3D-EQP-10',
    code: 'S3D_EQP_GEOMETRY_OPEN',
    routes: EQUIPMENT,
    layer: 'L4',
    severity: 'error',
    grade: 'L',
    fixHint: 'inspect the equipment bodies (inspect_topology); a body that is not an exact closed solid cannot go to Smart 3D as geometry',
    check: openGeometryHits,
  }),
  defineRule({
    id: 'S3D-EQP-11',
    code: 'S3D_EQP_NO_KERNEL',
    routes: EQUIPMENT,
    layer: 'L1',
    severity: 'warning',
    grade: 'L',
    fixHint:
      'run on the desktop backend or with --kernel occt-native to write the per-tag STEP files; the sheets are complete without them',
    check: noKernelHits,
  }),
  defineRule({
    id: 'S3D-EQP-12',
    code: 'S3D_EQP_NO_SAT',
    routes: EQUIPMENT,
    layer: 'meta',
    severity: 'info',
    grade: 'A',
    sources: ['S43'],
    fixHint: 'convert the STEP files to ACIS SAT with a licensed converter, or use a catalog / designed equipment class',
    check: noSatHits,
  }),
  defineRule({
    id: 'S3D-EQP-13',
    code: 'S3D_BULKLOAD_MODE',
    routes: EQUIPMENT,
    layer: 'L0',
    severity: 'error',
    grade: 'A',
    sources: ['S14', 'S45'],
    fixHint: 'Append is the only bulkload mode llull writes (set_s3d_profile equipment.bulkloadMode append)',
    check: bulkloadModeHits,
  }),
  defineRule({
    id: 'S3D-EQP-14',
    code: 'S3D_BULKLOAD_STRUCTURE',
    routes: EQUIPMENT,
    layer: 'L0',
    severity: 'error',
    grade: 'B',
    sources: ['S46', 'S47'],
    fixHint: 'report a writer bug: codelist workbooks load first, rows sit between Start and End, part numbers are unique',
    check: bulkloadStructureHits,
  }),
];
