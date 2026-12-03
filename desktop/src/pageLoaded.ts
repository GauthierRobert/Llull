/**
 * Resolves once the window's page has loaded (or failed to): the backend serves the page's scripts, so a large document opened at launch
 * must wait for it, or the backend's load holds the scripts back and the window stays blank (a 70 MB plant: ~6 s before the first frame).
 */

/** The part of Electron's `WebContents` read here. */
export interface LoadingPage {
  isLoading(): boolean;
  once(event: 'did-finish-load' | 'did-fail-load', listener: () => void): unknown;
}

export function pageLoaded(page: LoadingPage): Promise<void> {
  if (!page.isLoading()) return Promise.resolve();
  return new Promise((resolve) => {
    page.once('did-finish-load', resolve);
    page.once('did-fail-load', resolve);
  });
}
