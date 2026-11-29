/**
 * Colour-profile rules of render_view and BCF snapshots for the members of instance arrays: a member is read as the instance entity it stands for, with the
 * properties it inherits from its array (id, kind, layer, component, material).
 * @invariant the same rule picks a member as the equivalent explicit instance (rules on name, tag, material class or plugin properties never match a member: providers are not asked about members)
 */

import { compileProfile, referencedProperties } from '../../geometry/colourRules';
import type { ColourProfile, ColourRule, PropertyValue } from '../../model/display';
import { instanceMemberId } from '../../model/instanceArray';
import type { InstanceArray } from '../../model/instanceArray';
import type { CadDocument } from '../../model/types';

/** The property keys a member answers (the others never match a member). */
const MEMBER_KEYS: ReadonlySet<string> = new Set(['id', 'kind', 'is2D', 'layerId', 'layerName', 'materialId', 'componentId']);

export interface MemberProfile {
  /** The first rule that selects member `index` of `array`, or null. */
  ruleOf(array: InstanceArray, index: number): ColourRule | null;
  /** True when a rule tests the member id, so the rule must be evaluated member by member (else once per array). */
  readonly perMember: boolean;
  /** False when a rule tests a property members do not have (a plugin property): those clauses never match a member. */
  readonly covered: boolean;
}

/** The profile evaluated over the members of `doc`'s arrays. */
export function memberProfile(doc: CadDocument, profile: ColourProfile): MemberProfile {
  const compiled = compileProfile(profile);
  const keys = referencedProperties(profile);
  const perMember = keys.has('id');
  const bases = new Map<string, Record<string, PropertyValue | readonly PropertyValue[]>>();
  const baseOf = (array: InstanceArray): Record<string, PropertyValue | readonly PropertyValue[]> => {
    const known = bases.get(array.id);
    if (known !== undefined) return known;
    const bag: Record<string, PropertyValue | readonly PropertyValue[]> = {
      kind: 'instance',
      is2D: false,
      layerId: array.layerId,
      componentId: array.componentId,
    };
    const layer = doc.layers[array.layerId];
    if (layer !== undefined) bag['layerName'] = layer.name;
    if (array.materialId !== undefined) bag['materialId'] = array.materialId;
    bases.set(array.id, bag);
    return bag;
  };
  const rules = new Map<string, ColourRule | null>();
  const byMember = new Map<string, ColourRule | null>();
  return {
    perMember,
    covered: [...keys].every((key) => MEMBER_KEYS.has(key)),
    ruleOf: (array, index) => {
      if (perMember) {
        const id = instanceMemberId(array.id, index);
        if (byMember.has(id)) return byMember.get(id) ?? null;
        const rule = compiled.select({ ...baseOf(array), id });
        byMember.set(id, rule);
        return rule;
      }
      const known = rules.get(array.id);
      if (known !== undefined) return known;
      const rule = compiled.select(baseOf(array));
      rules.set(array.id, rule);
      return rule;
    },
  };
}
