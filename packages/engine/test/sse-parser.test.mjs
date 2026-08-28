import test from 'node:test';
import assert from 'node:assert/strict';
import { createSseParser, cursorFromDraftMessage } from '../client/src/lib/sse-parser.mjs';

test('SSE parser survives arbitrary chunk boundaries and ignores heartbeat comments', () => {
  const messages = [];
  const parser = createSseParser((event) => messages.push(event));
  parser.push(': heartbeat\n\nid: 1:1\nevent: event\ndata: {"type":"event","event":{"sequence":1,"stateVersion":1,"postStateHash":"eh1"},"state":{"stateHash":"sh1"}}\n');
  parser.push('\n');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].event, 'event');
  assert.equal(messages[0].data.type, 'event');
});

test('cursor derives event and snapshot hashes without conflating them', () => {
  assert.deepEqual(cursorFromDraftMessage({ type: 'event', event: { sequence: 4, stateVersion: 4, postStateHash: 'event4' }, state: { stateHash: 'snapshot4' } }), {
    sequence: 4, stateVersion: 4, eventHash: 'event4', stateHash: 'snapshot4',
  });
});
