# BabyBrain

A marketplace connecting parents with children's activities and classes in Singapore. Two Vite single-page apps (a parent app and a vendor portal) share a single Next.js backend (API routes + webhooks) on top of Supabase, with GetStream for chat and Stripe for payments.

- `app/` — Next.js API routes, webhooks, admin pages and middleware (`components/`, `assets/`, `types/` at the root belong to it)
- `frontends/parent/` — parent-facing Vite SPA (served at `/app/`)
- `frontends/vendor/` — vendor portal Vite SPA (served at `/vendor/`)
- `lib/` — shared server helpers
- `supabase/migrations/` — the one record of every schema change, applied as-is to both test and production; `supabase/tests/` holds their tests; `supabase/functions/` edge functions
- `public/` — static files served by Next
- `docs/` — architecture notes and runbooks
- `scripts/` — command-line tools (see below)

### `scripts/` layout

| Folder | What lives there |
| --- | --- |
| `scripts/` (top) | Everyday checks: `smoke.mjs`, `ships-today.mjs`, `check-*.mjs`, `apply-migration.mjs`, the build helper `sync-frontend-supabase-env.mjs`; `lib/` holds shared helpers |
| `scripts/validate/` | `validate-*` suites, `preship-*`, parity and flow tests |
| `scripts/stripe/` | Stripe setup, mode bootstrap, subscription dedupe |
| `scripts/accounts/` | Provisioning accounts and demo vendors, seeding, vendor handover, auth-email branding |
| `scripts/data/` | Vendor crawl/import/enrich, geocoding, listing cleanup, image and logo processing |
| `scripts/wix/` | Wix sandbox/demo vendor tools |
| `scripts/one-off/` | Run-once backfills and audits, kept for the record |

Run them from the repo root (`node scripts/validate/validate.mjs`); most read `.env.local` from there.

### Where things go

- **Schema changes**: a numbered file in `supabase/migrations/`, applied to test and production unchanged. No `test-db-apply-*.sql` / `prod-apply-*.sql` copies at the root (these are now ignored).
- **Scratch work** (probes, previews, screenshots): the session scratchpad or a folder outside the repo, never the repo root.
- **Worktrees**: `.claude/worktrees/` only, and removed together with their branch once merged.
- **Design files and backups** (email mock-ups, image originals): outside the repo.

See [docs/backend-architecture.md](docs/backend-architecture.md) and [docs/vendor-architecture.md](docs/vendor-architecture.md) for detail.

### Documentation index

| Doc | Covers |
| --- | --- |
| [docs/backend-architecture.md](docs/backend-architecture.md) | Parent/backend data model, RLS, triggers, recommendations |
| [docs/vendor-architecture.md](docs/vendor-architecture.md) | Vendor portal backend, roles, bookings/waitlist, attendance |
| [docs/SETUP.md](docs/SETUP.md) · [docs/vendor-setup.md](docs/vendor-setup.md) | First-time setup, env, Stripe/Stream/Resend wiring, API contract |
| [docs/vendor-scraping.md](docs/vendor-scraping.md) | Apify-based vendor directory refresh (with WordPress fallback) |
| [**docs/OPERATIONS.md**](docs/OPERATIONS.md) | **Ops runbook, scheduled jobs, maintenance schedule, incident playbooks** |

## Messaging architecture

Chat runs on [GetStream](https://getstream.io/). There are three flows, all gated by Supabase auth, with every client minting its token from `/api/vendor/chat/token`:

![BabyBrain messaging architecture](docs/messaging-flow.svg)

| Flow | Parent UI | API route | Who's in the channel |
| --- | --- | --- | --- |
| 1:1 enquiry (personal query) | `EnquiryChat.tsx` | [`/api/vendor/chat/start`](app/api/vendor/chat/start/route.ts) | parent + provider staff |
| **Class group chat** | `ClassGroupChat.tsx` | [`/api/chat/class-group`](app/api/chat/class-group/route.ts) | every parent booked in the class + provider staff |
| Support | `/support` | [`/api/chat/token`](app/api/chat/token/route.ts) | parent + BabyBrain support |

The vendor never needs to open a channel explicitly — [`MessagesPage.tsx`](frontends/vendor/src/pages/MessagesPage.tsx) lists every channel the vendor is a member of, so both the 1:1 enquiry and the class group appear in its inbox automatically. Creating or joining the class group is gated to parents with a live booking (`pending` / `confirmed` / `completed`); the provider's active staff are added as members so the vendor is present to answer.

## Codebase map (Graphify)

The repo is indexed into a queryable knowledge graph with [Graphify](https://github.com/Graphify-Labs/graphify) — **1174 nodes · 2056 edges · 83 communities**, built entirely from local AST parsing (no API calls). Outputs live in [`graphify-out/`](graphify-out/):

- [`graphify-out/graph.html`](graphify-out/graph.html) — interactive, clickable graph (open in a browser)
- [`graphify-out/GRAPH_REPORT.md`](graphify-out/GRAPH_REPORT.md) — key concepts, community hubs, and suggested queries
- [`graphify-out/graph.json`](graphify-out/graph.json) — full graph data for programmatic access

Rebuild and query it (offline, zero API cost):

```bash
export PATH="$HOME/.graphify-venv/bin:$PATH"
graphify update .                        # rebuild after code changes
graphify query "how does booking work"   # navigate the repo by question
graphify explain "getStreamServerClient" # explain a symbol and its neighbours
```

## Development

```bash
npm run dev                              # Next.js backend
npm --prefix frontends/parent run dev    # parent SPA
npm --prefix frontends/vendor run dev    # vendor SPA
```
