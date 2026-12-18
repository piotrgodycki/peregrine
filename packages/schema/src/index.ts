/**
 * Shared contracts of Peregrine: the configuration format (projects, people, rules)
 * and the payload agents send. Both are versioned so that older agents and older
 * configuration repositories keep working after an upgrade.
 */
export * from './versions.js';
export * from './config/common.js';
export * from './config/mcp.js';
export * from './config/peregrine.js';
export * from './config/people.js';
export * from './config/project.js';
export * from './config/rules.js';
export * from './config/skill.js';
export * from './ingest/reading.js';
