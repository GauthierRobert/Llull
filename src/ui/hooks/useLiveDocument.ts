/**
 * Subscribes to the server SSE command log (`GET <SERVER_BASE>/live`, `?ticket=` via liveTicketStreamUrl when a token is set). Events (`@protocol/liveSync`,
 * seq per server `epoch`): `snapshot` (connect, undo/redo) → hydrateLiveDocument; `command` → applyLiveCommand, and on a
 * seq gap / hash mismatch / `snapshotOnly` event (a host-port command, never re-run here) a `GET /live/snapshot` resync; `progress` goes to jobProgressStore (a status-bar chip, never the document). onerror → 'disconnected', reconnect with 1s..30s backoff.
 */

import { useEffect } from 'react';
import { useStore } from '@ui/store';
import type { LiveCommandEvent, LiveDocumentEvent, LiveProgressEvent, LiveSnapshotEvent, LiveStatusEvent } from '@protocol/liveSync';
import { useRecoveryStore } from '@ui/store/recoveryStore';
import { useHostStatusStore } from '@ui/store/hostStatusStore';
import { useJobProgressStore } from '@ui/store/jobProgressStore';
import { noteApplied } from '@ui/store/commandCancel';
import { hasApiToken, liveStreamUrl, liveTicketStreamUrl } from '@ui/serverConfig';
import { fetchLiveSnapshot } from '@ui/store/serverCommands';
import { isOwnCommandId, markLiveOrigin } from '@ui/store/liveOrigin';
import { isRecord } from '@lib/isRecord';
import { LARGE_SNAPSHOT_CHARS, useDocumentLoadingStore } from '@ui/store/documentLoadingStore';
import { createLiveEventGate } from './liveEventGate';
import { createReconnectBackoff } from './reconnectBackoff';
/** Consecutive failed snapshot resyncs after which the view is declared out of sync (TR-INT-16). */
const OUT_OF_SYNC_AFTER_FAILURES = 3;

/** The fields the chip reads are there with the right types (a malformed or foreign payload is ignored). */
function isProgressEvent(value: unknown): value is LiveProgressEvent {
  if (typeof value !== 'object' || value === null) return false;
  const e = value as Record<string, unknown>;
  if (typeof e['jobId'] !== 'string' || typeof e['command'] !== 'string') return false;
  if (e['state'] === 'ended') return true;
  return (
    e['state'] === 'running' &&
    typeof e['op'] === 'string' &&
    typeof e['message'] === 'string' &&
    (e['fraction'] === null || typeof e['fraction'] === 'number') &&
    (e['etaMs'] === null || typeof e['etaMs'] === 'number') &&
    (e['subject'] === undefined || typeof e['subject'] === 'string') &&
    (e['step'] === undefined || Number.isFinite(e['step'])) &&
    (e['total'] === undefined || Number.isFinite(e['total'])) &&
    (e['values'] === undefined || (isRecord(e['values']) && Object.values(e['values']).every((value) => Number.isFinite(value))))
  );
}

