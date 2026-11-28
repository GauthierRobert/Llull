/** Digital-twin slice (RV1 §5g RV-M7): data sources, tag bindings to entities, live colour maps and the replay head. Samples live in the host's series store. */

export const BROKER_HOSTS = ['localhost', '127.0.0.1', '::1'] as const;
export type BrokerHost = (typeof BROKER_HOSTS)[number];

/** Largest source text (UTF-8 bytes) and sample count one `bind_data_source` / `refresh_data_source` accepts. */
export const TWIN_MAX_TEXT_BYTES = 32 * 1024 * 1024;
export const TWIN_MAX_SAMPLES = 5_000_000;
export const TWIN_MAX_TAGS = 10_000;
export const TWIN_MAX_BATCHES = 10_000;
export const TWIN_MAX_BINDING_ENTITIES = 100_000;

export interface TagStats {
  readonly tag: string;
  readonly count: number;
  readonly fromMs: number;
  readonly toMs: number;
  readonly min: number;
  readonly max: number;
}

export interface DataSourceColumns {
  readonly time: string;
  /** With `value`: long format (one row per sample). Both absent: wide format (every other numeric column is a tag). */
  readonly tag?: string;
  readonly value?: string;
}

interface BrokerSettings {
  readonly host: BrokerHost;
  readonly port: number;
  readonly topics: ReadonlyArray<string>;
  readonly payload: 'number' | 'json';
}

export interface DataSource {
  readonly id: string;
  readonly name: string;
  readonly kind: 'file' | 'broker';
  readonly format: 'csv' | 'jsonl';
  readonly columns: DataSourceColumns;
  /** Provenance only (the file the text came from). */
  readonly path?: string;
  readonly broker?: BrokerSettings;
  /** Series store keys (sha256 of the encoded batch): file contents and frozen broker snapshots. */
  readonly batches: ReadonlyArray<string>;
  readonly tags: ReadonlyArray<TagStats>;
}

/** Entity value = raw * scale + offset. */
export interface TagBinding {
  readonly id: string;
  readonly sourceId: string;
  readonly tag: string;
  readonly entityIds: ReadonlyArray<string>;
  readonly scale?: number;
  readonly offset?: number;
}

export const COLOUR_PRESETS = ['viridis', 'thermal', 'diverging'] as const;
export type ColourPreset = (typeof COLOUR_PRESETS)[number];

interface ColourStop {
  readonly value: number;
  readonly colour: string;
}

interface ColourMapBase {
  readonly id: string;
  readonly name: string;
  /** Absent = every binding. */
  readonly bindingIds?: ReadonlyArray<string>;
  /** How a value between two samples is read: the previous sample, or a linear blend. */
  readonly interpolation: 'sample_hold' | 'linear';
  readonly staleAfterS?: number;
  readonly staleColour: string;
  readonly noDataColour: string;
}

interface StopColourMap extends ColourMapBase {
  /** Ascending, 2..16. */
  readonly stops: ReadonlyArray<ColourStop>;
}

interface PresetColourMap extends ColourMapBase {
  readonly preset: ColourPreset;
  readonly min: number;
  readonly max: number;
}

export type LiveColourMap = StopColourMap | PresetColourMap;

interface TwinPlayback {
  readonly fromMs: number;
  readonly toMs: number;
  readonly atMs: number;
  readonly speed: number;
}

export interface TwinModel {
  readonly sources: Readonly<Record<string, DataSource>>;
  readonly bindings: Readonly<Record<string, TagBinding>>;
  readonly colourMaps: Readonly<Record<string, LiveColourMap>>;
  readonly activeColourMapId?: string;
  /** Replay mode; absent = live mode (latest sample). */
  readonly playback?: TwinPlayback;
}
