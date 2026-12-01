/** S3D-DAT-nn rules (plant 11 S3D, TECHNICAL_SPEC §6): hierarchy mapping, tag uniqueness, plant data checks, unverified values, manifest, change set. */

import { checkFindings } from '@aec/plant/data/check';
import { ancestry, pathOf } from '@aec/plant/data/hierarchy';
import { getPlantData, type PlantDataModel, type PlantObject } from '@aec/plant/data/model';
import { objectRegistry, duplicateTags } from '@aec/plant/data/registry';
import { unverifiedProperties } from '@aec/plant/data/view';
import { isRecord } from '@lib/isRecord';
import { lookupRow } from '../view';
import { equipmentOf, inScope } from '../views/objects';
import { defineRule } from './define';
import type { S3dHit, S3dRule, S3dRuleView } from './types';

const EQUIPMENT: S3dRule['routes'] = ['equipment'];

function scopedObjects(view: S3dRuleView, data: PlantDataModel): PlantObject[] {
  return data.objectOrder.flatMap((id) => {
    const object = data.objects[id];
    return object !== undefined && inScope(view.scope, id) ? [object] : [];
  });
}

/** True when the hierarchy node, or one above it, has a `hierarchy` row (by `S1/P1/U10` path, then by code). */
function nodeMapped(view: S3dRuleView, data: PlantDataModel, hierarchyId: string): boolean {
  return ancestry(data, hierarchyId).some(
    (node) =>
      lookupRow(view.s3d, 'hierarchy', { llullNode: pathOf(data, node.id) }) !== null ||
      lookupRow(view.s3d, 'hierarchy', { llullNode: node.code }) !== null,
  );
}

const isEquipmentObject = (view: S3dRuleView, object: PlantObject): boolean =>
  object.target.kind === 'buildingElement' && view.doc.building?.elements[object.target.id]?.category === 'equipment';

function hierarchyUnmappedHits(view: S3dRuleView): S3dHit[] {
  const data = getPlantData(view.doc);
  const hits: S3dHit[] = [];
  const classified = new Set<string>();
  for (const object of scopedObjects(view, data)) {
    if (object.target.kind === 'buildingElement') classified.add(object.target.id);
    if (!nodeMapped(view, data, object.hierarchyId))
      hits.push({
        ids: [object.id],
        paths: [`${object.tag}.hierarchy`],
        message: `${object.tag} sits at hierarchy node ${pathOf(data, object.hierarchyId) || object.hierarchyId}, which has no hierarchy row`,
      });
  }
  for (const element of equipmentOf(view.doc, view.scope))
    if (!classified.has(element.id))
      hits.push({
        ids: [element.id],
        paths: [`${element.mark}.hierarchy`],
        message: `equipment ${element.mark} has no plant object, so no hierarchy node and no S3D system path`,
        fixHint: 'assign_plant_object to a hierarchy node, then add a hierarchy row for the node',
      });
  return hits;
}

function hierarchyDepthHits(view: S3dRuleView): S3dHit[] {
  const data = getPlantData(view.doc);
  return scopedObjects(view, data).flatMap((object) => {
    const kind = data.hierarchy[object.hierarchyId]?.kind;
    return isEquipmentObject(view, object) && (kind === 'site' || kind === 'plant' || kind === 'area')
      ? [
          {
            ids: [object.id],
            paths: [`${object.tag}.hierarchy`],
            message: `equipment ${object.tag} is placed at ${kind} level, above unit level`,
          },
        ]
      : [];
  });
}

function duplicateTagHits(view: S3dRuleView): S3dHit[] {
  const data = getPlantData(view.doc);
  return duplicateTags(data, objectRegistry(data))
    .filter((group) => group.ids.some((id) => inScope(view.scope, id)))
    .map((group) => ({
      ids: group.ids,
      paths: [`${group.tag}.tag`],
      message: `tag ${group.tag} is held by ${group.ids.length} objects`,
      sourceCode: 'DAT_TAG_DUPLICATE',
    }));
}

function plantCheckHits(view: S3dRuleView): S3dHit[] {
  const objects = view.scope === undefined ? {} : { objects: view.scope };
  return checkFindings(view.doc, objects)
    .filter((finding) => finding.severity === 'fail' && finding.code !== 'DAT_TAG_DUPLICATE')
    .map((finding) => ({
      ids: finding.ids,
      paths: finding.paths,
      message: finding.message,
      fixHint: finding.remediation,
      sourceCode: finding.code,
    }));
}

function unverifiedValueHits(view: S3dRuleView): S3dHit[] {
  const data = getPlantData(view.doc);
  return scopedObjects(view, data).flatMap((object) => {
    const names = unverifiedProperties(object);
    return names.length === 0
      ? []
      : [
          {
            ids: [object.id],
            paths: names.map((name) => `${object.tag}.${name}`),
            message: `${object.tag} has ${names.length} unverified property value(s): ${names.slice(0, 5).join(', ')}`,
          },
        ];
  });
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};