export function useLiveDocument(): void {
  const hydrateLiveDocument = useStore((s) => s.hydrateLiveDocument);
  const applyLiveCommand = useStore((s) => s.applyLiveCommand);
  const setLiveStatus = useStore((s) => s.setLiveStatus);

  useEffect(() => {
    let source: EventSource | null = null;
    let disposed = false;
    const backoff = createReconnectBackoff(() => connect());
    let gate = createLiveEventGate();
    let resyncInFlight = false;
    let resyncQueued = false;
    let resyncFailures = 0;

    // One snapshot fetch at a time; failures arriving meanwhile coalesce into one follow-up.
    const resync = (): void => {
      if (resyncInFlight) {
        resyncQueued = true;
        return;
      }
      resyncInFlight = true;
      void fetchLiveSnapshot()
        .then((snapshot) => {
          markLiveOrigin({ kind: 'snapshot' });
          try {
            hydrateLiveDocument(snapshot);
          } finally {
            markLiveOrigin(null);
          }
          resyncFailures = 0;
          useHostStatusStore.getState().setOutOfSync(false);
        })
        .catch(() => {
          // The next event or reconnect resyncs again; a run of failures is shown, never swallowed.
          resyncFailures += 1;
          if (resyncFailures >= OUT_OF_SYNC_AFTER_FAILURES) useHostStatusStore.getState().setOutOfSync(true);
        })
        .finally(() => {
          resyncInFlight = false;
          if (resyncQueued && !disposed) {
            resyncQueued = false;
            resync();
          }
        });
    };

    // With a token: a fresh single-use ticket per (re)connect, so no credential ever sits in the URL.
    const connect = (): void => {
      setLiveStatus('connecting');
      if (!hasApiToken()) return open(liveStreamUrl());
      liveTicketStreamUrl().then(
        (url) => {
          if (!disposed) open(url);
        },
        () => {
          if (disposed) return;
          setLiveStatus('disconnected');
          backoff.schedule();
        },
      );
    };

    const open = (url: string): void => {
      const es = new EventSource(url);
      source = es;
      gate.dispose(); // what an earlier stream left queued is in the new stream's opening snapshot
      gate = createLiveEventGate();

      es.onopen = () => {
        backoff.reset();
        useHostStatusStore.getState().setAutosave({ ok: true }); // a failing autosave is announced again right after the opening snapshot
        setLiveStatus('connected');
      };

      const adoptSnapshot = (data: string): void => {
        const loading = useDocumentLoadingStore.getState();
        try {
          const snapshot = JSON.parse(data) as LiveSnapshotEvent;
          markLiveOrigin({ kind: 'snapshot' });
          hydrateLiveDocument(snapshot); // files the offline edits under the previous path first
          useRecoveryStore.getState().setDocumentPath(null); // the host's `document` event follows when the document has a file
          resyncFailures = 0;
          useHostStatusStore.getState().setOutOfSync(false);
          loading.markHydrated();
        } catch {
          loading.finish(); // Malformed JSON from server — ignore, stay connected.
        } finally {
          markLiveOrigin(null);
        }
      };

      // A large snapshot blocks the window while it is parsed and drawn: its loading screen is painted first.
      es.addEventListener('snapshot', (e: Event) => {
        const { data } = e as MessageEvent<string>;
        if (data.length < LARGE_SNAPSHOT_CHARS) return gate.run(() => adoptSnapshot(data));
        useDocumentLoadingStore.getState().begin(data.length);
        gate.afterPaint(() => adoptSnapshot(data));
      });

      es.addEventListener('command', (e: Event) => {
        let event: LiveCommandEvent;
        try {
          event = JSON.parse((e as MessageEvent<string>).data) as LiveCommandEvent;
        } catch {
          return; // Malformed JSON from server — ignore, stay connected.
        }
        gate.run(() => {
          if (event.commandId !== undefined) {
            noteApplied(event.commandId);
            useJobProgressStore.getState().finish(event.commandId);
          }
          markLiveOrigin(isOwnCommandId(event.commandId) ? null : { kind: 'remote', name: event.name, source: event.source ?? 'rest' });
          const applied = applyLiveCommand(event);
          markLiveOrigin(null);
          if (!applied) resync();
        });
      });

      // The file the document belongs to (open / Save As / restore); never touches the document.
      es.addEventListener('document', (e: Event) => {
        try {
          const event = JSON.parse((e as MessageEvent<string>).data) as LiveDocumentEvent;
          gate.run(() => useRecoveryStore.getState().setDocumentPath(typeof event.path === 'string' ? event.path : null));
        } catch {
          // Malformed JSON from server: ignore, stay connected.
        }
      });

      // Host health (autosave failing / recovered); never touches the document.
      es.addEventListener('status', (e: Event) => {
        try {
          const event = JSON.parse((e as MessageEvent<string>).data) as LiveStatusEvent;
          useHostStatusStore.getState().setAutosave(event.autosave);
        } catch {
          // Malformed JSON from server: ignore, stay connected.
        }
      });

      // A native job of a running command reports here; an event type this client does not know is simply not listened to.
      es.addEventListener('progress', (e: Event) => {
        try {
          const event: unknown = JSON.parse((e as MessageEvent<string>).data);
          if (isProgressEvent(event)) useJobProgressStore.getState().apply(event);
        } catch {
          // Malformed JSON from server: ignore, stay connected.
        }
      });

      // Close the native auto-retry (fixed ~3s, noisy) and back off exponentially instead.
      es.onerror = () => {
        es.close();
        useJobProgressStore.getState().clear();
        setLiveStatus('disconnected');
        backoff.schedule();
      };
    };

    connect();

    return () => {
      disposed = true;
      useJobProgressStore.getState().clear();
      backoff.dispose();
      gate.dispose();
      useDocumentLoadingStore.getState().finish();
      source?.close();
    };
  }, [hydrateLiveDocument, applyLiveCommand, setLiveStatus]);
}
