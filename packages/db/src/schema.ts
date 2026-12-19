import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/*
 * Tables mirrored from the configuration repository. Only entities that monitoring data
 * refers to (people, projects, servers) live in the database; rules, MCP servers, skills
 * and context are read from the configuration at runtime.
 *
 * Entities removed from the configuration are archived, not deleted, so incidents and
 * readings keep their history.
 */

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
};

export const people = pgTable('people', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  jiraAccountId: text('jira_account_id'),
  teamsUpn: text('teams_upn'),
  ...timestamps,
});

export const projects = pgTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  stack: text('stack').array().notNull(),
  ...timestamps,
});

export const servers = pgTable(
  'servers',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id),
    id: text('id').notNull(),
    hostname: text('hostname').notNull(),
    environment: text('environment').notNull(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.projectId, t.id] })],
);

/** Platforms monitored through a provider API (AEM as a Cloud Service, Vercel, Netlify). */
export const hostedPlatforms = pgTable(
  'hosted_platforms',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id),
    provider: text('provider').notNull(),
    externalId: text('external_id').notNull(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.projectId, t.provider, t.externalId] })],
);

/** Who owns a project in which role. Assignments are replaced, not archived. */
export const projectOwners = pgTable(
  'project_owners',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id),
    role: text('role').notNull(),
    personId: text('person_id')
      .notNull()
      .references(() => people.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.role, t.personId] })],
);

/**
 * Credentials agents use to send readings. Only a SHA-256 hash of each token is stored,
 * with a short prefix to tell tokens apart in listings. A token with `revokedAt` in the
 * future still works until then, which gives agents time to switch after a rotation.
 */
export const agentTokens = pgTable(
  'agent_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id),
    serverId: text('server_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    tokenPrefix: text('token_prefix').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.serverId],
      foreignColumns: [servers.projectId, servers.id],
    }),
    uniqueIndex('agent_tokens_token_hash_idx').on(t.tokenHash),
    index('agent_tokens_server_idx').on(t.projectId, t.serverId),
  ],
);

/** History of configuration syncs: which commit was applied and what changed. */
export const configDeployments = pgTable('config_deployments', {
  id: serial('id').primaryKey(),
  commit: text('commit'),
  appliedAt: timestamp('applied_at', { withTimezone: true }).notNull().defaultNow(),
  changeCount: integer('change_count').notNull(),
  changes: jsonb('changes')
    .notNull()
    .default(sql`'[]'::jsonb`),
});

/**
 * Readings sent by agents, stored as received (after validation) so that later steps
 * can derive inventory, events and incidents from them. `readingId` comes from the agent
 * and makes resending the same reading harmless.
 */
export const readings = pgTable(
  'readings',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    projectId: text('project_id').notNull(),
    serverId: text('server_id').notNull(),
    readingId: uuid('reading_id').notNull(),
    tokenId: uuid('token_id')
      .notNull()
      .references(() => agentTokens.id),
    formatVersion: integer('format_version').notNull(),
    agentName: text('agent_name').notNull(),
    agentVersion: text('agent_version').notNull(),
    collectedAt: timestamp('collected_at', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    payload: jsonb('payload').notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.serverId],
      foreignColumns: [servers.projectId, servers.id],
    }),
    uniqueIndex('readings_server_reading_idx').on(t.projectId, t.serverId, t.readingId),
    index('readings_server_collected_idx').on(t.projectId, t.serverId, t.collectedAt),
  ],
);

/**
 * Current components and runtimes of each server, from its newest reading. A row is
 * replaced when the version changes and deleted when the component disappears; the
 * events table keeps the history.
 */
export const inventoryComponents = pgTable(
  'inventory_components',
  {
    projectId: text('project_id').notNull(),
    serverId: text('server_id').notNull(),
    /** A reading's component ecosystem, or `runtime`. */
    ecosystem: text('ecosystem').notNull(),
    name: text('name').notNull(),
    /** Empty when the agent did not say where the component was found. */
    location: text('location').notNull().default(''),
    version: text('version').notNull(),
    purl: text('purl').notNull(),
    direct: boolean('direct'),
    active: boolean('active'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
    versionChangedAt: timestamp('version_changed_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.serverId, t.ecosystem, t.name, t.location] }),
    foreignKey({
      columns: [t.projectId, t.serverId],
      foreignColumns: [servers.projectId, servers.id],
    }),
    index('inventory_components_name_idx').on(t.name),
  ],
);

/** What the central service knows about each reporting server right now. */
export const serverStatus = pgTable(
  'server_status',
  {
    projectId: text('project_id').notNull(),
    serverId: text('server_id').notNull(),
    lastReadingId: uuid('last_reading_id').notNull(),
    /** `collectedAt` of the newest reading, which the inventory reflects. */
    lastCollectedAt: timestamp('last_collected_at', { withTimezone: true }).notNull(),
    /** When any reading last arrived; silence is measured from here, not the agent's clock. */
    lastReceivedAt: timestamp('last_received_at', { withTimezone: true }).notNull(),
    agentName: text('agent_name').notNull(),
    agentVersion: text('agent_version').notNull(),
    reportedHostname: text('reported_hostname').notNull(),
    /** Processes from the newest reading, compared with the next one. */
    processes: jsonb('processes')
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Set while the agent is silent. */
    silentSince: timestamp('silent_since', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.serverId] }),
    foreignKey({
      columns: [t.projectId, t.serverId],
      foreignColumns: [servers.projectId, servers.id],
    }),
  ],
);

/**
 * Facts derived from readings: a version changed, a process stopped, an agent went
 * silent. Rules (step 7) turn them into incidents.
 */
export const events = pgTable(
  'events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    projectId: text('project_id').notNull(),
    serverId: text('server_id').notNull(),
    type: text('type').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    /** The reading that showed the change; empty for events found without one (silence). */
    readingId: uuid('reading_id'),
    details: jsonb('details').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.serverId],
      foreignColumns: [servers.projectId, servers.id],
    }),
    index('events_server_occurred_idx').on(t.projectId, t.serverId, t.occurredAt),
    index('events_type_occurred_idx').on(t.type, t.occurredAt),
  ],
);
