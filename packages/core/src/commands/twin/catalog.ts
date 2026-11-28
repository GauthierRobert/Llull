/** Digital-twin data (RV1 RV-M7): data sources, tag bindings, live colour maps, replay, queries. */

import { commandCatalog } from '../schema';
import { bindDataSource } from './bindDataSource';
import { refreshDataSource } from './refreshDataSource';
import { removeDataSource } from './removeDataSource';
import { snapshotLiveData } from './snapshotLiveData';
import { removeTagBinding, setTagBinding } from './tagBindings';
import { clearLiveColours, colourByLiveValue } from './colourMaps';
import { clearReplay, replayTimeRange } from './replay';
import { listDataSources, queryData, sampleLiveValues } from './queries';

export const twinCommands = commandCatalog(
  bindDataSource,
  refreshDataSource,
  removeDataSource,
  snapshotLiveData,
  setTagBinding,
  removeTagBinding,
  colourByLiveValue,
  clearLiveColours,
  replayTimeRange,
  clearReplay,
  listDataSources,
  queryData,
  sampleLiveValues,
);
