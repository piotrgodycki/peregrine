import { connect, type DatabaseConnection } from '@peregrine/db';

/*
 * One connection pool per server process. The panel only reads, so PANEL_DATABASE_URL
 * may point at a role with SELECT privileges only; without it the panel uses DATABASE_URL.
 */

const globalForDb = globalThis as typeof globalThis & { peregrinePanelDb?: DatabaseConnection };

export function database(): DatabaseConnection['db'] {
  if (!globalForDb.peregrinePanelDb) {
    const url = process.env.PANEL_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!url) throw new Error('Set PANEL_DATABASE_URL or DATABASE_URL for the panel.');
    globalForDb.peregrinePanelDb = connect(url);
  }
  return globalForDb.peregrinePanelDb.db;
}
