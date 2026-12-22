import type { Action, Change } from './sync.js';

const SYMBOL: Record<Action, string> = {
  create: '+',
  add: '+',
  update: '~',
  restore: '~',
  archive: '-',
  remove: '-',
};

const ORDER: Record<string, number> = {
  person: 0,
  project: 1,
  server: 2,
  hosted: 3,
  owner: 4,
  viewer: 5,
};

function describe(change: Change): string {
  if (change.entity === 'owner') {
    const [project, role, person] = change.key.split('/');
    const verb = change.action === 'add' ? 'becomes' : 'is no longer';
    return `owner  ${person ?? ''} ${verb} ${role ?? ''} of ${project ?? ''}`;
  }
  if (change.entity === 'viewer') {
    const [project, person] = change.key.split('/');
    const verb = change.action === 'add' ? 'can see' : 'is no longer a viewer of';
    return `viewer  ${person ?? ''} ${verb} ${project ?? ''}`;
  }
  const label = change.entity === 'hosted' ? 'hosted platform' : change.entity;
  const suffix =
    change.action === 'archive'
      ? ' (archived, history kept)'
      : change.action === 'restore'
        ? ' (restored from archive)'
        : '';
  return `${label}  ${change.key}${suffix}`;
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '(none)';
  if (Array.isArray(value)) return `[${value.join(', ')}]`;
  return JSON.stringify(value);
}

/** Renders a sync plan the way `terraform plan` does: one line per change, then a summary. */
export function formatPlan(changes: readonly Change[]): string {
  if (changes.length === 0) return 'No changes. The database matches the configuration.';

  const sorted = [...changes].sort(
    (a, b) => (ORDER[a.entity] ?? 0) - (ORDER[b.entity] ?? 0) || a.key.localeCompare(b.key),
  );
  const lines: string[] = [];
  for (const change of sorted) {
    lines.push(`${SYMBOL[change.action]} ${describe(change)}`);
    for (const field of change.fields ?? []) {
      lines.push(`    ${field.field}: ${formatValue(field.from)} → ${formatValue(field.to)}`);
    }
  }

  const count = (...actions: Action[]) => changes.filter((c) => actions.includes(c.action)).length;
  lines.push(
    '',
    `Plan: ${count('create', 'add')} to add, ${count('update', 'restore')} to change, ` +
      `${count('archive', 'remove')} to archive or remove.`,
  );
  return lines.join('\n');
}
