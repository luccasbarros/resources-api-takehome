import { pool } from '../db';
import type { Cursor } from '../http/cursor';
import { ROLES, type Viewer } from './users';

export interface FindResourcesOpts {
  viewer: Viewer;
  type?: string;
  status?: string;
  cursor?: Cursor | null;
  limit?: number;
  ownerId?: number;
}

export interface ResourceRow {
  id: string;
  owner_id: string;
  type: string;
  status: string;
  title: string;
  created_at: Date;
  updated_at: Date;
}

// Adds a microsecond-precise rendering of created_at used only to build the
// keyset cursor — a JS Date truncates to milliseconds and would drop rows.
interface InternalRow extends ResourceRow {
  cursor_ts: string;
}

function toPublic(row: InternalRow): ResourceRow {
  const { cursor_ts, ...rest } = row;
  return rest;
}

async function queryResources(opts: FindResourcesOpts): Promise<InternalRow[]> {
  const params: unknown[] = [];
  const where: string[] = [];

  if (opts.viewer.role !== ROLES.ADMIN) {
    params.push(opts.viewer.id);
    const me = params.length;
    where.push(
      `(r.owner_id = $${me} OR EXISTS (SELECT 1 FROM resource_shares s WHERE s.resource_id = r.id AND s.user_id = $${me}))`,
    );
  }

  if (opts.ownerId !== undefined) {
    params.push(opts.ownerId);
    where.push(`r.owner_id = $${params.length}`);
  }
  if (opts.type !== undefined) {
    params.push(opts.type);
    where.push(`r.type = $${params.length}`);
  }
  if (opts.status !== undefined) {
    params.push(opts.status);
    where.push(`r.status = $${params.length}`);
  }
  if (opts.cursor) {
    params.push(opts.cursor.createdAt);
    const tsIdx = params.length;
    params.push(opts.cursor.id);
    where.push(`(r.created_at, r.id) < ($${tsIdx}::timestamptz, $${params.length}::bigint)`);
  }

  let sql = `
    SELECT r.id, r.owner_id, r.type, r.status, r.title, r.created_at, r.updated_at,
           to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
    FROM resources r
  `;
  if (where.length > 0) {
    sql += ` WHERE ${where.join(' AND ')}`;
  }
  sql += ` ORDER BY r.created_at DESC, r.id DESC`;
  if (opts.limit !== undefined) {
    params.push(opts.limit);
    sql += ` LIMIT $${params.length}`;
  }

  const result = await pool.query<InternalRow>(sql, params);
  return result.rows;
}

export async function findResources(
  opts: FindResourcesOpts,
): Promise<ResourceRow[]> {
  const rows = await queryResources(opts);
  return rows.map(toPublic);
}

export interface ListResourcesPageOpts {
  viewer: Viewer;
  type?: string;
  status?: string;
  cursor?: Cursor | null;
  limit: number;
}

export interface ResourcesPage {
  rows: ResourceRow[];
  nextCursor: Cursor | null;
}

export async function listResourcesPage(
  opts: ListResourcesPageOpts,
): Promise<ResourcesPage> {
  // Fetch one extra row to detect a next page without a separate COUNT.
  const rows = await queryResources({
    viewer: opts.viewer,
    type: opts.type,
    status: opts.status,
    cursor: opts.cursor,
    limit: opts.limit + 1,
  });

  const hasMore = rows.length > opts.limit;
  const page = hasMore ? rows.slice(0, opts.limit) : rows;
  const last = page[page.length - 1];
  const nextCursor =
    hasMore && last ? { createdAt: last.cursor_ts, id: last.id } : null;

  return { rows: page.map(toPublic), nextCursor };
}
