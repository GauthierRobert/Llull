/**
 * Load-time validation of `plant.data` (the plugin's `DocumentExtension.validate`, plant 08 DAT §3): structure first, then references,
 * then the semantic invariants (class resolution, tags unique per scope; a tag that drifted from its format is a `check_plant_data` finding, not a load error). A file breaking one is refused.
 * An orphan (a deleted model element) is NOT an error: `check_plant_data` reports it.
 */

import { isRecord } from '@lib/isRecord';
import { resolveClass } from './classes';
import { ifcMappingProblem } from './ifcMapping';
import { kindRank } from './hierarchy';
import {
  DEFINITION_KINDS,
  DELIVERABLE_STATUSES,
  EXTERNAL_SCHEMES,
  HIERARCHY_KINDS,
  HUMAN_GATED_STATUSES,
  type PlantDataModel,
} from './model';
import { definitionProblem } from './properties';
import { parseTagFormat } from './tagFormat';
import { filterStoreErrors } from './filters/validate';
import { selectListErrors } from './selectLists';
import { objectErrors, isScalar, orderErrors } from './validateObjects';

const TAG_SCOPES = ['plant', 'site', 'project'];

function settingsErrors(raw: unknown): string[] {
  if (!isRecord(raw)) return ['plant.data.settings must be an object'];
  const errors: string[] = [];
  if (typeof raw['batteryLimitPattern'] !== 'string') errors.push('plant.data.settings.batteryLimitPattern must be a string');
  else
    try {
      new RegExp(raw['batteryLimitPattern']);
    } catch {
      errors.push('plant.data.settings.batteryLimitPattern must be a regular expression');
    }
  if (!TAG_SCOPES.includes(String(raw['defaultTagScope'])))
    errors.push('plant.data.settings.defaultTagScope must be plant, site or project');
  return errors;
}

function hierarchyErrors(raw: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const nodes = raw['hierarchy'];
  if (!isRecord(nodes)) return ['plant.data.hierarchy must be an object'];
  const siblings = new Set<string>();
  for (const [key, node] of Object.entries(nodes)) {
    const path = `plant.data.hierarchy.${key}`;
    if (!isRecord(node)) {
      errors.push(`${path} must be an object`);
      continue;
    }
    if (node['id'] !== key) errors.push(`${path}.id must equal its key`);
    if (typeof node['code'] !== 'string' || node['code'] === '') errors.push(`${path}.code must be a non-empty string`);
    if (typeof node['name'] !== 'string') errors.push(`${path}.name must be a string`);
    const kind = node['kind'];
    if (typeof kind !== 'string' || !(HIERARCHY_KINDS as readonly string[]).includes(kind))
      errors.push(`${path}.kind must be one of ${HIERARCHY_KINDS.join(', ')}`);
    if (!isRecord(node['properties']) || !Object.values(node['properties']).every(isScalar))
      errors.push(`${path}.properties must map names to text, numbers, booleans or null`);
    const parentId = node['parentId'];
    if (parentId === null) {
      if (kind !== 'site') errors.push(`${path}: only a site has no parent`);
    } else if (typeof parentId !== 'string' || !isRecord(nodes[parentId])) errors.push(`${path}.parentId must name a node`);
    else {
      const parent = nodes[parentId] as Record<string, unknown>;
      if (
        typeof kind === 'string' &&
        typeof parent['kind'] === 'string' &&
        (HIERARCHY_KINDS as readonly string[]).includes(parent['kind']) &&
        (HIERARCHY_KINDS as readonly string[]).includes(kind)
      ) {
        if (kindRank(kind as (typeof HIERARCHY_KINDS)[number]) <= kindRank(parent['kind'] as (typeof HIERARCHY_KINDS)[number]))
          errors.push(`${path}: a ${kind} cannot be below a ${String(parent['kind'])} (site > plant > area > unit > system)`);
      }
    }
    const siblingKey = `${String(parentId)}|${String(node['code'])}`;
    if (siblings.has(siblingKey)) errors.push(`${path}.code ${String(node['code'])} is used twice under one parent`);
    siblings.add(siblingKey);
  }
  return [...errors, ...orderErrors(raw['hierarchyOrder'], nodes, 'plant.data.hierarchyOrder')];
}

