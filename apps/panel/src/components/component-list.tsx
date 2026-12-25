'use client';

import { useDeferredValue, useState } from 'react';
import type { ComponentVersions } from '../lib/components';

const FIRST_ROWS = 100;

/** What each server runs, a column per server, so a version that lags behind stands out. */
export function ComponentList({ rows, servers }: { rows: ComponentVersions[]; servers: string[] }) {
  const [query, setQuery] = useState('');
  const [only, setOnly] = useState<'all' | 'differs' | 'vulnerable'>('all');
  const [everything, setEverything] = useState(false);
  const wanted = useDeferredValue(query.trim().toLowerCase());

  const counts = {
    all: rows.length,
    differs: rows.filter((r) => r.differs).length,
    vulnerable: rows.filter((r) => r.vulnerable.length > 0).length,
  };
  const matching = rows.filter(
    (row) =>
      (only === 'all' || (only === 'differs' ? row.differs : row.vulnerable.length > 0)) &&
      (row.name.toLowerCase().includes(wanted) || row.ecosystem.includes(wanted)),
  );
  const shown = everything ? matching : matching.slice(0, FIRST_ROWS);

  const view = (value: typeof only, label: string) => (
    <button
      type="button"
      aria-pressed={only === value}
      onClick={() => {
        setOnly(value);
      }}
    >
      {label} <span className="tally">{counts[value]}</span>
    </button>
  );

  return (
    <>
      <div className="toolbar">
        <input
          type="search"
          aria-label="Find a component"
          placeholder="Find a component"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        <div className="segments" role="group" aria-label="Show">
          {view('all', 'All')}
          {servers.length > 1 && view('differs', 'Versions differ')}
          {view('vulnerable', 'Vulnerable')}
        </div>
        <p className="legend">
          {counts.vulnerable > 0 && <span className="version vulnerable">Known vulnerability</span>}
          {counts.differs > 0 && <span className="version differs">Differs between servers</span>}
        </p>
      </div>
      {matching.length === 0 ? (
        <p className="empty" role="status">
          No component matches.
        </p>
      ) : (
        <div className="table-scroll">
          <table className="components">
            <thead>
              <tr>
                <th>Component</th>
                <th>Type</th>
                {servers.map((server) => (
                  <th key={server}>{server}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <tr key={row.key}>
                  <td>
                    <span className="mono">{row.name}</span>
                    {row.location && <span className="sub mono">{row.location}</span>}
                  </td>
                  <td className="muted">{row.ecosystem}</td>
                  {servers.map((server) => (
                    <td key={server} className="mono">
                      {row.versions[server] === undefined ? (
                        <span className="muted" aria-label="not installed">
                          –
                        </span>
                      ) : (
                        <span
                          className={
                            row.vulnerable.includes(server)
                              ? 'version vulnerable'
                              : row.differs
                                ? 'version differs'
                                : 'version'
                          }
                          title={
                            row.vulnerable.includes(server) ? 'Known vulnerability' : undefined
                          }
                        >
                          {row.versions[server]}
                        </span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {shown.length < matching.length && (
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setEverything(true);
          }}
        >
          Show all {matching.length} components
        </button>
      )}
    </>
  );
}
