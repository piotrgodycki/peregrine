import type { Durations, IncidentStats, MonthlyReport } from './report.js';

const LIST_LIMIT = 20;

function monthName(month: string): string {
  const [year, index] = month.split('-').map(Number);
  return new Date(Date.UTC(year ?? 1970, (index ?? 1) - 1, 1)).toLocaleString('en', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** `45m`, `2h 10m`, `3d 4h`. */
export function formatMinutes(minutes: number | null): string {
  if (minutes === null) return '-';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) {
    const m = minutes % 60;
    return `${Math.floor(minutes / 60)}h${m ? ` ${m}m` : ''}`;
  }
  const h = Math.floor(minutes / 60) % 24;
  return `${Math.floor(minutes / 1440)}d${h ? ` ${h}h` : ''}`;
}

function durationLine(label: string, d: Durations): string {
  if (d.count === 0) return `  ${label}: -`;
  const incidents = `${d.count} incident${d.count === 1 ? '' : 's'}`;
  return `  ${label}: median ${formatMinutes(d.medianMinutes)}, 90% within ${formatMinutes(d.p90Minutes)} (${incidents})`;
}

function table(rows: string[][]): string[] {
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((r) => r[i]?.length ?? 0))) ?? [];
  return rows.map((row) =>
    `  ${row.map((cell, i) => cell.padEnd(widths[i] ?? 0)).join('  ')}`.trimEnd(),
  );
}

function more(total: number): string[] {
  return total > LIST_LIMIT ? [`  … and ${total - LIST_LIMIT} more`] : [];
}

function incidentLines(s: IncidentStats): string[] {
  const { critical, high, medium, low, total } = s.opened;
  return [
    `  Opened: ${total} (${critical} critical, ${high} high, ${medium} medium, ${low} low)`,
    `  Resolved: ${s.resolved}`,
    `  Open at the end of the month: ${s.openAtEnd}`,
    durationLine('Time to acknowledge', s.timeToAcknowledge),
    durationLine('Time to resolve', s.timeToResolve),
  ];
}

/** The report as a plain-text email, readable in any client. */
export function renderMonthlyReport(report: MonthlyReport): { subject: string; text: string } {
  const lines = [
    `Peregrine monthly report: ${monthName(report.month)}`,
    report.organization,
    '',
    'Incidents',
    ...incidentLines(report.totals),
    '',
    'By project',
    ...table([
      ['PROJECT', 'OPENED', 'RESOLVED', 'OPEN AT END', 'ACK (MEDIAN)', 'RESOLVE (MEDIAN)'],
      ...report.projects.map((p) => [
        p.id,
        String(p.opened.total),
        String(p.resolved),
        String(p.openAtEnd),
        formatMinutes(p.timeToAcknowledge.medianMinutes),
        formatMinutes(p.timeToResolve.medianMinutes),
      ]),
    ]),
    '',
    `Vulnerabilities open now (${report.findings.length})`,
  ];
  if (report.findings.length === 0) lines.push('  None.');
  else {
    lines.push(
      ...table(
        report.findings
          .slice(0, LIST_LIMIT)
          .map((f) => [
            f.severity,
            `${f.projectId}/${f.serverId}`,
            f.purl,
            f.advisoryId,
            f.fixedVersions.length > 0 ? `fixed in ${f.fixedVersions.join(', ')}` : 'no fix yet',
          ]),
      ),
      ...more(report.findings.length),
    );
  }

  lines.push('', `Outdated versions (${report.outdated.length})`);
  if (report.outdated.length === 0) {
    lines.push('  Every component runs the same version everywhere.');
  } else {
    for (const c of report.outdated.slice(0, LIST_LIMIT)) {
      const behind = c.behind.map((b) => `${b.projectId}/${b.serverId} ${b.version}`).join(', ');
      lines.push(`  ${c.name} (${c.ecosystem}): newest ${c.newest}; behind: ${behind}`);
    }
    lines.push(...more(report.outdated.length));
  }

  lines.push('', 'Costs', '  AI analyses:');
  if (report.costs.ai.length === 0) lines.push('    none');
  for (const m of report.costs.ai) {
    const count = `${m.analyses} ${m.analyses === 1 ? 'analysis' : 'analyses'}`;
    lines.push(`    ${m.month}  ${count}  $${m.costUsd.toFixed(2)}`);
  }
  lines.push(
    `  Incidents of cost rules this month: ${report.costs.costIncidents}`,
    '',
    '-- ',
    'Peregrine. Reaction times count from when an incident opened; outdated versions and',
    'vulnerabilities are as they stand when the report was made.',
  );

  return {
    subject: `[Peregrine] Monthly report: ${monthName(report.month)}`,
    text: lines.join('\n'),
  };
}