function classShapeErrors(key: string, cls: Record<string, unknown>): string[] {
  const path = `plant.data.classes.${key}`;
  const errors: string[] = [];
  if (cls['name'] !== key) errors.push(`${path}.name must equal its key`);
  if (cls['parent'] !== null && typeof cls['parent'] !== 'string') errors.push(`${path}.parent must be a class name or null`);
  if (typeof cls['abstract'] !== 'boolean') errors.push(`${path}.abstract must be a boolean`);
  if (cls['source'] !== 'library' && cls['source'] !== 'project') errors.push(`${path}.source must be library or project`);
  for (const field of ['classCode', 'tagFormat'])
    if (cls[field] !== undefined && typeof cls[field] !== 'string') errors.push(`${path}.${field} must be a string`);
  if (typeof cls['tagFormat'] === 'string') {
    const parsed = parseTagFormat(cls['tagFormat']);
    if (!parsed.ok) errors.push(`${path}.tagFormat: ${parsed.problem}`);
  }
  if (cls['tagScope'] !== undefined && !TAG_SCOPES.includes(String(cls['tagScope'])))
    errors.push(`${path}.tagScope must be plant, site or project`);
  const properties = cls['properties'];
  if (!Array.isArray(properties)) errors.push(`${path}.properties must be an array`);
  else
    properties.forEach((definition, index) => {
      if (
        !isRecord(definition) ||
        typeof definition['name'] !== 'string' ||
        typeof definition['displayName'] !== 'string' ||
        typeof definition['type'] !== 'string'
      )
        errors.push(`${path}.properties[${index}] must be { name, displayName, type, ... }`);
      else {
        const problem = definitionProblem(definition as unknown as Parameters<typeof definitionProblem>[0]);
        if (problem !== null) errors.push(`${path}.properties[${index}]: ${problem}`);
      }
    });
  const ifc = cls['ifc'];
  if (ifc !== undefined) {
    if (
      !isRecord(ifc) ||
      typeof ifc['entity'] !== 'string' ||
      (ifc['predefinedType'] !== undefined && typeof ifc['predefinedType'] !== 'string') ||
      (ifc['objectType'] !== undefined && typeof ifc['objectType'] !== 'string')
    )
      errors.push(`${path}.ifc must be { entity: string, predefinedType?: string, objectType?: string }`);
    else {
      const problem = ifcMappingProblem(ifc as unknown as Parameters<typeof ifcMappingProblem>[0]);
      if (problem !== null) errors.push(`${path}.ifc: ${problem}`);
    }
  }
  const external = cls['externalIds'];
  if (external !== undefined) {
    const schemes = new Set<string>();
    if (
      !Array.isArray(external) ||
      !external.every(
        (entry) =>
          isRecord(entry) &&
          (EXTERNAL_SCHEMES as readonly string[]).includes(String(entry['scheme'])) &&
          typeof entry['id'] === 'string' &&
          entry['id'] !== '' &&
          !schemes.has(String(entry['scheme'])) &&
          schemes.add(String(entry['scheme'])),
      )
    )
      errors.push(`${path}.externalIds must be an array of { scheme, id }, one per scheme`);
  }
  return errors;
}

function classErrors(raw: Record<string, unknown>): string[] {
  const classes = raw['classes'];
  if (!isRecord(classes)) return ['plant.data.classes must be an object'];
  const errors = Object.entries(classes).flatMap(([key, cls]) =>
    isRecord(cls) ? classShapeErrors(key, cls) : [`plant.data.classes.${key} must be an object`],
  );
  return [...errors, ...orderErrors(raw['classOrder'], classes, 'plant.data.classOrder')];
}

const isTextList = (value: unknown): boolean => Array.isArray(value) && value.every((entry) => typeof entry === 'string');

/** Saved report definitions (optional): the shape plant_report relies on. */
function reportErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!isRecord(raw)) return ['plant.data.reports must be an object'];
  const errors: string[] = [];
  for (const [key, definition] of Object.entries(raw)) {
    const path = `plant.data.reports.${key}`;
    if (!isRecord(definition)) {
      errors.push(`${path} must be an object`);
      continue;
    }
    if (definition['id'] !== key) errors.push(`${path}.id must equal its key`);
    if (!(DEFINITION_KINDS as readonly string[]).includes(String(definition['kind'])))
      errors.push(`${path}.kind must be one of ${DEFINITION_KINDS.join(', ')}`);
    for (const field of ['columns', 'sort', 'groupBy'])
      if (definition[field] !== undefined && !isTextList(definition[field])) errors.push(`${path}.${field} must be an array of names`);
    if (definition['hierarchy'] !== undefined && typeof definition['hierarchy'] !== 'string')
      errors.push(`${path}.hierarchy must be a string`);
    if (definition['filter'] !== undefined && (!isRecord(definition['filter']) || !Object.values(definition['filter']).every(isScalar)))
      errors.push(`${path}.filter must map column names to text, numbers, booleans or null`);
    const computed = definition['computed'];
    if (computed !== undefined)
      if (
        !Array.isArray(computed) ||
        !computed.every(
          (entry) =>
            isRecord(entry) &&
            typeof entry['name'] === 'string' &&
            typeof entry['displayName'] === 'string' &&
            typeof entry['expression'] === 'string' &&
            (entry['unit'] === null || typeof entry['unit'] === 'string'),
        )
      )
        errors.push(`${path}.computed must be an array of { name, displayName, expression, unit }`);
  }
  return errors;
}

