import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  doublePrecision,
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
  /** `all` projects, or only the `assigned` ones: those the person owns or views. */
  access: text('access').notNull().default('assigned'),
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

/** Who sees a project without owning it. Replaced like the owners. */
export const projectViewers = pgTable(
  'project_viewers',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id),
    personId: text('person_id')
      .notNull()
      .references(() => people.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.personId] })],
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
    /** `Metrics` of the newest reading, which threshold rules compare. */
    metrics: jsonb('metrics'),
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

/** When each package version was last checked against OSV, and what was found. */
export const vulnerabilityChecks = pgTable('vulnerability_checks', {
  /** Versioned PURL of the component, e.g. `pkg:npm/next@14.1.0`. */
  purl: text('purl').primaryKey(),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull(),
  advisoryIds: text('advisory_ids').array().notNull(),
});

/** Advisories referenced by checks, refreshed when OSV reports a newer `modified`. */
export const advisories = pgTable('advisories', {
  id: text('id').primaryKey(),
  aliases: text('aliases').array().notNull(),
  summary: text('summary').notNull(),
  severity: text('severity').notNull(),
  cvssScore: doublePrecision('cvss_score'),
  url: text('url').notNull(),
  /** Kept as OSV sends it, to compare with `modified` in query results. */
  modified: text('modified').notNull(),
  withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
  /** The parsed advisory, with affected packages and fixed versions. */
  details: jsonb('details').notNull(),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull(),
});

/**
 * A component on a server affected by an advisory. A finding stays open while the
 * component is affected and is resolved, not deleted, when it no longer is.
 */
export const findings = pgTable(
  'findings',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    projectId: text('project_id').notNull(),
    serverId: text('server_id').notNull(),
    ecosystem: text('ecosystem').notNull(),
    name: text('name').notNull(),
    location: text('location').notNull(),
    version: text('version').notNull(),
    purl: text('purl').notNull(),
    advisoryId: text('advisory_id')
      .notNull()
      .references(() => advisories.id),
    severity: text('severity').notNull(),
    fixedVersions: text('fixed_versions').array().notNull(),
    firstFoundAt: timestamp('first_found_at', { withTimezone: true }).notNull(),
    lastConfirmedAt: timestamp('last_confirmed_at', { withTimezone: true }).notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    /** `upgraded`, `removed` or `no-longer-affected`. */
    resolution: text('resolution'),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.serverId],
      foreignColumns: [servers.projectId, servers.id],
    }),
    uniqueIndex('findings_open_idx')
      .on(t.projectId, t.serverId, t.ecosystem, t.name, t.location, t.advisoryId)
      .where(sql`${t.resolvedAt} is null`),
    index('findings_project_idx').on(t.projectId, t.resolvedAt),
  ],
);

/**
 * Conditions of rules that hold now, with when they started, so a rule's `for` can be
 * measured across readings. Replaced for a project on every evaluation.
 */
export const ruleConditions = pgTable(
  'rule_conditions',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id),
    ruleId: text('rule_id').notNull(),
    subject: text('subject').notNull(),
    since: timestamp('since', { withTimezone: true }).notNull(),
    firing: boolean('firing').notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.ruleId, t.subject] })],
);

/**
 * A problem found by a rule. The project, rule and subject form its fingerprint: while
 * an incident is not resolved, the same problem updates it instead of opening another.
 */
