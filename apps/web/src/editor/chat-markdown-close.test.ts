import { expect, it } from 'vitest';
import { closeMarkdown } from './ChatMarkdown.js';

it.each([
  ['I cut a **15', 'I cut a **15**'],
  ['I cut a **', 'I cut a'],
  ['Done **well** and', 'Done **well** and'],
  ['Run `kator', 'Run `kator`'],
  ['See [the guide](https://exa', 'See the guide'],
  ['```\na ** b', '```\na ** b'],
])('closes half-written marks in %j', (text, shown) => {
  expect(closeMarkdown(text)).toBe(shown);
});
