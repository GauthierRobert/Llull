/**
 * Copy behaviours of piping: a LINE is created through `create_pipeline` (new line number from the tagMap, the `line` naming rule or the next sequence; spec through the specMap) and a RUN
 * is the stored run record transformed (points, directions, valve stems, eccentric flat sides), its ends re-targeted to the copied nozzles / runs, then derived from the spec like any
 * route. Runs between copied equipment come with the set; a run with one end outside it is reported as an open connection and not copied unless asked for by id.
 * @invariant a run that does not derive in the copy (a spec without the row, a port that does not line up) refuses the whole copy: nothing is applied
 */

import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { InlineComponent, PipeLine, PipeRun, PortRef, RunEnd } from '@aec/plant/types';
import { idPrefixOf, nextId } from '@lib/id';
import { getBuilding } from '../../../building/model';
import { getPiping, withPiping } from '../../../plant/piping/model';
import { withRunEntities } from '../../../plant/piping/derive';
import { withDependents } from '../../../plant/piping/runLinks';
import { stretchRun } from '../../../plant/piping/stretch';
import { rederive, withRuns } from '../../../plant/piping/runUpdate';
import { sha256Hex } from '@lib/sha256';
import { renamedReference } from '../../../plant/equipment/tagReferences';
import { own, ownValues } from '../../shared/own';
import { bumpTag, chooseTag } from '../naming';
import { distance3 } from '../transform';
import { keyOf, type CopyBehaviour, type CopySession, type LinkSupport, type ObjectKey } from '../registry';

const vec = (session: CopySession, v: Vec3): Vec3 => session.transform.point(v);
const dir = (session: CopySession, v: Vec3): Vec3 => session.transform.direction(v);

function lineClaim(doc: CadDocument, reference: string): ObjectKey[] {
  const piping = getPiping(doc);
  const line = ownValues(piping.lines, piping.lineOrder).find(
    (candidate) => candidate.id === reference || candidate.lineNumber === reference,
  );
  if (line === undefined) return [];
  return [
    keyOf('line', line.id),
    ...ownValues(piping.runs, piping.runOrder)
      .filter((run) => run.lineId === line.id)
      .map((run) => keyOf('run', run.id)),
  ];
}

/** Equipment tag renames of this run: copied equipment tags, for the `from` / `to` text of a line. */
const tagRenames = (session: CopySession): Map<string, string> =>
  new Map(
    session.created
      .filter((item) => item.kind === 'equipment' && item.tag !== undefined)
      .map((item) => [getBuilding(session.source).elements[item.from]?.mark ?? '', item.tag as string]),
  );

function renamedText(text: string | undefined, renames: ReadonlyMap<string, string>): string | undefined {
  return renamedReference(text, renames) ?? text;
}

