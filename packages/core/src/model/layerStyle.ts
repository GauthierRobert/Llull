/**
 * Layer and entity line style (EN11): named linetypes with dash patterns, ISO lineweights, layer filters, per-view layer overrides.
 * An entity without `linetype` / `lineweight` is ByLayer; a layer without them is `continuous` at the default weight.
 * @invariant `Layer.linetype` / `DrawingView.layerOverrides[*].linetype` / `BaseEntity.linetype` are `LINETYPE_NAMES`; every lineweight is in `LINEWEIGHTS_MM`
 * @invariant every id in a group filter and every `layerOverrides` key names a layer; both are pruned by `delete_layer`
 */

export const LINETYPE_NAMES = ['continuous', 'dashed', 'hidden', 'center', 'phantom', 'dot', 'dashdot'] as const;
export type LinetypeName = (typeof LINETYPE_NAMES)[number];

/** [dash, gap, dash, gap, …] in MILLIMETRES at linetype scale 1 (ISO acadiso.lin); a dash of 0 is a dot. `continuous` has no pattern. */
export const LINETYPE_PATTERNS: Readonly<Record<LinetypeName, ReadonlyArray<number>>> = {
  continuous: [],
  dashed: [12.7, 6.35],
  hidden: [6.35, 3.175],
  center: [31.75, 6.35, 6.35, 6.35],
  phantom: [31.75, 6.35, 6.35, 6.35, 6.35, 6.35],
  dot: [0, 6.35],
  dashdot: [12.7, 6.35, 0, 6.35],
};

/** ISO 128 / ISO 9175 line widths, millimetres. */
export const LINEWEIGHTS_MM = [0.13, 0.18, 0.25, 0.35, 0.5, 0.7, 1, 1.4, 2] as const;
export type Lineweight = (typeof LINEWEIGHTS_MM)[number];

/** Width of a layer / entity with no lineweight. */
export const DEFAULT_LINEWEIGHT_MM = 0.25;

const LINETYPE_SET: ReadonlySet<unknown> = new Set(LINETYPE_NAMES);
const LINEWEIGHT_SET: ReadonlySet<unknown> = new Set(LINEWEIGHTS_MM);

export const isLinetypeName = (value: unknown): value is LinetypeName => LINETYPE_SET.has(value);
export const isLineweightMm = (value: unknown): value is Lineweight => LINEWEIGHT_SET.has(value);

/** Linetype scale bounds (a pattern repeated 1000x finer or coarser is the most a drawing needs). */
export const MIN_LINETYPE_SCALE = 0.001;
export const MAX_LINETYPE_SCALE = 1000;

export const isLinetypeScale = (value: unknown): value is number =>
  typeof value === 'number' && value >= MIN_LINETYPE_SCALE && value <= MAX_LINETYPE_SCALE;

/** Style fields shared by layers and entities (entities: absent = ByLayer). */
export interface LineStyleFields {
  linetype?: LinetypeName;
  lineweight?: Lineweight;
}

/** A named layer filter: a property filter (every given criterion must match) or a group filter (explicit layer ids). */
export type LayerFilter =
  | {
      readonly id: string;
      name: string;
      readonly kind: 'property';
      /** Layer-name glob: `*` any run, `?` one character, case-insensitive. */
      namePattern?: string;
      /** Exact layer tint, `#rrggbb` (case-insensitive). */
      color?: string;
      visible?: boolean;
      locked?: boolean;
    }
  | { readonly id: string; name: string; readonly kind: 'group'; layerIds: string[] };

export interface LayerStyleFields {
  /** Absent until the first `create_layer_filter`. Presentation only: filters narrow the Layers list, they never change a layer. */
  layerFilters?: Record<string, LayerFilter>;
}

/** What a drawing-sheet view changes for one layer, for that view only. */
export interface ViewLayerOverride extends LineStyleFields {
  /** false hides the layer's solids in this view. */
  visible?: boolean;
  /** `#rrggbb` line colour for the layer's lines in this view. */
  color?: string;
}

/** Case-insensitive glob match with `*` and `?`, iterative (no regex: a hostile pattern cannot backtrack). @pure */
export function globMatches(pattern: string, text: string): boolean {
  const [p, t] = [pattern.toLowerCase(), text.toLowerCase()];
  let [pi, ti, star, mark] = [0, 0, -1, 0];
  while (ti < t.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === t[ti])) {
      pi += 1;
      ti += 1;
    } else if (pi < p.length && p[pi] === '*') {
      star = pi;
      mark = ti;
      pi += 1;
    } else if (star >= 0) {
      pi = star + 1;
      mark += 1;
      ti = mark;
    } else return false;
  }
  while (pi < p.length && p[pi] === '*') pi += 1;
  return pi === p.length;
}

interface FilterableLayer {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  readonly locked: boolean;
  readonly color?: string | undefined;
}

/** Whether `layer` passes `filter`. @pure */
export function layerMatchesFilter(layer: FilterableLayer, filter: LayerFilter): boolean {
  if (filter.kind === 'group') return filter.layerIds.includes(layer.id);
  return (
    (filter.namePattern === undefined || globMatches(filter.namePattern, layer.name)) &&
    (filter.color === undefined || layer.color?.toLowerCase() === filter.color.toLowerCase()) &&
    (filter.visible === undefined || layer.visible === filter.visible) &&
    (filter.locked === undefined || layer.locked === filter.locked)
  );
}

/** The effective style of one entity. */
export interface ResolvedLineStyle {
  readonly linetype: LinetypeName;
  /** Null = the default weight (`DEFAULT_LINEWEIGHT_MM`). */
  readonly lineweightMm: number | null;
  /** Dash pattern in document units (layer linetype scale applied, millimetres converted); empty = continuous. */
  readonly pattern: ReadonlyArray<number>;
}

interface StyledLayer extends LineStyleFields {
  readonly linetypeScale?: number | undefined;
}

/** ByLayer resolution (`mmPerUnit` = `MM_PER_UNIT[doc.units]`, patterns are millimetres): the entity's own linetype / lineweight, else its layer's, else continuous at the default weight. @pure */
export function resolveLineStyle(entity: LineStyleFields, layer: StyledLayer | undefined, mmPerUnit = 1): ResolvedLineStyle {
  const linetype = entity.linetype ?? layer?.linetype ?? 'continuous';
  const scale = layer?.linetypeScale ?? 1;
  return {
    linetype,
    lineweightMm: entity.lineweight ?? layer?.lineweight ?? null,
    pattern: LINETYPE_PATTERNS[linetype].map((length) => (length * scale) / mmPerUnit),
  };
}
