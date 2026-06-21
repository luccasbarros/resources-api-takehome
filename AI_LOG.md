# AI Usage Log

I used AI heavily and deliberately, the way I work day to day: I drive the
decisions, the assistant executes and proposes, and I verify everything before it
lands. My working language with the tool was Portuguese; prompts below are
paraphrased to their technical intent.

## Tools used

- **Claude Code (Opus)** — pair-programming the implementation, drafting tests and
  docs, and running review sub-agents.
- **context7 MCP** — pulling current library docs (used it to confirm the zod v4
  error API rather than trust the model's memory).
- Two **adversarial review sub-agents** (a code reviewer and a security reviewer),
  each fed the challenge brief and my design decisions, to attack the solution
  before submission.

## Representative prompts

- "Read the seed repo (CHALLENGE.md, `src/data/resources.ts`) and tell me what the
  test actually asks — including anything the email omits."
- "Should I take the spec literally or add extras to have things to explain?"
  (scoping discussion — conclusion: don't gold-plate; articulate what I chose not
  to build.)
- "Shouldn't cursor handling live in the data layer, returning a domain Cursor,
  instead of in the handler?" (architecture push that reshaped the layering.)
- "Why 401 when the cursor decode fails — and isn't trusting `x-user-id` a
  security hole?" (led to the auth-vs-authz split and uniform-401 design.)
- "Verify the index actually helps — load a large dataset and show EXPLAIN before
  and after."
- "Run a code reviewer and a security reviewer; feed them the challenge so they
  judge against the brief."

## Where I accepted / rejected / corrected AI output

- **Rejected** verbose explanatory comments (twice). The assistant wrote multi-line
  comments narrating intent; I cut them — explanation belongs in this README/PR,
  not in the code.
- **Corrected** a hardcoded `'admin'` string into a `ROLES` constant mirroring the
  schema's `CHECK`.
- **Redirected** the pagination architecture: I rejected the first cut (page
  mechanics in the HTTP handler) and had the data layer own the page mechanics and
  return a domain `Cursor`, with base64 token (de)serialization kept at the HTTP
  boundary.
- **Pushed back** on `!opts.status` vs `opts.status !== undefined` and kept the
  explicit `!== undefined` check, since the data layer should treat "provided" and
  "falsy" differently (a `0` id, an empty string).
- **Directed verification of a dependency**: had the assistant confirm zod v4's
  error API (`.issues`, not the deprecated `.format()`/`.errors`) via context7
  before relying on it.
- **Accepted** the SQL-injection fix by removal (dropping the interpolated
  `ORDER BY` for a fixed one) and the EXISTS-based scoping after reasoning through
  them.
- **Acted on the review findings**: the security reviewer found a missing error
  handler (stack-trace leak) and the code reviewer found a microsecond-precision
  cursor bug; I fixed both. I declined to paginate `/users/:userId/resources` (kept
  the starter's contract; documented it instead).

## How I verified AI-generated code

- **SQL / access control:** ran the server and `curl`'d each endpoint against the
  deterministic seed, checking results against counts I derived by hand (Bob sees
  9 = 8 owned + 1 shared; `/users/2` returns 8 owned, excluding the shared row;
  member→other is 403; admin sees 30). Confirmed a member never sees a resource
  they neither own nor are shared (e.g. resource 5, shared with Dave not Bob).
- **The index:** `EXPLAIN ANALYZE` on a 50k-row dataset, before and after — I
  didn't take "added an index, it's faster" on faith; I read the plan (seq scan +
  sort → index scan, ~99ms → ~2.85ms) and noted the residual `OR`+ordering cost.
- **Tests actually test:** I watched the seed's own test break (twice — once on the
  response-shape change, once on the new 401) and confirmed each break was correct
  before updating it. For the microsecond cursor fix, I reverted the cursor to the
  old millisecond behavior and confirmed the new test fails (`[90002]` instead of
  `[90001, 90002]` — a silently dropped row), then passes with the fix. A green
  test that can't go red proves nothing.
- **The whole solution:** the two adversarial review passes above, with their
  findings triaged and the real ones fixed.
