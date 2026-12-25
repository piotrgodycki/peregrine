import { capitalize } from '../lib/describe';
import { SEVERITIES } from '../lib/format';
import { Icon } from './icons';

/** Four rising bars, as many filled as the incident is severe. */
export function SeverityBars({ severity }: { severity: string }) {
  const filled = 4 - SEVERITIES.findIndex((s) => s === severity);
  return (
    <svg className="bars" viewBox="0 0 12 12" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <rect
          key={i}
          x={i * 3.25}
          y={8.5 - i * 2.75}
          width="2.25"
          height={3.5 + i * 2.75}
          rx="0.5"
          opacity={i < filled ? 1 : 0.35}
        />
      ))}
    </svg>
  );
}

export function SeverityBadge({ severity, count }: { severity: string; count?: number }) {
  return (
    <span className={`badge ${severity}`}>
      <SeverityBars severity={severity} />
      {count !== undefined && `${count} `}
      {count === undefined ? capitalize(severity) : severity}
    </span>
  );
}

const STATUS = {
  open: { icon: 'alert', label: 'Open' },
  acknowledged: { icon: 'clock', label: 'Acknowledged' },
  resolved: { icon: 'check', label: 'Resolved' },
  reporting: { icon: 'check', label: 'Reporting' },
  silent: { icon: 'alert', label: 'Silent' },
  never: { icon: 'clock', label: 'Not connected yet' },
} as const;

/** The status of an incident or an agent. */
export function StatusBadge({ status }: { status: string }) {
  const known = status in STATUS ? STATUS[status as keyof typeof STATUS] : undefined;
  return (
    <span className={`status ${status}`}>
      {known && <Icon name={known.icon} />}
      {known?.label ?? capitalize(status)}
    </span>
  );
}
