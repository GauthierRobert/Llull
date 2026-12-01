import { confirmExportControlled, defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { exportRefusal, report } from '@core/commands/noop';
import { sha256Hex } from '@lib/sha256';
import { refuseS3d } from '../../interop/s3d/codes';
import { s3dProfileView } from '../../interop/s3d/view';
import { buildGraph, selectRuns } from '../../piping/graph';
import { getPiping, refuse } from '../../piping/model';
import { isoIssue, refuseIso } from '../codes';
import { splitComponents } from '../fieldWelds';
import { networkOpenEnds } from '../joints';
import { legacyLines, legacyNetwork } from '../legacyNetwork';
import { fieldWeldsOf } from '../lineNetwork';
import type { IsoIssue, PcfLineData, PcfUnit, PcfUnits, PipingNetwork } from '../model';
import { GENERATED_UNITS, dataOfNetwork, missingSkeyIds, networkOf, summarise } from '../pcf/pcfMap';
import { s3dUnits } from '../pcf/pcfS3d';
import { type S3dPcfFile, type S3dPcfOptions, type S3dPcfSource, s3dPcfStage } from '../pcf/pcfS3dExport';
import { writePcfText } from '../pcf/pcfWrite';
import { routeNetwork, type RouteNetwork } from '../routeNetwork';
import { getFabrication } from '../state';
import { stressAttributesOf, withStressAttributes } from '../stressAttributes';
import { SUPPORT_NAME, SUPPORT_TYPE, insertSupports, lineSupports } from '../supports';

const OWNER = { route: 'routed line', pcf: 'imported line', legacy: 'legacy pipe line' } as const;

interface Entry {
  readonly kind: 'route' | 'pcf' | 'legacy';
  readonly id: string;
  /** The PIPELINE-REFERENCE and file name. */
  readonly key: string;
}

/** The file name stem of a line: characters outside letters, digits, `.`, `_`, `-` become `_`. */
const fileStem = (key: string): string => key.replace(/[^A-Za-z0-9._-]/g, '_');

const ALL = (unit: PcfUnit): PcfUnits => ({ bore: unit, coords: unit, boltDia: unit, boltLength: unit });

/** The units a line is written in: the `units` param for every field, else the ones a stored line was read in, else mm. */
function effectiveUnits(source: Source, requested: 'mm' | 'inch' | undefined): PcfUnits {
  if (requested !== undefined) return ALL(requested === 'inch' ? 'INCH' : 'MM');
  return source.network.source === 'pcf' ? source.data.units : GENERATED_UNITS;
}

/** Unknown attributes known to carry no length: the valve spindle direction (a compass word) and bare flags. Every other one may hold a length (COMPONENT-ATTRIBUTEn, bolt sizes ...). */
const NON_LENGTH_EXTRA = new Set(['SPINDLE-DIRECTION']);
const carriesLength = (key: string, value: string): boolean => value !== '' && !NON_LENGTH_EXTRA.has(key);

/** An imported line with verbatim content that may carry lengths (unknown records, length-bearing extra attributes) cannot change a unit it declared. */
function unitsConflict(source: Source, units: PcfUnits): boolean {
  const data = source.data;
  const verbatim =
    data.unknownRecords.length > 0 ||
    data.components.some((component) => Object.entries(component.extra ?? {}).some(([key, value]) => carriesLength(key, value)));
  const declared = data.units;
  const changed =
    declared.bore !== units.bore ||
    declared.coords !== units.coords ||
    (declared.boltDia !== undefined && declared.boltDia !== units.boltDia) ||
    (declared.boltLength !== undefined && declared.boltLength !== units.boltLength);
  return source.network.source === 'pcf' && verbatim && changed;
}

interface Source {
  readonly network: PipingNetwork;
  readonly data: PcfLineData;
  readonly route?: RouteNetwork;
}

interface BuiltSource {
  readonly entry: Entry;
  readonly source: Source;
}

type GraphRuns = ReturnType<typeof selectRuns>['graphRuns'];

/** The lines the S3D stage maps: data, the file stem and the llull catalogue key of each routed part. */
function s3dSources(built: readonly BuiltSource[], graphRuns: GraphRuns): S3dPcfSource[] {
  return built.map(({ entry, source }) => ({
    data: source.data,
    id: entry.id,
    stem: source.data.lineId.replace(/[^A-Za-z0-9._-]/g, '_'),
    catalogueKeys: new Map(
      graphRuns
        .filter((run) => entry.kind === 'route' && run.lineId === entry.id)
        .flatMap((run) => run.derivation.parts.map((part): [string, string] => [part.id, part.catalogueKey])),
    ),
  }));
}

function s3dOptions(
  params: {
    readonly includeMaterials?: boolean | undefined;
    readonly force?: boolean | undefined;
    readonly forceReason?: string | undefined;
    readonly confirmExportControlled?: unknown;
  },
  wanted: readonly Entry[],
  stressModelUsed: boolean,
): S3dPcfOptions {
  return {
    includeMaterials: params.includeMaterials ?? true,
    force: params.force,
    forceReason: params.forceReason,
    stressModelUsed,
    scope: new Set(wanted.flatMap((entry) => [entry.id, entry.key])),
    confirm: params.confirmExportControlled,
  };
}

/** The result fields an S3D file adds: the hand-off flag, the mapping facts, the sidecar, the findings of the file and the L4 self-check. */
function s3dFileFields(out: S3dPcfFile | undefined): Record<string, unknown> {
  return out === undefined
    ? {}
    : {
        handoff: true,
        s3d: {
          spec: out.line.spec,
          boreValues: out.line.boreValues,
          itemCodeCoverage: out.line.itemCodeCoverage,
          sidecar: out.line.sidecar,
          findings: out.findings,
        },
        selfCheck: out.selfCheck,
      };
}

/**
 * @affects none (query: returns the same document; the PCF text is in `data.files[].content`)
 * @invariant one PCF per line, byte-deterministic for the same document; components in flow order (run order then route order for a routed line) with 1-based identifiers;
 *   SKEYs only where confirmed; a legacy pipe gets derived long-radius elbows (flagged); an imported line is written back from its stored data
 * @invariant profile s3d: the line as the S3D tables map it (spec, nominal bore, ITEM-CODE on all or none, SKEY, plant offset), plus the sidecar and the re-parse self-check; without profile the output is unchanged
 * @failure profile s3d without a profile -> S3D_PROFILE_MISSING, error findings -> S3D_EXPORT_BLOCKED (force + forceReason), L0 / L4 error -> S3D_SELFCHECK_FAILED; unknown stressModelId or one without operating conditions -> ISO_PARAM_INVALID; unknown line -> ISO_LINE_NOT_FOUND; nothing to export (or a routed line without a run) -> ISO_NO_PIPING; a run that no longer derives -> its RTE_* code (nothing is exported);
 *   strictSkey with a component lacking a SKEY -> ISO_SKEY_MISSING; export-controlled materials without confirmation -> MAT_EXPORT_CONTROLLED
 */
export const exportPcf = defineCommand({
  name: 'export_pcf',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Export pipe lines as PCF (Piping Component File, ISOGEN / Alias format) for isometric and fabrication tools: one file per pipe line with its line number as PIPELINE-REFERENCE, PIPING-SPEC, ' +
    'INSULATION-SPEC / TRACING-SPEC when set, and one record per component in flow order: PIPE, ELBOW (BEND for a pipe bend), TEE, OLET, REDUCER-CONCENTRIC / REDUCER-ECCENTRIC, FLANGE, GASKET, BOLT, VALVE, ' +
    'CAP with END-POINT x y z bore endType (0.1 mm, or 4 decimals in inches), CENTRE-POINT for elbows, bends and tees, BRANCH1-POINT for tees and olets, COMPONENT-IDENTIFIER 1..n, ' +
    'UNIQUE-COMPONENT-IDENTIFIER (the llull part id, e.g. run-4.1/pipe-2), ITEM-CODE and a MATERIALS block. Three kinds of line are exported: routed lines (create_pipeline + route_pipe), ' +
    'lines imported with import_pcf (written back from the stored data, unknown records included) and legacy pipes (add_pipe_run: elbows are derived at every interior point from the long-radius B16.9 ' +
    'centre-to-end, flagged in data.files[].warnings as ISO_LEGACY_FITTINGS_DERIVED, and the line ends are ISO_OPEN_END warnings). SKEY is written only where the isometric key is confirmed ' +
    '(elbow butt weld ELBW / socket weld ELSW, tee TEBW, weld neck flange FLWN, eccentric reducer REBW); other components are written without one and listed in data.files[].missingSkey - add the key ' +
    'in your isometric tool, or pass strictSkey to refuse instead. A stub-in has no PCF component (listed in skipped). Field welds added with add_field_weld are written as WELD records (SKEY WS / WF, ERECTION-ITEM) between the two pipe pieces. With includeSupports the pipe supports of a routed or legacy line (add_pipe_support) are written as SUPPORT records after the pipe they lie on: CO-ORDS on the centreline, UNIQUE-COMPONENT-IDENTIFIER the support id, SUPPORT-NAME the mark and SUPPORT-TYPE SHOE / GUIDE / ANCHOR / HANGER (these two attributes are not in the confirmed PCF subset; no SKEY is invented); an imported line always writes the SUPPORT records it holds. ' +
    'Give lineIds (a routed line id, a PCF line number or a legacy line number), or omit for every line. units mm (default) or inch. ' +
    'Returns data = { stressAttributes ({ modelId, attributes, covered, partial, notCovered } with stressModelId, else null), files: [{ name, content, sha256, componentCount, countsByType, source, skipped, missingSkey, bolts, openEnds: [{ partId, position, dn }] (free connection points: ports connected to nothing on a routed line, points no other component meets on an imported or legacy line; dn = bore in mm), supports: [{ id, mark, type, coordsMm }], units, warnings }], count, reviewRequired }; save it with llull export_pcf --save <dir> (one file per line). ' +
    "With stressModelId the stress model's COMPONENT-ATTRIBUTE1..10 are written on the pipe-borne components of the lines it covers, so a PCF round trip carries them (import_pcf keeps them as verbatim attributes). Refusals: ISO_PARAM_INVALID (unknown stress model or one without operating conditions), ISO_LINE_NOT_FOUND, ISO_NO_PIPING, ISO_SKEY_MISSING (strictSkey), the RTE_* code of a run that no longer derives (fix it first), MAT_EXPORT_CONTROLLED. Does not modify the document. Next: check_piping before handing the file over; import_pcf reads it back.",
  params: z.object({
    lineIds: z
      .array(z.string())
      .optional()
      .describe(
        'Lines to export: routed line ids (affected[0] of create_pipeline), imported PCF line numbers, legacy pipe line numbers. Omit for every line that has piping.',
      ),
    units: z
      .enum(['mm', 'inch'])
      .optional()
      .describe(
        'Units written to UNITS-BORE / UNITS-CO-ORDS and used for the numbers: mm (one decimal) or inch (four decimals; the bore is converted by value, not to NPS).',
      ),
    includeMaterials: z.boolean().optional().describe('Write the MATERIALS block (item codes and descriptions). Default true.'),
    strictSkey: z
      .boolean()
      .optional()
      .describe(
        'Refuse (ISO_SKEY_MISSING) when a component has no confirmed isometric key instead of writing it without and listing it in missingSkey. Default false.',
      ),
    includeSupports: z
      .boolean()
      .optional()
      .describe(
        'Write the pipe supports of routed and legacy lines (add_pipe_support) as SUPPORT records. Default false. An imported line always writes the SUPPORT records it holds (lossless).',
      ),
    stressModelId: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Id of a pipe stress model (create_stress_model with set_pipe_operating_conditions): its COMPONENT-ATTRIBUTE1..10 (pipe_stress_pcf_attributes: 1 design pressure bar, 2 max temperature degC, 4 wall mm, 5 / 6 insulation, 7 corrosion allowance, 9 fluid density, 10 hydro pressure; slots without a stored value are not written) are written on the pipe-borne components (PIPE, ELBOW, BEND, TEE, OLET, REDUCER, FLANGE, VALVE, CAP, INSTRUMENT) of the routed / legacy lines the model covers, only on the components of the runs (run-scoped model) or pipes (pipe-scoped model) in its scope: a line with other runs or branch pipes is listed in data.stressAttributes.partial, a line the model does not touch (and an imported line) in notCovered. Values are not converted by units. Support-type attributes are never written (OQ-ISO-01).',
      ),
    profile: z
      .enum(['s3d'])
      .optional()
      .describe(
        'Target profile. "s3d" (set_s3d_profile first, plus the spec / size / component mapping tables) writes the Smart 3D hand-off PCF: PIPING-SPEC = the mapped S3D spec, bores as nominal sizes of the profile NPD system (NPS 4, not a converted value), ITEM-CODE = the mapped commodity code on every component or on none, SKEY confirmed or mapped, coordinates moved by the plant offset and rotation, units and strictSkey from the profile (units and strictSkey params are ignored), the sidecar <line>.s3dmap.csv with the short codes, S3D checks and data.files[].s3d / selfCheck. PCF is a hand-off, not a native Smart 3D import. Omit for the plain export.',
      ),
    force: z
      .boolean()
      .optional()
      .describe(
        'With profile s3d: write although error findings exist (needs forceReason). L0 / L4 self-check errors are never forced. Default false.',
      ),
    forceReason: z
      .string()
      .min(1)
      .optional()
      .describe('With profile s3d and force: why the errors are accepted (a reviewer decision), recorded in data.s3d.forceReason.'),
    confirmExportControlled,
  }),
  run: (doc, params, ctx): CommandResult => {
    const refused = exportRefusal(doc, 'export_pcf', 'data', params.confirmExportControlled, ctx);
    if (refused !== null) return refused;
    const s3d = params.profile === undefined ? null : s3dProfileView(doc);
    if (params.profile !== undefined && s3d === null)
      return refuseS3d(doc, 'export_pcf', 'S3D_PROFILE_MISSING', 'the document has no Smart 3D profile', [], ['profile']);
    const stressAttrs = params.stressModelId === undefined ? undefined : stressAttributesOf(doc, params.stressModelId);
    if (stressAttrs?.ok === false)
      return refuseIso(doc, 'export_pcf', 'ISO_PARAM_INVALID', stressAttrs.reason, [params.stressModelId ?? ''], ['stressModelId']);
    const piping = getPiping(doc);
    const stored = getFabrication(doc).pcfLines;
    const legacy = legacyLines(doc);
    const hasRun = (lineId: string): boolean => piping.runOrder.some((runId) => piping.runs[runId]?.lineId === lineId);
    const entries = (id: string): Entry[] => [
      ...(piping.lines[id] === undefined ? [] : [{ kind: 'route' as const, id, key: piping.lines[id]?.lineNumber ?? id }]),
      ...(stored[id] === undefined ? [] : [{ kind: 'pcf' as const, id, key: id }]),
      ...(legacy.has(id) ? [{ kind: 'legacy' as const, id, key: id }] : []),
    ];
    const wanted: Entry[] =
      params.lineIds === undefined
        ? [
            ...piping.lineOrder.filter(hasRun).flatMap((id) => entries(id).filter((entry) => entry.kind === 'route')),
            ...Object.keys(stored)
              .sort()
              .flatMap((id) => entries(id).filter((entry) => entry.kind === 'pcf')),
            ...[...legacy.keys()].flatMap((id) => entries(id).filter((entry) => entry.kind === 'legacy')),
          ]
        : [...new Set(params.lineIds)].flatMap(entries);
    const unknown = (params.lineIds ?? []).filter((id) => entries(id).length === 0);
    if (unknown.length > 0)
      return refuseIso(doc, 'export_pcf', 'ISO_LINE_NOT_FOUND', `no pipe line ${unknown.map((id) => `"${id}"`).join(', ')}`, unknown, [
        'lineIds',
      ]);
    const noRun = wanted.filter((entry) => entry.kind === 'route' && !hasRun(entry.id)).map((entry) => entry.id);
    if (wanted.length === 0 || noRun.length > 0)
      return refuseIso(
        doc,
        'export_pcf',
        'ISO_NO_PIPING',
        wanted.length === 0 ? 'the document has no piping' : `no routed run on line ${noRun.join(', ')}: route_pipe first`,
        noRun,
        ['lineIds'],
      );
    const clash = wanted.find((entry, index) => wanted.findIndex((other) => fileStem(other.key) === fileStem(entry.key)) !== index);
    if (clash !== undefined) {
      const owners = wanted.filter((entry) => fileStem(entry.key) === fileStem(clash.key));
      return refuseIso(
        doc,
        'export_pcf',
        'ISO_LINE_DUPLICATE',
        `PIPELINE-REFERENCE "${clash.key}" (file ${fileStem(clash.key)}.pcf) is used by ${owners.map((entry) => `${OWNER[entry.kind]} ${entry.id}`).join(' and ')}: one file per line would overwrite the other`,
        owners.map((entry) => entry.id),
        ['lineIds'],
      );
    }
    const routedWanted = wanted.filter((entry) => entry.kind === 'route').map((entry) => entry.id);
    const selection = selectRuns(doc, routedWanted);
    const broken = selection.broken.find((entry) => routedWanted.includes(piping.runs[entry.runId]?.lineId ?? ''));
    if (broken !== undefined)
      return refuse(
        doc,
        'export_pcf',
        broken.failure.code,
        `run ${broken.runId} does not derive: ${broken.failure.message}`,
        [broken.runId, ...broken.failure.ids],
        [...broken.failure.paths],
        broken.failure.detail,
      );
    const graph = buildGraph(doc, selection.graphRuns);
    const withFieldWelds = (source: Source, lineId: string): Source => {
      const welds = fieldWeldsOf(doc, lineId);
      if (welds.length === 0) return source;
      return {
        ...source,
        data: { ...source.data, components: splitComponents(source.data.components, welds).components },
        network: { ...source.network, components: splitComponents(source.network.components, welds).components },
      };
    };
    const sourceOf = (entry: Entry): Source[] => {
      const line = piping.lines[entry.id];
      if (entry.kind === 'route' && line !== undefined) {
        const route = routeNetwork({
          line,
          runs: selection.graphRuns.filter((run) => run.lineId === entry.id),
          project: doc.building?.project.name,
        });
        return [{ network: route.network, data: dataOfNetwork(route.network), route }];
      }
      const data = stored[entry.id];
      if (entry.kind === 'pcf' && data !== undefined) return [{ network: networkOf(data), data }];
      const network = entry.kind === 'legacy' ? legacyNetwork(doc, entry.id) : null;
      return network === null ? [] : [{ network, data: dataOfNetwork(network) }];
    };
    const withSupports = (source: Source, entry: Entry): Source => {
      if (params.includeSupports !== true || entry.kind === 'pcf') return source;
      const supports = lineSupports(doc, entry.id, source.network);
      if (supports.length === 0) return source;
      return {
        ...source,
        data: { ...source.data, components: insertSupports(source.data.components, supports) },
        network: { ...source.network, components: insertSupports(source.network.components, supports) },
      };
    };
    const covered: string[] = [];
    const notCovered: string[] = [];
    const partial: { line: string; runIds: string[] }[] = [];
    const withStress = (source: Source, entry: Entry): Source => {
      if (stressAttrs?.ok !== true) return source;
      if (entry.kind === 'pcf') {
        notCovered.push(entry.key);
        return source;
      }
      const result = withStressAttributes(source.data.components, stressAttrs.attributes, stressAttrs.model, entry.kind);
      if (result.applied.length === 0) notCovered.push(entry.key);
      else if (result.skipped > 0) partial.push({ line: entry.key, runIds: result.applied });
      else covered.push(entry.key);
      return { ...source, data: { ...source.data, components: result.components } };
    };
    const built = wanted.flatMap((entry) =>
      sourceOf(entry).map((source) => ({ entry, source: withStress(withSupports(withFieldWelds(source, entry.id), entry), entry) })),
    );
    const sources = built.map((item) => item.source);
    const errors = sources.flatMap((source) => source.network.warnings.filter((warning) => warning.severity === 'error'));
    const firstError = errors[0];
    if (firstError !== undefined)
      return refuseIso(
        doc,
        'export_pcf',
        firstError.code,
        `${firstError.message}${errors.length > 1 ? ` (and ${errors.length - 1} more)` : ''}`,
        errors.flatMap((error) => error.ids),
        errors.flatMap((error) => error.paths),
      );
    const effective = sources.map((source) => (s3d === null ? effectiveUnits(source, params.units) : s3dUnits(s3d.profile)));
    const conflict = sources.find((source, index) => unitsConflict(source, effective[index] as PcfUnits));
    if (conflict !== undefined)
      return refuseIso(
        doc,
        'export_pcf',
        'ISO_PCF_UNITS_VERBATIM',
        `line ${conflict.data.lineId} keeps attributes or records verbatim that may carry lengths in the units it was read in; writing it in other units would mislabel them`,
        [conflict.data.lineId],
        ['units'],
      );
    const staged =
      s3d === null
        ? null
        : s3dPcfStage(doc, s3d, s3dSources(built, selection.graphRuns), s3dOptions(params, wanted, stressAttrs?.ok === true));
    if (staged?.ok === false) return staged.refusal;
    const stage = staged?.stage;
    const missingIds = (stage === undefined ? sources.map((source) => source.data) : stage.files.map((file) => file.line.data)).flatMap(
      (data) => missingSkeyIds(data.components),
    );
    if (s3d === null && params.strictSkey === true && missingIds.length > 0)
      return refuseIso(doc, 'export_pcf', 'ISO_SKEY_MISSING', `${missingIds.length} component(s) have no confirmed SKEY`, missingIds, [
        'strictSkey',
      ]);
    const files = sources.map((source, index) => {
      const out: S3dPcfFile | undefined = stage?.files[index];
      const lineData = out?.line.data ?? source.data;
      const written =
        out?.written ??
        writePcfText(source.data, { units: effective[index] as PcfUnits, includeMaterials: params.includeMaterials ?? true });
      const warnings: IsoIssue[] = [
        ...source.network.warnings,
        ...written.truncatedLines.map((line) =>
          isoIssue(
            'ISO_PCF_LINE_TRUNCATED',
            'warning',
            `line ${line} of ${source.data.lineId}.pcf was cut to 1024 characters`,
            [],
            [`line ${line}`],
          ),
        ),
      ];
      const summary = summarise(lineData.components);
      return {
        name: `${source.data.lineId.replace(/[^A-Za-z0-9._-]/g, '_')}.pcf`,
        content: written.content,
        sha256: sha256Hex(written.content),
        componentCount: summary.componentCount,
        countsByType: summary.countsByType,
        source: source.network.source,
        skipped: source.route?.skipped ?? [],
        missingSkey: missingSkeyIds(lineData.components),
        supports: lineData.components.flatMap((component) =>
          component.type === 'SUPPORT' && component.coords !== undefined
            ? [
                {
                  id: component.id,
                  mark: component.extra?.[SUPPORT_NAME] ?? component.id,
                  type: component.extra?.[SUPPORT_TYPE]?.toLowerCase() ?? 'unspecified',
                  coordsMm: component.coords,
                },
              ]
            : [],
        ),
        bolts: source.route?.bolts ?? [],
        openEnds:
          source.network.source === 'route'
            ? graph.openEnds
                .filter((end) => piping.lines[end.lineId]?.lineNumber === source.data.lineId)
                .map((end) => ({ partId: end.partId, position: end.position, dn: end.dn }))
            : networkOpenEnds(source.network),
        units: out?.line.units ?? effective[index],
        warnings,
        ...s3dFileFields(out),
      };
    });
    const components = files.reduce((sum, file) => sum + file.componentCount, 0);
    const reasons = [
      'SKEY and BOLT attributes follow the unconfirmed subset of the PCF reference (docs/plant/05 pcf_keywords.json)',
      ...(stage?.forced === true
        ? [
            `forced past error findings (${stage.forcedRules.map((rule) => `${rule.ruleId} x${rule.count}`).join(', ')}): ${stage.forceReason ?? ''}`,
          ]
        : []),
      ...(files.some((file) => file.source === 'legacy')
        ? ['legacy pipe: elbows are derived from the polyline, not placed by a spec']
        : []),
    ];
    const codes = [...new Set(files.flatMap((file) => file.warnings.map((warning) => warning.code)))];
    return report(
      doc,
      `export_pcf: ${files.length} PCF file(s) ${files.map((file) => file.name).join(', ')}, ${components} component(s)` +
        `${missingIds.length === 0 ? '' : `; ${missingIds.length} component(s) written without a SKEY (no confirmed isometric key)`}` +
        `${files.some((file) => file.skipped.length > 0) ? `; skipped ${files.flatMap((file) => file.skipped.map((entry) => entry.partId)).join(', ')} (no PCF component)` : ''}` +
        `${files.some((file) => file.openEnds.length > 0) ? `; open ends: ${files.reduce((sum, file) => sum + file.openEnds.length, 0)}` : ''}` +
        `${codes.length === 0 ? '' : `; warnings: ${codes.join(', ')}`}; review required.`,
      {
        files,
        count: files.length,
        stressAttributes:
          stressAttrs?.ok === true
            ? { modelId: stressAttrs.model.id, attributes: stressAttrs.attributes, covered, partial, notCovered }
            : null,
        reviewRequired: { value: true, reasons },
        ...(stage === undefined
          ? {}
          : { s3d: { findings: stage.findings, forced: stage.forced, forceReason: stage.forceReason, forcedRules: stage.forcedRules } }),
      },
    );
  },
});