/** Deliverable revisions (optional): the shape set_deliverable_status relies on, one step list per revision, a known status in each step. */
function deliverableErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!isRecord(raw)) return ['plant.data.deliverables must be an object'];
  const errors: string[] = [];
  for (const [key, deliverable] of Object.entries(raw)) {
    const path = `plant.data.deliverables.${key}`;
    if (!isRecord(deliverable) || deliverable['id'] !== key || !Array.isArray(deliverable['revisions'])) {
      errors.push(`${path} must be { id (its key), revisions[] }`);
      continue;
    }
    const labels = new Set<string>();
    deliverable['revisions'].forEach((revision: unknown, index) => {
      const at = `${path}.revisions[${index}]`;
      if (!isRecord(revision) || typeof revision['label'] !== 'string' || revision['label'] === '' || !Array.isArray(revision['steps'])) {
        errors.push(`${at} must be { label, hierarchyId?, steps[] }`);
        return;
      }
      if (labels.has(revision['label'])) errors.push(`${at}.label ${revision['label']} is used twice`);
      labels.add(revision['label']);
      if (revision['hierarchyId'] !== undefined && typeof revision['hierarchyId'] !== 'string')
        errors.push(`${at}.hierarchyId must be a string`);
      if (revision['steps'].length === 0) errors.push(`${at}.steps must not be empty`);
      revision['steps'].forEach((step: unknown, stepIndex) => {
        const stepAt = `${at}.steps[${stepIndex}]`;
        if (
          !isRecord(step) ||
          !(DELIVERABLE_STATUSES as readonly string[]).includes(String(step['status'])) ||
          typeof step['contentSha256'] !== 'string' ||
          !/^[0-9a-f]{64}$/.test(step['contentSha256']) ||
          typeof step['at'] !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(step['at']) ||
          (step['signer'] !== undefined && typeof step['signer'] !== 'string') ||
          (step['payloadSha256'] !== undefined && !/^[0-9a-f]{64}$/.test(String(step['payloadSha256']))) ||
          (step['signatureId'] !== undefined && typeof step['signatureId'] !== 'string') ||
          ((HUMAN_GATED_STATUSES as readonly string[]).includes(String(step['status'])) &&
            (typeof step['signer'] !== 'string' || typeof step['signatureId'] !== 'string' || typeof step['payloadSha256'] !== 'string'))
        )
          errors.push(
            `${stepAt} must be { status, contentSha256 (64 hex), at (ISO UTC), signer, signatureId and payloadSha256 for a signed status }`,
          );
      });
    });
  }
  return errors;
}

/** Problems of a raw `plant.data` (empty = valid or absent). */
export function plantDataErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!isRecord(raw)) return ['plant.data must be an object'];
  if (raw['version'] !== 1) return ['plant.data.version must be 1'];
  const structural = [...settingsErrors(raw['settings']), ...hierarchyErrors(raw), ...classErrors(raw)];
  const reports = [...reportErrors(raw['reports']), ...deliverableErrors(raw['deliverables']), ...selectListErrors(raw['selectLists'])];
  if (structural.length > 0 || reports.length > 0) return [...structural, ...reports];
  const data = raw as unknown as PlantDataModel;
  const resolution = data.classOrder.flatMap((name) => {
    const resolved = resolveClass(data, name);
    return resolved.ok ? [] : [`plant.data.classes.${name}: ${resolved.message}`];
  });
  if (resolution.length > 0) return resolution;
  const objectProblems = objectErrors(raw, data);
  return objectProblems.length > 0 ? objectProblems : filterStoreErrors(raw['objectFilters'], new Set(data.objectOrder));
}
