import { describe, expect, it } from 'vitest';
import { axisTicks, parseChart, withoutCharts } from './chart';

const chart = {
  type: 'column',
  title: 'Opened',
  unit: 'incidents',
  labels: ['1 Dec', '8 Dec'],
  series: [{ name: 'critical', values: [2, null] }],
};

describe('parseChart', () => {
  it('reads a chart', () => {
    expect(parseChart(JSON.stringify(chart))).toEqual(chart);
  });

  it.each([
    ['unfinished', '{"type":"column","ti'],
    ['another type', JSON.stringify({ ...chart, type: 'pie' })],
    ['too few values', JSON.stringify({ ...chart, series: [{ name: 'a', values: [1] }] })],
    ['a negative', JSON.stringify({ ...chart, series: [{ name: 'a', values: [1, -1] }] })],
    ['text as a value', JSON.stringify({ ...chart, series: [{ name: 'a', values: [1, '2'] }] })],
    ['no series', JSON.stringify({ ...chart, series: [] })],
    ['null', 'null'],
  ])('refuses %s', (_, source) => {
    expect(parseChart(source)).toBeUndefined();
  });
});

describe('axisTicks', () => {
  it.each([
    [0, [0, 1]],
    [2, [0, 1, 2]],
    [13, [0, 5, 10, 15]],
    [0.3, [0, 0.1, 0.2, 0.3]],
    [97.5, [0, 50, 100]],
  ])('covers %d', (max, ticks) => {
    expect(axisTicks(max)).toEqual(ticks);
  });
});

describe('withoutCharts', () => {
  it('turns charts into tables and leaves other code alone', () => {
    const text = `Two.\n\n\`\`\`chart\n${JSON.stringify(chart)}\n\`\`\`\n\n\`\`\`js\n1\n\`\`\``;
    expect(withoutCharts(text)).toBe(
      'Two.\n\n**Opened** (incidents)\n\n|  | critical |\n| --- | --- |\n| 1 Dec | 2 |\n| 8 Dec | no data |\n\n```js\n1\n```',
    );
  });
});
