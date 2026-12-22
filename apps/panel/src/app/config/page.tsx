import { listConfigDeployments } from '@peregrine/db';
import type { Metadata } from 'next';
import { database } from '../../lib/db';
import { formatTime, shortCommit, timeAgo } from '../../lib/format';
import { requireAccess } from '../../lib/session';

export const metadata: Metadata = { title: 'Configuration' };

export default async function ConfigPage() {
  const access = await requireAccess();
  const deployments = await listConfigDeployments(database(), { limit: 50, access });
  const [current] = deployments;

  return (
    <>
      <h1>Configuration</h1>
      <p className="muted">
        The configuration repository is the source of truth. To change projects, people, owners or
        rules, open a pull request there; it applies when the merged commit is deployed.
      </p>
      {current ? (
        <dl className="facts">
          <dt>Running commit</dt>
          <dd className="mono">{current.commit ?? 'no commit recorded'}</dd>
          <dt>Deployed</dt>
          <dd>
            {timeAgo(current.appliedAt)} ({formatTime(current.appliedAt)})
          </dd>
        </dl>
      ) : (
        <p>No configuration has been deployed yet.</p>
      )}

      <h2>Deployments</h2>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Commit</th>
            <th>Deployed</th>
            <th>Changes</th>
          </tr>
        </thead>
        <tbody>
          {deployments.map((deployment) => (
            <tr key={deployment.id}>
              <td className="mono">{deployment.id}</td>
              <td className="mono">{shortCommit(deployment.commit)}</td>
              <td>{formatTime(deployment.appliedAt)}</td>
              <td>
                {deployment.changeCount === 0 ? (
                  <span className="muted">no changes</span>
                ) : (
                  <details>
                    <summary>{deployment.changeCount} changes</summary>
                    <ul>
                      {deployment.changes.map((change) => (
                        <li key={`${change.action}/${change.entity}/${change.key}`}>
                          {change.action} {change.entity} <span className="mono">{change.key}</span>
                          {change.fields && (
                            <span className="muted">
                              {' '}
                              ({change.fields.map((f) => f.field).join(', ')})
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
