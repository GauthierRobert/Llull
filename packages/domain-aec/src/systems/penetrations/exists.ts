/** Whether a service run (pipe run, duct run, containment run) or a building element with `id` exists. */

import type { CadDocument } from '@core/model/types';
import { getBuilding } from '../../building/model';
import { getPiping } from '../../plant/piping/model';
import { getElectrical } from '../electrical/model';
import { getHvac } from '../hvac/model';
import { own } from '../shared/own';

export const serviceOrElementExists = (doc: CadDocument, id: string): boolean =>
  own(getPiping(doc).runs, id) !== undefined ||
  own(getHvac(doc).runs, id) !== undefined ||
  own(getElectrical(doc).runs, id) !== undefined ||
  own(getBuilding(doc).elements, id) !== undefined;