export const incidents = pgTable(
  'incidents',
  {
    id: serial('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id),
    ruleId: text('rule_id').notNull(),
    ruleType: text('rule_type').notNull(),
    /** What the incident is about within the rule: a server, a mount, an advisory. */
    subject: text('subject').notNull(),
    /** Empty for incidents about the whole project, such as a vulnerability on several servers. */
    serverId: text('server_id'),
    severity: text('severity').notNull(),
    /** `open`, `acknowledged` or `resolved`. */
    status: text('status').notNull(),
    title: text('title').notNull(),
    details: jsonb('details').notNull(),
    /** Evaluations that saw the problem in a new reading or scan. */
    occurrences: integer('occurrences').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
    acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
    acknowledgedBy: text('acknowledged_by').references(() => people.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    /** Who resolved it by hand; empty when the problem cleared on its own. */
    resolvedBy: text('resolved_by').references(() => people.id),
    /** `cleared`, `manual` or `rule-removed`. */
    resolution: text('resolution'),
    reopenCount: integer('reopen_count').notNull().default(0),
  },
  (t) => [
    uniqueIndex('incidents_unresolved_idx')
      .on(t.projectId, t.ruleId, t.subject)
      .where(sql`${t.status} <> 'resolved'`),
    index('incidents_project_status_idx').on(t.projectId, t.status),
  ],
);

/** What happened to an incident, in order: opened, updated, acknowledged, resolved, reopened. */
export const incidentEvents = pgTable(
  'incident_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    incidentId: integer('incident_id')
      .notNull()
      .references(() => incidents.id),
    type: text('type').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    /** The person, for acknowledgements and manual resolutions. */
    personId: text('person_id').references(() => people.id),
    details: jsonb('details').notNull(),
  },
  (t) => [index('incident_events_incident_idx').on(t.incidentId, t.occurredAt)],
);

/**
 * Outbox of messages about incidents, written in the transaction that changed the
 * incident and delivered by a worker, so a message is neither lost nor sent for a change
 * that was rolled back.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    /** Empty for a monthly report. */
    incidentId: integer('incident_id').references(() => incidents.id),
    /** `opened`, `reopened`, `escalated`, `resolved` or `report`. */
    kind: text('kind').notNull(),
    /** For a monthly report: its month, `YYYY-MM`. */
    reportMonth: text('report_month'),
    channel: text('channel').notNull(),
    recipients: text('recipients').array().notNull(),
    cc: text('cc').array().notNull(),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    /** `pending`, `sent` or `failed`. */
    status: text('status').notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull(),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (t) => [
    index('notifications_due_idx').on(t.status, t.nextAttemptAt),
    index('notifications_incident_idx').on(t.incidentId, t.createdAt),
    // One report per month and channel, however many workers race to queue it.
    uniqueIndex('notifications_report_month_idx')
      .on(t.reportMonth, t.channel)
      .where(sql`${t.kind} = 'report'`),
  ],
);

/** The Jira issue of an incident, once one was created. */
export const jiraIssues = pgTable(
  'jira_issues',
  {
    incidentId: integer('incident_id')
      .primaryKey()
      .references(() => incidents.id),
    issueKey: text('issue_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    /**
     * When the issue was moved to a done status. The incident stays as it is until a
     * reading confirms the fix; a reading that still sees the problem reopens the issue.
     */
    fixReportedAt: timestamp('fix_reported_at', { withTimezone: true }),
    fixReportedBy: text('fix_reported_by'),
  },
  (t) => [uniqueIndex('jira_issues_key_idx').on(t.issueKey)],
);

/**
 * Outbox of Jira calls, written in the transaction that changed the incident and
 * delivered by a worker in order per incident, so a Jira outage loses nothing.
 */
export const jiraActions = pgTable(
  'jira_actions',
  {
    id: serial('id').primaryKey(),
    incidentId: integer('incident_id')
      .notNull()
      .references(() => incidents.id),
    /** `create`, `comment` or `reopen`. */
    kind: text('kind').notNull(),
    /** For `create`: the issue fields; for the others: the comment. */
    payload: jsonb('payload').notNull(),
    /** `pending`, `done` or `failed`. */
    status: text('status').notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull(),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    doneAt: timestamp('done_at', { withTimezone: true }),
  },
  (t) => [
    index('jira_actions_due_idx').on(t.status, t.nextAttemptAt),
    index('jira_actions_incident_idx').on(t.incidentId, t.id),
  ],
);

/**
 * AI analyses of incidents. A row is queued in the transaction that changed the
 * incident, and a worker runs it, so a crash or an API outage delays an analysis
 * instead of losing it.
 */
export const aiAnalyses = pgTable(
  'ai_analyses',
  {
    id: serial('id').primaryKey(),
    incidentId: integer('incident_id')
      .notNull()
      .references(() => incidents.id),
    /** `opened`, `reopened`, `escalated` or `manual`. */
    trigger: text('trigger').notNull(),
    /** `pending`, then `done`, `budget`, `refusal`, `invalid-output`, `skipped` or `failed`. */
    status: text('status').notNull(),
    attempts: integer('attempts').notNull().default(0),
    /** While a worker runs the analysis, the time after which another may take it over. */
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull(),
    model: text('model'),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
    costUsd: doublePrecision('cost_usd').notNull().default(0),
    /** The summary, cause, priority and next steps, once done. */
    analysis: jsonb('analysis'),
    /** What masking replaced before anything left the central service, by kind. */
    masked: jsonb('masked').notNull().default({}),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('ai_analyses_due_idx').on(t.status, t.nextAttemptAt),
    index('ai_analyses_incident_idx').on(t.incidentId, t.id),
    index('ai_analyses_created_idx').on(t.createdAt),
  ],
);

/** Audit log of every MCP tool call an analysis made, masked as the model saw it. */
export const aiToolCalls = pgTable(
  'ai_tool_calls',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    analysisId: integer('analysis_id')
      .notNull()
      .references(() => aiAnalyses.id),
    tool: text('tool').notNull(),
    input: jsonb('input').notNull(),
    ok: boolean('ok').notNull(),
    output: text('output').notNull(),
    durationMs: integer('duration_ms').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('ai_tool_calls_analysis_idx').on(t.analysisId, t.id)],
);

