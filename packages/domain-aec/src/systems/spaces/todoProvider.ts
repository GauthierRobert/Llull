/** To Do List providers of the space checks (FR-S3P-27): `check_spaces` and `check_hazardous_areas` findings, active only when the document has spaces. */

import type { TodoProvider } from '../coordination/todoProviders';
import type { ProviderFinding } from '../coordination/todo/types';
import { hazardFindings, spaceFindings, type SpaceFinding } from './findings';

const rows = (findings: readonly SpaceFinding[]): ProviderFinding[] =>
  findings.map((finding) => ({
    code: finding.code,
    severity: finding.severity,
    state: finding.code === 'SPC_HOST_MISSING' ? 'inconsistent' : finding.severity,
    objectIds: [finding.spaceId, ...finding.objectIds],
    message: finding.message,
    fixCommand:
      finding.code === 'SPC_HOST_MISSING'
        ? 'delete_space'
        : finding.code === 'SPC_HAZARD_RATING'
          ? 'set_ex_rating'
          : 'move_building_element',
  }));

export const spacesTodoProviders: readonly TodoProvider[] = [
  {
    name: 'check_spaces',
    discipline: 'spaces',
    collect: (doc) => (doc.units !== 'mm' || doc.systems?.spaces === undefined ? [] : rows(spaceFindings(doc))),
  },
  {
    name: 'check_hazardous_areas',
    discipline: 'spaces',
    collect: (doc) => (doc.units !== 'mm' || doc.systems?.spaces === undefined ? [] : rows(hazardFindings(doc))),
  },
];
