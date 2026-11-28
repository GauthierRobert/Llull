/**
 * A parsed layer as a composed scene graph: prims indexed by path, `over` opinions merged into their `def`, internal references expanded
 * (the referencing prim's attributes and children are stronger than the referenced ones). An `instanceable` prim keeps its target path
 * (`instanceOf`) so the importer can make it a component instance instead of expanding it. A reference to another file refuses USD_EXTERNAL_REFERENCE.
 */

import { type UsdAttribute, type UsdLayer, type UsdPrim, type UsdValue } from './usdaParser';
import { UsdError } from './usdaLexer';

export interface StagePrim {
  /** Path of the prim in the layer (a prim expanded from a reference keeps its own path in the referenced subtree). */
  readonly path: string;
  readonly name: string;
  readonly typeName: string;
  readonly metadata: Readonly<Record<string, UsdValue>>;
  readonly attributes: ReadonlyMap<string, UsdAttribute>;
  readonly relationships: ReadonlyMap<string, readonly string[]>;
  readonly children: readonly StagePrim[];
  /** Path of the prim an `instanceable` prim references (its component), else null. */
  readonly instanceOf: string | null;
}

const MAX_REFERENCE_DEPTH = 32;

const isRecord = (value: unknown): value is Record<string, UsdValue> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Targets of a `references` / `payload` metadata value: `{ asset?, path? }` entries. */
function targetsOf(value: UsdValue | undefined): Array<{ asset?: string; path?: string }> {
  if (value === undefined || value === null) return [];
  return (Array.isArray(value) ? (value as readonly UsdValue[]) : [value]).flatMap((item) =>
    isRecord(item)
      ? [
          {
            ...(typeof item['asset'] === 'string' ? { asset: item['asset'] } : {}),
            ...(typeof item['path'] === 'string' ? { path: item['path'] } : {}),
          },
        ]
      : [],
  );
}

/** A raw prim with its `over` / repeated opinions merged. */
interface RawPrim {
  readonly specifier: UsdPrim['specifier'];
  readonly typeName: string;
  readonly name: string;
  metadata: Record<string, UsdValue>;
  readonly attributes: Map<string, UsdAttribute>;
  readonly relationships: Map<string, readonly string[]>;
  readonly children: Map<string, RawPrim>;
}

function mergeInto(target: RawPrim, prim: UsdPrim): void {
  target.metadata = { ...target.metadata, ...prim.metadata };
  for (const [name, attribute] of prim.attributes) target.attributes.set(name, attribute);
  for (const [name, targets] of prim.relationships) target.relationships.set(name, targets);
  for (const child of prim.children) addChild(target, child);
}

function addChild(parent: RawPrim, prim: UsdPrim): void {
  const known = parent.children.get(prim.name);
  if (known !== undefined) {
    mergeInto(known, prim);
    return;
  }
  const raw: RawPrim = {
    specifier: prim.specifier,
    typeName: prim.typeName,
    name: prim.name,
    metadata: {},
    attributes: new Map(),
    relationships: new Map(),
    children: new Map(),
  };
  parent.children.set(prim.name, raw);
  mergeInto(raw, prim);
}

/** `local` opinions over `base` (a prim both referenced and overridden): attributes and relationships replace by name, children merge. */
function overlay(base: StagePrim, local: StagePrim): StagePrim {
  const children = new Map(base.children.map((child) => [child.name, child] as const));
  for (const child of local.children) {
    const below = children.get(child.name);
    children.set(child.name, below === undefined ? child : overlay(below, child));
  }
  const metadata = { ...base.metadata, ...local.metadata };
  return {
    path: local.path,
    name: local.name,
    typeName: local.typeName === '' ? base.typeName : local.typeName,
    metadata,
    attributes: new Map([...base.attributes, ...local.attributes]),
    relationships: new Map([...base.relationships, ...local.relationships]),
    children: [...children.values()],
    instanceOf: local.instanceOf ?? base.instanceOf,
  };
}

export class Stage {
  private readonly root: RawPrim;
  private readonly composed = new Map<string, StagePrim | null>();
  /** A raw prim composes to the same immutable result wherever it is referenced, so a reference bomb shares nodes instead of copying them (the importer's prim budget bounds the walk). */
  private readonly memo = new Map<RawPrim, StagePrim>();
  readonly defaultPrim: string | null;
  readonly metadata: Readonly<Record<string, UsdValue>>;

