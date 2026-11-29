// Linked documents (RV1 RV-M5): every external `.llull` placed in this document as a read-only snapshot. Presentation + param-gathering:
// every action is one command through `dispatch` (link_document, refresh_link, embed_link, unlink_document, set_link_override).

import React from 'react';
import type { DocumentLink } from '@core/model/documentLink';
import { Icon } from '@ui/components/Icon';
import { fileStem } from '@ui/chosenFile';
import { FileField } from '@ui/panels/FileField';
import { PanelEmpty, PanelSection } from '@ui/panels/PanelParts';
import { orderedValues } from '@ui/panels/orderedValues';
import { useStore } from '@ui/store';
import { LinkMembers } from '@ui/panels/LinkMembers';
import { useSelectionSet } from '@ui/store/selectionHooks';

const LLULL_ACCEPT = '.llull,.json';

/** "12,400" / "1.2 M" triangles. */
function formatTriangles(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)} M tris`;
  if (count >= 10_000) return `${Math.round(count / 1000)} k tris`;
  return `${count} tris`;
}

function LinkRow({ link }: { link: DocumentLink }): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  const select = useStore((s) => s.select);
  const selected = useSelectionSet().has(link.instanceId);
  const { visible } = link.overrides;
  const tiled = link.tiles !== undefined;
  const meta = [`${link.source.entities} entities`, formatTriangles(link.source.triangles), link.source.units];
  return (
    <li
      className={`panel__row link-row${selected ? ' panel__row--selected' : ''}${visible ? '' : ' link-row--hidden'}`}
      data-testid={`link-${link.id}`}
      aria-label={`Linked document: ${link.name}`}
    >
      <button
        type="button"
        className="link-row__info"
        aria-pressed={selected}
        aria-label={`Select linked document ${link.name}`}
        onClick={() => select([link.instanceId])}
      >
        <span className="link-row__name">
          <Icon name="assembly" size={13} />
          <span title={link.name}>{link.name}</span>
          {tiled && (
            <span className="link-row__badge" title="Large document: streamed in tiles by screen-space error">
              tiled
            </span>
          )}
        </span>
        <span className="link-row__path" title={link.source.path === '' ? 'Linked from text' : link.source.path}>
          {link.source.path === '' ? 'linked from text' : link.source.path}
        </span>
        <span className="link-row__meta">{meta.join(' · ')}</span>
      </button>
      <span className="link-row__actions">
        <button
          type="button"
          className="icon-btn"
          aria-pressed={!visible}
          aria-label={visible ? `Hide linked document ${link.name}` : `Show linked document ${link.name}`}
          title={visible ? 'Hide' : 'Show'}
          onClick={() => dispatch('set_link_override', { linkId: link.id, visible: !visible })}
        >
          <Icon name={visible ? 'eye' : 'eyeOff'} size={13} />
        </button>
        <FileField
          label="Refresh"
          accept={LLULL_ACCEPT}
          ariaLabel={`Refresh ${link.name} from a file`}
          title="Re-read the document from a file (placement and overrides are kept)"
          onText={(text, fileName) => dispatch('refresh_link', { linkId: link.id, text, path: fileName })}
        />
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          aria-label={`Embed ${link.name}`}
          title="Make the snapshot an ordinary editable component"
          onClick={() => dispatch('embed_link', { linkId: link.id })}
        >
          Embed
        </button>
        <button
          type="button"
          className="icon-btn icon-btn--danger"
          aria-label={`Unlink ${link.name}`}
          title="Remove the link (the file is untouched)"
          onClick={() => dispatch('unlink_document', { linkId: link.id })}
        >
          <Icon name="trash" size={13} />
        </button>
      </span>
      {!tiled && <LinkMembers link={link} />}
    </li>
  );
}

export function LinkedDocumentsSection(): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  const links = useStore((s) => s.document.links);
  const linkOrder = useStore((s) => s.document.linkOrder);
  const list = links === undefined ? [] : orderedValues(linkOrder ?? Object.keys(links), links);
  return (
    <PanelSection title="Linked documents" count={list.length} countLabel={`${list.length} linked documents`}>
      <div className="link-add">
        <FileField
          label="Link document…"
          accept={LLULL_ACCEPT}
          ariaLabel="Link a .llull document"
          title="Place another .llull file here as a read-only linked component"
          onText={(text, fileName) => dispatch('link_document', { name: fileStem(fileName), text, path: fileName })}
        />
      </div>
      {list.length === 0 ? (
        <PanelEmpty compact icon="assembly" message="No linked documents." />
      ) : (
        <ul className="panel__list" aria-label="Linked document list">
          {list.map((link) => (
            <LinkRow key={link.id} link={link} />
          ))}
        </ul>
      )}
    </PanelSection>
  );
}
