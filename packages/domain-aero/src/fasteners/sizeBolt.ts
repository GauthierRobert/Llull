/** size_bolt and add_metric_fasteners: from the load on a bolt to a metric size, without a catalogue file. */

import { pow } from '@lib/pow';
import { round6 } from '@lib/compactNumber';
import { defineCommand, z } from '@core/commands/schema';
import { changed, report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { fastenerError, refuse } from './codes';
import { fastenerModel, withFasteners } from './fastenerDoc';
import { METRIC_FAMILIES, METRIC_ROWS } from './metricSet';
import { convertTo } from './units';

interface PropertyClass {
  /** Yield / 0.2 % proof strength, MPa (nominal). */
  readonly yield: number;
  /** Proof stress the preload is taken from, MPa. */
  readonly proof: number;
  readonly source: string;
}

/** Nominal strengths, the smallest over the diameter ranges of the standard. A2-70 has no proof stress in ISO 3506: 0.9 of its yield is used. */
const CLASSES = {
  '4.6': { yield: 240, proof: 225, source: 'ISO 898-1' },
  '8.8': { yield: 640, proof: 580, source: 'ISO 898-1' },
  '10.9': { yield: 900, proof: 830, source: 'ISO 898-1' },
  '12.9': { yield: 1080, proof: 970, source: 'ISO 898-1' },
  'A2-70': { yield: 450, proof: 405, source: 'ISO 3506-1' },
} as const satisfies Readonly<Record<string, PropertyClass>>;

const CLASS_NAMES = Object.keys(CLASSES) as [keyof typeof CLASSES, ...(keyof typeof CLASSES)[]];

/** Share of the proof load a reusable bolt is tightened to. */
const PRELOAD_SHARE = 0.75;
/** A torque wrench on dry threads leaves the preload this far below the target; same values as bolted_joint_check (NASA-STD-5020 defaults). */
const TORQUE_SCATTER = 0.35;
const RELAXATION = 0.05;
const DRY_NUT_FACTOR = 0.2;
const DEFAULT_FACTOR = 1.5;

/** Tensile stress area of an ISO metric thread, mm² (ISO 898-1): pi/4 (d - 0.9382 P)². */
export const stressArea = (d: number, pitch: number): number => (Math.PI / 4) * pow(d - 0.9382 * pitch, 2);

interface SizeCheck {
  readonly size: string;
  readonly diameterDash: string;
  readonly ok: boolean;
  /** Load over what the size carries, required factor included; above 1 fails. */
  readonly strengthUse: number;
  readonly openingUse: number;
  readonly stressAreaMm2: number;
  readonly preloadN: number;
  readonly torqueNm: number;
}

function checkSize(
  { d, pitch }: { d: number; pitch: number },
  strength: PropertyClass,
  load: { tension: number; shear: number; factor: number; nutFactor: number },
): SizeCheck {
  const area = stressArea(d, pitch);
  const preload = PRELOAD_SHARE * strength.proof * area;
  const leastPreload = preload * (1 - TORQUE_SCATTER) * (1 - RELAXATION);
  const stress = Math.sqrt(pow(load.tension, 2) + 3 * pow(load.shear, 2)) / area;
  const strengthUse = (load.factor * stress) / strength.yield;
  const openingUse = (load.factor * load.tension) / leastPreload;
  return {
    size: `M${d}`,
    diameterDash: String(d),
    ok: strengthUse <= 1 && openingUse <= 1,
    strengthUse: round6(strengthUse),
    openingUse: round6(openingUse),
    stressAreaMm2: round6(area),
    preloadN: round6(preload),
    torqueNm: round6((load.nutFactor * preload * d) / 1000),
  };
}

const force = (what: string): z.ZodObject<{ value: z.ZodNumber; unit: z.ZodString }> =>
  z
    .object({
      value: z.number().nonnegative().describe('Force magnitude, expressed in `unit`.'),
      unit: z.string().describe("Force unit of the value, e.g. 'N', 'kN', 'lbf'."),
    })
    .describe(what);

/**
 * @affects nothing (query)
 * @invariant ISO metric coarse threads M3 to M24 of the bundled set; needs no catalogue in the document
 * @failure no load -> FAST_LOAD_MISSING; not a force unit -> MAT_UNIT_DIMENSION; larger than M24 needed -> data.ok = false (FAST_LOAD_TOO_LARGE)
 */
export const sizeBolt = defineCommand({
  name: 'size_bolt',
  annotations: { readOnly: true },
  description:
    'Which bolt do I need: the smallest ISO metric bolt (M3 to M24, coarse thread) for a load per bolt, with its tightening torque (read-only, needs no ' +
    'catalogue). Give tension (pull along the bolt) and / or shear (sideways), the property class and the safety factor on both checks: ' +
    '(1) strength: factor * sqrt(F^2 + 3 V^2) / As <= yield, thread in the shear plane; (2) the joint stays closed: factor * F <= the least preload ' +
    '(75 % of the proof load, less 35 % torque-wrench scatter and 5 % relaxation). Torque = nutFactor * preload * d. First sizing for a static load: ' +
    'fatigue, prying, bearing and tear-out of the plates and thread stripping are not covered. Returns data { ok, recommended, sizes[], assumptions, notCovered }. ' +
    'Next: insert_fastener_stack (add_metric_fasteners first), then bolted_joint_check for the margins.',
  params: z.object({
    tension: force('Pull along one bolt { value, unit }. Default 0').optional(),
    shear: force('Sideways force on one bolt { value, unit }, carried by the bolt and not by friction. Default 0').optional(),
    propertyClass: z
      .enum(CLASS_NAMES)
      .optional()
      .describe('Strength class marked on the head: "4.6", "8.8" (default), "10.9", "12.9" or stainless "A2-70".'),
    safetyFactor: z
      .number()
      .min(1)
      .optional()
      .describe(`Required factor on both checks (default ${DEFAULT_FACTOR}, reported as defaulted).`),
    nutFactor: z
      .number()
      .positive()
      .max(1)
      .optional()
      .describe(`Torque coefficient K of T = K F d (default ${DRY_NUT_FACTOR}: dry steel; about 0.15 when oiled).`),
  }),
  run: (doc, params): CommandResult => {
    const newtons = (given: { value: number; unit: string } | undefined): number | null =>
      given === undefined ? 0 : convertTo(given.value, given.unit, 'N');
    const tension = newtons(params.tension);
    const shear = newtons(params.shear);
    if (tension === null || shear === null)
      return refuse(doc, 'size_bolt', 'MAT_UNIT_DIMENSION', 'tension and shear need a force unit (N, kN, lbf)');
    if (tension === 0 && shear === 0)
      return refuse(doc, 'size_bolt', 'FAST_LOAD_MISSING', 'give the pull or the sideways force on one bolt');
    const propertyClass = params.propertyClass ?? '8.8';
    const strength: PropertyClass = CLASSES[propertyClass];
    const factor = params.safetyFactor ?? DEFAULT_FACTOR;
    const load = { tension, shear, factor, nutFactor: params.nutFactor ?? DRY_NUT_FACTOR };
    const sizes = METRIC_ROWS.map((metric) => checkSize(metric, strength, load));
    const recommended = sizes.find(({ ok }) => ok) ?? null;
    const data = {
      ok: recommended !== null,
      recommended,
      propertyClass,
      safetyFactor: { value: factor, defaulted: params.safetyFactor === undefined },
      loadN: { tension: round6(tension), shear: round6(shear) },
      sizes,
      assumptions: [
        `${strength.source} class ${propertyClass}: yield ${strength.yield} MPa, proof ${strength.proof} MPa${propertyClass === 'A2-70' ? ' (0.9 of the yield)' : ''}`,
        `Tightened to ${PRELOAD_SHARE * 100} % of the proof load; a torque wrench may leave it ${TORQUE_SCATTER * 100} % lower and it settles by ${RELAXATION * 100} %`,
        `Torque coefficient ${load.nutFactor}${params.nutFactor === undefined ? ' (dry steel, default)' : ''}`,
        'The nut has the same class; the thread is in the shear plane',
      ],
      notCovered: ['fatigue', 'prying', 'bearing and tear-out of the plates', 'thread stripping'],
      reviewRequired: true,
    };
    if (recommended === null)
      return {
        ...report(
          doc,
          `size_bolt: no size up to M24 class ${propertyClass} carries the load with factor ${factor} (FAST_LOAD_TOO_LARGE); no-op.`,
          data,
        ),
        error: fastenerError('FAST_LOAD_TOO_LARGE'),
      };
    return report(
      doc,
      `size_bolt: ${recommended.size} class ${propertyClass}, tighten to ${recommended.torqueNm.toPrecision(3)} N*m (factor ${factor}; static load, first sizing).`,
      data,
    );
  },
});

/**
 * @affects fasteners.catalogs (ISO4017, ISO4032, ISO7089)
 * @invariant families already present are left as they are
 */
export const addMetricFasteners = defineCommand({
  name: 'add_metric_fasteners',
  annotations: { idempotent: true },
  description:
    'Add the bundled ISO metric set to the document catalogue: hexagon head screws ISO4017 (M3 to M24, listed lengths), nuts ISO4032 and flat washers ISO7089, with ' +
    'their dimensions and clearance holes. No file needed. Families already present are kept. Next: size_bolt, select_fastener { family: "ISO4017", ' +
    'diameterDash: "8", nut: "ISO4032", washer: "ISO7089", ... }, insert_fastener_stack.',
  params: z.object({}),
  run: (doc): CommandResult => {
    const present = fastenerModel(doc).catalogs;
    const missing = METRIC_FAMILIES.filter(({ id }) => !Object.hasOwn(present, id));
    if (missing.length === 0)
      return report(doc, 'add_metric_fasteners: the ISO metric set is already in the document; nothing changed.', { added: [] });
    const catalogs = { ...present, ...Object.fromEntries(missing.map((family) => [family.id, family])) };
    const added = missing.map(({ id }) => id);
    return {
      ...changed(withFasteners(doc, { catalogs }), `Added the ISO metric set: ${added.join(', ')} (M3 to M24).`, []),
      data: { added },
    };
  },
});
