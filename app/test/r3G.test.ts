import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTerminalModifiers,
  buildResponsiveKeyPages,
  formatModifierAccessibilityLabel,
  getActiveModifiers,
  getModifierReleaseToast,
  getModifierVisualSpec,
  getPageVisibleModifiers,
  hasActiveModifiers,
  nextModifierOnLongPress,
  nextModifierOnTap,
  resolveModifierReleaseReason,
  shouldShowActiveModifierStrip,
  type TerminalModifierLifecycleSnapshot,
} from '../src/core/terminalKeys.ts';

test('r3G: modifier transitions support idle -> oneshot -> idle and long-press lock -> tap release', () => {
  assert.equal(nextModifierOnTap('off'), 'oneshot');
  assert.equal(nextModifierOnTap('oneshot'), 'off');
  assert.equal(nextModifierOnTap('locked'), 'off');

  assert.equal(nextModifierOnLongPress('off'), 'locked');
  assert.equal(nextModifierOnLongPress('oneshot'), 'locked');
  assert.equal(nextModifierOnLongPress('locked'), 'off');

  assert.equal(hasActiveModifiers('off', 'off'), false);
  assert.equal(hasActiveModifiers('oneshot', 'off'), true);
  assert.equal(hasActiveModifiers('off', 'locked'), true);
});

test('r3G: visual specs distinguish idle, oneshot, and locked with lock outline and grayscale cues', () => {
  const idle = getModifierVisualSpec('off');
  const oneshot = getModifierVisualSpec('oneshot');
  const locked = getModifierVisualSpec('locked');

  assert.equal(idle.showLockOutline, false);
  assert.equal(idle.showOneShotIndicator, false);
  assert.equal(idle.invertedFill, false);

  assert.equal(oneshot.showLockOutline, false);
  assert.equal(oneshot.showOneShotIndicator, true);
  assert.equal(oneshot.invertedFill, false);
  assert.ok(oneshot.borderWidth > idle.borderWidth);

  // Locked must have lock outline AND inverted fill so it remains unmistakable in grayscale.
  assert.equal(locked.showLockOutline, true);
  assert.equal(locked.showOneShotIndicator, false);
  assert.equal(locked.invertedFill, true);
  assert.equal(locked.stateBadgeText, '已锁定');

  assert.match(formatModifierAccessibilityLabel('CTRL', 'off'), /空闲/);
  assert.match(formatModifierAccessibilityLabel('CTRL', 'oneshot'), /单次生效.*长按锁定/);
  assert.match(formatModifierAccessibilityLabel('CTRL', 'locked'), /已锁定.*轻点解除/);
});

test('r3G: switching extra-key pages keeps active modifiers surfaced via the active strip', () => {
  const widePages = buildResponsiveKeyPages(412, false);
  assert.equal(widePages.length, 2);
  const page1 = widePages[0]!;
  const page2 = widePages[1]!;

  assert.equal(getPageVisibleModifiers(page1).has('ctrl'), true);
  assert.equal(getPageVisibleModifiers(page1).has('alt'), true);
  assert.equal(getPageVisibleModifiers(page2).has('ctrl'), false);
  assert.equal(getPageVisibleModifiers(page2).has('alt'), false);

  // On page 1 both keys are directly visible, so no redundant strip is shown.
  assert.equal(shouldShowActiveModifierStrip('locked', 'off', page1), false);
  assert.equal(shouldShowActiveModifierStrip('oneshot', 'locked', page1), false);

  // After switching to page 2, active modifiers must remain visible in the strip.
  assert.equal(shouldShowActiveModifierStrip('locked', 'off', page2), true);
  assert.equal(shouldShowActiveModifierStrip('off', 'oneshot', page2), true);
  assert.equal(shouldShowActiveModifierStrip('off', 'off', page2), false);

  const page2Entries = getActiveModifiers('locked', 'oneshot', page2);
  assert.deepEqual(
    page2Entries.map(e => [e.modifier, e.mode, e.modeLabel, e.visibleOnPage]),
    [
      ['ctrl', 'locked', '已锁定', false],
      ['alt', 'oneshot', '单次', false],
    ],
  );

  // Narrow 320dp screen puts CTRL on page 1 and ALT on page 2.
  const narrowPages = buildResponsiveKeyPages(320, false);
  const narrowPage1 = narrowPages[0]!;
  assert.equal(shouldShowActiveModifierStrip('oneshot', 'off', narrowPage1), false);
  assert.equal(shouldShowActiveModifierStrip('off', 'locked', narrowPage1), true);

  // Compact 1-row mode hides CTRL/ALT on later pages and must surface them.
  const compactPages = buildResponsiveKeyPages(360, true);
  assert.ok(compactPages.length >= 3);
  const laterCompactPage = compactPages[compactPages.length - 1]!;
  assert.equal(shouldShowActiveModifierStrip('oneshot', 'off', laterCompactPage), true);
});

test('r3G: terminal switch, disconnect, exit, or read-only triggers modifier release', () => {
  const connectedT1: TerminalModifierLifecycleSnapshot = {
    sessionId: 'sess-1',
    terminalId: 'term-1',
    attachmentId: 'att-1',
    phase: 'connected',
    terminalState: 'running',
    writable: true,
  };

  // Stable connected state must NOT release modifiers.
  assert.equal(resolveModifierReleaseReason(connectedT1, { ...connectedT1 }), null);

  // Switching terminal tab releases modifiers.
  const switched = resolveModifierReleaseReason(connectedT1, {
    ...connectedT1,
    terminalId: 'term-2',
    attachmentId: 'att-2',
  });
  assert.equal(switched, 'terminal-switch');
  assert.match(getModifierReleaseToast(switched), /切换终端/);

  // Switching session releases modifiers.
  assert.equal(
    resolveModifierReleaseReason(connectedT1, {
      ...connectedT1,
      sessionId: 'sess-2',
    }),
    'terminal-switch',
  );

  // Disconnecting releases modifiers.
  const disconnected = resolveModifierReleaseReason(connectedT1, {
    ...connectedT1,
    phase: 'disconnected',
    attachmentId: null,
  });
  assert.equal(disconnected, 'disconnected');
  assert.match(getModifierReleaseToast(disconnected), /断开/);

  // Silent re-attach with a new attachmentId releases stale modifiers.
  assert.equal(
    resolveModifierReleaseReason(connectedT1, {
      ...connectedT1,
      attachmentId: 'att-new',
    }),
    'disconnected',
  );

  // Process exited or read-only releases modifiers.
  assert.equal(
    resolveModifierReleaseReason(connectedT1, {
      ...connectedT1,
      terminalState: 'exited',
    }),
    'unavailable',
  );
  assert.equal(
    resolveModifierReleaseReason(connectedT1, {
      ...connectedT1,
      writable: false,
    }),
    'unavailable',
  );
});

test('r3G: combined Ctrl+Alt application matches visual one-shot vs locked retention', () => {
  const combo = applyTerminalModifiers('a', 'oneshot', 'locked');
  assert.equal(combo.data, '\x1b\x01');
  assert.equal(combo.nextCtrl, 'off');
  assert.equal(combo.nextAlt, 'locked');

  // Next key only inherits locked Alt, not consumed Ctrl.
  const next = applyTerminalModifiers('b', combo.nextCtrl, combo.nextAlt);
  assert.equal(next.data, '\x1bb');
  assert.equal(next.nextCtrl, 'off');
  assert.equal(next.nextAlt, 'locked');
});
