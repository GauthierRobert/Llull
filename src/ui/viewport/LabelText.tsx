// The only drei <Text> of the viewports: the self-hosted font (troika's default is fetched from a CDN, refused offline and by the page
// policy, and its label then suspends forever) inside its own <Suspense>. drei <Text> suspends on first use while the font loads; under the
// scene's shared boundary that discards the whole first render of a big document (plant plan, instance geometry, BVH) and redoes it.

import { type ComponentProps, Suspense } from 'react';
import { Text } from '@react-three/drei';
import { TEXT_FONT_URL } from './textFont';

type LabelTextProps = Omit<ComponentProps<typeof Text>, 'font'>;

export function LabelText(props: LabelTextProps): React.ReactElement {
  return (
    <Suspense fallback={null}>
      <Text font={TEXT_FONT_URL} {...props} />
    </Suspense>
  );
}
