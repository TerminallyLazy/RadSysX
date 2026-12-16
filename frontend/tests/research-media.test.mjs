import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { openResearchSession } from '../lib/hooks/researchSession.ts';

test('Gemini sends only on an acknowledged research socket and cancels pending reconnects', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sockets = [];
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor() { sockets.push(this); }
    close() { this.onclose(); }
    send(value) { this.sent.push(JSON.parse(value)); }
    receive(value) { this.onmessage({ data: JSON.stringify(value) }); }
  };
  const events = [];
  const open = mode => openResearchSession(mode, (state, error) => events.push(error?.message ?? state), text => events.push(text));
  for (const mode of ['clinical', 'pilot']) assert.throws(() => open(mode), /research-only/);
  assert.equal(sockets.length, 0);
  const session = open('research');
  const [first] = sockets;
  assert.throws(() => session.sendText('hello'), /disconnected/);
  first.receive({ status: 'connected' });
  session.sendAudio(new Uint8Array([0, 1]).buffer);
  assert.equal(first.sent[0].realtime_input.media_chunks[0].data, 'AAE=');
  first.close();
  t.mock.timers.tick(2000);
  assert.equal(sockets.length, 2);
  first.receive({ status: 'connected' });
  assert.throws(() => session.sendText('stale'), /disconnected/);
  sockets[1].close();
  session.close();
  t.mock.timers.tick(100000);
  assert.equal(sockets.length, 2);
  const second = open('research');
  sockets[2].receive({ error: 'sensitive provider details' });
  assert.doesNotMatch(events.join(' '), /sensitive/);
  assert.match(events.at(-1), /reported an error/);
  second.close();
  t.mock.timers.tick(100000);
  assert.equal(sockets.length, 3);
});

test('microphone preserves 20 ms PCM boundaries across render blocks and clips both peaks', () => {
  let mic;
  const packets = [];
  runInNewContext(readFileSync(new URL('../public/research-mic.js', import.meta.url), 'utf8'), {
    AudioWorkletProcessor: class { port = { postMessage: bytes => packets.push(new Int16Array(bytes.slice(0))) }; },
    registerProcessor: (_, Processor) => { mic = new Processor(); },
  });
  for (const level of [-2, 1, 0.5, 0, 0]) mic.process([[new Float32Array(128).fill(level)]]);
  assert.deepEqual(packets.map(p => p.length), [320, 320]);
  assert.deepEqual([packets[0][0], packets[0][128], packets[1][0], packets[1][64]], [-32768, 32767, 16384, 0]);
});
