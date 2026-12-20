/** Injection token for the database (`Executor` from @peregrine/db). */
export const DATABASE = Symbol('DATABASE');

/** Injection token for the loaded configuration (`LoadedConfig` from @peregrine/config). */
export const PEREGRINE_CONFIG = Symbol('PEREGRINE_CONFIG');

/** Injection token for the OSV client (`OsvClient` from @peregrine/vulnerabilities). */
export const OSV_CLIENT = Symbol('OSV_CLIENT');

/** Injection token for the Jira client (`JiraClient` from @peregrine/jira), or undefined without Jira. */
export const JIRA_CLIENT = Symbol('JIRA_CLIENT');

/** Injection token for the AI provider (`AiProvider` from @peregrine/ai), or undefined without AI. */
export const AI_PROVIDER = Symbol('AI_PROVIDER');

/** Injection token for the whole `Runtime`, for its test hooks. */
export const RUNTIME = Symbol('RUNTIME');
