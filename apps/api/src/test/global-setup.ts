import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { migrate } from '../migrate.js';

declare module 'vitest' {
  export interface ProvidedContext {
    testDatabaseUrl: string;
  }
}

/**
 * Integration tests run against the real Postgres + pgvector server, in a separate
 * "<db>_test" database that is wiped and migrated from scratch on every run.
 */
export default async function setup(project: TestProject) {
  const base = process.env.DATABASE_URL;
  if (!base)
    throw new Error('DATABASE_URL is not set (copy .env.example to .env)');

  const url = new URL(base);
  const testDb = `${url.pathname.slice(1)}_test`;
  if (!/^\w+_test$/.test(testDb))
    throw new Error(`Refusing to use test database name "${testDb}"`);

  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  try {
    const { rowCount } = await admin.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [testDb],
    );
    if (!rowCount) await admin.query(`CREATE DATABASE "${testDb}"`);
  } finally {
    await admin.end();
  }

  url.pathname = `/${testDb}`;
  const testUrl = url.toString();
  const pool = new pg.Pool({ connectionString: testUrl });
  try {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate(pool);
  } finally {
    await pool.end();
  }

  project.provide('testDatabaseUrl', testUrl);
}
