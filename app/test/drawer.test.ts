import assert from 'node:assert/strict';
import test from 'node:test';
import { drawerEdgeWidth, drawerTarget } from '../src/features/chat/drawerGesture.ts';

test('slow drawer drags need about a third of the panel in either direction', () => {
  assert.equal(drawerTarget(0, 0.35, 20), 1);
  assert.equal(drawerTarget(1, 0.65, -20), 0);
  assert.equal(drawerTarget(0, 0.1, 0), 0);
  assert.equal(drawerTarget(1, 0.9, 0), 1);
});

test('a decisive fling can reverse a partially completed animation', () => {
  assert.equal(drawerTarget(0.6, 0.8, -500), 0);
  assert.equal(drawerTarget(0.4, 0.2, 500), 1);
});

test('Android drawer starts in the left third on phones and stays bounded on tablets', () => {
  assert.equal(drawerEdgeWidth(360), 120);
  assert.equal(drawerEdgeWidth(412), 137);
  assert.equal(drawerEdgeWidth(1024), 144);
});
