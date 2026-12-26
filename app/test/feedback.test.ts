import assert from 'node:assert/strict';
import test from 'node:test';
import { dragOrigin, effortIntensity, starlightDelta, effortSteps, formatEffortLabel, nearestStep, trackPosition } from '../src/core/reasoningEffort.ts';
import { menuFrame } from '../src/core/sessionMenu.ts';

test('English effort names preserve provider values, optional default and unknown keys', () => {
  const values = ['xhigh', 'medium', 'Off', 'extra_high', 'high', 'medium', 'custom-A'];
  const steps = effortSteps(values);
  assert.deepEqual(steps, [undefined, 'Off', 'medium', 'high', 'extra_high', 'xhigh', 'custom-A']);
  assert.deepEqual(steps.map(formatEffortLabel), ['', 'Off', 'Medium', 'High', 'Extra High', 'XHigh', 'custom-A']);
  assert.deepEqual(effortSteps([]), [undefined]);
  assert.equal(values[0], 'xhigh');
});

test('thumb grabs preserve offset and horizontal drag is linear up to either end', () => {
  const origin = dragOrigin(140, 0.5, 256);
  assert.equal(origin, 128);
  for (let delta = -128; delta <= 128; delta++) {
    assert.equal(trackPosition(origin + delta, 256), 0.5 + delta / 256);
  }
  assert.equal(trackPosition(-1, 256), 0);
  assert.equal(trackPosition(300, 256), 1);
  assert.equal(dragOrigin(220, 0.5, 256), 220);
});

test('taps and releases select the closest supported step without velocity overshoot', () => {
  for (let last = 1; last <= 12; last++) {
    for (let i = 0; i <= last; i++) {
      assert.equal(nearestStep((i - 0.49) / last, last), i);
      assert.equal(nearestStep((i + 0.49) / last, last), i);
    }
  }
  assert.equal(nearestStep(1, 0), 0);
});

test('menu starts at the pressed row, in both padded list and edge-to-edge drawer', () => {
  for (const padded of [true, false]) {
    const root = { x: 0, y: padded ? 32 : 0, width: 390, height: padded ? 788 : 844 };
    const insets = { top: padded ? 0 : 32, bottom: padded ? 0 : 24, left: 0, right: 0 };
    for (const y of [39, 260, 754]) {
      const row = { x: 12, y, width: 286, height: 48 };
      const frame = menuFrame(row, root, 300, insets);
      assert.equal(frame.left + frame.width / 2 + frame.dx, row.x + 143);
      assert.equal(frame.top + 150 + frame.dy + root.y, y + 24);
      assert.equal(Math.round(frame.scaleX * frame.width), row.width);
      assert.equal(Math.round(frame.scaleY * 300), row.height);
      assert.ok(frame.top + root.y >= 44);
      assert.ok(frame.top + root.y + 300 <= 808);
    }
  }
});

test('oversized action list is bounded in a small window with asymmetric safe areas', () => {
  const frame = menuFrame({ x: 185, y: 270, width: 110, height: 56 },
    { x: 0, y: 0, width: 320, height: 360 }, 620, { top: 24, bottom: 16, left: 20, right: 0 });
  assert.equal(frame.left, 32);
  assert.equal(frame.width, 276);
  assert.equal(frame.top, 36);
  assert.equal(frame.maxHeight, 296);
});

test('intensity ignores neutral stops and spans every available reasoning ladder', () => {
  for (const neutral of [0, 1, 2]) {
    for (let count = 1; count <= 10; count++) {
      const last = count + neutral;
      for (let i = 0; i <= neutral; i++) assert.equal(effortIntensity(i / last, last, neutral), 0);
      let previous = 0;
      for (let i = neutral + 1; i <= last; i++) {
        const strength = effortIntensity(i / last, last, neutral);
        assert.ok(starlightDelta(strength, 16) > starlightDelta(previous, 16));
        previous = strength;
      }
      assert.equal(previous, 1);
    }
  }
  assert.equal(effortIntensity(1, 2, 2), 0);
});

test('star motion is independent of refresh rate and caps pauses', () => {
  assert.equal(starlightDelta(0, 16), 0);
  for (const strength of [0.25, 0.5, 0.75, 1]) {
    assert.equal(starlightDelta(strength, 1000 / 60), 2 * starlightDelta(strength, 1000 / 120));
    assert.equal(starlightDelta(strength, 2000), starlightDelta(strength, 48));
  }
});
