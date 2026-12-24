// The grip of a one-axis drag (extrude, fillet, shell, face handle), in pixels inside <ScreenSized> with +Y the positive direction: a
// ringed dot at the value point, one full arrow forward and a small head backward - it drags both ways.

import { Arrow, Dot } from './Arrow';
import { useHandlePalette } from './palette';

/** Forward reach of the grip from the value point, pixels. */
export const GRIP_PX = 46;

export function DragGrip({
  color,
  length = GRIP_PX,
  renderOrder,
}: {
  color: string;
  length?: number;
  renderOrder: number;
}): React.ReactElement {
  const palette = useHandlePalette();
  return (
    <>
      <Arrow length={length} head={20} headRadius={8} radius={2.4} rim={1.5} from={4} color={color} renderOrder={renderOrder} />
      <group rotation={[Math.PI, 0, 0]}>
        <Arrow length={19} head={10} headRadius={5} radius={2} rim={1.5} from={4} color={color} renderOrder={renderOrder} />
      </group>
      <Dot radius={5.5} color={color} renderOrder={renderOrder + 2} />
      <Dot radius={2.4} color={palette.halo} renderOrder={renderOrder + 4} rim={0} />
    </>
  );
}
