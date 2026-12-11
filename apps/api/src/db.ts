import pg from 'pg';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is not set');

export const pool = new pg.Pool({ connectionString });

// An idle client losing its connection (e.g. Postgres restart) emits 'error';
// unhandled, it would crash the process. The pool replaces the client on next use.
pool.on('error', (err) => {
  console.error('Postgres pool error:', err.message);
});
