// Builds the full-resolution render geometry of a heavy solid off the main thread (fullGeometryProtocol.ts, fullGeometryStream.ts).

import { answerFullGeometry, type FullGeometryRequest } from './fullGeometryProtocol';

self.onmessage = (event: MessageEvent<FullGeometryRequest>): void => {
  const { answer, transfer } = answerFullGeometry(event.data);
  (self as unknown as Worker).postMessage(answer, transfer);
};
