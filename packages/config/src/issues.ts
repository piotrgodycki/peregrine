export type IssueLevel = 'error' | 'warning';

/** One problem found in a configuration repository, located as precisely as possible. */
export interface ConfigIssue {
  level: IssueLevel;
  /** Path relative to the configuration root, e.g. `projects/shop/project.yaml`. */
  file: string;
  line?: number;
  column?: number;
  /** Dotted path of the field inside the file, e.g. `owners.frontend[0]`. */
  path?: string;
  message: string;
}

export function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((out, key) => {
    if (typeof key === 'number') return `${out}[${key}]`;
    const name = String(key);
    return out ? `${out}.${name}` : name;
  }, '');
}

/** Formats an issue as `file:line:col  level  message (path)`. */
export function formatIssue(issue: ConfigIssue): string {
  const location = [issue.file, issue.line, issue.column].filter((part) => part !== undefined);
  const where = issue.path ? ` (${issue.path})` : '';
  return `${location.join(':')}  ${issue.level}  ${issue.message}${where}`;
}
