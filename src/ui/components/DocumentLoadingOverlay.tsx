// The loading screen of a large document (documentLoadingStore): a small isometric plant assembling itself, slab by slab, under an orbiting
// marker. Every moving part is an HTML box animated through transform / opacity only, which the compositor runs on its own thread: the
// screen keeps moving while the main thread parses the snapshot and builds the scene (an SVG or JS-driven animation would freeze with it).

import { useDocumentLoadingStore } from '@ui/store/documentLoadingStore';

const SLABS = [0, 1, 2] as const;

/** One isometric slab (top face + two sides), 64 x 40 user units. */
function Slab(): React.ReactElement {
  return (
    <svg className="doc-loading__slab-art" viewBox="-33 -17 66 42" aria-hidden="true">
      <path className="doc-loading__face doc-loading__face--left" d="M-32 0 L0 16 L0 24 L-32 8 Z" />
      <path className="doc-loading__face doc-loading__face--right" d="M32 0 L0 16 L0 24 L32 8 Z" />
      <path className="doc-loading__face doc-loading__face--top" d="M0 -16 L32 0 L0 16 L-32 0 Z" />
    </svg>
  );
}

function megabytes(chars: number): string {
  return `${Math.max(1, Math.round(chars / 1_000_000))} MB`;
}

export function DocumentLoadingOverlay(): React.ReactElement | null {
  const load = useDocumentLoadingStore((s) => s.load);
  if (load === null) return null;
  return (
    <div className="doc-loading" role="status" aria-live="polite">
      <div className="doc-loading__card">
        <div className="doc-loading__stage" aria-hidden="true">
          <div className="doc-loading__orbit">
            <span className="doc-loading__satellite" />
          </div>
          <div className="doc-loading__shadow" />
          {SLABS.map((level) => (
            <div key={level} className={`doc-loading__slab doc-loading__slab--${level}`}>
              <Slab />
            </div>
          ))}
        </div>
        <p className="doc-loading__title">{load.hydrated ? 'Building the 3D scene' : 'Opening the model'}</p>
        <p className="doc-loading__detail">Large model · {megabytes(load.bytes)}</p>
        <div className="doc-loading__bar" aria-hidden="true">
          <span className="doc-loading__bar-fill" />
        </div>
      </div>
    </div>
  );
}
