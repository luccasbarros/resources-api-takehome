import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { migrate } from '../scripts/migrate';
import { seed } from '../scripts/seed';
import { pool } from '../src/db';

const app = createApp();

// Seed identities (see scripts/seed.ts).
const ADMIN = 1; // Alice, role admin
const BOB = 2; // member: owns {2,6,10,14,18,22,26,30}; shared {1,10}
const CAROL = 3; // member: owns {3,7,11,15,19,23,27}; shared {2,14}

function get(path: string, userId?: number) {
  const req = request(app).get(path);
  return userId === undefined ? req : req.set('x-user-id', String(userId));
}

const ids = (rows: Array<{ id: string }>) => rows.map((r) => Number(r.id)).sort((a, b) => a - b);

beforeAll(async () => {
  await migrate();
  await seed();
});

afterAll(async () => {
  await pool.end();
});

describe('authentication (requireViewer)', () => {
  it('rejects a request with no x-user-id (401)', async () => {
    expect((await get('/resources')).status).toBe(401);
  });

  it('rejects an unknown user with the same 401 (no enumeration oracle)', async () => {
    expect((await get('/resources', 999)).status).toBe(401);
  });

  it('rejects a non-numeric user id (401)', async () => {
    const res = await request(app).get('/resources').set('x-user-id', 'abc');
    expect(res.status).toBe(401);
  });

  it('guards every endpoint, not just /resources', async () => {
    expect((await get('/resources/recent')).status).toBe(401);
    expect((await get('/users/2/resources')).status).toBe(401);
  });
});

describe('GET /resources — listing (admin sees all 30)', () => {
  it('returns a paginated envelope with the default page size', async () => {
    const res = await get('/resources', ADMIN);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data).toHaveLength(20);
    expect(res.body.nextCursor).toBeTypeOf('string');
  });

  it('orders by created_at DESC, id DESC', async () => {
    const res = await get('/resources?limit=50', ADMIN);
    const order = res.body.data.map((r: { id: string }) => Number(r.id));
    expect(order[0]).toBe(30);
    expect(order).toEqual([...order].sort((a, b) => b - a));
  });

  it('walks every row across pages with no overlap or gaps', async () => {
    const seen: number[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 10; guard++) {
      const url = cursor
        ? `/resources?limit=7&cursor=${encodeURIComponent(cursor)}`
        : '/resources?limit=7';
      const res = await get(url, ADMIN);
      seen.push(...res.body.data.map((r: { id: string }) => Number(r.id)));
      cursor = res.body.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(30);
    expect(new Set(seen).size).toBe(30);
  });

  it('filters by type and status', async () => {
    const res = await get('/resources?type=doc&status=draft&limit=50', ADMIN);
    expect(res.body.data.length).toBeGreaterThan(0);
    for (const r of res.body.data) {
      expect(r.type).toBe('doc');
      expect(r.status).toBe('draft');
    }
  });

  it('applies type and status as independent predicates', async () => {
    // In the seed every doc is a draft, so a doc+published query must be empty.
    // If the status filter were silently dropped, this would return all docs.
    const res = await get('/resources?type=doc&status=published&limit=50', ADMIN);
    expect(res.body.data).toEqual([]);
  });

  it('returns an empty page (and null cursor) when nothing matches', async () => {
    const res = await get('/resources?type=nonexistent&limit=50', ADMIN);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.nextCursor).toBeNull();
  });

  it('returns nextCursor=null on the last page', async () => {
    const res = await get('/resources?type=doc&limit=50', ADMIN);
    expect(res.body.nextCursor).toBeNull();
  });

  describe('input validation', () => {
    it('rejects a non-numeric limit (400)', async () => {
      const res = await get('/resources?limit=abc', ADMIN);
      expect(res.status).toBe(400);
      expect(res.body.error.details[0].field).toBe('limit');
    });
    it('rejects a limit above the max (400)', async () => {
      expect((await get('/resources?limit=999', ADMIN)).status).toBe(400);
    });
    it('rejects a limit below 1 (400)', async () => {
      expect((await get('/resources?limit=0', ADMIN)).status).toBe(400);
    });
    it('rejects a malformed cursor (400)', async () => {
      const res = await get('/resources?cursor=not-a-real-cursor', ADMIN);
      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('Invalid cursor');
    });
  });
});

