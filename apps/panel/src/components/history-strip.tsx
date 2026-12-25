import type { DayState } from '@peregrine/db';

/**
 * A project's last days, a bar for each: its height and colour show the most severe
 * incident of the day, a short tick is a day without one.
 */
export function HistoryStrip({ days }: { days: DayState[] }) {
  const troubled = days.filter((d) => d.worst !== null).length;
  return (
    <div
      className="history"
      role="img"
      aria-label={`Incidents on ${troubled} of the last ${days.length} days`}
    >
      {days.map((day) => (
        <span key={day.date} className="history-day" data-tip={describeDay(day)}>
          <i className={day.worst ?? 'quiet'} />
        </span>
      ))}
    </div>
  );
}

function describeDay({ date, incidents, worst }: DayState): string {
  const day = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(date));
  if (!worst) return `${day}: no incidents`;
  return incidents === 1
    ? `${day}: 1 incident, ${worst}`
    : `${day}: ${incidents} incidents, worst ${worst}`;
}