/**
 * Credentials people use with Peregrine's MCP server, for example from Claude Code.
 * Like agent tokens, only a SHA-256 hash and a short prefix are stored.
 */
export const personTokens = pgTable(
  'person_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    personId: text('person_id')
      .notNull()
      .references(() => people.id),
    tokenHash: text('token_hash').notNull(),
    tokenPrefix: text('token_prefix').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('person_tokens_token_hash_idx').on(t.tokenHash),
    index('person_tokens_person_idx').on(t.personId),
  ],
);

/**
 * Connections of AI apps (Claude, ChatGPT and others) to the MCP server, each allowed by a
 * person who signed in with their person token. A connection works as long as that token.
 */
export const oauthGrants = pgTable(
  'oauth_grants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    personTokenId: uuid('person_token_id')
      .notNull()
      .references(() => personTokens.id, { onDelete: 'cascade' }),
    clientId: text('client_id').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    /** PKCE S256 challenge the authorization code is exchanged against. */
    codeChallenge: text('code_challenge').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('oauth_grants_person_token_idx').on(t.personTokenId)],
);

/** Codes and tokens of a connection. Only SHA-256 hashes are stored. */
export const oauthTokens = pgTable(
  'oauth_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    grantId: uuid('grant_id')
      .notNull()
      .references(() => oauthGrants.id, { onDelete: 'cascade' }),
    /** `code`, `access` or `refresh`. */
    kind: text('kind').notNull(),
    tokenHash: text('token_hash').notNull(),
    /** Null for a refresh token that was not used yet: those do not expire. */
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    /** When a code or refresh token was exchanged. Kept a while to notice stolen ones. */
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('oauth_tokens_token_hash_idx').on(t.tokenHash),
    index('oauth_tokens_grant_idx').on(t.grantId),
    index('oauth_tokens_expires_idx').on(t.expiresAt),
  ],
);

/**
 * Conversations with the AI in the web panel. Each belongs to one person, is shown only to
 * them and is deleted some days after its last message.
 */
export const chatConversations = pgTable(
  'chat_conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    personId: text('person_id')
      .notNull()
      .references(() => people.id),
    title: text('title').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('chat_conversations_person_idx').on(t.personId, t.lastMessageAt),
    index('chat_conversations_age_idx').on(t.lastMessageAt),
  ],
);

/** Messages of a conversation, masked as the model saw them. */
export const chatMessages = pgTable(
  'chat_messages',
  {
    id: serial('id').primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => chatConversations.id, { onDelete: 'cascade' }),
    /** `user` or `assistant`. */
    role: text('role').notNull(),
    text: text('text').notNull(),
    /** For an answer: `done`, `stopped`, `length`, `budget`, `refusal` or `failed`. */
    status: text('status').notNull(),
    /** The tools an answer used, with their masked input. */
    tools: jsonb('tools').notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('chat_messages_conversation_idx').on(t.conversationId, t.id)],
);

/** What each answer cost. Kept when its conversation is deleted, so the budget holds. */
export const chatUsage = pgTable(
  'chat_usage',
  {
    id: serial('id').primaryKey(),
    personId: text('person_id')
      .notNull()
      .references(() => people.id),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull(),
    outputTokens: integer('output_tokens').notNull(),
    cacheWriteTokens: integer('cache_write_tokens').notNull(),
    cacheReadTokens: integer('cache_read_tokens').notNull(),
    costUsd: doublePrecision('cost_usd').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('chat_usage_created_idx').on(t.createdAt)],
);
