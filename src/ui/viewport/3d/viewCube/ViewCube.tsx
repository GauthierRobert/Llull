// The view orientation widget: a labelled cube showing how the model is turned. A face, an edge or a corner turns the camera to look
// from there; the coloured edges are the X / Y / Z axes.

import './viewCube.css';
import { CUBE_FACES, faceMatrix, zoneDirection, type Zone } from './viewCubeMath';
import { registerCube } from './cubeElement';
import { turnCameraTo } from './turnCamera';

const HALF = 31;
const ZONES: readonly Zone[] = [-1, 0, 1];
const WORDS = { u: ['left ', '', 'right '], v: ['top ', '', 'bottom '] } as const;
const AXES = ['x', 'y', 'z'] as const;

export function ViewCube(): React.ReactElement {
  return (
    <div className="view-cube" role="group" aria-label="View cube">
      <div className="view-cube__body" ref={registerCube}>
        {CUBE_FACES.map((face) => (
          <div key={face.name} className="view-cube__face" style={{ transform: faceMatrix(face, HALF) }}>
            <span className="view-cube__label">{face.name}</span>
            {ZONES.flatMap((sv) =>
              ZONES.map((su) => (
                <button
                  key={`${su}:${sv}`}
                  type="button"
                  className="view-cube__zone"
                  tabIndex={su === 0 && sv === 0 ? 0 : -1}
                  aria-label={`Look from ${WORDS.v[sv + 1] ?? ''}${WORDS.u[su + 1] ?? ''}${face.name.toLowerCase()}`}
                  onClick={() => turnCameraTo(zoneDirection(face, su, sv))}
                />
              )),
            )}
          </div>
        ))}
        {AXES.map((axis) => (
          <span key={axis} className={`view-cube__axis view-cube__axis--${axis}`} aria-hidden="true">
            {axis.toUpperCase()}
          </span>
        ))}
      </div>
    </div>
  );
}