function copyLines(session: CopySession, ids: readonly string[]): string | undefined {
  const piping = getPiping(session.source);
  const renames = tagRenames(session);
  for (const id of ids) {
    const line = own(piping.lines, id);
    if (line === undefined) continue;
    const taken = (tag: string): boolean =>
      ownValues(getPiping(session.doc).lines, getPiping(session.doc).lineOrder).some((other) => other.lineNumber === tag);
    const choice = chooseTag(session, 'line', line.lineNumber, { dn: line.dn, service: line.service, spec: line.spec }, taken, () => '');
    if ('problem' in choice) return choice.problem;
    if (choice.note !== undefined) session.warnings.push(choice.note);
    const spec = own(session.request.specMap, line.spec) ?? line.spec;
    const explicitNumber = choice.tag === '' ? undefined : choice.tag;
    // the next free sequence number of the service when no explicit number is given (the template then writes the new line number)
    const current = getPiping(session.doc);
    const sequence =
      explicitNumber === undefined
        ? bumpTag(line.sequence, (candidate) =>
            ownValues(current.lines, current.lineOrder).some((other) => other.service === line.service && other.sequence === candidate),
          )
        : line.sequence;
    const respec = spec !== line.spec;
    const result = execute(
      session.doc,
      'create_pipeline',
      {
        service: line.service,
        sequence,
        spec,
        dn: line.dn,
        ...(explicitNumber === undefined ? {} : { lineNumber: explicitNumber }),
        ...(respec && line.insulation?.source === 'spec' ? { insulation: { code: line.insulation.code, thickness: 'fromSpec' } } : {}),
        ...(line.slope === undefined ? {} : { slope: line.slope }),
        ...(line.designPressureBarG === undefined ? {} : { designPressureBarG: line.designPressureBarG }),
        ...(line.designTempC === undefined ? {} : { designTempC: line.designTempC }),
        ...(line.from === undefined ? {} : { from: renamedText(line.from, renames) }),
        ...(line.to === undefined ? {} : { to: renamedText(line.to, renames) }),
      },
      session.ctx,
    );
    if (result.rejected === true) return `the line ${line.lineNumber} cannot be created: ${result.summary}`;
    const newId = result.affected[0] as string;
    const created = own(getPiping(result.document).lines, newId) as PipeLine;
    // inputs the create command does not take: the stored insulation record (kept as it is when the spec is the same) and the heat tracing
    const patched: PipeLine = {
      ...created,
      ...(line.insulation !== undefined && !respec ? { insulation: line.insulation } : {}),
      ...(line.tracing === undefined ? {} : { tracing: line.tracing }),
      // the replica is derived with the revision the source is (a pin), unless the spec was mapped to another one
      ...(line.specRevision !== undefined && !respec ? { specRevision: line.specRevision } : {}),
    };
    session.doc = withPiping(result.document, {
      ...getPiping(result.document),
      lines: { ...getPiping(result.document).lines, [newId]: patched },
    });
    session.mapped.set(line.id, newId);
    session.usedTags.add(created.lineNumber);
    session.newTags.push(created.lineNumber);
    session.created.push({ kind: 'line', from: line.id, id: newId, tag: created.lineNumber });
  }
  return undefined;
}

/** The ref of a run end in the copy, or undefined when what it connects to was not copied (the end becomes open). */
function mapRef(session: CopySession, ref: PortRef, branchIds: ReadonlyMap<string, string>): PortRef | undefined {
  if (ref.kind === 'nozzle') {
    if (session.detached.has(ref.equipmentId)) return undefined;
    const equipmentId = session.mapped.get(ref.equipmentId);
    return equipmentId === undefined ? undefined : { ...ref, equipmentId };
  }
  if (ref.kind === 'runEnd') {
    const runId = session.mapped.get(ref.runId);
    return runId === undefined ? undefined : { ...ref, runId };
  }
  if (ref.kind === 'branch') {
    const runId = session.mapped.get(ref.runId);
    const branchId = branchIds.get(ref.branchId);
    return runId === undefined || branchId === undefined ? undefined : { ...ref, runId, branchId };
  }
  return undefined;
}

function copyEnd(session: CopySession, end: RunEnd, branchIds: ReadonlyMap<string, string>, label: string): RunEnd {
  const ref = end.ref === undefined ? undefined : mapRef(session, end.ref, branchIds);
  if (end.ref !== undefined && ref === undefined)
    session.warnings.push(`${label}: an end connected to something outside the set is left open`);
  const { ref: _ref, point, direction, ...flags } = end;
  void _ref;
  return {
    ...flags,
    point: vec(session, point),
    ...(direction === undefined ? {} : { direction: dir(session, direction) }),
    ...(ref === undefined ? {} : { ref }),
  };
}

function copyInline(session: CopySession, component: InlineComponent): InlineComponent {
  return {
    ...component,
    id: nextId(idPrefixOf(component.id, 'inline')),
    ...(component.stemDirection === undefined ? {} : { stemDirection: dir(session, component.stemDirection) }),
    ...(component.flatDirection === undefined ? {} : { flatDirection: dir(session, component.flatDirection) }),
  };
}

