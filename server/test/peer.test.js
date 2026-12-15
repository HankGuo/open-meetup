'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDraft, advancePeer, currentPeer, peerView } = require('../dist/peer.js');

const draft = { prompt: 'Question', options: [' One ', 'Two'] };
test('only bounded, distinct answer labels and complete prompts are accepted', () => {
  assert.deepEqual(parseDraft(draft), { prompt: 'Question', options: ['One', 'Two'] });
  assert.equal(parseDraft({ ...draft, prompt: ' '.repeat(141) }), null);
  for (const options of [
    null,
    [],
    ['x'],
    ['x', ' x '],
    ['a', 0],
    ['a', 'b', 'c', 'd', 'e'],
    ['x'.repeat(61), 'y'],
  ])
    assert.equal(parseDraft({ ...draft, options }), null);
});
test('stage transitions are compare-and-set; all rounds bounded and drafts frozen', () => {
  const rounds = [];
  for (let id = 1; id <= 12; id++) {
    assert.equal(advancePeer(rounds, 'start', { id, draft }), null);
    assert.ok(advancePeer(rounds, 'start', { id, draft }));
    assert.equal(advancePeer(rounds, 'advance', { id, stage: 'first' }), null);
    assert.ok(advancePeer(rounds, 'advance', { id, stage: 'first' }));
    assert.equal(currentPeer(rounds).stage, 'discuss');
    assert.equal(advancePeer(rounds, 'stop', { id, stage: 'discuss' }), null);
    assert.equal(currentPeer(rounds), null);
  }
  assert.ok(advancePeer(rounds, 'start', { id: 13, draft }));
  assert.equal(rounds.length, 12);
});
test('no disclosure before reveal or with low response count in either ballot', () => {
  const round = { ...draft, id: 1, first: [2, 1], second: [2, 2], stage: 'second', closed: false };
  assert.equal(peerView(round).comparison, undefined);
  round.stage = 'reveal';
  assert.deepEqual(peerView(round).comparison, { first: [2, 1], second: [2, 2] });
  round.first = [1, 1];
  assert.equal(peerView(round).comparison, null);
  round.first = [3, 3];
  round.second = [0, 1];
  assert.equal(peerView(round).comparison, null);
});
