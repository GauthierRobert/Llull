// Tag bindings (RV-M7): which entities a data tag drives. "Bind to selected" gathers the tag + the selection and dispatches
// set_tag_binding; removal is remove_tag_binding.

import React, { useState } from 'react';
import { selectedEntityIds } from '@core/model/instanceArray';
import { LabeledInput } from '@ui/panels/LabeledInput';
import { LabeledSelect } from '@ui/panels/LabeledSelect';
import { IconButton, PanelEmpty, PanelSection } from '@ui/panels/PanelParts';
import { useStore } from '@ui/store';

const optionalNumber = (text: string): number | undefined => {
  const value = Number(text);
  return text.trim() !== '' && Number.isFinite(value) ? value : undefined;
};

export function BindingsSection(): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  const sources = useStore((s) => s.document.twin?.sources);
  const bindings = useStore((s) => s.document.twin?.bindings);
  const selection = useStore((s) => s.document.selection);
  const entities = useStore((s) => s.document.entities);
  const tagOptions = Object.values(sources ?? {}).flatMap((source) =>
    source.tags.map((tag) => [`${source.id}\u0000${tag.tag}`, `${source.name} / ${tag.tag}`] as const),
  );
  const [chosen, setChosen] = useState('');
  const [scale, setScale] = useState('');
  const [offset, setOffset] = useState('');
  const picked = tagOptions.some(([value]) => value === chosen) ? chosen : (tagOptions[0]?.[0] ?? '');
  const [sourceId = '', tag = ''] = picked.split('\u0000');
  const list = Object.values(bindings ?? {});
  const scaleValue = optionalNumber(scale);
  const offsetValue = optionalNumber(offset);
  return (
    <PanelSection title="Tag bindings" count={list.length} countLabel={`${list.length} tag bindings`} testId="twin-bindings">
      {tagOptions.length === 0 ? (
        <PanelEmpty compact icon="plug" message="Bind a data source with tags first." />
      ) : (
        <form
          className="twin-form"
          aria-label="Bind a tag to the selection"
          onSubmit={(event) => {
            event.preventDefault();
            if (selection.length === 0) return;
            dispatch('set_tag_binding', {
              sourceId,
              tag,
              entityIds: selectedEntityIds(selection, entities),
              ...(scaleValue === undefined ? {} : { scale: scaleValue }),
              ...(offsetValue === undefined ? {} : { offset: offsetValue }),
            });
          }}
        >
          <LabeledSelect label="Tag" value={picked} options={tagOptions} onChange={setChosen} />
          <LabeledInput label="Scale" type="text" value={scale} onChange={setScale} placeholder="1" inputProps={{ inputMode: 'decimal' }} />
          <LabeledInput
            label="Offset"
            type="text"
            value={offset}
            onChange={setOffset}
            placeholder="0"
            inputProps={{ inputMode: 'decimal' }}
          />
          <button
            type="submit"
            className="btn btn--sm btn--primary"
            disabled={selection.length === 0}
            title={selection.length === 0 ? 'Select the entities the tag should drive' : `Bind the tag to ${selection.length} selected`}
          >
            Bind to selected{selection.length > 0 ? ` (${selection.length})` : ''}
          </button>
        </form>
      )}
      {list.length > 0 && (
        <ul className="panel__list" aria-label="Tag binding list">
          {list.map((binding) => (
            <li key={binding.id} className="panel__row twin-binding" data-testid={`twin-binding-${binding.id}`}>
              <span className="twin-source__info">
                <span className="twin-source__name">
                  {sources?.[binding.sourceId]?.name ?? binding.sourceId} / {binding.tag}
                </span>
                <span className="twin-source__meta">
                  {binding.entityIds.length} entit{binding.entityIds.length === 1 ? 'y' : 'ies'}
                  {binding.scale === undefined ? '' : ` · x${binding.scale}`}
                  {binding.offset === undefined ? '' : ` · +${binding.offset}`}
                </span>
              </span>
              <IconButton
                icon="trash"
                danger
                label={`Remove binding ${binding.id}`}
                onClick={() => dispatch('remove_tag_binding', { id: binding.id })}
              />
            </li>
          ))}
        </ul>
      )}
    </PanelSection>
  );
}
