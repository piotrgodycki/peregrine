import {
  listFindings,
  listIncidents,
  listInventory,
  listProjectSummaries,
  listServers,
} from '@peregrine/db';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { IncidentTable } from '../../../components/incident-table';
import { database } from '../../../lib/db';
import { formatTime, ownersByRole, timeAgo } from '../../../lib/format';
import { requireAccess } from '../../../lib/session';

interface Props {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await params).id };
}

export default async function ProjectPage({ params }: Props) {
  const { projectIds } = await requireAccess();
  const { id } = await params;
  if (!projectIds.includes(id)) notFound();
  const db = database();
  const [project] = await listProjectSummaries(db, { projectId: id });
  if (!project) notFound();

  const [servers, incidents, findings, inventory] = await Promise.all([
    listServers(db, { projectId: id }),
    listIncidents(db, { projectId: id }),
    listFindings(db, { projectId: id }),
    listInventory(db, { projectId: id }),
  ]);

  return (
    <>
      <h1>{project.name}</h1>
      <p className="muted">{project.description}</p>
      <dl className="facts">
        {ownersByRole(project.owners).map(([role, names]) => (
          <div key={role} style={{ display: 'contents' }}>
            <dt>{role}</dt>
            <dd>{names.join(', ')}</dd>
          </div>
        ))}
        <dt>Stack</dt>
        <dd>{project.stack.join(', ')}</dd>
      </dl>

      <h2>Servers</h2>
      <table>
        <thead>
          <tr>
            <th>Server</th>
            <th>Hostname</th>
            <th>Environment</th>
            <th>Agent</th>
            <th>Last reading</th>
            <th>Components</th>
          </tr>
        </thead>
        <tbody>
          {servers.map((server) => (
            <tr key={server.serverId}>
              <td className="mono">{server.serverId}</td>
              <td className="mono">{server.hostname}</td>
              <td>{server.environment}</td>
              <td>
                <span className={`badge ${server.status}`}>{server.status}</span>{' '}
                <span className="muted">{server.agent}</span>
              </td>
              <td title={formatTime(server.lastReceivedAt)}>
                {server.lastReceivedAt ? timeAgo(server.lastReceivedAt) : '—'}
              </td>
              <td>{server.components}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Open incidents</h2>
      {incidents.length > 0 ? (
        <IncidentTable incidents={incidents} showProject={false} />
      ) : (
        <p className="muted">
          None. <Link href={`/incidents?project=${id}&status=resolved`}>Resolved incidents</Link>
        </p>
      )}

      <h2>Vulnerabilities</h2>
      {findings.length > 0 ? (
        <table>
          <thead>
            <tr>
              <th>Severity</th>
              <th>Advisory</th>
              <th>Component</th>
              <th>Server</th>
              <th>Fixed in</th>
            </tr>
          </thead>
          <tbody>
            {findings.map((finding) => (
              <tr key={finding.id}>
                <td>
                  <span className={`badge ${finding.severity}`}>{finding.severity}</span>
                </td>
                <td>
                  <a href={finding.url} rel="noreferrer" target="_blank">
                    {finding.advisoryId}
                  </a>{' '}
                  <span className="muted">{finding.summary}</span>
                </td>
                <td className="mono">
                  {finding.name}@{finding.version}
                </td>
                <td className="mono">{finding.serverId}</td>
                <td className="mono">{finding.fixedVersions.join(', ') || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">No open findings.</p>
      )}

      <h2>Inventory</h2>
      {inventory.length > 0 ? (
        <table>
          <thead>
            <tr>
              <th>Server</th>
              <th>Ecosystem</th>
              <th>Component</th>
              <th>Version</th>
              <th>Location</th>
              <th>Last seen</th>
            </tr>
          </thead>
          <tbody>
            {inventory.map((row) => (
              <tr key={`${row.serverId}/${row.purl}/${row.location}`}>
                <td className="mono">{row.serverId}</td>
                <td>{row.ecosystem}</td>
                <td className="mono">{row.name}</td>
                <td className="mono">{row.version}</td>
                <td className="mono muted">{row.location}</td>
                <td title={formatTime(row.lastSeenAt)}>{timeAgo(row.lastSeenAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">No components reported yet.</p>
      )}
    </>
  );
}
