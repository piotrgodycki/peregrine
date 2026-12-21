import type { IncidentRow } from '@peregrine/db';
import Link from 'next/link';
import { formatTime, timeAgo } from '../lib/format';

export function IncidentTable({
  incidents,
  showProject = true,
}: {
  incidents: IncidentRow[];
  showProject?: boolean;
}) {
  return (
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>Severity</th>
          <th>Status</th>
          <th>Incident</th>
          {showProject && <th>Project</th>}
          <th>Server</th>
          <th>Last seen</th>
        </tr>
      </thead>
      <tbody>
        {incidents.map((incident) => (
          <tr key={incident.id}>
            <td className="mono">{incident.id}</td>
            <td>
              <span className={`badge ${incident.severity}`}>{incident.severity}</span>
            </td>
            <td>
              <span className={`badge ${incident.status}`}>{incident.status}</span>
            </td>
            <td>
              <Link href={`/incidents/${incident.id}`}>{incident.title}</Link>
            </td>
            {showProject && (
              <td>
                <Link href={`/projects/${incident.projectId}`}>{incident.projectId}</Link>
              </td>
            )}
            <td className="mono">{incident.serverId ?? '—'}</td>
            <td title={formatTime(incident.lastSeenAt)}>{timeAgo(incident.lastSeenAt)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
