/** `retag_objects` (TR-SVC-14, gap 12 S3P-REF-05): bulk rename of tagged objects by explicit tags or by a grammar's numbering, reporting every collision. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseNaming } from '../codes';
import { formatTag, parseTag, sequenceSegment, type TagGrammar } from '../grammar';
import { getNaming, grammarOf } from '../model';
import { tagTarget, tagTargets, type TagTarget } from '../targets';

const MAX_RENAMES = 10000;

interface Planned {
  readonly kind: string;
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly reference: string;
}

interface Collision {
  readonly kind: string;
  readonly tag: string;
  readonly objects: readonly string[];
}

/** The target kind and id `reference` names (an id or a tag), or the reason it does not resolve to exactly one object. */
function resolve(
  doc: Parameters<TagTarget['list']>[0],
  reference: string,
  only: string | undefined,
): { kind: string; id: string; tag: string } | string {
  const found = tagTargets()
    .filter((target) => only === undefined || target.kind === only)
    .flatMap((target) => {
      const id = target.find(doc, reference);
      const tag = id === undefined ? undefined : target.list(doc).find((object) => object.id === id)?.tag;
      return id === undefined || tag === undefined ? [] : [{ kind: target.kind, id, tag }];
    });
  if (found.length === 0) return `no object "${reference}"${only === undefined ? '' : ` of kind ${only}`}`;
  return found.length > 1
    ? `"${reference}" names ${found.map((item) => `${item.kind} ${item.id}`).join(' and ')}: pass kind`
    : (found[0] as { kind: string; id: string; tag: string });
}

function collisionsOf(doc: Parameters<TagTarget['list']>[0], plan: readonly Planned[]): Collision[] {
  const collisions: Collision[] = [];
  for (const kind of new Set(plan.map((item) => item.kind))) {
    const final = new Map<string, string[]>();
    const renamed = new Map(plan.filter((item) => item.kind === kind).map((item) => [item.id, item.to]));
    for (const object of (tagTarget(kind) as TagTarget).list(doc)) {
      const tag = renamed.get(object.id) ?? object.tag;
      final.set(tag, [...(final.get(tag) ?? []), object.id]);
    }
    for (const [tag, objects] of final)
      if (objects.length > 1 && objects.some((id) => renamed.has(id))) collisions.push({ kind, tag, objects });
  }
  return collisions;
}

interface Problem {
  readonly code: string;
  readonly message: string;
  readonly ids?: readonly string[];
  readonly paths?: readonly string[];
  readonly detail?: Record<string, unknown>;
}

type Params = {
  renames?: ReadonlyArray<{ object: string; tag: string }> | undefined;
  objects?: readonly string[] | undefined;
  grammar?: string | undefined;
  values?: Readonly<Record<string, string | number>> | undefined;
  start?: number | undefined;
  step?: number | undefined;
  kind?: string | undefined;
};

type Resolved = { kind: string; id: string; tag: string; reference: string };

/** The tags the numbering gives `resolved`, in order (grammar given or the naming rule of the class of the first object). */
function numbered(doc: Parameters<TagTarget['list']>[0], resolved: readonly Resolved[], params: Params): string[] | Problem {
  const klass = (tagTarget((resolved[0] as Resolved).kind) as TagTarget).objectClass;
  const rule = getNaming(doc).rules[klass];
  const grammarId = params.grammar ?? rule?.grammar;
  const grammar: TagGrammar | undefined = grammarId === undefined ? undefined : grammarOf(doc, grammarId);
  if (grammar === undefined)
    return {
      code: 'NAM_GRAMMAR_UNKNOWN',
      message: grammarId === undefined ? `no grammar given and ${klass} has no naming rule` : `no grammar "${grammarId}"`,
      paths: ['grammar'],
    };
  const sequence = sequenceSegment(grammar);
  if (sequence === undefined)
    return { code: 'NAM_GRAMMAR_UNKNOWN', message: `grammar ${grammar.id} has no number segment to count`, paths: ['grammar'] };
  const tags: string[] = [];
  const first = params.start === undefined ? 1 : params.start;
  const increment = params.step === undefined ? 1 : params.step;
  for (const [order, item] of resolved.entries()) {
    const written = formatTag(grammar, {
      ...(grammarId === rule?.grammar ? rule?.values : {}),
      ...params.values,
      [sequence.name]: first + order * increment,
    });
    if (!written.ok) return { code: 'NAM_VALUES_INVALID', message: written.message, ids: [item.id], paths: ['values'] };
    tags.push(written.tag);
  }
  return tags;
}

