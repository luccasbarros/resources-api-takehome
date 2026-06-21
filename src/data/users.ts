import { pool } from '../db';

export const ROLES = {
  ADMIN: 'admin',
  MEMBER: 'member',
} as const;

export interface Viewer {
  id: number;
  role: string;
}

export async function getUserById(id: number): Promise<Viewer | null> {
  const result = await pool.query<{ id: string; role: string }>(
    'SELECT id, role FROM users WHERE id = $1',
    [id],
  );
  const row = result.rows[0];
  return row ? { id: Number(row.id), role: row.role } : null;
}