describe('GET /resources — access control scoping', () => {
  it('a member sees resources they own', async () => {
    const res = await get('/resources?limit=50', BOB);
    expect(ids(res.body.data)).toEqual(expect.arrayContaining([2, 6, 30]));
  });

  it('a member sees resources shared with them', async () => {
    const res = await get('/resources?limit=50', BOB);
    // resource 1 is owned by ADMIN and shared with BOB.
    expect(ids(res.body.data)).toContain(1);
  });

  it('a member does NOT see resources they neither own nor are shared', async () => {
    const res = await get('/resources?limit=50', BOB);
    const visible = ids(res.body.data);
    expect(visible).not.toContain(3); // owned by Carol, not shared with Bob
    expect(visible).not.toContain(5); // owned by Admin, shared with Dave (not Bob)
  });

  it('scopes to exactly the owned ∪ shared set', async () => {
    const res = await get('/resources?limit=50', BOB);
    expect(ids(res.body.data)).toEqual([1, 2, 6, 10, 14, 18, 22, 26, 30]);
  });

  it('an admin bypasses scoping and sees everything', async () => {
    const res = await get('/resources?limit=50', ADMIN);
    expect(res.body.data).toHaveLength(30);
  });

  it('scoping reaches /resources/recent too (shared path, all callers)', async () => {
    const res = await get('/resources/recent', BOB);
    expect(res.body.length).toBeLessThanOrEqual(10);
    for (const r of res.body) {
      expect([1, 2, 6, 10, 14, 18, 22, 26, 30]).toContain(Number(r.id));
    }
  });
});

describe('GET /resources/recent', () => {
  it('returns the 10 most recent, newest first', async () => {
    const res = await get('/resources/recent', ADMIN);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(10);
    const order = res.body.map((r: { id: string }) => Number(r.id));
    expect(order).toEqual([30, 29, 28, 27, 26, 25, 24, 23, 22, 21]);
  });
});

describe('GET /users/:userId/resources', () => {
  it('returns the user\'s OWN resources to themselves (excludes shared-with-them)', async () => {
    const res = await get(`/users/${BOB}/resources`, BOB);
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual([2, 6, 10, 14, 18, 22, 26, 30]);
    expect(ids(res.body)).not.toContain(1); // shared, not owned
  });

  it('lets an admin read any user\'s resources', async () => {
    const res = await get(`/users/${BOB}/resources`, ADMIN);
    expect(res.status).toBe(200);
    expect(ids(res.body)).toEqual([2, 6, 10, 14, 18, 22, 26, 30]);
  });

  it('forbids a member from reading another user (403)', async () => {
    expect((await get(`/users/${CAROL}/resources`, BOB)).status).toBe(403);
  });

  it('returns the same 403 for a non-existent target (no oracle)', async () => {
    expect((await get('/users/999/resources', BOB)).status).toBe(403);
  });

  it('rejects a non-numeric userId (400)', async () => {
    expect((await get('/users/abc/resources', ADMIN)).status).toBe(400);
  });
});

describe('keyset pagination precision (microsecond timestamps)', () => {
  const A = 90001;
  const B = 90002;
  const TS = '2099-01-01T00:00:00';

  beforeAll(async () => {
    // Two rows in the SAME millisecond but different microseconds.
    await pool.query(
      `INSERT INTO resources (id, owner_id, type, status, title, created_at, updated_at)
       VALUES ($1, 1, 'edgecase', 'draft', 'edge A', $3::timestamptz, now()),
              ($2, 1, 'edgecase', 'draft', 'edge B', $4::timestamptz, now())`,
      [A, B, `${TS}.123456Z`, `${TS}.123789Z`],
    );
  });

  afterAll(async () => {
    await pool.query('DELETE FROM resources WHERE id IN ($1, $2)', [A, B]);
  });

  it('does not drop rows that share a millisecond across a page boundary', async () => {
    const seen: number[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 5; guard++) {
      const url = cursor
        ? `/resources?type=edgecase&limit=1&cursor=${encodeURIComponent(cursor)}`
        : '/resources?type=edgecase&limit=1';
      const res = await get(url, ADMIN);
      seen.push(...res.body.data.map((r: { id: string }) => Number(r.id)));
      cursor = res.body.nextCursor;
      if (!cursor) break;
    }
    expect(seen.sort((a, b) => a - b)).toEqual([A, B]);
  });
});
