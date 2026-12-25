import type { IncidentRow } from '@peregrine/db';
import Link from 'next/link';
import { SeverityBadge, StatusBadge } from './badges';
import { Time } from './time';

/** Incidents as rows; `projectNames` is left out where every incident is of one project. */
export function IncidentTable({
  incidents,
  projectNames,
  people,
}: {
  incidents: IncidentRow[];
  projectNames?: Map<string, string>;
  /** Names of those who acknowledged, by person id. */
  people: Map<string, string>;
}) {
  return (
    <table className="incidents">
      <thead>
        <tr>
          <th>Severity</th>
          <th>Incident</th>
          <th>Status</th>
          <th>Opened</th>
          <th>Last seen</th>
        </tr>
      </thead>
      <tbody>
        {incidents.map((incident) => (
          <tr key={incident.id}>
            <td>
              <SeverityBadge severity={incident.severity} />
            </td>
            <td className="wide">
              <Link href={`/incidents/${incident.id}`} className="row-link">
                {incident.title}
              </Link>
              <span className="sub">
                #{incident.id}
                {projectNames && (
                  <span>{projectNames.get(incident.projectId) ?? incident.projectId}</span>
                )}
                {incident.serverId && <span>{incident.serverId}</span>}
              </span>
            </td>
            <td>
              <StatusBadge status={incident.status} />
              {incident.status === 'acknowledged' && incident.acknowledgedBy && (
                <span className="sub">
                  {people.get(incident.acknowledgedBy) ?? incident.acknowledgedBy}
                </span>
              )}
            </td>
            <td data-label="Opened">
              <Time at={incident.openedAt} relative />
            </td>
            <td data-label="Last seen">
              <Time at={incident.lastSeenAt} relative />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The people an incident list mentions. */
export function acknowledgedBy(incidents: IncidentRow[]): string[] {
  return [...new Set(incidents.flatMap((i) => i.acknowledgedBy ?? []))];
}
