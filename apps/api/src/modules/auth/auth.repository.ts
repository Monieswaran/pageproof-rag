import { pool } from '../../db.js';

export type User = { id: string; email: string };

export async function insertUser(
  email: string,
  passwordHash: string,
): Promise<User> {
  const { rows } = await pool.query<User>(
    'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email',
    [email, passwordHash],
  );
  const [user] = rows;
  if (!user) throw new Error('INSERT ... RETURNING returned no row');
  return user;
}

export async function findUserByEmail(
  email: string,
): Promise<(User & { password_hash: string }) | undefined> {
  const { rows } = await pool.query<User & { password_hash: string }>(
    'SELECT id, email, password_hash FROM users WHERE email = $1',
    [email],
  );
  return rows[0];
}

export async function findUserById(id: string): Promise<User | undefined> {
  const { rows } = await pool.query<User>(
    'SELECT id, email FROM users WHERE id = $1',
    [id],
  );
  return rows[0];
}
