import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { refuseS3d } from '../codes';
import { getS3d } from '../model';
import { profileHash, tablesHash } from '../profileMerge';
import { ALL_S3D_RULES } from '../rules/catalog';
import { collectFindings, countFindings, sortedPage, statusOf } from '../rules/engine';
import { S3D_ROUTES, type S3dFinding, type S3dLayer, type S3dRoute } from '../rules/types';
import { routeCounts, routesPresent, ruleViewOf, scopeOfNode } from '../views/objects';

const NAME = 'check_s3d_export';
const SEVERITY_RANK = { info: 0, warning: 1, error: 2 } as const;
const DEFAULT_LIMIT = 200;
const FIRST_PAGE_OFFSET = 0;
const CHECK_LAYERS = ['L0', 'L1', 'L2', 'L3'] as const;

const byRoute = (
  findings: readonly S3dFinding[],
  routes: readonly S3dRoute[],
): Record<string, { error: number; warning: number; info: number }> => {
  const counts = Object.fromEntries(routes.map((route) => [route, { error: 0, warning: 0, info: 0 }]));
  for (const finding of findings)
    for (const route of finding.routes) {
      const count = counts[route];
      if (count !== undefined) count[finding.severity] += 1;
    }
  return counts;
};

/**
 * @affects none (read-only query of the S3D slice, doc.building, doc.plant.*)
 * @invariant the same rule list the S3D exports run (L0-L3 pre-write); rules run on the chosen routes and layers only; status fail on any error, warn on any warning, else pass; findings sorted by severity, route, rule id, natural id; overridden severities reported as S3D-GEN-15
 * @failure no S3D profile -> S3D_PROFILE_MISSING; unknown hierarchy scope -> DAT_HIERARCHY_UNKNOWN; no object for any requested route -> S3D_ROUTE_EMPTY; document unchanged
 */
export const checkS3dExport = defineCommand({
  name: NAME,
  description:
    'Check whether the model can go to Smart 3D (Octave Forte 3D), read-only: runs the S3D rule catalogue over the chosen routes and returns findings with rule id (S3D-<AREA>-nn), stable code, severity ' +
    '(error / warning / info), layer (L0 syntax of written text, L1 model integrity, L2 target profile, L3 mapping completeness, L4 re-parse self-check; L0 and L4 only run inside an export), object ids, paths, message, fix hint and ' +
    'evidence grade (L = decided by llull data, A / B / C = source evidence; a grade C message says so). Routes: reference (IFC4), steel (CIS/2, SDNF), piping (PCF), equipment (sheets, nozzles, STEP), pid (P&ID <-> 3D tags); ' +
    'default = the routes that have objects. `scope` = a hierarchy node (code, S1/P1/U10 path or id) restricts the check to the objects assigned under it. Layers default L1-L3; minSeverity filters the listing only (status and counts use all findings); ' +
    'limit (default 200) / offset page findings. Returns data = { status pass | warn | fail, counts { error, warning, info }, byRoute, findings [{ ruleId, code, severity, layer, grade, routes, ids, paths, message, fixHint, sourceCode? }], ' +
    'total, returned, profileHash, tablesHash, rulesRun, routes }. An export (export_s3d_package, export_cis2 ...) refuses with S3D_EXPORT_BLOCKED while errors remain; fix them or import the missing mapping rows (import_s3d_mapping). ' +
    'Refusals: S3D_PROFILE_MISSING (set_s3d_profile first), DAT_HIERARCHY_UNKNOWN, S3D_ROUTE_EMPTY.',
  annotations: { readOnly: true, idempotent: true },
  params: z.object({
    routes: z
      .array(z.enum(S3D_ROUTES))
      .max(5)
      .optional()
      .describe('Routes to check: reference, steel, piping, equipment, pid. Default: every route that has objects.'),
    scope: z.string().optional().describe('Hierarchy node (code, S1/P1/U10 path or id): only objects assigned under it are checked.'),
    layers: z
      .array(z.enum(CHECK_LAYERS))
      .max(4)
      .optional()
      .describe('Layers to run (L0-L3, default L1, L2, L3). L4 needs a written file and runs only inside exports.'),
    minSeverity: z
      .enum(['info', 'warning', 'error'])
      .optional()
      .describe('Lowest severity listed in findings (default info = all). Counts and status always use all findings.'),
    limit: z.number().int().min(1).max(5000).optional().describe('Findings returned per call (default 200).'),
    offset: z.number().int().min(0).optional().describe('Findings skipped before the page (default 0).'),
  }),
  run: (doc, params): CommandResult => {
    const s3d = getS3d(doc);
    if (s3d === null)
      return refuseS3d(doc, NAME, 'S3D_PROFILE_MISSING', 'no S3D profile is set in the document', [], ['plant.s3d.profile']);
    let scope: ReadonlySet<string> | undefined;
    if (params.scope !== undefined) {
      const found = scopeOfNode(doc, params.scope);
      if (found === null)
        return refuseS3d(doc, NAME, 'DAT_HIERARCHY_UNKNOWN', `no (or an ambiguous) hierarchy node "${params.scope}"`, [], ['scope']);
      scope = found;
    }
    const counts = routeCounts(doc, scope);
    const present = routesPresent(counts);
    const routes = params.routes === undefined ? present : S3D_ROUTES.filter((route) => params.routes?.includes(route));
    if (!routes.some((route) => counts[route] > 0))
      return refuseS3d(
        doc,
        NAME,
        'S3D_ROUTE_EMPTY',
        `no object for ${params.routes === undefined ? 'any route' : `the route(s) ${routes.join(', ')}`}${params.scope === undefined ? '' : ` under ${params.scope}`}`,
        [],
        ['routes'],
      );
    const layers: readonly S3dLayer[] = params.layers ?? ['L1', 'L2', 'L3'];
    const ranRules = ALL_S3D_RULES.filter(
      (rule) => rule.routes.some((route) => routes.includes(route)) && (rule.layer === 'meta' || layers.includes(rule.layer)),
    );
    const all = collectFindings(ALL_S3D_RULES, ruleViewOf(doc, routes, scope), { layers: [...layers, 'meta'] });
    const status = statusOf(all);
    const total = countFindings(all);
    const listed = all.filter((finding) => SEVERITY_RANK[finding.severity] >= SEVERITY_RANK[params.minSeverity ?? 'info']);
    const page = sortedPage(listed, params.offset ?? FIRST_PAGE_OFFSET, params.limit ?? DEFAULT_LIMIT);
    const first = sortedPage(all, 0, 1)[0];
    return report(
      doc,
      `${NAME}: ${status} - ${total.error} error, ${total.warning} warning, ${total.info} info over ${routes.join(', ')} (${ranRules.length} rules)${first === undefined ? '' : `; first: ${first.ruleId} ${first.code}`}.`,
      {
        status,
        counts: total,
        byRoute: byRoute(all, routes),
        findings: page,
        total: listed.length,
        returned: page.length,
        profileHash: profileHash(s3d.profile),
        tablesHash: tablesHash(s3d),
        rulesRun: ranRules.length,
        routes,
      },
    );
  },
});
