# Production-ready `GET /resources` + user-scoped access control

## Summary

Brings two paths to production quality: (1) `GET /resources` gains filtering,
keyset pagination, and input validation; (2) the shared `findResources()` data
path gains user-scoped access control (own-or-shared, admin bypass) enforced at
the data layer so every caller is protected by default. Also fixes a planted SQL
injection vector and adds the indexes the new filter needs.

## Changes

**Task 1 — `GET /resources`**
- Filtering by `type` and `status`; keyset (cursor) pagination over
  `(created_at, id)`; `limit` (default 20, max 50).
- Input validation with `zod` at the HTTP boundary; consistent error envelope
  `{ error: { message, details? } }` with `400` on bad input.
- Response is now `{ data, nextCursor }` (was a raw array — see Blast radius).

**Task 2 — access control in the shared path**
- `findResources()` now requires a `viewer` and scopes non-admins to
  `owner_id = me OR EXISTS(a share for me)`; admins bypass. Enforced in the
  shared path, so `/resources`, `/resources/recent`, and
  `/users/:userId/resources` are all covered.
- New `requireViewer` middleware resolves the viewer's role **from the DB**
  (never from the client) and returns a uniform `401` for any unauthenticated
  request (missing / malformed / unknown id).
- `GET /users/:userId/resources` returns a user's **owned** resources, gated to
  self-or-admin (`403` otherwise, uniform even for non-existent users).

**Security / schema**
- Removed the string-interpolated `ORDER BY` (SQL injection vector); ordering is
  a fixed `created_at DESC, id DESC`.
- Added a terminal Express error handler (no stack-trace leakage).
- Migration `0002`: `idx_resources_created_at_id` and `idx_resource_shares_user_id`.

## Testing

_The most important section._

- **Automated tests** (`test/resources.test.ts`, 26 cases, vitest + supertest,
  run against the dockerized Postgres): authentication (missing/unknown/malformed
  id → uniform 401); listing (envelope, ordering, **full walk across pages with
  no overlap or gaps**, filtering, empty results, last-page `nextCursor=null`,
  validation 400s); access control (owner, **shared**, neither-owned-nor-shared
  excluded, exact owned∪shared set, admin bypass, scoping reaches `/recent`);
  `/users/:userId` (self owned-only, admin any, member-other 403, non-existent
  target 403, non-integer 400); and a keyset **microsecond-precision** test.

- **Edge cases exercised:** bad input (non-numeric/over-max/under-min `limit`,
  malformed `cursor` → 400); empty results; owner vs shared vs neither; admin vs
  member; cross-user IDOR attempt (403); a forged cursor (`id` not numeric → 400,
  not 500); and two rows sharing a millisecond at a page boundary.

- **Performance / regression (`EXPLAIN ANALYZE`, 50k-row dataset):** the
  access-control filter risked a full scan + sort. Before the new indexes:

  ```
  Limit -> Sort (created_at DESC, id DESC)
             -> Seq Scan on resources  (Rows Removed by Filter: 49950)
                  SubPlan -> Seq Scan on resource_shares  (Rows Removed by Filter: 49950)
  Execution Time: 98.938 ms
  ```

  After `idx_resources_created_at_id` + `idx_resource_shares_user_id`:

  ```
  Limit -> Index Scan using idx_resources_created_at_id on resources
             SubPlan -> Bitmap Index Scan on idx_resource_shares_user_id
  Execution Time: 2.853 ms
  ```

  The sort is gone (the index returns rows in order, so `LIMIT` stops early) and
  the share probe is index-backed — ~99ms → ~2.85ms (~35×). Honest residual: the
  `OR` + ordering still walks-and-filters (`Rows Removed by Filter: 18981`); the
  deeper fix is a `UNION` of two index-served branches (noted in README).

- **How verified (rerunnable):**
  ```bash
  npm run db:up && npm run db:reset && npm test     # full suite
  # manual scoping check (Bob sees own ∪ shared, incl. shared id 1):
  curl -H 'x-user-id: 2' 'http://localhost:3000/resources?limit=50'
  curl -H 'x-user-id: 1' 'http://localhost:3000/resources?limit=50'   # admin → all 30
  curl -i -H 'x-user-id: 2' 'http://localhost:3000/users/3/resources'  # → 403
  ```
  The keyset-precision test was confirmed to actually catch the bug: reverting the
  cursor to a millisecond `Date` makes it fail (`[90002]` vs `[90001, 90002]` — a
  silently dropped row), and pass again with the microsecond-precise cursor.

## What could break for other callers (blast radius), and how I checked

`findResources()` is shared by three endpoints, so two changes rippled:

1. **Response shape of `GET /resources`** changed from a raw array to
   `{ data, nextCursor }`. The seed's own test asserted a 30-element array and
   **broke** — correctly. I updated it to the new contract. `/resources/recent`
   and `/users/:userId/resources` deliberately keep returning raw arrays.

2. **Access control** now applies to all three callers. I verified each: a member
   on `/resources` and `/resources/recent` sees only own∪shared; `/users/:userId`
   stays owned-only and self-or-admin. Because scoping lives in the shared path
   (not the handlers), a *future* caller is also safe by default — and even if the
   `/users/:userId` authz check regressed, the data-layer scope still prevents a
   leak (defense in depth, covered by tests).

## Trade-offs

- **Keyset over offset:** scales and is stable under concurrent writes; gives up
  random page access and total count (fine for a list feed).
- **Scoping at the data layer (not handlers):** every caller is covered by
  default — the RLS philosophy — at the cost of `findResources` requiring a
  `viewer` (enforced by the type system).
- **Fixed `ORDER BY` instead of sanitizing the interpolated one:** removes the
  injection surface entirely; client-controlled sorting would be an allowlist, not
  interpolation.
- **`type`/`status` not enum-pinned:** the schema has no `CHECK`, so pinning would
  assume more than the data guarantees; unknown values just return an empty page.
- **Did NOT** add auth, rate limiting, caching, CRUD, or sorting options — out of
  scope for the two tasks (see README "What I'd do with more time").

## Open questions

- `/users/:userId/resources`: owned-only (chosen) vs also-shared-with-them — a
  product call.
- Is uniform `401`/`403` (no existence disclosure) the intended UX here?
- `GET /users/:userId/resources` is currently unbounded; should it paginate?