/** Every object resolved and its new tag, or the first problem. */
function planOf(doc: Parameters<TagTarget['list']>[0], params: Params): Planned[] | Problem {
  const references = params.renames?.map((entry) => entry.object) ?? params.objects ?? [];
  const resolved: Resolved[] = [];
  for (const [index, reference] of references.entries()) {
    const found = resolve(doc, reference, params.kind);
    if (typeof found === 'string')
      return {
        code: 'NAM_OBJECT_UNKNOWN',
        message: found,
        ids: [reference],
        paths: [params.renames === undefined ? `objects[${index}]` : `renames[${index}].object`],
      };
    resolved.push({ ...found, reference });
  }
  const tags = params.renames === undefined ? numbered(doc, resolved, params) : params.renames.map((entry) => entry.tag.trim());
  if (!Array.isArray(tags)) return tags as Problem;
  const plan: Planned[] = [];
  const seen = new Set<string>();
  for (const [index, item] of resolved.entries()) {
    const to = tags[index] as string;
    if (to === '' || /[:\s]/.test(to))
      return {
        code: 'NAM_TAG_INVALID',
        message: `tag ${JSON.stringify(to)} of ${item.reference} must not be empty nor contain whitespace or ':'`,
        ids: [item.id],
        paths: [`renames[${index}].tag`],
      };
    if (seen.has(`${item.kind}:${item.id}`))
      return { code: 'NAM_OBJECT_UNKNOWN', message: `${item.reference} is named twice`, ids: [item.id] };
    seen.add(`${item.kind}:${item.id}`);
    plan.push({ kind: item.kind, id: item.id, from: item.tag, to, reference: item.reference });
  }
  return plan;
}

/** Tags of the renamed objects that do not fit the naming rule of their class. */
function offTheRule(doc: Parameters<TagTarget['list']>[0], renamed: readonly Planned[]): string[] {
  return renamed.flatMap((item) => {
    const rule = getNaming(doc).rules[(tagTarget(item.kind) as TagTarget).objectClass];
    const grammar = rule === undefined ? undefined : grammarOf(doc, rule.grammar);
    return grammar === undefined || parseTag(grammar, item.to).ok ? [] : [`${item.to} does not fit the naming rule ${grammar.id}`];
  });
}

/**
 * @affects renames tagged objects (equipment marks, tray / member marks, routed line numbers, space names, support and trapeze marks) and everything the owning rename command follows (pipe / line ends, colour rules)
 * @invariant a collision is judged on the FINAL tags of one kind (a swap is valid); the batch is all-or-nothing unless onCollision is "skip"; renames go through the owning command (a classified equipment is refused DAT_DIRECT_RENAME there)
 * @failure unknown / ambiguous object -> NAM_OBJECT_UNKNOWN; empty tag or one with whitespace / ":" -> NAM_TAG_INVALID; collision -> NAM_TAG_COLLISION; a rename the owner refuses -> NAM_RENAME_FAILED; nothing asked -> NAM_NOTHING_TO_DO; document unchanged
 */
