// Projects the 2D view's solids off the main thread (technicalViewProtocol.ts): a big plant takes seconds and the window must stay live.

import { TechnicalViewMirror, type TechnicalViewRequest } from './technicalViewProtocol';

const mirror = new TechnicalViewMirror();

self.onmessage = (event: MessageEvent<TechnicalViewRequest>): void => {
  (self as unknown as Worker).postMessage(mirror.answer(event.data));
};