function copyRuns(session: CopySession, ids: readonly string[]): string | undefined {
  const piping = getPiping(session.source);
  const runs = piping.runOrder.filter((id) => ids.includes(id)).flatMap((id) => own(piping.runs, id) ?? []);
  const branchIds = new Map<string, string>();
  for (const run of runs) {
    session.mapped.set(run.id, nextId('run'));
    for (const branch of run.branches ?? []) branchIds.set(branch.id, nextId('branch'));
  }
  const built: PipeRun[] = runs.map((run) => {
    const label = `run ${run.id}`;
    const lineId = session.mapped.get(run.lineId);
    const { autoRoute: _auto, broken: _broken, branches, ...rest } = run;
    void _auto;
    void _broken;
    const { spec: runSpec, specRevision: _pin, ...plain } = rest;
    void _pin;
    const mappedSpec = runSpec === undefined ? undefined : (own(session.request.specMap, runSpec) ?? runSpec);
    const copied: PipeRun = {
      ...plain,
      // a spec break follows specMap; its pin is kept only while the spec is not remapped
      ...(mappedSpec === undefined ? {} : { spec: mappedSpec }),
      ...(mappedSpec !== undefined && mappedSpec === runSpec && rest.specRevision !== undefined ? { specRevision: rest.specRevision } : {}),
      id: session.mapped.get(run.id) as string,
      lineId: lineId ?? run.lineId,
      start: copyEnd(session, run.start, branchIds, label),
      end: copyEnd(session, run.end, branchIds, label),
      pis: run.pis.map((point) => vec(session, point)),
      ...(run.inline === undefined ? {} : { inline: run.inline.map((component) => copyInline(session, component)) }),
    };
    const kept = (branches ?? []).flatMap((branch) => {
      const branchRunId = session.mapped.get(branch.branchRunId);
      const id = branchIds.get(branch.id);
      return branchRunId === undefined || id === undefined ? [] : [{ ...branch, id, branchRunId }];
    });
    return kept.length === 0 ? copied : { ...copied, branches: kept };
  });
  if (built.length === 0) return undefined;
  const stored = withRuns(session.doc, built);
  const derived = rederive(
    stored,
    built.map((run) => run.id),
  );
  if (!derived.ok) return `run ${derived.runId} does not derive in the copy: ${derived.code} ${derived.message}`;
  session.doc = derived.document;
  for (const run of runs) {
    const newId = session.mapped.get(run.id) as string;
    session.created.push({ kind: 'run', from: run.id, id: newId });
  }
  return undefined;
}

export const lineCopy: CopyBehaviour = {
  kind: 'line',
  order: 30,
  roots: (doc) => getPiping(doc).lineOrder.map((id) => keyOf('line', id)),
  claim: lineClaim,
  nodeIds: (_doc, id) => [id],
  tagOf: (doc, id) => own(getPiping(doc).lines, id)?.lineNumber,
  copy: copyLines,
};

/** What a replica run takes from its source run: route, inline components, slopes, tolerances (never ids, line or the ends' references). */
const routeOf = (run: PipeRun): string => {
  const end = ({ point, direction, cap, blind, spectacle }: RunEnd): unknown => ({ point, direction, cap, blind, spectacle });
  return sha256Hex(
    JSON.stringify({
      dn: run.dn,
      start: end(run.start),
      end: end(run.end),
      pis: run.pis,
      inline: (run.inline ?? []).map(({ id: _id, ...rest }) => rest),
      legSlopes: run.legSlopes,
      angleToleranceDeg: run.angleToleranceDeg,
      bendRadiusMm: run.bendRadiusMm,
    }),
  );
};

