'use client';

import { type PointerEvent, useState } from 'react';

export interface LoadPoint {
  at: Date;
  value: number | null;
}

interface LoadChartProps {
  label: string;
  points: LoadPoint[];
  intervalMinutes: number;
  /** The period the chart covers; both ends are the same for charts shown together. */
  from: Date;
  to: Date;
  /** A rule's limit, drawn across the chart. */
  threshold?: number;
  tall?: boolean;
}

/** One measure of one server over time, always from 0 to 100% so charts compare. */
export function LoadChart(props: LoadChartProps) {
  const { label, intervalMinutes, threshold } = props;
  const [hovered, setHovered] = useState<number>();
  const start = props.from.getTime();
  const span = props.to.getTime() - start;
  const points = props.points.flatMap(({ at, value }) =>
    value === null
      ? []
      : [{ at, value, x: Math.min(100, Math.max(0, ((at.getTime() - start) / span) * 100)) }],
  );
  const last = points.at(-1);
  const shown = hovered === undefined ? undefined : points[hovered];
  const marked = shown ?? last;

  // A missing reading breaks the line instead of being drawn over.
  const lines: (typeof points)[] = [];
  for (const point of points) {
    const line = lines.at(-1);
    const previous = line?.at(-1);
    const gap = previous ? point.at.getTime() - previous.at.getTime() : Infinity;
    if (line && gap <= intervalMinutes * 60_000 * 2) line.push(point);
    else lines.push([point]);
  }
  const path = (line: typeof points) =>
    line.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(2)} ${100 - p.value}`).join('');

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * 100;
    let nearest = 0;
    points.forEach((p, i) => {
      if (Math.abs(p.x - x) < Math.abs((points[nearest]?.x ?? 0) - x)) nearest = i;
    });
    setHovered(points.length > 0 ? nearest : undefined);
  }

  const peak = Math.max(...points.map((p) => p.value));
  return (
    <figure className={`load${props.tall ? ' tall' : ''}`}>
      <figcaption>
        <span>{label}</span>
        <strong>{last ? `${Math.round(last.value)}%` : 'No data'}</strong>
      </figcaption>
      {last && (
        <div
          className="load-plot"
          role="img"
          aria-label={`${label}: now ${last.value}%, highest ${peak}%${
            threshold === undefined ? '' : `, limit ${threshold}%`
          }`}
          onPointerMove={onPointerMove}
          onPointerLeave={() => {
            setHovered(undefined);
          }}
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path className="load-grid" d="M0 0H100M0 50H100M0 100H100" />
            {threshold !== undefined && (
              <path className="load-threshold" d={`M0 ${100 - threshold}H100`} />
            )}
            {lines.map((line) => (
              <g key={line[0]?.x}>
                <path
                  className="load-area"
                  d={`${path(line)}L${line.at(-1)?.x ?? 0} 100L${line[0]?.x ?? 0} 100Z`}
                />
                <path className="load-line" d={path(line)} />
              </g>
            ))}
          </svg>
          {threshold !== undefined && (
            <span className="load-limit" style={{ top: `${100 - threshold}%` }}>
              Limit {threshold}%
            </span>
          )}
          {shown && <i className="load-hair" style={{ left: `${shown.x}%` }} />}
          {marked && (
            <i
              className="load-dot"
              style={{ left: `${marked.x}%`, top: `${100 - marked.value}%` }}
            />
          )}
          {shown && (
            <span
              className="load-tip"
              style={shown.x > 50 ? { right: `${100 - shown.x}%` } : { left: `${shown.x}%` }}
            >
              <strong>{shown.value}%</strong>{' '}
              {shown.at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
        </div>
      )}
    </figure>
  );
}
