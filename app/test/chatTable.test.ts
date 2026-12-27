import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMarkdownBlocks, parseMarkdownBlocksIncremental } from '../src/utils/markdownParser.ts';
import { tableLayout, tableOffset } from '../src/utils/tableLayout.ts';

test('three short columns share the visible width without a fractional overflow', () => {
  const grid = tableLayout(['项目', '时间', '费用'], [['阅读', '10 分', '0']], 15, 377.6);
  assert.equal(grid.width, 377);
  assert.equal(grid.widths.reduce((a, b) => a + b), grid.width);
  assert.equal(grid.scrollable, false);
});

test('longest cell determines each column, including a long last cell in a different row', () => {
  const rows = [['甲', '步骤与检查方法'.repeat(4), '好'], ['乙', '无', 'READ_TO_THE_END'.repeat(8)]];
  const grid = tableLayout(['名称', '内容', '备注'], rows, 15, 320);
  assert.ok(grid.scrollable);
  assert.deepEqual(grid.widths, [84, 249, 249]);
  assert.equal(grid.width - 320, 262);
  assert.deepEqual(grid, tableLayout([], rows.slice().reverse(), 15, 320));
});

test('narrow screen and system font scaling can turn a compact table into a scrollable one', () => {
  const cells = ['甲', '乙', '丙'];
  assert.equal(tableLayout(cells, [], 15, 288).scrollable, false);
  assert.equal(tableLayout(cells, [], 15 * 1.3, 288).scrollable, true);
  assert.equal(tableLayout(cells, [], 15 * 1.3, 600).scrollable, false);
});

test('missing and extra cells keep their columns, including headerless widgets', () => {
  const rows = [['one'], ['one', '', '三', '末列']];
  const grid = tableLayout(['A', 'B', 'C'], rows, 14, 260);
  assert.equal(grid.widths.length, 4);
  assert.equal(grid.width, 320);
  assert.deepEqual(grid, tableLayout([], rows, 14, 260));
});

test('streaming preserves escaped pipes, inline code, alignment and the last column', () => {
  const before = '## 总结\n\n| 项目 | 内容 | 总计 |\n| :--- | :---: | ---: |\n| a\\|b | `x|y` | ';
  const final = before + '**42** |\n\n结论';
  const state = parseMarkdownBlocksIncremental(parseMarkdownBlocksIncremental(null, before), final);
  assert.deepEqual(state.blocks, parseMarkdownBlocks(final));
  const table = state.blocks[1];
  assert.ok(table.type === 'table');
  assert.deepEqual(table.alignments, ['left', 'center', 'right']);
  assert.deepEqual(table.rows, [['a|b', '`x|y`', '**42**']]);
});

test('eleven columns accept repeated short drags, reversals at both limits and resizing', () => {
  const headers = Array.from({ length: 11 }, (_, i) => '列' + (i + 1));
  const grid = tableLayout(headers, [], 15, 360);
  const limit = grid.width - 360;
  assert.ok(limit > 360);
  let x = 0;
  for (let i = 0; i < 12; i++) x = tableOffset(x, -44, limit);
  assert.equal(x, 528);
  assert.equal(tableOffset(x, 23, limit), 505);
  x = tableOffset(x, -200, limit);
  assert.equal(x, limit);
  assert.equal(tableOffset(x, 1, limit), limit - 1);
  assert.equal(tableOffset(x, 0, 100), 100);
  assert.equal(tableOffset(x, 0, 0), 0);
  x = tableOffset(x, 1000, limit);
  assert.equal(x, 0);
  assert.equal(tableOffset(x, -1, limit), 1);
});
