/** `import_support_catalog` and `define_support_assembly` (FR-S3P-10, TR-S3P-05): component rows with rated loads, and assembly templates with selection rules. */

import { own } from '../shared/own';
import { defineCommand, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { noop } from '@core/commands/noop';
import { refuse } from './codes';
import { RESTRAINTS, SLOT_ROLES, getSupports, withSupports, type AssemblyTemplate, type SupportCatalog } from './model';

const ID = /^[A-Za-z0-9._-]+$/;
const positive = z.number().positive().finite();

export const componentSchema = z
  .object({
    type: z.string().min(1),
    dn: z.array(positive).min(1).optional(),
    diameter: z.string().min(1).optional(),
    heightMm: z.number().nonnegative().finite().optional(),
    leverMm: positive.optional(),
    ratedLoadN: positive,
    source: z.string().min(1).optional(),
    massKg: z.number().nonnegative().finite().optional(),
    sectionModulusMm3: positive.optional(),
    inertiaMm4: positive.optional(),
    elasticModulusMpa: positive.optional(),
    allowableStressMpa: positive.optional(),
    allowableMomentNm: positive.optional(),
    weightKgPerM: z.number().nonnegative().finite().optional(),
    maxPipeDn: positive.optional(),
  })
  .strict();

export const catalogSchema = z
  .object({ id: z.string().regex(ID), title: z.string().optional(), components: z.array(componentSchema).min(1) })
  .strict();

export const ruleSchema = z
  .object({
    dnMin: positive.optional(),
    dnMax: positive.optional(),
    insulationMaxMm: z.number().nonnegative().finite().optional(),
    temperatureMaxC: z.number().finite().optional(),
    maxDistanceToSteelMm: positive.optional(),
  })
  .strict();

const stripUndefined = <T extends Record<string, unknown>>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;

/** Component types every imported catalogue offers. */
export const catalogTypes = (doc: CadDocument): Set<string> => {
  const supports = getSupports(doc);
  return new Set(supports.catalogOrder.flatMap((id) => own(supports.catalogs, id)?.components.map((component) => component.type) ?? []));
};

/**
 * @affects systems.supports.catalogs[catalog.id]
 * @invariant ratings are data with their source; a row without source stays unverified (check_supports HSP_UNVERIFIED_RATING), never defaulted
 * @failure malformed catalogue -> HSP_CATALOG_INVALID (paths name the fields); same id with other content and no replace -> HSP_CATALOG_INVALID
 */
export const importSupportCatalog = defineCommand({
  name: 'import_support_catalog',
  description:
    'Store a pipe-support component catalogue: catalog = { id, title?, components: [{ type (pipe_clamp, u_bolt, shoe, guide, wear_pad, trunnion, dummy_leg, rod, turnbuckle, beam_clamp, spring ...), ' +
    'dn?: [pipe DNs it fits] (absent = any size), diameter? (M10 ...), heightMm? (build height along the load path; required for rows used in pipe and structure slots, a connector (rod, leg) has none; for a trapeze strut its depth), leverMm? (trunnion), ratedLoadN, source?, massKg?, ' +
    'strut section for trapezes: sectionModulusMm3 (S), inertiaMm4 (I), elasticModulusMpa (E), allowableStressMpa and / or allowableMomentNm, weightKgPerM; rods / posts: maxPipeDn (size limit) }] }. ratedLoadN of a strut row is its rated load in N (informational), of a rod its tension rating. Next: define_support_assembly, place_supports, place_trapeze.',
  params: z.object({
    catalog: z.record(z.string(), z.unknown()).describe('The catalogue object (fields in the description).'),
    replace: z.boolean().describe('Overwrite a catalogue with the same id. Default false.').optional(),
  }),
  run: (doc, { catalog: raw, replace = false }): CommandResult => {
    const parsed = catalogSchema.safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'catalog'}: ${issue.message}`);
      return refuse(
        doc,
        'import_support_catalog',
        'HSP_CATALOG_INVALID',
        issues.join('; '),
        [],
        issues.map((issue) => issue.split(':')[0] as string),
      );
    }
    const catalog = stripUndefined({
      ...parsed.data,
      components: parsed.data.components.map((row) => stripUndefined(row)),
    }) as SupportCatalog;
    const supports = getSupports(doc);
    const existing = own(supports.catalogs, catalog.id);
    if (existing !== undefined && JSON.stringify(existing) === JSON.stringify(catalog))
      return noop(doc, `Support catalogue ${catalog.id} is already stored.`);
    if (existing !== undefined && !replace)
      return refuse(
        doc,
        'import_support_catalog',
        'HSP_CATALOG_INVALID',
        `catalogue ${catalog.id} exists with other content (pass replace: true)`,
        [catalog.id],
        ['catalog.id'],
      );
    const unverified = catalog.components.filter((row) => row.source === undefined).length;
    return {
      document: withSupports(doc, {
        ...supports,
        catalogs: { ...supports.catalogs, [catalog.id]: catalog },
        catalogOrder: existing === undefined ? [...supports.catalogOrder, catalog.id] : supports.catalogOrder,
      }),
      summary: `Stored support catalogue ${catalog.id}: ${catalog.components.length} component row(s)${unverified === 0 ? '' : `, ${unverified} without a rating source (unverified)`}.`,
      affected: [catalog.id],
    };
  },
});

/**
 * @affects systems.supports.assemblies[id]
 * @invariant a template has a pipe and a structure slot; its component types exist in the catalogues; templates are tried in definition order by byRule placement
 * @failure missing slots, unknown component type, bad rule -> HSP_ASSEMBLY_INVALID; same id with other content and no replace -> HSP_ASSEMBLY_INVALID
 */
export const defineSupportAssembly = defineCommand({
  name: 'define_support_assembly',
  description:
    'Define a support assembly template: ordered slots [{ role: "pipe" | "connector" | "structure", componentType }] (pipe part at the pipe, connector between, e.g. a rod, structure part at the steel), ' +
    'restraint (hanger, rest, guide, anchor, trunnion) and an optional selection rule { dnMin, dnMax, insulationMaxMm, temperatureMaxC, maxDistanceToSteelMm }. place_supports with assemblyId "byRule" takes the first template whose rule matches and whose components exist at the size.',
  params: z.object({
    id: z.string().describe('Template id (letters, digits, . _ -).'),
    slots: z
      .array(z.object({ role: z.enum(SLOT_ROLES).describe('Slot role.'), componentType: z.string().describe('Catalogue component type.') }))
      .describe('Ordered component slots from the pipe to the steel.'),
    restraint: z.enum(RESTRAINTS).describe('What the support restrains.'),
    rule: z
      .record(z.string(), z.unknown())
      .describe('Selection rule (optional): { dnMin, dnMax, insulationMaxMm, temperatureMaxC, maxDistanceToSteelMm }.')
      .optional(),
    replace: z.boolean().describe('Overwrite a template with the same id. Default false.').optional(),
  }),
  run: (doc, { id, slots, restraint, rule: rawRule, replace = false }): CommandResult => {
    const fail = (reason: string, paths: string[]): CommandResult =>
      refuse(doc, 'define_support_assembly', 'HSP_ASSEMBLY_INVALID', reason, [id], paths);
    if (!ID.test(id)) return fail('the id may hold letters, digits, dot, underscore, hyphen', ['id']);
    if (!slots.some((slot) => slot.role === 'pipe') || !slots.some((slot) => slot.role === 'structure'))
      return fail('a template needs a pipe slot and a structure slot', ['slots']);
    const types = catalogTypes(doc);
    const missing = slots.filter((slot) => !types.has(slot.componentType)).map((slot) => slot.componentType);
    if (missing.length > 0) return fail(`no catalogue has component type(s) ${missing.join(', ')}`, ['slots']);
    const parsedRule = rawRule === undefined ? undefined : ruleSchema.safeParse(rawRule);
    if (parsedRule !== undefined && !parsedRule.success)
      return fail(parsedRule.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '), ['rule']);
    const template: AssemblyTemplate = {
      id,
      slots: slots.map((slot) => ({ role: slot.role, componentType: slot.componentType })),
      restraint,
      ...(parsedRule === undefined ? {} : { rule: stripUndefined(parsedRule.data as Record<string, unknown>) }),
    };
    const supports = getSupports(doc);
    const existing = own(supports.assemblies, id);
    if (existing !== undefined && JSON.stringify(existing) === JSON.stringify(template))
      return noop(doc, `Support assembly ${id} is already defined.`);
    if (existing !== undefined && !replace) return fail(`assembly ${id} exists with other content (pass replace: true)`, ['id']);
    return {
      document: withSupports(doc, {
        ...supports,
        assemblies: { ...supports.assemblies, [id]: template },
        assemblyOrder: existing === undefined ? [...supports.assemblyOrder, id] : supports.assemblyOrder,
      }),
      summary: `Defined support assembly ${id} (${restraint}): ${template.slots.map((slot) => `${slot.role} ${slot.componentType}`).join(' / ')}${template.rule === undefined ? '' : ', with a selection rule'}.`,
      affected: [id],
    };
  },
});
