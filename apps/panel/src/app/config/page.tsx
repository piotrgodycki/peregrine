import { type ConfigDeploymentRow, listConfigDeployments } from '@peregrine/db';
import type { Metadata } from 'next';
import { Time } from '../../components/time';
import { database } from '../../lib/db';
import { plural, shortCommit } from '../../lib/format';
import { requireAccess } from '../../lib/session';

export const metadata: Metadata = { title: 'Configuration' };

const LIMIT = 50;
const ENTITIES = {
  person: 'person',
  project: 'project',
  server: 'server',
  hosted: 'hosted platform',
  owner: 'owner',
  viewer: 'viewer',
} satisfies Record<ConfigDeploymentRow['changes'][number]['entity'], string>;

const VERBS = {
  create: 'Added',
  add: 'Added',
  update: 'Changed',
  restore: 'Restored',
  archive: 'Removed',
  remove: 'Removed',
} satisfies Record<ConfigDeploymentRow['changes'][number]['action'], string>;

export default async function ConfigPage() {
  const access = await requireAccess();
  const deployments = await listConfigDeployments(database(), { limit: LIMIT, access });

  return (
    <>
      <header className="page-head">
        <h1>Configuration</h1>
        <p className="lead">
          Projects, people, owners and rules live in the configuration repository. To change them,
          open a pull request there; it applies when the merged commit is deployed.
        </p>
      </header>
      <section>
        <div className="section-head">
          <h2>Deployments</h2>
        </div>
        {deployments.length === 0 ? (
          <p className="empty">No configuration has been deployed yet.</p>
        ) : (
          <ol className="deployments panel">
            {deployments.map((deployment, index) => (
              <li key={deployment.id}>
                <div className="deployment-head">
                  <span className="mono commit">{shortCommit(deployment.commit)}</span>
                  {index === 0 && <span className="status resolved">Running now</span>}
                  <Time at={deployment.appliedAt} />
                </div>
                <Changes deployment={deployment} open={index === 0} />
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

function Changes({ deployment, open }: { deployment: ConfigDeploymentRow; open: boolean }) {
  if (deployment.changeCount === 0) {
    return <p className="muted">No changes to projects or people.</p>;
  }
  return (
    <details open={open}>
      <summary>{plural(deployment.changeCount, 'change')}</summary>
      <ul>
        {deployment.changes.map((change) => (
          <li key={`${change.action}/${change.entity}/${change.key}`}>
            {VERBS[change.action]} {ENTITIES[change.entity]}{' '}
            <span className="mono">{change.key}</span>
            {change.fields && change.action === 'update' && (
              <span className="muted"> ({change.fields.map((f) => f.field).join(', ')})</span>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