  constructor(layer: UsdLayer) {
    this.root = {
      specifier: 'def',
      typeName: '',
      name: '',
      metadata: {},
      attributes: new Map(),
      relationships: new Map(),
      children: new Map(),
    };
    for (const prim of layer.roots) addChild(this.root, prim);
    this.metadata = layer.metadata;
    const subLayers = layer.metadata['subLayers'];
    if (Array.isArray(subLayers) && subLayers.length > 0)
      throw new UsdError('USD_EXTERNAL_REFERENCE', 'the layer lists subLayers (other files), which are never read');
    const dp = layer.metadata['defaultPrim'];
    this.defaultPrim = typeof dp === 'string' ? dp : null;
  }

  private rawAt(path: string): RawPrim | null {
    let prim: RawPrim | null = this.root;
    for (const part of path.split('/').filter((p) => p !== '')) {
      prim = prim.children.get(part) ?? null;
      if (prim === null) return null;
    }
    return prim === this.root ? null : prim;
  }

  /** The composed prim at `path`, or null. */
  at(path: string): StagePrim | null {
    if (this.composed.has(path)) return this.composed.get(path) ?? null;
    const raw = this.rawAt(path);
    const prim = raw === null ? null : this.compose(raw, path, new Set());
    this.composed.set(path, prim);
    return prim;
  }

  /** The prims at the top of the layer, in file order. */
  roots(): StagePrim[] {
    return [...this.root.children.entries()].flatMap(([name, raw]) => {
      const prim = raw.specifier === 'def' ? this.at(`/${name}`) : null;
      return prim === null ? [] : [prim];
    });
  }

  private compose(raw: RawPrim, path: string, visiting: Set<string>): StagePrim {
    const known = this.memo.get(raw);
    if (known !== undefined) return known;
    if (visiting.size > MAX_REFERENCE_DEPTH)
      throw new UsdError('USD_MALFORMED', `references nested deeper than ${MAX_REFERENCE_DEPTH} levels at ${path}`);
    const attributes = new Map<string, UsdAttribute>();
    const relationships = new Map<string, readonly string[]>();
    const children = new Map<string, StagePrim>();
    let typeName = raw.typeName;
    let metadata: Record<string, UsdValue> = {};
    let instanceOf: string | null = null;
    for (const key of ['payload', 'references'] as const)
      for (const target of targetsOf(raw.metadata[key])) {
        if (target.asset !== undefined)
          throw new UsdError(
            'USD_EXTERNAL_REFERENCE',
            `${path} ${key} the file '${target.asset}': files other than this layer are never read`,
          );
        if (target.path === undefined || key === 'payload') continue;
        const referenced = this.rawAt(target.path);
        if (referenced === null) throw new UsdError('USD_MALFORMED', `${path} references ${target.path}, which does not exist`);
        if (visiting.has(target.path)) throw new UsdError('USD_MALFORMED', `${path} references ${target.path} in a cycle`);
        const base = this.compose(referenced, target.path, new Set([...visiting, target.path]));
        if (typeName === '') typeName = base.typeName;
        for (const [name, attribute] of base.attributes) attributes.set(name, attribute);
        for (const [name, targets] of base.relationships) relationships.set(name, targets);
        for (const child of base.children) children.set(child.name, child);
        metadata = { ...base.metadata, ...metadata };
        instanceOf ??= target.path;
      }
    for (const [name, attribute] of raw.attributes) attributes.set(name, attribute);
    for (const [name, targets] of raw.relationships) relationships.set(name, targets);
    for (const [name, child] of raw.children) {
      if (child.specifier === 'class') continue;
      if (child.specifier === 'over' && !children.has(name)) continue;
      const local = this.compose(child, `${path}/${name}`, visiting);
      const below = children.get(name);
      children.set(name, below === undefined ? local : overlay(below, local));
    }
    metadata = { ...metadata, ...raw.metadata };
    const result: StagePrim = {
      path,
      name: raw.name,
      typeName,
      metadata,
      attributes,
      relationships,
      children: [...children.values()],
      instanceOf: metadata['instanceable'] === true || metadata['instanceable'] === 1 ? instanceOf : null,
    };
    this.memo.set(raw, result);
    return result;
  }
}