/** Manifest keys the target hand-over needs (TECHNICAL_SPEC §5.11); a file entry needs `name` and `sha256`. */
function manifestHits(view: S3dRuleView): S3dHit[] {
  const file = (view.written ?? []).find((candidate) => candidate.name === 'manifest.json');
  if (file === undefined) return [];
  const manifest = parseJson(file.content);
  if (!isRecord(manifest)) return [{ ids: [file.name], paths: [file.name], message: 'manifest.json is not a JSON object' }];
  const missing = ['units', 'coordinateSystem', 'conventions', 'files'].filter((key) => manifest[key] === undefined);
  const units = manifest['units'];
  if (isRecord(units) && units['npdSystem'] === undefined) missing.push('units.npdSystem');
  const files = manifest['files'];
  const unhashed = Array.isArray(files)
    ? files.filter((entry) => !isRecord(entry) || typeof entry['sha256'] !== 'string' || typeof entry['name'] !== 'string').length
    : 0;
  return [
    ...(missing.length > 0
      ? [{ ids: [file.name], paths: missing.map((key) => `manifest.${key}`), message: `manifest.json lacks ${missing.join(', ')}` }]
      : []),
    ...(unhashed > 0
      ? [
          {
            ids: [file.name],
            paths: ['manifest.files'],
            message: `${unhashed} manifest file entr${unhashed === 1 ? 'y has' : 'ies have'} no name or sha256`,
          },
        ]
      : []),
  ];
}

function deletedHits(view: S3dRuleView): S3dHit[] {
  const changes = (view.written ?? []).find((candidate) => candidate.name === 'changes.csv');
  const deleted = isRecord(changes?.meta) && Array.isArray(changes.meta['deleted']) ? changes.meta['deleted'].map(String) : [];
  return deleted.length === 0
    ? []
    : [
        {
          ids: deleted,
          paths: ['changes.csv'],
          message: `${deleted.length} object(s) were deleted since the previous package: ${deleted.slice(0, 5).join(', ')}`,
        },
      ];
}

const registerHits = (view: S3dRuleView): S3dHit[] => {
  const registers = (view.written ?? []).filter((file) => file.name.startsWith('registers/'));
  return registers.length === 0
    ? []
    : [
        {
          ids: registers.map((file) => file.name),
          message: 'the CFIHOS-like register is unverified: its class ids come from the project, not from a CFIHOS release',
        },
      ];
};

export const DAT_RULES: readonly S3dRule[] = [
  defineRule({
    id: 'S3D-DAT-01',
    code: 'S3D_DAT_HIERARCHY_UNMAPPED',
    routes: EQUIPMENT,
    layer: 'L3',
    severity: 'error',
    grade: 'L',
    sources: ['S53'],
    fixHint:
      'import_s3d_mapping table hierarchy with a row for the node (llullNode = code or S1/P1/U10 path, s3dSystemPath = Plant\\Area\\Unit)',
    check: hierarchyUnmappedHits,
  }),
  defineRule({
    id: 'S3D-DAT-02',
    code: 'S3D_DAT_HIERARCHY_DEPTH',
    routes: EQUIPMENT,
    layer: 'L2',
    severity: 'warning',
    grade: 'C',
    sources: ['S53'],
    fixHint: 'assign the equipment to a unit-level (or system) hierarchy node',
    check: hierarchyDepthHits,
  }),
  defineRule({
    id: 'S3D-DAT-03',
    code: 'S3D_DAT_TAG_DUPLICATE',
    routes: EQUIPMENT,
    layer: 'L1',
    severity: 'error',
    grade: 'L',
    sources: ['S48'],
    fixHint: 'rename one of the objects (retag, set_plant_properties) so the tag is unique within the plant',
    check: duplicateTagHits,
  }),
  defineRule({
    id: 'S3D-DAT-04',
    code: 'S3D_DAT_CHECK_FAILED',
    routes: EQUIPMENT,
    layer: 'L1',
    severity: 'error',
    grade: 'L',
    fixHint: 'fix the finding named in sourceCode (check_plant_data lists them with remediation)',
    check: plantCheckHits,
  }),
  defineRule({
    id: 'S3D-DAT-05',
    code: 'S3D_DAT_UNVERIFIED',
    routes: EQUIPMENT,
    layer: 'L1',
    severity: 'warning',
    grade: 'L',
    fixHint: 'verify the values against their source and set them again without the unverified flag',
    check: unverifiedValueHits,
  }),
  defineRule({
    id: 'S3D-DAT-06',
    code: 'S3D_MANIFEST_INCOMPLETE',
    routes: EQUIPMENT,
    layer: 'L0',
    severity: 'error',
    grade: 'L',
    fixHint: 'report a writer bug: the manifest must hold units, coordinateSystem, conventions and files with sha256',
    check: manifestHits,
  }),
  defineRule({
    id: 'S3D-DAT-07',
    code: 'S3D_DAT_CFIHOS_UNVERIFIED',
    routes: EQUIPMENT,
    layer: 'meta',
    severity: 'info',
    grade: 'C',
    sources: ['S51'],
    fixHint: 'treat the register as a draft until the owner confirms the class mapping',
    check: registerHits,
  }),
  defineRule({
    id: 'S3D-DAT-08',
    code: 'S3D_DAT_DELETED',
    routes: EQUIPMENT,
    layer: 'L1',
    severity: 'info',
    grade: 'C',
    sources: ['S42'],
    fixHint: 'list the deleted keys in the hand-over: Import Structure does not remove them',
    check: deletedHits,
  }),
];