export const retagObjects = defineCommand({
  name: 'retag_objects',
  description:
    'Rename tagged objects in bulk and report collisions. Objects are equipment (mark), tray / member (mark), routed line (line number), space (name), drawing (name), placed support and trapeze (mark); each is renamed through its own command so ' +
    'references follow. Give renames [{ object (id or tag), tag }] for explicit tags, OR objects [ids or tags] + grammar (a grammar id; default the naming rule of the class) + values (fixed fields) + start (first number, default 1) + step (default 1) to number them in the order given by the grammar counting segment. ' +
    'A tag collides when another object of the same kind holds it after the rename (judged on the final tags, so a swap is valid): onCollision "refuse" (default) changes nothing and lists data.collisions [{ kind, tag, objects }]; "skip" renames the others and lists the skipped. ' +
    'kind restricts the search when an id or tag exists in several kinds. Returns data = { renamed [{ kind, id, from, to }], skipped [{ object, tag, reason }], collisions, warnings (tags that do not fit the naming rule of their class) }. ' +
    'Refusals: NAM_OBJECT_UNKNOWN, NAM_TAG_INVALID, NAM_TAG_COLLISION, NAM_RENAME_FAILED, NAM_GRAMMAR_UNKNOWN, NAM_VALUES_INVALID, NAM_NOTHING_TO_DO.',
  params: z.object({
    renames: z
      .array(z.object({ object: z.string().min(1).describe('Object id or its current tag.'), tag: z.string().describe('The new tag.') }))
      .max(MAX_RENAMES)
      .optional()
      .describe('Explicit renames.'),
    objects: z
      .array(z.string().min(1))
      .max(MAX_RENAMES)
      .optional()
      .describe('Objects (ids or tags) to number with a grammar, in this order.'),
    grammar: z.string().optional().describe('Grammar id for the numbering (default: the naming rule of the objects class).'),
    values: z
      .record(z.string(), z.union([z.string(), z.number().finite()]))
      .optional()
      .describe('Fixed values of the non-counting fields of the grammar.'),
    start: z.number().int().min(0).optional().describe('First number of the numbering (default 1).'),
    step: z.number().int().min(1).max(1_000_000).optional().describe('Increment of the numbering (default 1).'),
    kind: z.string().optional().describe('Restrict to one kind: equipment, tray, member, line, space, drawing, support, trapeze.'),
    onCollision: z.enum(['refuse', 'skip']).optional().describe('refuse (default): change nothing on a collision; skip: rename the rest.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const fail = (problem: Problem): CommandResult =>
      refuseNaming(doc, 'retag_objects', problem.code, problem.message, problem.ids ?? [], problem.paths ?? [], problem.detail);
    if ((params.renames === undefined || params.renames.length === 0) && (params.objects === undefined || params.objects.length === 0))
      return fail({ code: 'NAM_NOTHING_TO_DO', message: 'give renames, or objects with a grammar' });
    if (params.renames !== undefined && params.objects !== undefined)
      return fail({ code: 'NAM_NOTHING_TO_DO', message: 'give renames or objects, not both', paths: ['objects'] });
    const plan = planOf(doc, params);
    if (!Array.isArray(plan)) return fail(plan as Problem);
    let active = (plan as Planned[]).filter((item) => item.from !== item.to);
    const collisions = collisionsOf(doc, active);
    const skipped: Array<{ object: string; tag: string; reason: string }> = [];
    if (collisions.length > 0) {
      if (params.onCollision !== 'skip')
        return fail({
          code: 'NAM_TAG_COLLISION',
          message: `${collisions.length} collision(s): ${collisions
            .slice(0, 3)
            .map((item) => `${item.tag} held by ${item.objects.join(' and ')}`)
            .join('; ')}`,
          ids: collisions.flatMap((item) => item.objects),
          paths: ['renames'],
          detail: { collisions },
        });
      const bad = new Set(collisions.map((item) => `${item.kind}:${item.tag}`));
      for (const item of active.filter((candidate) => bad.has(`${candidate.kind}:${candidate.to}`)))
        skipped.push({ object: item.reference, tag: item.to, reason: 'collision' });
      active = active.filter((candidate) => !bad.has(`${candidate.kind}:${candidate.to}`));
      const still = collisionsOf(doc, active);
      if (still.length > 0)
        return fail({
          code: 'NAM_TAG_COLLISION',
          message: 'the remaining renames still collide',
          paths: ['renames'],
          detail: { collisions: still },
        });
    }
    let current = doc;
    for (const kind of new Set(active.map((item) => item.kind))) {
      const batch = active.filter((item) => item.kind === kind);
      const done = (tagTarget(kind) as TagTarget).rename(
        current,
        batch.map((item) => ({ id: item.id, tag: item.to, from: item.from })),
        ctx,
      );
      if (typeof done === 'string') return fail({ code: 'NAM_RENAME_FAILED', message: done, ids: batch.map((item) => item.id) });
      current = done;
    }
    const warnings = offTheRule(doc, active);
    const renamed = active.map(({ kind, id, from, to }) => ({ kind, id, from, to }));
    const data = { renamed, skipped, collisions, warnings };
    if (renamed.length === 0)
      return {
        document: doc,
        summary: `retag_objects: nothing to rename${skipped.length === 0 ? ' (every object already has its tag)' : `; ${skipped.length} skipped on collision`}; no-op.`,
        affected: [],
        data,
      };
    return {
      document: current,
      summary: `retag_objects: ${renamed.length} object(s) renamed (${renamed
        .slice(0, 4)
        .map((item) => `${item.from} -> ${item.to}`)
        .join(
          ', ',
        )}${renamed.length > 4 ? ', ...' : ''})${skipped.length === 0 ? '' : `; ${skipped.length} skipped on collision`}${warnings.length === 0 ? '' : `; ${warnings.length} tag(s) off the naming rule`}.`,
      affected: renamed.map((item) => item.id),
      data,
    };
  },
});
