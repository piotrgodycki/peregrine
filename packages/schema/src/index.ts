/**
 * Shared contracts of Peregrine: the configuration format (projects, people, rules)
 * and the payload agents send. Both are versioned so that older agents and older
 * configuration repositories keep working after an upgrade.
 */

/** Version of the configuration format read from a configuration repository. */
export const CONFIG_FORMAT_VERSION = 1;

/** Version of the payload that agents send to the ingest endpoint. */
export const INGEST_FORMAT_VERSION = 1;
