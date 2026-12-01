// Worker entry for isolatedKernel.test.ts: a fake kernel that counts requests (the counters live in a temp file keyed by the process pid, so they
// survive worker restarts; `topology` answers them) and, like the sidecar, answers 'shape not cached' to a key-only handle it never evaluated.
// A box of negative size is refused by `evaluate`.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { workerData } = require('node:worker_threads');

const STATUS_REPLY = 1;
const STATUS_READY = 3;
const counterFile = path.join(os.tmpdir(), `llull-counting-worker-${process.pid}`);
const read = () =>
  fs.existsSync(counterFile) ? JSON.parse(fs.readFileSync(counterFile, 'utf8')) : { evaluate: 0, shapeBounds: 0, tessellate: 0 };
const bump = (op) => {
  const counts = read();
  counts[op] = (counts[op] ?? 0) + 1;
  fs.writeFileSync(counterFile, JSON.stringify(counts));
};

const status = new Int32Array(workerData.statusBuffer);
let evaluatedThisLife = false;
const answer = (reply) => {
  workerData.port.postMessage(reply);
  Atomics.store(status, 0, STATUS_REPLY);
  Atomics.notify(status, 0);
};
workerData.port.on('message', (request) => {
  const { op, args } = request;
  if (op === '__abort') process.exit(1);
  if (op === '__hang') return;
  if (op === 'topology') return answer({ result: read() });
  if (op === 'evaluate') {
    bump('evaluate');
    if (args[0].entity.size[0] < 0) return answer({ result: null, error: 'refused' });
    evaluatedThisLife = true;
    return answer({ result: true });
  }
  if (op === 'shapeBounds' || op === 'tessellate') {
    bump(op);
    if (args[0].recipe === undefined && !evaluatedThisLife) return answer({ result: null, error: 'shape not cached' });
    return answer({ result: op === 'shapeBounds' ? { min: [0, 0, 0], max: [1, 1, 1] } : { positions: [0, 0, 0], indices: [] } });
  }
  answer({ result: null });
});
Atomics.store(status, 0, STATUS_READY);
Atomics.notify(status, 0);
