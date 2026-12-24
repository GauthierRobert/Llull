/** Install the time-series port of a host (RV1 RV-M7): the backend (store + broker bridge fed by the live document) or a CLI process (store only). */

import { setTimeSeriesPort } from '@core/geometry/timeSeries';
import { getLiveDoc, observeLiveDoc } from '../live/liveDocument';
import { createMqttBridge, type MqttBridge, type MqttBridgeOptions } from './mqttBridge';
import { defaultSeriesStore, type SeriesStore } from './store';

/** The CLI: batches live in the store; a one-shot process holds no broker connection, so `live` is always null. */
export function installSeriesStore(store: SeriesStore = defaultSeriesStore()): void {
  setTimeSeriesPort({ write: (samples) => store.write(samples), read: (key) => store.read(key), live: () => null });
}

/**
 * The backend: batches in the store, `live` from the broker bridge, which follows the live document (connect / disconnect after every change).
 * Returns the bridge and a function that undoes the installation (tests, shutdown).
 */
export function installSeriesBackend(
  store: SeriesStore = defaultSeriesStore(),
  options: MqttBridgeOptions = {},
): { readonly bridge: MqttBridge; readonly uninstall: () => void } {
  const bridge = createMqttBridge(options);
  setTimeSeriesPort({ write: (samples) => store.write(samples), read: (key) => store.read(key), live: (id) => bridge.live(id) });
  const unobserve = observeLiveDoc((doc) => bridge.reconcile(doc));
  bridge.reconcile(getLiveDoc());
  return {
    bridge,
    uninstall: () => {
      unobserve();
      bridge.close();
      setTimeSeriesPort(null);
    },
  };
}
