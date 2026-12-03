/** Relationships of drawings: a drawing depends on its drawing volume (or the object of a query) and its view style; a view style on the label rules its rules use; a key plan on the volumes it shows. */

import type { CadDocument } from '@core/model/types';
import { drawingsOf, getDrawings } from '../../drawings/model';
import { ownValues } from '../../shared/own';
import type { RelationEdge, RelationNode, RelationshipProvider } from '../registry';

export const styleNodeId = (id: string): string => `viewstyle:${id}`;
export const labelNodeId = (id: string): string => `labelrule:${id}`;

function nodes(doc: CadDocument): RelationNode[] {
  const slice = getDrawings(doc);
  return [
    ...drawingsOf(slice).map((drawing) => ({ id: drawing.id, kind: 'drawing', tag: drawing.name })),
    ...ownValues(slice.viewStyles, slice.styleOrder).map((style) => ({ id: styleNodeId(style.id), kind: 'viewStyle', tag: style.id })),
    ...ownValues(slice.labelRules, slice.labelRuleOrder).map((rule) => ({ id: labelNodeId(rule.id), kind: 'labelRule', tag: rule.id })),
  ];
}

function edges(doc: CadDocument): RelationEdge[] {
  const slice = getDrawings(doc);
  const out: RelationEdge[] = [];
  for (const drawing of drawingsOf(slice)) {
    out.push({
      child: drawing.id,
      parent: drawing.source.kind === 'volume' ? drawing.source.spaceId : drawing.source.objectId,
      relation: drawing.source.kind === 'volume' ? 'drawsVolume' : 'drawsObject',
    });
    out.push({ child: drawing.id, parent: styleNodeId(drawing.viewStyle), relation: 'usesViewStyle' });
    for (const volume of drawing.keyPlan ?? []) out.push({ child: drawing.id, parent: volume, relation: 'keyPlanShows' });
  }
  for (const style of ownValues(slice.viewStyles, slice.styleOrder))
    for (const rule of style.rules)
      for (const label of rule.label ?? [])
        out.push({ child: styleNodeId(style.id), parent: labelNodeId(label), relation: 'usesLabelRule' });
  return out;
}

export const drawingsRelationships: RelationshipProvider = { name: 'drawings', nodes, edges };
