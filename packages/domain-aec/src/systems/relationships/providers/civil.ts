/** Relationships of trenches (S3P-M11): what a trench contains depends on it (relation `inTrench`: a run or element placed in the trench follows its excavation). */

import type { CadDocument } from '@core/model/types';
import { civilObjectsOf, getCivil } from '../../../civil/model';
import type { RelationEdge, RelationNode, RelationshipProvider } from '../registry';

const trenches = (doc: CadDocument): ReturnType<typeof civilObjectsOf<'trench'>> => civilObjectsOf(getCivil(doc), 'trench');

const nodes = (doc: CadDocument): RelationNode[] => trenches(doc).map((trench) => ({ id: trench.id, kind: 'trench', tag: trench.name }));

const edges = (doc: CadDocument): RelationEdge[] =>
  trenches(doc).flatMap((trench) => (trench.contains ?? []).map((id) => ({ child: id, parent: trench.id, relation: 'inTrench' })));

export const civilRelationships: RelationshipProvider = { name: 'civil', nodes, edges };
