// Data sources (RV-M7): the list (name, kind, tags with their ranges) and the two ways to add one, a data file or a local broker.
// Presentation + param-gathering: bind_data_source, remove_data_source, snapshot_live_data go through `dispatch`.

import React, { useState } from 'react';
import type { DataSource, TagStats } from '@core/model/twin';
import { BROKER_HOSTS } from '@core/model/twin';
import { MAX_ASSET_FILE_BYTES } from '@protocol/restProtocol';
import { fileStem } from '@ui/chosenFile';
import { uploadAssetFile } from '@ui/services/serverFiles';
import { FileField } from '@ui/panels/FileField';
import { LabeledInput } from '@ui/panels/LabeledInput';
import { LabeledSelect } from '@ui/panels/LabeledSelect';
import { IconButton, PanelEmpty, PanelSection } from '@ui/panels/PanelParts';
import { orderedValues } from '@ui/panels/orderedValues';
import { useStore } from '@ui/store';

const DATA_ACCEPT = '.csv,.jsonl,.ndjson,.json,.txt';

/** Inline `text` of bind_data_source is limited to 1 MiB; bigger files (up to MAX_ASSET_FILE_BYTES, the server's asset limit) are uploaded to the asset store and bound by `fileKey`. */
const LARGE_FILE_BYTES = 1024 * 1024;

const formatOf = (fileName: string): 'jsonl' | 'csv' => (/\.(jsonl|ndjson)$/i.test(fileName) ? 'jsonl' : 'csv');

const formatNumber = (value: number): string => (Number.isInteger(value) ? String(value) : value.toPrecision(4));

const tagLabel = (stats: TagStats): string =>
  `${stats.tag} (${formatNumber(stats.min)} .. ${formatNumber(stats.max)}, ${stats.count} samples)`;

function SourceRow({ source }: { source: DataSource }): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  const broker = source.broker;
  return (
    <li className="panel__row twin-source" data-testid={`twin-source-${source.id}`} aria-label={`Data source ${source.name}`}>
      <span className="twin-source__info">
        <span className="twin-source__name" title={source.name}>
          {source.name}
          <span className="twin-source__badge">{source.kind === 'broker' ? 'broker' : source.format}</span>
        </span>
        {broker !== undefined && (
          <span className="twin-source__meta">
            {broker.host}:{broker.port} · {broker.topics.join(', ')}
          </span>
        )}
        {source.tags.length === 0 ? (
          <span className="twin-source__meta">{source.kind === 'broker' ? 'live buffer: no samples frozen yet' : 'no tags'}</span>
        ) : (
          <ul className="twin-source__tags" aria-label={`Tags of ${source.name}`}>
            {source.tags.map((tag) => (
              <li key={tag.tag} className="twin-source__meta">
                {tagLabel(tag)}
              </li>
            ))}
          </ul>
        )}
      </span>
      <span className="twin-source__actions">
        {source.kind === 'broker' && (
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            aria-label={`Snapshot live data of ${source.name}`}
            title="Freeze the live buffer into the document's series store (a replayable batch)"
            onClick={() => dispatch('snapshot_live_data', { id: source.id })}
          >
            Snapshot live data
          </button>
        )}
        <IconButton
          icon="trash"
          danger
          label={`Remove data source ${source.name}`}
          title="Remove the source (refused while tag bindings use it)"
          onClick={() => dispatch('remove_data_source', { id: source.id })}
        />
      </span>
    </li>
  );
}

function BrokerForm(): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  const [host, setHost] = useState<string>(BROKER_HOSTS[0]);
  const [port, setPort] = useState('1883');
  const [topics, setTopics] = useState('');
  const topicList = topics
    .split(/[,\s]+/)
    .map((topic) => topic.trim())
    .filter(Boolean);
  const portNumber = Number(port);
  const valid = topicList.length > 0 && Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535;
  return (
    <form
      className="twin-form"
      aria-label="Bind a local broker"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) dispatch('bind_data_source', { kind: 'broker', broker: { host, port: portNumber, topics: topicList, payload: 'json' } });
      }}
    >
      <LabeledSelect label="Broker host" value={host} options={BROKER_HOSTS.map((value) => [value, value] as const)} onChange={setHost} />
      <LabeledInput label="Port" type="text" value={port} onChange={setPort} inputProps={{ inputMode: 'numeric' }} />
      <LabeledInput label="Topics" type="text" value={topics} onChange={setTopics} placeholder="plant/+/temp, plant/line1/#" />
      <button type="submit" className="btn btn--sm" disabled={!valid}>
        Bind broker
      </button>
    </form>
  );
}

export function SourcesSection(): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  const sources = useStore((s) => s.document.twin?.sources);
  const order = Object.keys(sources ?? {});
  const list = sources === undefined ? [] : orderedValues(order, sources);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bindFile = (file: File): void => {
    setProblem(null);
    const base = { kind: 'file', name: fileStem(file.name), format: formatOf(file.name), path: file.name } as const;
    if (file.size <= LARGE_FILE_BYTES) {
      file
        .text()
        .then((content) => dispatch('bind_data_source', { ...base, text: content }))
        .catch(() => setProblem(`Could not read ${file.name}.`));
      return;
    }
    if (file.size > MAX_ASSET_FILE_BYTES) {
      setProblem(
        `${file.name} is larger than ${MAX_ASSET_FILE_BYTES / (1024 * 1024)} MiB. Split it, or bind it with the CLI: llull bind_data_source file=<path> --app.`,
      );
      return;
    }
    setBusy(true);
    void uploadAssetFile(file).then((result) => {
      setBusy(false);
      if (result.ok) dispatch('bind_data_source', { ...base, fileKey: result.key });
      else setProblem(result.message);
    });
  };
  return (
    <PanelSection title="Data sources" count={list.length} countLabel={`${list.length} data sources`} testId="twin-sources">
      <div className="twin-add">
        <FileField
          label="Bind data file…"
          accept={DATA_ACCEPT}
          ariaLabel="Bind a data file"
          title="CSV or JSON lines with a time column (ISO-8601 with offset, or epoch ms)"
          onFile={bindFile}
        />
      </div>
      {busy && <p className="panel__section-hint">Uploading to the local asset store…</p>}
      {problem !== null && (
        <p className="panel__error" role="alert">
          {problem}
        </p>
      )}
      <p className="panel__section-hint">
        Files up to 1 MiB are bound as text; larger ones (up to {MAX_ASSET_FILE_BYTES / (1024 * 1024)} MiB) are uploaded to the local store
        first.
      </p>
      <BrokerForm />
      {list.length === 0 ? (
        <PanelEmpty compact icon="plug" message="No data sources." hint="Bind a CSV / JSON lines file or a local MQTT broker." />
      ) : (
        <ul className="panel__list" aria-label="Data source list">
          {list.map((source) => (
            <SourceRow key={source.id} source={source} />
          ))}
        </ul>
      )}
    </PanelSection>
  );
}
