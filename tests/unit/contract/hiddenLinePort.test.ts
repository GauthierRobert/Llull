/** The drawing trace port (S3P-M7): an injected host port like `meshTiles` / `pathTrace`; the default context carries what the host installed, the plugin falls back without it. */
import { afterEach, describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { getHiddenLinePort, setHiddenLinePort, type HiddenLinePort } from '@core/geometry/drawingTracePort';
import { apply } from '../../helpers/commandAssertions';
import { scene } from '../systems/drawings/fixtures';

afterEach(() => setHiddenLinePort(null));

describe('ctx.hiddenLines', () => {
  it('is null until a host installs a port, and the default context carries the installed one', () => {
    expect(getHiddenLinePort()).toBeNull();
    expect(defaultContext().hiddenLines).toBeNull();
    const port: HiddenLinePort = { trace: () => ({ ok: true, bodies: [] }) };
    setHiddenLinePort(port);
    expect(getHiddenLinePort()).toBe(port);
    expect(defaultContext().hiddenLines).toBe(port);
  });

  it('is asked for the bodies of a sheet, and a port that fails or answers short leaves the sheet to the TypeScript trace', () => {
    const doc = apply(scene(), 'define_view_style', { id: 's', rules: [{ filter: { kinds: ['equipment'] }, graphic: { outline: true } }] });
    const params = { volume: 'AREA-A', viewStyle: 's', views: ['plan'] };
    const reference = execute(doc, 'create_volume_drawings', params, { ...defaultContext(), hiddenLines: null });
    let calls = 0;
    const failing: HiddenLinePort = {
      trace: (_view, bodies) => {
        calls += bodies.length;
        return { ok: false, code: 'NATIVE_PROTOCOL', message: 'down' };
      },
    };
    const result = execute(doc, 'create_volume_drawings', params, { ...defaultContext(), hiddenLines: failing });
    expect(calls).toBeGreaterThan(0);
    expect(result.data).toEqual(reference.data);
  });
});
