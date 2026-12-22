/** A chart the AI model put into an answer as a ```chart block. */
export interface Chart {
  type: 'line' | 'column' | 'bar';
  title: string;
  unit: string;
  labels: string[];
  series: { name: string; values: (number | null)[] }[];
}

const MAX_LABELS = 60;
const MAX_SERIES = 6;

/** Reads a chart block; undefined when it is not finished yet or not a chart. */
export function parseChart(source: string): Chart | undefined {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const { type, title, unit, labels, series } = value;
  if (type !== 'line' && type !== 'column' && type !== 'bar') return undefined;
  if (typeof title !== 'string' || (unit !== undefined && typeof unit !== 'string')) {
    return undefined;
  }
  if (!Array.isArray(labels) || labels.length === 0 || labels.length > MAX_LABELS) return undefined;
  if (!labels.every((l) => typeof l === 'string' || typeof l === 'number')) return undefined;
  if (!Array.isArray(series) || series.length === 0 || series.length > MAX_SERIES) return undefined;
  const read: Chart['series'] = [];
  for (const one of series as unknown[]) {
    if (!isRecord(one) || typeof one.name !== 'string' || !Array.isArray(one.values)) {
      return undefined;
    }
    const values = one.values as unknown[];
    if (values.length !== labels.length || !values.every(isValue)) return undefined;
    read.push({ name: one.name, values });
  }
  return { type, title, unit: unit ?? '', labels: labels.map(String), series: read };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValue(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

/** Round steps from zero up to at least `max`: 0, 5, 10, 15. */
export function axisTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * power).find((s) => s >= rough) ?? rough;
  // Counts have no halves.
  const whole = max >= 1 && Number.isInteger(max) ? Math.max(1, step) : step;
  const ticks = Array.from({ length: Math.ceil(max / whole - 1e-9) + 1 }, (_, i) => i * whole);
  return ticks.map((t) => Number(t.toPrecision(12)));
}

export function formatNumber(value: number | null | undefined): string {
  return value === null || value === undefined
    ? 'no data'
    : value.toLocaleString('en', { maximumFractionDigits: 2 });
}

const CHART_BLOCK = /^```chart[^\n]*\n([\s\S]*?)^```[ \t]*$/gm;

/** An answer for pasting elsewhere, with its charts as tables. */
export function withoutCharts(text: string): string {
  return text.replace(CHART_BLOCK, (block, source: string) => {
    const chart = parseChart(source);
    if (!chart) return block;
    const cell = (value: string) => value.replace(/\|/g, '\\|');
    const row = (cells: string[]) => `| ${cells.map(cell).join(' | ')} |`;
    return [
      `**${chart.title}**${chart.unit ? ` (${chart.unit})` : ''}`,
      '',
      row(['', ...chart.series.map((s) => s.name)]),
      `|${' --- |'.repeat(chart.series.length + 1)}`,
      ...chart.labels.map((label, i) =>
        row([label, ...chart.series.map((s) => formatNumber(s.values[i]))]),
      ),
    ].join('\n');
  });
}
