import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { Bridge } from '../src/bridge.mjs';

class FakeWorkerProcess extends EventEmitter {
  constructor() {
    super();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.stdin = new PassThrough();
    this.requests = [];
    this.killed = false;
    this._input = '';
    this.stdin.on('data', (chunk) => {
      this._input += chunk.toString();
      for (;;) {
        const newline = this._input.indexOf('\n');
        if (newline < 0) break;
        const line = this._input.slice(0, newline);
        this._input = this._input.slice(newline + 1);
        if (line.trim()) this.requests.push(JSON.parse(line));
      }
    });
  }

  kill() {
    this.killed = true;
  }

  respond(id, result) {
    this.stdout.write(JSON.stringify({ id, ok: true, result }) + '\n');
  }
}

function createHarness() {
  const workers = [];
  const bridge = new Bridge({
    pwsh: 'fake-pwsh',
    timeout: 1000,
    spawnWorker: () => {
      const worker = new FakeWorkerProcess();
      workers.push(worker);
      return worker;
    },
  });
  return { bridge, workers };
}

async function nextRequest(worker) {
  for (let i = 0; i < 100; i++) {
    if (worker.requests.length) return worker.requests[0];
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error('worker did not receive a request');
}

test('a timed-out worker is stopped and the next request starts a fresh worker', async () => {
  const { bridge, workers } = createHarness();
  const first = bridge.request('slow', {}, 15);
  await assert.rejects(first, /bridge timeout after 15ms/);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].killed, true);
  assert.equal(bridge.worker, null);

  const second = bridge.request('ping', {}, 1000);
  assert.equal(workers.length, 2);
  const request = await nextRequest(workers[1]);
  workers[1].respond(request.id, { pong: true });
  assert.deepEqual(await second, { pong: true });
  bridge.kill();
});

test('late messages and exits from worker A cannot settle a request on worker B', async () => {
  const { bridge, workers } = createHarness();
  await assert.rejects(bridge.request('slow', {}, 15), /bridge timeout/);

  const second = bridge.request('ping', {}, 1000);
  let settled = false;
  second.then(() => { settled = true; }, () => { settled = true; });
  const request = await nextRequest(workers[1]);

  workers[0].emit('exit', 1, null);
  workers[0].stdout.write(JSON.stringify({
    id: request.id,
    ok: true,
    result: { pong: 'late worker A' },
  }) + '\n');
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(settled, false);
  assert.equal(bridge.worker !== null, true);
  workers[1].respond(request.id, { pong: 'worker B' });
  assert.deepEqual(await second, { pong: 'worker B' });
  bridge.kill();
});
