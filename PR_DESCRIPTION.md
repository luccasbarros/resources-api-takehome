# Production-ready `GET /resources` + user-scoped access control

## Summary

Brings two paths to production quality. First, `GET /resources` gains filtering,
keyset pagination, and input validation. Second, the shared `findResources()`
data path gains user-scoped access control (own-or-shared, with an admin bypass)
enforced at the data layer, so every caller is protected by default. This also
fixes a planted SQL injection vector and adds the indexes the new filter needs.

## Changes

**Task 1, `GET /resources`**
- Filtering by `type` and `status`; keyset (cursor) pagination over
  `(created_at, id)`; `limit` (default 20, max 50).
- Input validation with `zod` at the HTTP boundary, with a consistent error
  envelope `{ error: { message, details? } }` and `400` on bad input.
- The response is now `{ data, nextCursor }` (it was a raw array; see Blast radius).

**Task 2, access control in the shared path**
- `findResources()` now requires a `viewer` and scopes non-admins to
  `owner_id = me OR EXISTS(a share for me)`. Admins bypass. Because it lives in
  the shared path, `/resources`, `/resources/recent`, and
  `/users/:userId/resources` are all covered.
- A new `requireViewer` middleware resolves the viewer's role from the DB (never
  from the client) and returns a uniform `401` for any unauthenticated request
  (missing, malformed, or unknown id).
- `GET /users/:userId/resources` returns a user's owned resources, gated to
  self-or-admin (`403` otherwise, uniform even for a non-existent user).

**Security and schema**
- Removed the string-interpolated `ORDER BY` (a SQL injection vector). Ordering
  is now a fixed `created_at DESC, id DESC`.
- Added a terminal Express error handler so stack traces don't leak.
- Migration `0002`: `idx_resources_created_at_id` and `idx_resource_shares_user_id`.

## Testing

_The most important section._

- **Automated tests** (`test/resources.test.ts`, 28 cases, vitest + supertest,
  run against the dockerized Postgres): authentication (missing, unknown, or
  malformed id returns a uniform 401, asserted across all endpoints); listing
  (envelope, ordering, a full walk across pages with no overlap or gaps,
  filtering, empty results, last-page `nextCursor=null`, validation 400s); access
  control (owner, shared, neither-owned-nor-shared excluded, the exact owned-union-
  shared set, admin bypass, scoping reaching `/recent`); `/resources/recent` (the
  10 most recent, newest first); `/users/:userId` (self owned-only, admin any,
  member-other 403, non-existent target 403, non-integer 400); and a keyset
  microsecond-precision test.

- **Edge cases exercised:** bad input (non-numeric, over-max, or under-min
  `limit`, and a malformed `cursor`, all returning 400); empty results; owner vs
  shared vs neither; admin vs member; a cross-user IDOR attempt (403); a forged
  cursor (`id` not numeric returns 400, not 500); and two rows sharing a
  millisecond at a page boundary.

- **Performance and regression (`EXPLAIN ANALYZE`, 50k-row dataset).** The
  access-control filter risked a full scan plus a sort. Before the new indexes:

  ```
  Limit -> Sort (created_at DESC, id DESC)
             -> Seq Scan on resources  (Rows Removed by Filter: 49950)
                  SubPlan -> Seq Scan on resource_shares  (Rows Removed by Filter: 49950)
  Execution Time: 98.938 ms
  ```

  After `idx_resources_created_at_id` and `idx_resource_shares_user_id`:

  ```
  Limit -> Index Scan using idx_resources_created_at_id on resources
             SubPlan -> Bitmap Index Scan on idx_resource_shares_user_id
  Execution Time: 2.853 ms
  ```

  The sort is gone (the index returns rows in order, so `LIMIT` stops early) and
  the share probe is index-backed, taking the query from ~99ms to ~2.85ms (about
  35x). One honest residual: the `OR` plus ordering still walks-and-filters
  (`Rows Removed by Filter: 18981`). The deeper fix is a `UNION` of two
  index-served branches, noted in the README.

- **How verified (rerunnable):**
  ```bash
  npm run db:up && npm run db:reset && npm test     # full suite
  # manual scoping check (Bob sees own + shared, including the shared id 1):
  curl -H 'x-user-id: 2' 'http://localhost:3000/resources?limit=50'
  curl -H 'x-user-id: 1' 'http://localhost:3000/resources?limit=50'   # admin sees all 30
  curl -i -H 'x-user-id: 2' 'http://localhost:3000/users/3/resources'  # 403
  ```
  The keyset-precision test was confirmed to actually catch the bug. Reverting the
  cursor to a millisecond `Date` makes it fail (`[90002]` instead of
  `[90001, 90002]`, a silently dropped row), and it passes again with the
  microsecond-precise cursor.

## What could break for other callers (blast radius), and how I checked

`findResources()` is shared by three endpoints, so two changes rippled:

1. The **response shape of `GET /resources`** changed from a raw array to
   `{ data, nextCursor }`. The seed's own test asserted a 30-element array and
   broke, correctly. I updated it to the new contract. `/resources/recent` and
   `/users/:userId/resources` deliberately keep returning raw arrays.

2. **Access control** now applies to all three callers. I verified each: a member
   on `/resources` and `/resources/recent` sees only own-plus-shared, and
   `/users/:userId` stays owned-only and self-or-admin. Because scoping lives in
   the shared path rather than the handlers, a future caller is also safe by
   default. Even if the `/users/:userId` authz check regressed, the data-layer
   scope still prevents a leak (defense in depth, covered by tests).

## Trade-offs

- **Keyset over offset:** scales and stays stable under concurrent writes, at the
  cost of random page access and total count (fine for a list feed).
- **Scoping at the data layer, not the handlers:** every caller is covered by
  default (the RLS philosophy), at the cost of `findResources` requiring a
  `viewer`, which the type system enforces.
- **Fixed `ORDER BY` instead of sanitizing the interpolated one:** removes the
  injection surface entirely. Client-controlled sorting would be an allowlist, not
  interpolation.
- **`type`/`status` not enum-pinned:** the schema has no `CHECK`, so pinning would
  assume more than the data guarantees. An unknown value just returns an empty page.
- I deliberately did **not** add auth, rate limiting, caching, CRUD, or sorting
  options. They are out of scope for the two tasks (see the README under "What I'd
  do with more time").

## Open questions

- Should `archived` resources be hidden from the default list? Right now every
  status is returned unless the caller filters, but many products hide archived by
  default.
- Is full admin visibility the intended privacy posture, or should admins be
  scoped in some views?
- Should an unknown `type`/`status` be rejected with a 400, or treated as a filter
  that returns an empty page? I chose the latter.
- `/users/:userId/resources` returns owned-only. Should it also include resources
  shared with that user? This is a product call.
- Is the uniform `401`/`403` (no existence disclosure) the intended UX here?
