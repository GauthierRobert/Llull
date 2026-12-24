// Cue for the MechanismsPanel highlight: dashed line + kind label between constrained entities, or an axis arrow at
// joint instance `a` (revolute cyan, prismatic magenta); inside the floating-origin group.

import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import { LabelText } from '@ui/viewport/LabelText';
import * as THREE from 'three';
import { useStore, useViewportStore } from '@ui/store';
import type { CadDocument, Constraint, Joint, Vec3 } from '@core/model/types';
import { axisVector } from '@lib/axis';
import { positionsGeometry } from '../lineGeometry';
import { useDisposable } from '../useDisposable';
import { Arrow, Dot, arrowDimensions } from './arrows/Arrow';
import { useOrientation } from './arrows/orientation';
import { ScreenSized } from './arrows/ScreenSized';

const REVOLUTE_COLOR = '#00e5ff';
const PRISMATIC_COLOR = '#e040fb';
const CONSTRAINT_COLOR = '#ffd740';

type Entities = CadDocument['entities'];

const ORIGIN: Vec3 = [0, 0, 0];

/** Stable while unedited; origin when missing. */
function positionOf(entityId: string, entities: Entities): Vec3 {
  return entities[entityId]?.position ?? ORIGIN;
}

function ConstraintLine({ constraint, entities }: { constraint: Constraint; entities: Entities }): React.ReactElement | null {
  const posA = positionOf(constraint.a.entityId, entities);
  const posB = positionOf(constraint.b.entityId, entities);

  const geometry = useDisposable(() => positionsGeometry([...posA, ...posB]), [posA, posB]);
  const material = useDisposable(
    () =>
      new THREE.LineDashedMaterial({
        color: CONSTRAINT_COLOR,
        dashSize: 0.3,
        gapSize: 0.15,
        depthTest: false,
        transparent: true,
        opacity: 0.85,
      }),
    [],
  );

  if (Math.hypot(posB[0] - posA[0], posB[1] - posA[1], posB[2] - posA[2]) < 1e-6) return null;

  return (
    <>
      <lineSegments geometry={geometry} material={material} renderOrder={998} />
      <LabelText
        position={[(posA[0] + posB[0]) / 2, (posA[1] + posB[1]) / 2, (posA[2] + posB[2]) / 2 + 0.25]}
        fontSize={0.35}
        color={CONSTRAINT_COLOR}
        anchorX="center"
        anchorY="middle"
        depthOffset={-1}
        renderOrder={999}
        data-testid="constraint-label"
      >
        {constraint.kind}
      </LabelText>
    </>
  );
}

/** Length of the joint axis arrow on screen, pixels. */
const ARROW_PX = 72;

function JointArrow({ joint, entities }: { joint: Joint; entities: Entities }): React.ReactElement {
  const color = joint.kind === 'revolute' ? REVOLUTE_COLOR : PRISMATIC_COLOR;
  const quaternion = useOrientation(axisVector(joint.axis));
  return (
    <ScreenSized position={positionOf(joint.a.instanceId, entities)} quaternion={quaternion} name="joint-axis">
      <Arrow {...arrowDimensions(ARROW_PX, 1.35)} color={color} renderOrder={998} />
      <Dot radius={4} color={color} renderOrder={998} />
    </ScreenSized>
  );
}

/** Invalidates the demand canvas on change. */
export function MechanismOverlay(): React.ReactElement | null {
  const mechanismSelection = useViewportStore((s) => s.mechanismSelection);
  const entities = useStore((s) => s.document.entities);
  const constraints = useStore((s) => s.document.constraints);
  const joints = useStore((s) => s.document.joints);
  const { invalidate } = useThree();

  useEffect(() => {
    invalidate();
  }, [mechanismSelection, invalidate]);

  if (!mechanismSelection) return null;

  if (mechanismSelection.kind === 'constraint') {
    const constraint = constraints[mechanismSelection.id];
    if (!constraint) return null;
    return <ConstraintLine constraint={constraint} entities={entities} />;
  }

  if (mechanismSelection.kind === 'joint') {
    const joint = joints[mechanismSelection.id];
    if (!joint) return null;
    return <JointArrow joint={joint} entities={entities} />;
  }

  return null;
}
