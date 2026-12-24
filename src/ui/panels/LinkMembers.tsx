// Per-member visibility of a linked document (RV1 §5f): the entities of the link's main component, each with an eye that hides it through
// set_link_override { hiddenEntityIds }. Presentation only; the override list is document data.

import React from 'react';
import type { DocumentLink } from '@core/model/documentLink';
import { Icon } from '@ui/components/Icon';
import { useStore } from '@ui/store';

/** Members listed at most (a link can hold hundreds of thousands of entities; the rest are reachable through the command). */
const LINK_MEMBER_LIST_LIMIT = 200;

export function LinkMembers({ link }: { link: DocumentLink }): React.ReactElement | null {
  const dispatch = useStore((s) => s.dispatch);
  const component = useStore((s) => s.document.components[link.componentId]);
  if (component === undefined || component.order.length === 0) return null;
  const hidden = new Set(link.overrides.hiddenEntityIds ?? []);
  // A tiled link hides members through the tiles' per-vertex member id channel; a tile set built before the channel has none (re-link or
  // refresh the document to rebuild it), so hiding one member cannot be drawn there.
  const tiled = link.tiles !== undefined && link.tiles.memberChannel !== true;
  const shown = component.order.slice(0, LINK_MEMBER_LIST_LIMIT);
  const toggle = (id: string): void => {
    const next = hidden.has(id) ? [...hidden].filter((other) => other !== id) : [...hidden, id];
    dispatch('set_link_override', { linkId: link.id, hiddenEntityIds: next });
  };
  return (
    <details className="link-row__members" data-testid={`link-members-${link.id}`}>
      <summary>{`Members (${component.order.length}${hidden.size > 0 && !tiled ? `, ${hidden.size} hidden` : ''})`}</summary>
      {tiled && (
        <p className="panel__section-hint" data-testid={`link-members-tiled-${link.id}`}>
          {`Per-member hiding needs a rebuilt tile set: refresh this link (${component.order.length} members).`}
        </p>
      )}
      <ul className="panel__list" aria-label={`Members of ${link.name}`}>
        {shown.map((id) => {
          const off = !tiled && hidden.has(id);
          const label = component.entities[id]?.name ?? id;
          return (
            <li key={id} className={`panel__row${off ? ' link-row--hidden' : ''}`}>
              <span title={id}>{label}</span>
              {!tiled && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-pressed={off}
                  aria-label={`${off ? 'Show' : 'Hide'} member ${label} of ${link.name}`}
                  onClick={() => toggle(id)}
                >
                  <Icon name={off ? 'eyeOff' : 'eye'} size={13} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {component.order.length > shown.length && <p>{`${component.order.length - shown.length} more members not listed.`}</p>}
    </details>
  );
}
