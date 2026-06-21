# Resources API

A small REST API over PostgreSQL. TypeScript + Express + `pg` with raw,
parameterized SQL (no ORM). Migrations are plain `.sql` files applied by a
script; tests run with Vitest + Supertest.

> Solution to the take-home in **[CHALLENGE.md](./CHALLENGE.md)**. The change
> narrative, testing, and blast-radius analysis live in
> **[PR_DESCRIPTION.md](./PR_DESCRIPTION.md)**; AI usage is in
> **[AI_LOG.md](./AI_LOG.md)**.

## Prerequisites

- Node.js 20+
- Docker (for the Postgres container)

## Run & test

```bash
cp .env.example .env
npm install
npm run db:up      # start Postgres in docker
npm run db:reset   # apply migrations + seed deterministic data
npm test           # full suite (vitest + supertest)
npm run dev        # http://localhost:3000
```

Every request needs an `x-user-id` header (see [Auth](#auth)):

```bash
curl -H 'x-user-id: 2' 'http://localhost:3000/resources?type=doc&status=draft&limit=10'
```

## API

### `GET /resources`
Lists resources the caller can see, filtered and paginated.

| Query param | Type | Notes |
| ----------- | ---- | ----- |
| `type`      | string | optional, exact match |
| `status`    | string | optional, exact match |
| `limit`     | int | optional, default `20`, max `50` |
| `cursor`    | string | optional, opaque pagination token |

Response is an envelope:

```jsonc
{
  "data": [ /* resources, newest first */ ],
  "nextCursor": "eyJ…"   // null on the last page
}
```

### `GET /resources/recent`
The 10 most recent resources the caller can see. Raw array.

### `GET /users/:userId/resources`
A user's owned resources. A member may only request their own list; an admin may
request anyone's. Raw array.

### Errors
Consistent shape: `{ "error": { "message": string, "details"?: [...] } }`.
`400` invalid input, `401` unauthenticated, `403` forbidden.

## Auth

`x-user-id` is a stub standing in for real authentication. In production the
identity would come from a verified, signed token (a session or JWT), never a
client-supplied header. The `requireViewer` middleware treats `req.userId` as
already-authenticated, looks the user's role up in the DB (the server's source of
trust, never a client-supplied role), and rejects anything it can't resolve with
a uniform `401`.

## Key design decisions & trade-offs

- **Keyset (cursor) pagination over `(created_at, id)`.** It scales O(page) and is
  stable under concurrent writes, unlike `OFFSET`, which scans-and-discards and
  can skip or duplicate rows mid-pagination. The trade-off is no random page
  access or total count, which is fine for a list feed. `id` is the unique
  tiebreaker that makes the sort a total order, so pages never skip or duplicate.
  The cursor is opaque base64 (a continuation token, not a contract clients
  construct) and carries a microsecond-precise timestamp so it doesn't drop rows.
- **Access control lives inside the shared `findResources()` path**, not in each
  handler, so every caller (including future ones) is scoped by default. This
  mirrors the philosophy of Postgres RLS: enforce visibility at the data layer
  rather than relying on each route to remember to filter. `viewer` is a required
  argument, so the type system forbids querying resources without an identity.
- **Visibility:** a member sees `owner_id = me OR EXISTS(a share for me)`; an
  admin bypasses scoping. `EXISTS` (rather than `JOIN` plus `DISTINCT`) avoids
  duplicate rows when a resource has multiple shares.
- **`GET /users/:userId/resources` returns owned resources** (not "everything that
  user can see"), gated to self-or-admin. A member requesting anyone else, whether
  existing or not, gets the same `403`, so the endpoint isn't a user-enumeration
  oracle. Even if that check regressed, the data-layer scope still prevents a leak
  (defense in depth).
- **SQL injection fix by removal.** The seed shipped a string-interpolated
  `ORDER BY`. Rather than sanitize it, the free-form sort was removed; ordering is
  a fixed, safe `created_at DESC, id DESC`. If client-controlled sorting were
  needed, it would be an allowlisted enum mapping to fixed expressions, never
  interpolation.
- **Validation with zod** at the HTTP boundary; the data layer trusts typed
  inputs. `type`/`status` are validated as non-empty strings but not pinned to an
  enum, because the schema has no `CHECK` on them. Pinning would assume more than
  the data guarantees.

## Performance

The access-control filter risks a full table scan and a sort. Migration `0002`
adds `idx_resources_created_at_id` (serving the keyset ordering and early `LIMIT`)
and `idx_resource_shares_user_id` (serving the `EXISTS` probe; the PK's leading
column is `resource_id`, so a lookup by `user_id` alone wasn't covered). On a
50k-row dataset this took the member query from ~99ms to ~2.85ms. The full
`EXPLAIN ANALYZE` before/after is in [PR_DESCRIPTION.md](./PR_DESCRIPTION.md).

## What I'd do with more time

- Rewrite the `owner OR shared` filter as a `UNION` of two index-served branches
  merged by `(created_at, id)`. The current `OR` plus ordering still
  walks-and-filters (`EXPLAIN` shows rows removed by filter); a `UNION` would seek
  directly.
- Cache the viewer's role (or carry it as a signed token claim) to drop the
  per-request DB lookup.
- Paginate `GET /users/:userId/resources` too. It currently returns a user's full
  owned set in one array, which is fine at this scale but unbounded as a user
  accumulates resources. I kept the starter's raw-array contract there to avoid
  scope creep; the right fix is the same keyset envelope as `GET /resources`.
- Carry `bigint` ids as strings end to end. They're read through `Number()` today,
  which is exact for realistic ids but loses precision above 2^53.

## Open questions

- Should `archived` resources be hidden from the default list? Right now every
  status is returned unless the caller filters.
- Is full admin visibility the intended privacy posture, or should admins be
  scoped in some views?
- Should an unknown `type`/`status` be rejected with a 400, or treated as a filter
  that returns an empty page? I chose the latter.
- Should `/users/:userId/resources` include resources shared with that user, or
  only owned? I chose owned-only.
- Is the uniform `401`/`403` (no existence disclosure) the desired UX here?

## Scripts

| Script             | What it does                          |
| ------------------ | ------------------------------------- |
| `npm run db:up`    | Start the Postgres container          |
| `npm run db:reset` | Apply migrations, then reseed the DB  |
| `npm run dev`      | Run the server with reload            |
| `npm run build`    | Type-check / compile to `dist/`       |
| `npm test`         | Run the test suite                    |