const runLink: LinkSupport = {
  exists: (doc, id) => own(getPiping(doc).runs, id) !== undefined,
  signature: (doc, id) => {
    const run = own(getPiping(doc).runs, id);
    return run === undefined ? undefined : routeOf(run);
  },
  resync(doc, sourceId, replicaId, transform) {
    const source = own(getPiping(doc).runs, sourceId);
    const replica = own(getPiping(doc).runs, replicaId);
    if (source === undefined || replica === undefined) return doc;
    const map = (v: Vec3): Vec3 => transform.point(v);
    const turn = (v: Vec3): Vec3 => transform.direction(v);
    // an end on a port stays at the replica's port: the replica follows the route only while the source's ends, transformed, are where those ports are
    const anchored = (from: RunEnd, own_: RunEnd): boolean => own_.ref === undefined || distance3(map(from.point), own_.point) <= 1e-6;
    if (!anchored(source.start, replica.start) || !anchored(source.end, replica.end)) return undefined;
    const end = (from: RunEnd, own_: RunEnd): RunEnd => {
      const { ref: _ref, point, direction, ...flags } = from;
      void _ref;
      // an end on a port stays where the replica's port is (piping stretches it with the equipment); only a free end follows the source
      if (own_.ref !== undefined)
        return { ...flags, point: own_.point, ...(own_.direction === undefined ? {} : { direction: own_.direction }), ref: own_.ref };
      return { ...flags, point: map(point), ...(direction === undefined ? {} : { direction: turn(direction) }) };
    };
    const { autoRoute: _auto, broken: _broken, inline: _inline, legSlopes: _slopes, ...rest } = replica;
    void _auto;
    void _broken;
    void _inline;
    void _slopes;
    const updated: PipeRun = {
      ...rest,
      ...(source.dn === undefined ? {} : { dn: source.dn }),
      start: end(source.start, replica.start),
      end: end(source.end, replica.end),
      pis: source.pis.map(map),
      ...(source.legSlopes === undefined ? {} : { legSlopes: source.legSlopes }),
      ...(source.angleToleranceDeg === undefined ? {} : { angleToleranceDeg: source.angleToleranceDeg }),
      ...(source.bendRadiusMm === undefined ? {} : { bendRadiusMm: source.bendRadiusMm }),
      ...(source.inline === undefined
        ? {}
        : {
            inline: source.inline.map((component, index) => ({
              ...component,
              id: replica.inline?.[index]?.id ?? nextId(idPrefixOf(component.id, 'inline')),
              ...(component.stemDirection === undefined ? {} : { stemDirection: turn(component.stemDirection) }),
              ...(component.flatDirection === undefined ? {} : { flatDirection: turn(component.flatDirection) }),
            })),
          }),
    };
    let moved = withRuns(doc, [updated]);
    // the runs attached to the replica (branches, continuations) are stretched to its new route, as edit_route does for the source's
    for (const id of withDependents(getPiping(moved), replicaId).slice(1)) {
      const attached = own(getPiping(moved).runs, id);
      const outcome = attached === undefined ? undefined : stretchRun(moved, attached);
      if (outcome?.kind === 'stretched') moved = outcome.document;
    }
    return withDependents(getPiping(moved), replicaId).reduce(withRunEntities, moved);
  },
};

export const runCopy: CopyBehaviour = {
  link: runLink,
  kind: 'run',
  order: 40,
  roots: (doc) => getPiping(doc).runOrder.map((id) => keyOf('run', id)),
  claim: (doc, reference) => (own(getPiping(doc).runs, reference) === undefined ? [] : [keyOf('run', reference)]),
  expand(doc, set): ObjectKey[] {
    const piping = getPiping(doc);
    const out: ObjectKey[] = [];
    for (const run of ownValues(piping.runs, piping.runOrder)) {
      if (set.has(keyOf('run', run.id))) {
        out.push(keyOf('line', run.lineId));
        continue;
      }
      const refs = [run.start.ref, run.end.ref].filter((ref): ref is PortRef => ref !== undefined);
      const inside = (ref: PortRef): boolean =>
        ref.kind === 'nozzle'
          ? set.has(keyOf('equipment', ref.equipmentId))
          : ref.kind === 'runEnd' || ref.kind === 'branch'
            ? set.has(keyOf('run', ref.runId))
            : false;
      if (refs.length > 0 && refs.every(inside)) out.push(keyOf('run', run.id), keyOf('line', run.lineId));
    }
    return out;
  },
  nodeIds(doc, id) {
    const run = own(getPiping(doc).runs, id);
    return [id, ...(run?.inline ?? []).map((component) => component.id)];
  },
  copy: copyRuns,
};
