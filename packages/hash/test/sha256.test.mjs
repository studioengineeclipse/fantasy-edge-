import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { sha256Hex, sha256Bytes } from '../src/sha256.mjs';

const reference = (value) => createHash('sha256').update(value).digest('hex');

test('matches node:crypto for the empty string', () => {
  assert.equal(sha256Hex(''), reference(''));
  // Known-answer test, so a matching-but-wrong pair cannot pass silently.
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('matches node:crypto for a known short input', () => {
  assert.equal(sha256Hex('abc'), reference('abc'));
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('matches node:crypto across message-block padding boundaries', () => {
  // 55/56 straddle the point where the length field no longer fits in the
  // final block; 63/64/65 straddle the block size itself. These are where
  // hand-written implementations classically diverge.
  for (const length of [1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1000]) {
    const input = 'a'.repeat(length);
    assert.equal(sha256Hex(input), reference(input), `length ${length}`);
  }
});

test('matches node:crypto for multibyte UTF-8', () => {
  for (const input of ['Ω', 'B1μ Fantasy Edge Ω', '🏈🏈🏈', 'héllo wörld', '日本語テキスト']) {
    assert.equal(sha256Hex(input), reference(input), input);
  }
});

test('matches node:crypto for the canonical-JSON shapes the draft engine hashes', () => {
  // These mirror the objects live-draft-core.mjs actually feeds through
  // sha256(): pick content, semantic draft state, and reconciliation events.
  const pick = {
    draft_id: 'draft-1', pick_no: 12, round: 2, draft_slot: 4,
    roster_id: '3', player_id: '4034', picked_by: 'user-9', is_keeper: null,
  };
  const semanticState = {
    draftId: 'draft-1', leagueId: '1384762263692394496', season: '2026',
    type: 'snake', status: 'drafting', startTime: 1756300000000,
    teams: 12, rounds: 15, pickTimerSeconds: 30,
    currentPickNo: 13, currentRound: 2, onClockDraftSlot: 5,
    userDraftSlot: 4, myRosterId: 3, userOnClock: false, userPicksAway: 3,
    picks: [{ pickNo: 12, playerId: '4034', position: 'RB' }],
    tradedPicks: [], candidates: [{ playerId: '6794', needTier: 'REQUIRED' }],
    phase: 'USER_APPROACHING_CLOCK', sequence: 12,
  };
  const eventBase = {
    eventId: 'draft-1:12:4034', draftId: 'draft-1', eventType: 'PICK_OBSERVED',
    sequence: 12, baseStateVersion: 11, stateVersion: 12,
    preStateHash: 'a'.repeat(64), pick,
  };

  for (const value of [pick, semanticState, eventBase]) {
    const canonical = JSON.stringify(value);
    assert.equal(sha256Hex(canonical), reference(canonical));
  }
});

test('accepts byte input and returns a 32-byte digest', () => {
  const bytes = new Uint8Array([0, 1, 2, 253, 254, 255]);
  assert.equal(sha256Bytes(bytes).length, 32);
  assert.equal(sha256Hex(bytes), createHash('sha256').update(Buffer.from(bytes)).digest('hex'));
});

test('matches node:crypto across a pseudo-random corpus', () => {
  // Deterministic LCG so a failure is reproducible.
  let seed = 0x2545f491;
  const nextByte = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return (seed >>> 16) & 0xff;
  };
  for (let length = 0; length < 300; length += 7) {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i += 1) bytes[i] = nextByte();
    assert.equal(
      sha256Hex(bytes),
      createHash('sha256').update(Buffer.from(bytes)).digest('hex'),
      `random length ${length}`,
    );
  }
});
