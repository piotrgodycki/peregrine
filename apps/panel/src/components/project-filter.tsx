'use client';

import { useRouter } from 'next/navigation';

/** Narrows the incident list to one project and keeps the chosen status. */
export function ProjectFilter({
  projects,
  project,
  status,
}: {
  projects: { id: string; name: string }[];
  project: string | undefined;
  status: string;
}) {
  const router = useRouter();
  return (
    <select
      aria-label="Project"
      value={project ?? ''}
      onChange={(event) => {
        const query = new URLSearchParams();
        if (status !== 'unresolved') query.set('status', status);
        if (event.target.value) query.set('project', event.target.value);
        router.push(`/incidents?${query.toString()}`);
      }}
    >
      <option value="">All projects</option>
      {projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
}
