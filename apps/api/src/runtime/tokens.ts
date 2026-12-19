/** Injection token for the database (`Executor` from @peregrine/db). */
export const DATABASE = Symbol('DATABASE');

/** Injection token for the loaded configuration (`LoadedConfig` from @peregrine/config). */
export const PEREGRINE_CONFIG = Symbol('PEREGRINE_CONFIG');

/** Injection token for the OSV client (`OsvClient` from @peregrine/vulnerabilities). */
export const OSV_CLIENT = Symbol('OSV_CLIENT');
