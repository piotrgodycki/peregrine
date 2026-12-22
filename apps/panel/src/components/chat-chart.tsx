'use client';

import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { axisTicks, type Chart, formatNumber } from '../lib/chart';

const HEIGHT = 220;
const TOP = 10;
const BOTTOM = 26;
const RIGHT = 12;
/** A rough width of a character of the axis labels. */
const CHARACTER = 6.6;
const GAP = 2;

const color = (index: number) => `var(--series-${index + 1})`;
const total = (chart: Chart, index: number) =>
  chart.series.reduce((sum, s) => sum + (s.values[index] ?? 0), 0);

/** A chart of an answer, with a readout on hover or with the arrow keys, and as a table. */
export function ChatChart({ chart }: { chart: Chart }) {
  const [active, setActive] = useState<number>();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);

  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(240, entry.contentRect.width));
    });
    observer.observe(box.current);
    return () => {
      observer.disconnect();
    };
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (event.key === 'Escape') setActive(undefined);
    if (!step) return;
    event.preventDefault();
    const last = chart.labels.length - 1;
    setActive((now) => (now === undefined ? (step > 0 ? 0 : last) : clamp(now + step, 0, last)));
  }

  return (
    <figure className="chart">
      <figcaption>
        <strong>{chart.title}</strong>
        {chart.unit && <span className="muted"> {chart.unit}</span>}
      </figcaption>
      {chart.series.length > 1 && (
        <ul className="chart-legend">
          {chart.series.map((s, i) => (
            <li key={i}>
              <i className={chart.type === 'line' ? 'line' : ''} style={{ background: color(i) }} />
              {s.name}
            </li>
          ))}
        </ul>
      )}
      <div
        ref={box}
        className="chart-plot"
        tabIndex={0}
        role="group"
        aria-label={`Chart: ${chart.title}. Use the arrow keys to read the values.`}
        onKeyDown={onKeyDown}
        onBlur={() => {
          setActive(undefined);
        }}
        onPointerLeave={() => {
          setActive(undefined);
        }}
      >
        {chart.type === 'bar' ? (
          <Bars chart={chart} active={active} onActive={setActive} />
        ) : (
          <Plot chart={chart} width={width} active={active} onActive={setActive} />
        )}
      </div>
      <details>
        <summary>Show as a table</summary>
        <div className="chat-table">
          <table>
            <thead>
              <tr>
                <th />
                {chart.series.map((s, i) => (
                  <th key={i}>{s.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {chart.labels.map((label, row) => (
                <tr key={row}>
                  <td>{label}</td>
                  {chart.series.map((s, i) => (
                    <td key={i}>{formatNumber(s.values[row])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

interface PlotProps {
  chart: Chart;
  active: number | undefined;
  onActive: (index: number) => void;
}

/** Lines, or stacked columns, over the labels. */
function Plot({ chart, width, active, onActive }: PlotProps & { width: number }) {
  const { labels, series } = chart;
  const max =
    chart.type === 'line'
      ? Math.max(...series.flatMap((s) => s.values.map((v) => v ?? 0)))
      : Math.max(...labels.map((_, i) => total(chart, i)));
  const ticks = axisTicks(max);
  const top = ticks.at(-1) ?? 1;
  const left = Math.max(...ticks.map((t) => formatNumber(t).length)) * CHARACTER + 12;
  const band = (width - left - RIGHT) / labels.length;
  const x = (index: number) => left + band * (index + 0.5);
  const y = (value: number) => HEIGHT - BOTTOM - (value / top) * (HEIGHT - TOP - BOTTOM);
  const longest = Math.max(...labels.map((l) => l.length)) * CHARACTER + 12;
  const every = Math.max(1, Math.ceil(longest / band));

  return (
    <>
      <svg width={width} height={HEIGHT} aria-hidden="true">
        {ticks.map((tick) => (
          <g key={tick}>
            <line className="grid" x1={left} x2={width - RIGHT} y1={y(tick)} y2={y(tick)} />
            <text x={left - 8} y={y(tick) + 4} textAnchor="end">
              {formatNumber(tick)}
            </text>
          </g>
        ))}
        {labels.map(
          (label, i) =>
            i % every === 0 && (
              <text
                key={i}
                x={clamp(
                  x(i),
                  (label.length * CHARACTER) / 2,
                  width - (label.length * CHARACTER) / 2,
                )}
                y={HEIGHT - 6}
                textAnchor="middle"
              >
                {label}
              </text>
            ),
        )}
        {chart.type === 'line' && active !== undefined && (
          <line className="crosshair" x1={x(active)} x2={x(active)} y1={TOP} y2={HEIGHT - BOTTOM} />
        )}
        {chart.type === 'line'
          ? series.map((s, i) => (
              <Line key={i} values={s.values} x={x} y={y} stroke={color(i)} active={active} />
            ))
          : labels.map((_, i) => (
              <Column key={i} chart={chart} index={i} x={x(i)} band={band} y={y} active={active} />
            ))}
        {labels.map((_, i) => (
          <rect
            key={i}
            x={left + band * i}
            y={0}
            width={band}
            height={HEIGHT}
            fill="transparent"
            onPointerMove={() => {
              onActive(i);
            }}
          />
        ))}
      </svg>
      {active !== undefined && (
        <Tooltip chart={chart} index={active} style={beside(x(active), width)} />
      )}
    </>
  );
}

function Line({
  values,
  x,
  y,
  stroke,
  active,
}: {
  values: (number | null)[];
  x: (index: number) => number;
  y: (value: number) => number;
  stroke: string;
  active: number | undefined;
}) {
  let path = '';
  values.forEach((value, i) => {
    if (value === null) return;
    const joins = i > 0 && values[i - 1] !== null;
    path += `${joins ? 'L' : 'M'}${x(i)},${y(value)}`;
  });
  const last = values.findLastIndex((v) => v !== null);
  return (
    <>
      <path d={path} fill="none" stroke={stroke} strokeWidth={2} strokeLinejoin="round" />
      {values.map((value, i) => {
        // A point between two gaps has no line to show it.
        const alone = (values[i - 1] ?? null) === null && (values[i + 1] ?? null) === null;
        return (
          value !== null &&
          (i === last || i === active || alone) && (
            <circle key={i} className="dot" cx={x(i)} cy={y(value)} r={5} fill={stroke} />
          )
        );
      })}
    </>
  );
}

function Column({
  chart,
  index,
  x,
  band,
  y,
  active,
}: {
  chart: Chart;
  index: number;
  x: number;
  band: number;
  y: (value: number) => number;
  active: number | undefined;
}) {
  const width = Math.max(2, Math.min(24, band - GAP));
  const left = x - width / 2;
  const parts = chart.series.flatMap((s, i) => {
    const value = s.values[index] ?? 0;
    return value > 0 ? [{ value, fill: color(i) }] : [];
  });
  let below = 0;
  return (
    <g opacity={active === undefined || active === index ? 1 : 0.55}>
      {parts.map(({ value, fill }, i) => {
        const bottom = y(below) - (i > 0 ? GAP : 0);
        below += value;
        const height = Math.max(1, bottom - y(below));
        const r = i === parts.length - 1 ? Math.min(4, width / 2, height) : 0;
        return (
          <path
            key={i}
            fill={fill}
            d={`M${left},${bottom}v${-(height - r)}q0,${-r} ${r},${-r}h${width - 2 * r}q${r},0 ${r},${r}v${height - r}z`}
          />
        );
      })}
    </g>
  );
}

/** Horizontal bars, which leave room for long names. */
function Bars({ chart, active, onActive }: PlotProps) {
  const max = Math.max(...chart.labels.map((_, i) => total(chart, i))) || 1;
  return (
    <div className="chart-bars">
      {chart.labels.map((label, index) => (
        <div
          key={index}
          className={active === undefined || active === index ? 'row' : 'row faded'}
          onPointerMove={() => {
            onActive(index);
          }}
        >
          <span className="name">{label}</span>
          <span className="track">
            <span className="stack" style={{ width: `${(total(chart, index) / max) * 100}%` }}>
              {chart.series.map((s, i) => {
                const value = s.values[index] ?? 0;
                return value > 0 && <i key={i} style={{ flexGrow: value, background: color(i) }} />;
              })}
            </span>
            <span className="value">
              {chart.series.every((s) => s.values[index] === null)
                ? 'no data'
                : formatNumber(total(chart, index))}
            </span>
          </span>
          {active === index && chart.series.length > 1 && (
            <Tooltip chart={chart} index={index} style={{ right: 0, top: '100%' }} />
          )}
        </div>
      ))}
    </div>
  );
}

function Tooltip({
  chart,
  index,
  style,
}: {
  chart: Chart;
  index: number;
  style: React.CSSProperties;
}) {
  return (
    <div className="chart-tooltip" style={style} role="status">
      <div className="muted">{chart.labels[index]}</div>
      {chart.series.map((s, i) => (
        <div key={i}>
          <i style={{ background: color(i) }} />
          <strong>{formatNumber(s.values[index])}</strong> {s.name}
        </div>
      ))}
    </div>
  );
}

/** Left or right of the hovered position, whichever side has room. */
function beside(x: number, width: number): React.CSSProperties {
  return x < width / 2 ? { left: x + 12, top: TOP } : { right: width - x + 12, top: TOP };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
