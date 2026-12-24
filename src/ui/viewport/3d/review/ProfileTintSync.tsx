// In-Canvas sync adapter: the active colour profile (document.display) as tints for the entity renderers (tintStore profile layer).
// Evaluating the rules over a plant takes a while, so it runs in an idle slice after an edit; the previous colours stay meanwhile.

import { useEffect } from 'react';
import { entityPropertyProviders } from '@core/plugins/host';
import type { CadDocument } from '@core/model/types';
import { useDocumentWithoutSelection } from '@ui/store/useDocumentWithoutSelection';
import { useTintStore } from '@ui/store/tintStore';
import { profileTints } from './profileTints';

type Tints = ReturnType<typeof profileTints>;
/** Runs `task` later; returns its cancel. */
type Schedule = (task: () => void) => () => void;

const idle: Schedule = (task) => {
  if (typeof requestIdleCallback === 'function') {
    const handle = requestIdleCallback(() => task(), { timeout: 500 });
    return () => cancelIdleCallback(handle);
  }
  const handle = setTimeout(task, 16);
  return () => clearTimeout(handle);
};

/** Tints per document object: switching views remounts this component and must not colour the model again. */
const computed = new WeakMap<CadDocument, Tints>();

export function ProfileTintSync({ schedule = idle }: { readonly schedule?: Schedule }): null {
  const document = useDocumentWithoutSelection();
  useEffect(() => {
    const show = (tints: Tints): void => useTintStore.getState().setProfileTints(tints);
    const known = computed.get(document);
    if (known !== undefined) {
      show(known);
      return undefined;
    }
    return schedule(() => {
      const tints = profileTints(document, entityPropertyProviders());
      computed.set(document, tints);
      show(tints);
    });
  }, [document, schedule]);
  useEffect(() => () => useTintStore.getState().setProfileTints(new Map()), []);
  return null;
}
