# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

The Eversweet **website**: a Next.js 15 App Router app (T3 stack — tRPC, Prisma, NextAuth,
Tailwind) for a Chinese dessert shop in East Auckland. Customers browse the menu and order
and pay online; staff manage products, orders, feedback, offers and monthly prize winners
from `/admin`.

Single store, NZD, GST-inclusive, `Pacific/Auckland` wall-clock time throughout.

## Commands

```bash
npm run dev          # next dev --turbo, port 3000
npm run check        # lint + typecheck  (CI runs this plus npm test)
npm run typecheck    # tsc --noEmit
npm run lint         # next lint  (lint:fix to autofix)
npm test             # vitest run (test:watch for watch mode)
npm run format:write # prettier
npm run check:tokens # CI: redesigned files take their colours from the tokens
```

Run a single test file or case:

```bash
npx vitest run src/lib/pickUpTimes.test.ts
npx vitest run -t "expires a September win at the end of October"
```

Vitest is `environment: "node"`, picks up `src/**/*.test.ts`, and `src/test/setup.ts` sets
`SKIP_ENV_VALIDATION=1` so importing a server module is a test failure rather than a crash
on missing env. A test that imports a `server-only` module needs
`vi.mock("server-only", () => ({}))` at the top — see `src/server/notifyAdmin.test.ts`.

A test that needs a DOM says so on its first line, `// @vitest-environment jsdom`. One that
hydrates a component, or renders the HTML it then hydrates, must also swap in Next's own
React 19: the App Router runs that build, while the `react` and `react-dom` in node_modules
are 18, and hydration is where they differ. It mocks the React packages with their
`next/dist/compiled/...` copies, as `src/app/components/language.test.ts` does;
`src/test/nextCompiledReact.d.ts` types those paths. A test that only renders, to read what
comes out, stays on the React in node_modules, as the admin table tests do
(`src/app/admin/feedback/data-table.test.ts`). TanStack Table, Radix and lucide are
node_modules packages Vitest does not transform, so they keep React 18 whatever a test
mocks, and under Next's copy `useReactTable` fails on a null dispatcher. `vitest.config.mts` compiles JSX itself (`oxc.jsx`), because the Next `tsconfig` says
`preserve`.

CI (`.github/workflows/ci.yml`) runs lint, typecheck and tests on Node 22 with dummy
`DATABASE_URL`/`DIRECT_URL` and `SKIP_ENV_VALIDATION=1`; no database is contacted. The
integration suites below skip there for want of `TEST_DATABASE_URL`, so CI covers the
unit tests only - the router suites run locally or nowhere.

**CI has no `.env`, so no `STRIPE_SECRET_KEY`.** `~/lib/stripe` builds its client the
moment it is imported and throws without one, and a suite that imports it, even one that
would skip, fails while loading. Keep Stripe out of modules tests import (it is why
`itemCountForPayment` lives in `src/server/paymentItemCount.ts` and not
`src/server/pickUpTimes.ts`), or `vi.mock("~/lib/stripe")`. Locally `.env` hides this, so
reproduce CI before pushing:

```bash
STRIPE_SECRET_KEY= TEST_DATABASE_URL= SKIP_ENV_VALIDATION=1 npx vitest run
```

### Integration tests need a database, and `DATABASE_URL` is production

Unit suites need none. Anything exercising a tRPC router does, and the trap here is that
`DATABASE_URL` in `.env` is **production Supabase** — `resetDatabase()` truncates every
table, so getting this wrong is `RECOVERY.md` again from a different direction.

The database is `eversweet_web_test` on the standalone PG16 cluster at `C:\pg16test`,
which the order server's repo also uses — a **separate database** from its
`eversweet_test`, because both suites truncate. It is not a Windows service, so after a
reboot:

```bash
"C:/pg16test/pgsql/bin/pg_ctl.exe" -D "C:/pg16test/data"   -l "C:/pg16test/server.log" -o "-p 5432 -c listen_addresses=127.0.0.1" start
```

`vitest.config.mts` reads `TEST_DATABASE_URL` with `loadEnv` at **config** time and swaps
it into `DATABASE_URL`/`DIRECT_URL`. Do not move that into `src/test/setup.ts`: setup runs
before `.env` is reliably readable, so the override silently no-ops and leaves the client
pointed at production. `src/test/db.ts` refuses to truncate a database whose name has no
"test" in it, as an independent second guard, and `src/test/db.test.ts` proves it still
refuses.

Rebuild the database after a schema change with `prisma db push` — from a scratch
directory whose `.env` holds only the test URL, never from the repo root, where
`db push` would target production.

`db push` syncs from `schema.prisma`, so it creates **no CHECK constraints** - Prisma
cannot express them. To make the test database match production, apply those migrations by
hand (this machine's already has them):

```bash
"C:/pg16test/pgsql/bin/psql.exe" -v ON_ERROR_STOP=1 -d "$TEST_DATABASE_URL"   -f prisma/migrations/20260914000000_offer_pricing_rules/migration.sql
# TradingHours: only its ALTER TABLE lines, since db push has already created the table
sed -n '/^ALTER TABLE "TradingHours"/,/;$/p' prisma/migrations/20260918000000_trading_hours/migration.sql \
  | "C:/pg16test/pgsql/bin/psql.exe" -v ON_ERROR_STOP=1 -d "$TEST_DATABASE_URL"
# OfferRequirement: only its constraints, since db push has already added the column
sed -n '/^ALTER TABLE "OfferRequirement" ADD CONSTRAINT/,/;$/p' \
  prisma/migrations/20261123000000_offer_requirement_min_spend/migration.sql \
  | "C:/pg16test/pgsql/bin/psql.exe" -v ON_ERROR_STOP=1 -d "$TEST_DATABASE_URL"
# Combo offers: everything from the price rule onwards, since db push has made the columns,
# the slot table and its keys. It replaces Offer_exactly_one_price, so it runs after the
# pricing rules above.
sed -n '/^ALTER TABLE "Offer" DROP CONSTRAINT/,$p' \
  prisma/migrations/20261125000000_offer_combos/migration.sql \
  | "C:/pg16test/pgsql/bin/psql.exe" -v ON_ERROR_STOP=1 -d "$TEST_DATABASE_URL"
```

Nothing in the suites depends on them - they assert the zod schema and the router, which is
every path an admin can reach - so a database without them still passes. The suites that
assert a constraint (`src/server/pickUpTimes.integration.test.ts`,
`src/server/offerCombos.integration.test.ts`) skip those cases, in the report, when the
constraints are missing.

`resetDatabase()` truncates `TradingHours` too, so a suite that reads the shop's hours seeds
them itself, as `src/server/pickUpTimes.integration.test.ts` does.

Testing a router: build a caller from just the routers under test rather than importing
`~/server/api/root`, which reaches the order router and an email template Vitest cannot
load (it imports `tailwind.config` as a bare module). Mock `server-only` and
`~/server/auth` (the latter drags in next-auth → `next/server`). `protectedProcedure` only
checks `ctx.session.user` exists, so the context is a plain object. `src/test/caller.ts`
does all of that once; `src/server/api/routers/offers.integration.test.ts` is the worked
example.

Suites that need the database are wrapped in `describeIfDb` (or `itIfDb` for a lone
case), so a machine without `TEST_DATABASE_URL` skips them rather than failing. Keep new
ones wrapped: an unguarded case there fails `npm test` for everyone who has not set the
database up.

`timingMiddleware` sleeps 100-500ms per call whenever `isDev`, and Vitest sets
`NODE_ENV=test`, so every procedure call in a router suite pays it. A case making five or
six calls needs a raised timeout - `describeIfDb("...", { timeout: 30_000 }, ...)`.

### Running the app

Prefer the Browser pane over a bare `npm run dev` — `.claude/launch.json` defines an
`eversweet-dev` config. `/admin` returns **404** without a session (not a redirect); sign in
first at `/api/auth/signin`, which is NextAuth's default page as no custom one exists.

### Deploying

The website deploys to **Vercel**, on every merge to `main`. The order server is the Fly app
`eversweet-backend` in `syd` (Render until 2026-10-08), and nothing deploys it on merge: it
goes out by hand with `npm run deploy:fly` from the other repo's `backend/`, outside trading
hours, as its CLAUDE.md says. `next build` lints and typechecks, so **the build needs
devDependencies** - and the way it fails without them is misleading enough to be worth writing
down.

**A deploy never migrates.** `npm run build` is plain `next build`, so a merged migration
reaches production only when someone runs `npm run db:migrate` - and which side of the
Vercel deploy that happens on matters:

- **A migration that adds a column goes first.** Prisma selects every scalar its client
  knows, so a build reading a column the database lacks fails on its first read of that
  table (see the sharp edge on schema changes).
- **A migration that corrects what the old code wrote goes after - if the new build can
  read the uncorrected rows.** Run first, it leaves the old build writing the old shape
  in the gap. But if the new build cannot read that shape, deploying first breaks it until
  the migration runs, so make the new code accept both, deploy, then migrate.
  `20260917000000_offer_ends_through_its_last_day` qualifies as it stands: to both builds
  an uncorrected end is still a valid end, only a day early.
- **The order server deploys before a website build that calls a new internal route** -
  see the architecture section.

**Never set `NODE_ENV` as a Vercel environment variable.** Next sets it itself, `production`
for both `next build` and the deployed runtime, so the variable is redundant. Setting it
makes npm install with `--omit=dev`, and the build dies as:

```
⨯ ESLint must be installed in order to run during builds
Failed to compile.
.eslintrc.cjs:1:19  Type error: Cannot find module 'eslint'
```

Two messages, one fault: eslint is not on disk. The confusing part is the asymmetry.
`typescript` is `dev: false` in the lockfile because a *production* dependency pulls it in
transitively, so it survives the very same install; the build therefore gets far enough to
run `tsc`, and then dies on `.eslintrc.cjs`, which `tsconfig.json` lists in `include` and
whose first line is `/** @type {import("eslint").Linter.Config} */`. Reproduce it without
touching anything:

```bash
npm ci --omit=dev --dry-run --ignore-scripts
```

It prints `remove eslint` and no `remove typescript`. Check the Preview and Development
environments too - a variable set there fails preview deploys the same way. Overriding the
Install Command with `npm ci --include=dev` is the surgical fix; removing the variable is
the correct one.

Beyond the build, what a *runtime* `NODE_ENV` can change is narrower than it looks, and the
part that costs something is tRPC, not this repo's code. Two mechanisms read it, and they are
easy to conflate:

- **This repo's own checks are fixed at build time.** Next replaces `process.env.NODE_ENV`
  with `"production"` in everything `next build` compiles, server code included
  (`next/dist/build/define-env.js`; only `next dev` or `experimental.allowDevelopmentBuild`,
  which `next.config.js` does not set, makes it `"development"`). So `src/env.js` requiring
  `AUTH_SECRET`, `src/server/db.ts` logging queries, the tRPC route handler logging failures
  and `src/trpc/react.tsx`'s logger link all behave as production in any deploy, whatever
  the runtime variable says. `src/env.js`'s zod default of `"development"` applies only where
  nothing inlines and nothing sets the variable - it decides nothing in a deployed build.
- **tRPC's `isDev` reads the process at runtime.** `initTRPC.create()` sets it from
  `globalThis.process.env["NODE_ENV"] !== "production"` - a form the build-time replacement
  does not match - so a runtime where the variable is *unset* counts as development. That is
  the expensive one: `timingMiddleware` in `src/server/api/trpc.ts` adds an artificial
  100-500ms to **every** tRPC call, and tRPC puts the error's **stack trace** in every error
  response the browser receives (`errorFormatter` spreads `shape.data`, which carries it).
  It is also why the router suites pay the delay: Vitest's `NODE_ENV=test` is not
  `"production"`.

`isDev` has no log line - the `[TRPC] … took …ms` lines are unconditional and mean nothing by
themselves, and `prisma:query` lines cannot appear in a deploy at all. The tell is a `stack`
field in a failing tRPC response's `error.data`, in the browser's network tab.

## This repo owns the database schema — and another repo shares it

The mobile apps and the order server live in a **separate repo**, currently at
`C:\Users\User\OneDrive\Desktop\eversweet_APP\eversweet_app` (its own `CLAUDE.md` documents
this from the other side):

| Directory   | What it is                                                          |
| ----------- | ------------------------------------------------------------------- |
| `backend/`  | Express + Prisma + Socket.IO "order server". Deployed to Fly.        |
| `frontend/` | Customer Expo app.                                                   |
| `admin/`    | Staff kitchen Expo app — order alarms, BLE receipt printing.         |

**One PostgreSQL database (Supabase), two codebases, one migration history — and the
history lives here.** `backend/prisma/` has no `migrations/` directory and is not meant to:
migrations run from this repo only. What *is* shared is the schema — the two
`prisma/schema.prisma` files are kept **byte-for-byte identical** (`cmp -s` them if unsure).

So a schema change is: edit and migrate here, copy `prisma/schema.prisma` across, then
`npx prisma generate` in `backend/`. Copying the schema without regenerating, or
regenerating without deploying, leaves that service's client describing columns the
database does not have — Prisma selects every scalar by default, so the next read of that
table fails.

Mind the version skew: this repo declares Prisma `^5.14` (5.22 installed), the order server is
on 6.19. Migrations are authored here, so don't reach for 6.x-only syntax.

### Database commands, and the one that will ruin your day

```bash
npm run db:generate   # prisma migrate dev      — NEVER here: .env is production (below)
npm run db:migrate    # prisma migrate deploy   — production, never resets
npm run db:studio     # prisma studio
npx prisma migrate status   # read-only: is anything pending?
```

`DATABASE_URL` is the pooled Supabase connection, `DIRECT_URL` the direct one. DDL through
the pooler is unreliable, so migrations use `DIRECT_URL`.

> **Never pass a real database URL to `--shadow-database-url`.** A shadow database is
> scratch space Prisma is free to destroy: `migrate diff --from-migrations` drops the target's
> entire public schema, replays every migration into it, and discards `_prisma_migrations`.
> Pointed at production on 2026-09-11 it wiped the live database (see `RECOVERY.md`).
> `--from-migrations` has **no** read-only variant.
>
> To compare the live database against the schema, use `--from-schema-datasource`, which
> introspects read-only and needs no shadow database:
>
> ```bash
> npx prisma migrate diff \
>   --from-schema-datasource prisma/schema.prisma \
>   --to-schema-datamodel prisma/schema.prisma --script
> ```
>
> Usually `npx prisma migrate status` is all you actually need.

**Never run `prisma migrate dev` from this repo, in any form — `--create-only` and
`npm run db:generate` included.** This repo's `.env` is the **production** database. `migrate
dev` works on `DATABASE_URL` itself: it builds a shadow database by replaying every migration,
compares, applies anything pending straight to the target, and on drift or an edited
migration offers to **reset** it — drop every table. `--create-only` skips the apply but not
the drift check. That is why this repo uses `migrate deploy` against the shared database;
`deploy` uses no shadow database at all. To write a migration, see the house style below.

**A migration's assertions also run against an empty database**, whenever the history is
replayed from nothing: a shadow database, or `migrate deploy` building a fresh local one
(the order server's `eversweet_dev`, the test databases). Anything data-dependent has to
tolerate zero rows or that replay fails with P3006 forever, for everyone. Guard on the table being non-empty rather than dropping the assertion — see
`20260913000000_offer_renews_weekly`, where the backfill matches one named offer that does
not exist in a freshly replayed shadow.

### Migration house style

Hand-written SQL in `prisma/migrations/<YYYYMMDD000000>_<name>/migration.sql`, created by
hand rather than by `migrate dev --create-only` (see above). To see what Prisma would have
generated, without touching any database:

```bash
npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script
```

Match its column types and constraint names exactly, or a later `migrate diff` proposes a
rebuild; Prisma declares a `String[]` as bare `TEXT[]` (no `NOT NULL`, no `DEFAULT`). Older
migrations open with "Paste this over the body of the migration generated by..." from when
they were made with `--create-only`; keep that header shape, since it records the intent.
Before a migration goes near production, apply it to a throwaway database on the local
`C:\pg16test` cluster with `psql --single-transaction`, seeding what it depends on, and re-run
each `DO $$` assertion against the state it exists to catch, to prove it is load-bearing.

The header says what Prisma's generated SQL would have done and why this differs; then
add → backfill → **assert** → drop, with the assertion load-bearing. Prisma wraps each
migration in a transaction, so a failed assertion rolls the whole thing back rather than
leaving a half-migrated table. Name new indexes and constraints the way Prisma would, so a
later `migrate diff` reports empty instead of proposing a rebuild. A purely additive
migration says explicitly that it has nothing to assert against.

Reference: `prisma/migrations/20260908000000_offer_audience_and_redemption_rekey/`.

## Architecture

`~/*` maps to `src/*`.

### Two consumers, different jobs

- **This website** serves its own customers and the `/admin` dashboard, and prices carts
  itself with `Promo`.
- **The order server** serves the mobile apps: `Offer`, `Membership`, `Loyalty`,
  `LoyaltyWinner`, `WinnerReward` and the crons (`settleMonthlyWinners`,
  `renewWeeklyOffers`).

So several models in `schema.prisma` are **authored here but served by the order server** —
`Offer` is the clearest case. `/admin/offers` is an authoring and reporting surface; nothing in
this repo prices against an offer. Its one read outside admin is the app-offer pop-up (see
**The app-offer pop-up**), which only advertises the running sago offer. Before changing the
meaning of a column, grep the other repo for it, and `src/server/appOffer.ts` here.

**`/admin/winners` reads the database but writes through the order server.** Assigning a
prize and settling a missed month both call the order server rather than touching
`WinnerReward` or `LoyaltyWinner` — see `src/server/api/routers/winners.ts`. The order
server is the only place a prize code is minted, the only place a winner is pushed a
notification, and where every guard lives. This site used to write the reward row itself
with its own copy of the code generator (`src/server/rewardCode.ts`, since deleted) and no
way to push, so prizes assigned here arrived in silence and the two generators had to be kept
identical by hand — a drift would have made every prize from here unredeemable at the counter.
The website still pins a chosen expiry to the end of the Auckland day before sending it,
because interpreting a browser calendar click is this site's concern — and **the day is read
in the browser** (`pickedDay`), then pinned on the server from that date string
(`endOfDayNZ`, both in `src/lib/aucklandDay.ts`). The router used to read the day off the
calendar's `Date` itself, which is
correct on a machine in Auckland and a day early on Vercel, which runs in UTC. An edit that
leaves the date alone sends no expiry, and the order server keeps the deadline it has.

**`/admin/orders` and `/admin/past-orders` move an order's status through the order server,
never the database.** The tablets move an order through PENDING, ACCEPTED, MAKING, READY and
PICKED_UP by calling the order server's `updateOrderStatus`, which also pushes the app
customer, tells every tablet over the socket and sets `notified`. The tablets' Upcoming list
wants PENDING and `notified` false, their Current list `notified` true. Until 2026-11-21 these
pages had a `changeStatus` that wrote the status straight to the database, so an unaccepted
order set to READY here, or an accepted one sent back to PENDING, was on no tablet list at all.

It came back the same day, for staff who forget to move an order on the tablet, as
`order.changeStatus` → `changeOrderStatus` (`src/server/orderStatusChange.ts`) → the order
server's `PUT /api/internal/orders/status`. That tells every tablet and sets `notified`, as a
tablet's move does. The owner chose:

- **the tablet's Update Status set** (`STAFF_STATUSES` in `~/lib/orderStatus`): ACCEPTED,
  MAKING, READY and PICKED_UP, either way, collected orders included;
- **nothing for a PENDING order.** Accepting prints the receipt on the tablet that accepts,
  so an order accepted here would reach the kitchen unprinted;
- **no Cancel.** It is final and takes back points, and stays on the tablets;
- **no push** to the customer, since a change made here is usually a late fix.

Each row sends the status it shows as `expectedStatus`, and the order server moves the order
only if it is still there, so a stale table never undoes a tablet's move. Otherwise it answers
`changed` with where the order is now, which `statusChangeNotice` words in both languages.
The order server keeps the same list of statuses and refuses anything else.

- **Orders** lists the open orders due by the end of the Auckland day, overdue ones included:
  `currentOrdersWhere` in `~/lib/dashboard`, the same filter the dashboard counts.
- **Past Orders** lists every order that is not open, collected or cancelled
  (`~/server/adminOrders`). So every order due by tonight is on exactly one of the two, and a
  booking for a later day is on neither until its day.

Two outbound channels, both to the order server's `/api/internal` with an `x-service-secret`
header (`ADMIN_SERVER_URL` + `INTERNAL_SERVICE_SECRET`, both optional in `src/env.js`), with
opposite contracts:

- `src/server/notifyAdmin.ts` announces a paid order. **Best-effort** — it never throws, and
  if it fails the order server's cron sweeps the order up instead, because a customer who has
  paid must not wait on the kitchen.
- `src/server/orderServer.ts` (`callOrderServer`) carries the winners writes and the admin
  tables' status changes. **The answer is the result** — it throws a `TRPCError` with the
  order server's own wording, so the dialog can show it. An 8s timeout keeps it inside
  Vercel's default function limit, and a retry is safe: a call that committed but timed out
  leaves a reward the retry edits in place, with the same code and no second push, or an order
  already in the status asked for. When either variable is unset it refuses out loud.

So **assigning a prize, settling a month or changing an order's status locally needs the
order server running**, with `ADMIN_SERVER_URL` pointed at it and a matching
`INTERNAL_SERVICE_SECRET`. The order server must be deployed before a website build that
calls a new internal route.

### Auth is the admin gate

`src/server/auth/config.ts` uses a Credentials provider whose `authorize()` returns `null`
unless `user.role === "ADMIN"`. **Customers cannot authenticate on this website at all.**
Consequently `protectedProcedure` *is* the admin gate — there is no `adminProcedure`, and
nothing reads `session.user.role` for authorisation. New admin routers should carry a comment
saying so; if a customer login is ever added here, every protected procedure becomes an open
door. Pages gate themselves with `const session = await auth(); if (!session?.user) return notFound();`.
`src/app/admin/layout.tsx` gates as well, and the two checks are not redundant:

- **The layout's check keeps the 404 a 404.** Each page sits behind its route's `loading.tsx`,
  which starts the response streaming, status 200 and all, before the page runs. So a
  signed-out request checked only by the page got a 200 with a 404 painted in afterwards.
- **The page's check is the one that runs on navigation.** Moving between admin pages renders
  only the page, never the layout again.

`auth()` is `cache`d per request, so the second call is free.

Note `product.ts`'s `getProductsForAdminByCategory` is a `publicProcedure` despite the name —
"admin" in a procedure name is not a reliable signal.

### Pricing

`src/server/pricing.ts` is the single source of truth for what a cart costs, and it is
`server-only`. Prices are always re-derived from the database; never trust a price from the
browser. `priceCart()` throws `CartPricingError` for missing or unavailable items.
`isPromoActive` delegates to `isWithinActiveWindow` in `src/lib/activeWindow.ts`, shared with
offers so the two cannot drift.

**Payments are held, then captured.** The website takes no money until the order is
written, and never takes an amount other than what that order costs. Until 2026-09-18
`createNewOrder` recorded whatever payment id it was sent without asking Stripe, so a direct
call put an unpaid order on the kitchen's screen. The checkout also never updated its payment
after the cart was edited on that page, so the customer paid the old total for the new cart.

- `/api/checkout_sessions` `POST` creates the payment with `capture_method: "manual"`, priced
  from the database. Confirming the card only **holds** it (`requires_capture`).
- **Whenever the cart changes,** `checkoutForm.tsx` sends `PUT` to the same route
  (`repriceCheckoutPayment` in `src/server/checkoutPayment.ts`), then calls
  `elements.fetchUpdates()`. Pay is disabled until the payment matches the cart, and it
  shows the amount the card will be held for, not the browser's total. Nothing reprices
  while a payment is in progress.
- **The page owns `pricedCart`**, so the order summary's Total and GST show that same server
  amount rather than the browser's - the two used to disagree when a price changed under an
  open checkout. Until the server has priced the cart on screen, mid-edit, the summary falls
  back to the browser's total, which is what its own lines add up to.
- **Once the card is confirmed** the amount can no longer change. The checkout only reprices
  then after an order call failed. The `PUT` settles the old payment under its lock with
  `settleWebsitePayment`:
  - an order that was placed after all (only its answer lost) sends the checkout there
    (`orderId`);
  - a hold for another amount is released, and money taken is refunded (`refusal`);
  - a hold for exactly the new total is kept.

  Any other 409 starts a new payment.
- `createNewOrder` calls `placeWebsiteOrder` (`src/server/websiteOrder.ts`). It is one
  transaction under `lockPayment`:
  1. Retrieve the payment and require its client secret and `source: "website"`.
     Otherwise it throws NOT_FOUND, the same answer for "doesn't exist" and "not yours".
  2. A hold for exactly the server-priced total in NZD, with a pick-up time the shop can
     take, goes ahead. **Anything else releases the hold.**
  3. Write the order, then **capture last**. A capture that fails rolls the order back.
- **Refusals come back as a result, not an error,** so the checkout can word them in both
  languages: `cart-changed`, `cart-invalid`, `pick-up-time` (with `asap`), `expired`,
  `refunded`, `not-paid`. Every one except `not-paid` leaves the payment unusable, and the
  checkout starts a new one.
- **Already `succeeded`** can only mean the capture went through and the commit did not. A
  retry with the same cart writes the order without capturing again. One that no longer
  matches is refunded in full.
- **A retry finishes what the first call started.** `createNewOrder` does not return early
  when it finds the order already placed: a call that committed and then died, or lost its
  answer, may never have announced the order or sent its confirmation, and nothing else
  would ever send that customer one. Both steps repeat safely - the announce endpoint is
  idempotent, and the email carries `Idempotency-Key: order-confirmation:<orderId>`, so
  Resend hands back the first send's id rather than sending a second (checked against the
  live API: the same key returns the same email id, for 24 hours). The email goes to the
  address on the **order**, not the request, so a repeat is byte-identical - Resend refuses
  a reused key whose message differs. That is also why the checkout calls `createNewOrder`
  when the reprice reports the order already placed, rather than going straight to it.
  **The repeat stops an hour after the order was written** (`followUpStillDue`). The key is
  only honoured for a day, while this mutation is public and its client secret never
  expires: without the bound, a checkout tab resumed tomorrow would reach its order through
  the reprice and send that customer a second confirmation. An hour is far past any retry
  and far inside the key's life; an order older than that is left alone.
- **The checkout's error handling** (`checkoutForm.tsx`) runs in three steps: before the
  card is touched, holding it, and placing the order.
  - **Pay reprices before anything else,** awaited, alongside the pick-up time check. That
    catches a price that changed or an item that sold out while the page sat open, before the
    card is held rather than after. It also settles a payment an earlier press left
    confirmed. A different total stops with the new amount on screen. The server skips a
    Stripe update when nothing changed. This replaced `dessert.scanCart` (deleted with it),
    which the checkout never awaited and so always read the previous click's answer.
  - The order is parsed with `createOrderSchema` before the card is touched. The form's
    email pattern is looser than zod's `email()`, and an order the server can't read would
    otherwise hold the card on every press of Pay.
  - Stripe's message is shown only for `card_error` and `validation_error` (declined,
    incomplete number). 3D Secure failure gets our own wording, and anything else is logged
    and shown generically, as Stripe advises.
  - Pressing Pay again after a failed order call gets `payment_intent_unexpected_state`
    from Stripe. A held or taken payment then places the order; a released one starts a new
    payment. That failure never claims the customer wasn't charged, because the order may
    have committed with only its answer lost. It says retrying is safe.
  - **The cart is emptied before navigating to the order,** never in an unmount cleanup. A
    router fetch that fails falls back to a full page load, which runs no unmount code, and
    the customer would reach the order with its items still in the cart. The page's
    `orderPlaced` state shows "Payment Successful!" ahead of its empty-cart check, so the
    emptied cart doesn't flash "Your cart is empty".
- **The order server shares the keys.** Capture is keyed `order-capture:<id>` and refund
  `order-refund:<id>` (no metadata), exactly as the order server's `lib/orderPayment` keys
  them. Its stranded-payment sweep, which also settles website payments
  (`metadata.source = website`) under the same advisory lock:
  - releases a hold whose card was held 30 minutes ago with no order;
  - captures a hold that somehow already has an order;
  - refunds money taken with no order.

  Change the keys or their parameters in both repos or neither.
- **The logic lives in `websiteOrder.ts`, not the router,** because Vitest can't load the
  orders router (see Testing a router). `websiteOrder.integration.test.ts` proves the
  ordering against the test database: no capture without a written order, one order and one
  capture for two simultaneous calls.

**Stripe customers.** A payment shows who paid in the Stripe Dashboard only if it has a
Stripe customer. Once `createNewOrder` has placed the order and taken the money, the checkout
form calls `/api/updatePaymentIntent` to attach one (`src/server/stripeCustomer.ts`). It
waits for the order because a held payment has not succeeded yet. It is **fail-open**: only
the Dashboard label is at stake, and the `Order` row records the customer anyway. There is no
login, so nothing proves that whoever types an email owns it, and the rules follow from that:

- **After payment, never before.** Stripe accepts a customer on a *succeeded* payment intent
  that has none. The route acts only on a succeeded one tagged `source: "website"` by
  `/api/checkout_sessions`, so every customer stands for money taken. Ownership is shown by
  the **client secret**, not the payment intent id.
- **Reused only on an exact match of email, name and phone, and never edited.** Matching on
  the email alone, and updating the rest, let anyone who knew a regular's email rewrite
  their customer. `StripeForCheckout` leaves out `customers.update` so this cannot come back
  unnoticed. Only customers marked `source: "website"` are candidates: the order server's
  belong to app accounts (their `metadata.userId`).
- **Created with an idempotency key** hashed from those details, so two first orders placed
  at once share one customer instead of each missing the other in the list.
- A payment keeps the first customer it is given, because Stripe refuses to change it once
  set.
- **Calls for the same payment take turns**, under a Postgres advisory lock on the payment
  intent id (`withPaymentLock` in `src/server/paymentLock.ts`, the same lock the order
  server's `lockPayment` takes). It is held from before the payment is read. Without it,
  two calls sent together with different details each created a customer, and one was left
  attached to nothing. The lock's transaction stays open across the Stripe calls, so its
  timeout is 20 seconds.

Never set `receipt_email` on these payments. In live mode Stripe then sends its own receipt as
well as the Resend confirmation.

### Caching

`unstable_cache` wrappers live at module scope (so they wrap once, not per request) and use
the `db` singleton directly. Product mutations `revalidateTag(MENU_CACHE_TAG)`. The Next data
cache does not preserve `Date`, so ISO strings cross the boundary and are rehydrated — see
`getDaysOffCached` in `src/server/pickUpTimes.ts`.

### Pick-up times

One rule, implemented three times - here in `src/lib/pickUpTimes.ts`, in the order server's
`backend/src/lib/tradingHours.ts`, and in the customer app's `frontend/lib/checkoutHelpers.ts`
and `businessHours.ts` - because the three deploy separately and share no package.

| | |
|---|---|
| Clock | `Pacific/Auckland` wall clock (NZST or NZDT), never the device's or the server's |
| Weekly hours | `TradingHours`: one row per weekday (0 = Sunday), minutes past midnight, both null = closed |
| Days off | `DaysOff`, each stored as Auckland midnight and matched by Auckland calendar day |
| **Last pick-up** | **closing − 10 minutes, inclusive**, compared to the minute. A 9:30 PM close takes 9:20. So a late customer still lets the shop close on time. App eat-in orders stop at closing − 30 |
| Earliest | now + `quoteMinutes(items, PrepTimeSetting)`, rounded **up** to the whole minute |
| ASAP | the later of earliest and opening, if no later than the last pick-up; otherwise **the next trading day's opening time** (looking 60 days ahead) |
| Picker | website slots every 10 minutes, 14 days ahead; app pickers every 5 minutes, a month ahead |

**`pickUpTimeCases.json` is the rule as data.** It is copied byte-for-byte into
`src/lib/` here, `backend/src/lib/` and `frontend/lib/`, and all three test suites run it.
Change the rule by changing the cases first, then `cmp -s` the three copies. The website's
suite also checks ASAP and the slots at every minute of a week, and across both daylight
saving weekends, against a brute-force list of valid minutes. It reruns the cases with the
process in UTC, Los Angeles and Kolkata.

**How the website uses it:**
- The picker (`checkout/_components/pick-up-time.tsx`) keeps ASAP current and leaves a
  picked time alone until it stops being valid. A day with nothing left (today after its last
  pick-up) moves on to the next day that has a slot.
- **Before paying,** `checkoutForm.tsx` asks `store.checkPickUpTime`
  (`checkWebsitePickUpTime` in `src/server/pickUpTimes.ts`), which decides on the database's
  hours and days off with a 5-minute grace for a slow click. Any refusal stops and shows the
  new time; it never pays with a time the customer did not see.
  - It is sent the **payment**, not an item count. The count sets how long the kitchen is
    given, so `/api/checkout_sessions` records it on the PaymentIntent (`metadata.itemCount`)
    when it prices the cart, and `itemCountForPayment` reads it back from Stripe.
  - A payment whose count cannot be read gets the largest order's quote. That can only push
    a time later.
- **`createNewOrder` re-checks when the order is placed.** A time the shop can no longer
  take releases the hold and returns `pick-up-time` with the soonest time instead. The
  customer has not been charged, so refusing costs them nothing. A check that cannot be read
  refuses nothing. Only a payment already taken (the capture-then-commit gap) is accepted
  with a late time, and that is logged.
- Hours, days off and prep times are `unstable_cache`d for 5 minutes (tags `trading-hours`,
  `days-off`, `prep-times`). There is **no fallback for hours**; a failed read shows the
  customer an error.

**Reading Auckland time.** `nzDayKey`/`nzMinuteOfDay` read `Intl.DateTimeFormat` parts
directly. `formatInTimeZone` and `toZonedTime` build a device-local `Date`, and an Auckland
time inside the device's own daylight saving gap comes back an hour out. Every
`Intl.DateTimeFormat` that shows a time names `timeZone: "Pacific/Auckland"`, because the
confirmation email renders on Vercel in UTC.

**Changing the hours** (no admin editor yet):

```sql
UPDATE "TradingHours" SET "opensAt" = 720, "closesAt" = 1290, "updatedAt" = NOW() WHERE "weekday" = 1; -- Monday 12:00-9:30
UPDATE "TradingHours" SET "opensAt" = NULL, "closesAt" = NULL, "updatedAt" = NOW() WHERE "weekday" = 3; -- closed Wednesdays
```

The CHECK constraints refuse:
- a weekday outside 0-6
- an opening without a closing
- a close past midnight
- a day too short to have a last pick-up

The website sees a change within 5 minutes and the order server within 1, so change hours
outside trading time. One-off closures are days off, edited on `/admin/settings` or in the
staff app's Settings - see **Days off** below.

(The hours have no editor. The other shop settings do - see below - and that page is where
one would go.)

## Shop settings: `/admin/settings`

Four things that used to be compiled into the order server, moved into the database by
`20260919000000_shop_settings_from_code` and edited here: the loyalty earn rates
(`LoyaltySetting`), the shop's own details (`ShopProfile`), the customer app's launch
announcements (`Announcement`) and the membership benefits (`MembershipPlan.benefits`).

**They are edited here rather than in the staff app on purpose.** Preparation times belong
on the tablet, where the kitchen adjusts them as service speeds up or slows down. Nobody
standing in the shop should be able to change what an order earns or reword a membership.

`src/server/api/routers/settings.ts` writes the rows **directly**, unlike `/admin/winners`.
That hop exists because the order server holds guards this repo cannot reproduce - minting a
prize code, pushing a notification. Nothing here has an equivalent.

- **The order server picks a change up within a minute, not at once.** It caches each of
  these in memory (`lib/loyaltyRates`, `lib/storeInfo`, `lib/announcements`), because a
  writer here cannot invalidate a cache in that process. Same caveat as the hours.
- **This site's own reads go through `~/server/shopProfile`**, `unstable_cache`d with the
  `shop-profile` tag, which `saveShopProfile` revalidates. The contact page, the JSON-LD and
  the privacy policy's contact block all read it, so the address is no longer written out
  four times in two formats.
- **Rates are whole numbers.** `memberBonusPercent` 150 means 1.5x; the order server divides
  at the edge. Bounds live in `~/lib/shopSettings` and are what both the zod schemas and the
  CHECK constraints enforce - change one and change the other.
- **Saving announcements takes turns** (`lockAnnouncements`, a transaction-scoped advisory
  lock like `lockPayment`). The save checks the ids the form opened with, then replaces the
  list; at READ COMMITTED two admins saving together both passed that check, and one's
  deletion broke the other's update into a 500. A submitted id the list does not hold is
  refused the same way, as a conflict.
- **An announcement's `publishedAt` is what the app compares** against the last one it
  showed. Leave it alone to fix a typo; move it forward to put the message back in front of
  everyone. It is a picked calendar day, pinned with `startOfDayNZ`, like an offer's dates.
- **An announcement can end** (`endsAt`, `20261002000000_shop_data_columns`): the last instant
  of the picked Auckland day (`endOfDayNZ`), which the order server stops serving after. One
  that has ended stays in the list, like one switched off, and neither counts towards the five
  showing (`isAnnouncementShowing` in `lib/shopSettings`, read against `todayNZ()`). An end
  before the announcement's own date is refused, on the form by the day each shows. A row
  sent with no `endsOn` keeps its stored end (only null clears it), so a tab opened before end
  dates existed cannot erase one; `about` is kept the same way. `getAnnouncements` sends both
  dates as stored instants and the card applies `calendarDate`, which is browser-only: run on
  the server it showed an admin west of UTC the day before.
- **`ShopProfile.about`** is the customer app's "About Eversweet" paragraph. Optional, unlike
  the other details: a blank is saved as null, and the app then shows the text it was built
  with.
- **The benefits are free text**, so nothing stops one claiming what the rates do not do -
  the list advertised "2x loyalty points" against a 1.5x rate for months. The screen checks
  the wording against the live multiplier and says so.
- **Points expiry is a switch, not a number.** `setPointsExpiry` stamps
  `LoyaltySetting.pointsExpireFrom` when turned on - only if it was off, so saving "on" twice
  does not quietly give everyone a fresh month - and clears it when turned off. That moment is
  every customer's launch grace on the order server (`lib/pointsExpiry` there), so it is
  stamped server-side and never sent from the browser. Off is also the pause for a long
  closure; turning it back on restarts everyone's month, as the Terms say.
- **The leaderboard switch hides it from the app; it does not pause it.**
  `setLeaderboardVisibility` stamps `LoyaltySetting.leaderboardHiddenAt` (only if shown, so the
  card's "Hidden since" keeps its date) and clears it to show. The order server then hides the
  board, the podium and a placing with no prize yet, and holds back the prize push; ranking,
  settling and assigning carry on, and a prize already assigned stays in the app. `/admin/winners`
  says so above the table, and the reward toast says when a winner was not notified for it.
- **A benefit starting `{{whilePointsExpire}}` is shown only while expiry is on**, because
  "points never expire while you're a member" is no advantage when nobody's expire. The
  benefits card says whether it is currently live; `src/lib/shopSettings.test.ts` pins the
  token spellings against the order server's.
- **The legal text is deliberately not here.** See TODO.md item 5 in the other repo.

### Days off

The one setting edited in **both** places: the Days off card here and the staff app's Settings
(through the order server's `updateDaysOff`) write the same `DaysOff` rows. The card is for
planning closures away from the shop; the tablet stays for a closure decided on the day.

- **A day crosses the wire as an Auckland date** ("2026-12-25"), never a `Date`, and is stored
  as Auckland midnight (`startOfDayNZ`), as the staff app stores one. Every reader - this
  site's checkout, the order server, the customer app - matches by Auckland calendar day, so
  `saveDaysOff` does too: a day already off is not written again however its row was stored,
  and reopening a day deletes every row on it. Today can be closed; a day that has passed
  is refused.
- **A save sends the change, not the list** (`added`, `removed`; `~/lib/daysOff`). The tablets
  edit the same days, and the staff app's own save used to send its whole list, which deleted
  any day added since its calendar opened. The card holds its edit the same way, so a refetch
  under it keeps the admin's clicks. Staff builds from before that fix (staff app #96,
  2026-10-04) still send the whole list - one saving after a day was added here deletes it.
- **Saves here take turns** (`lockDaysOff`, an advisory lock like the announcements'), since
  `DaysOff` has no unique day for two concurrent inserts to collide on. The order server does
  not take it, so a tablet and this page closing the same day at the same instant can write it
  twice; harmless, for the reasons above.
- **Who sees it when:** this site's checkout at once (`revalidateTag(DAYS_OFF_TAG)`), the
  order server's order checks at once (`getDaysOffKeys` reads uncached), and the customer
  app's calendar within about ten minutes - the order server's public `/api/getDaysOff` sits
  in Redis for five, which a writer here cannot clear, plus the app's own refresh. Until then
  the app offers the day and the order server refuses it at checkout, before the card is
  touched.
- **Closing a day cancels nothing and tells nobody.** The card counts the open orders booked on
  each upcoming day off (`getOrdersBookedOn`: not `PICKED_UP` or `CANCELLED`, by Auckland
  day), and a save that closes a booked day lists them - name, time, phone - and asks first.
  The check is made against the server when Save is pressed, not the counts on screen. Staff
  then contact the customers; only the staff app can cancel an order.

## Legal documents

`src/lib/legalDocuments.ts` holds the Terms and the Privacy Policy as data, and is copied
**byte-for-byte** from the order server's `backend/src/legal/legalDocuments.ts`. It imports
nothing, so copying it is all there is to it. `npm run verify:legal` compares the two and
exits non-zero when they differ - run it after touching either.

`/privacy-policy` and `/terms-and-conditions` both render it through
`src/app/components/legalDocument.tsx`. The privacy policy used to be 234 lines of
hand-written JSX that had drifted from the app's copy, and there was no terms page at all
while the checkout told customers - in both languages - that they agreed to a "Terms of
Service" this site did not host.

- **CI waits for the other half.** Each repo's `verify-legal` job compares against the other
  repo, so on a paired change whichever is pushed first briefly sees the old copy. The job
  fetches the other repo again every 30 seconds for about five minutes before failing - a
  slow legal check is waiting for the second push, not hung. A real one-sided edit fails
  after that, with an error saying so.
- **Both platforms render the same words.** Sections that apply to one channel carry
  `appliesTo` and are labelled. Points, membership, offers, prizes and notifications are
  app-only; cookies are website-only.
- **The shop's details are tokens** resolved from `ShopProfile`, so an address in a policy
  cannot drift from the one on the contact page.
- **It is in `.prettierignore`.** This repo's Prettier adds semicolons and the order
  server's does not, so `format:write` would rewrite the copy and break the byte-for-byte
  match. That exemption is load-bearing.
- **English only**, as the app is, while the rest of this site is bilingual. A translated
  legal document raises which version governs when they disagree; that is a decision for a
  translator working with whoever reviews the English.
- `src/lib/legalDocuments.test.ts` is copied from the order server too and is the
  specification for the content: no section may trail off in an ellipsis, headings are
  numbered once and in order, and every token must resolve.
- The footer (`src/app/components/siteFooter.tsx`) is the only route to either document. It
  lives in `(customerFacing)/layout.tsx` so it renders on every page; it used to be inline
  at the bottom of `homePageContent.tsx` and therefore appeared only on `/`.

## Admin UI conventions

Read an existing page before writing a new one; these are load-bearing.

**Page** — server component: `auth()` → `notFound()` → prefetch → `<HydrateClient>` →
`<Suspense fallback={<Loading />}>`, beside a `loading.tsx` that renders
`<Loader text={{ en, zh }} />` and is what the page imports as `Loading`.

**Every admin route needs its own `loading.tsx`.** The page awaits `auth()` and its prefetches
before it returns anything, so without one a navigation leaves the old page on screen,
unchanged, until the server has finished. The admin looked frozen for a second or more on every
click. In production a link prefetches a dynamic route only as far as its nearest
`loading.tsx`, so without one nothing is prefetched either.

- The dashboard sits in the `(dashboard)` route group so its loading state wraps only itself.
  At `src/app/admin/loading.tsx` it would wrap every admin route and flash "Loading
  dashboard..." ahead of theirs.
- `NavbarLink` also marks the pressed link at once (`useLinkStatus`), because until a link is
  prefetched even the loading state is a round trip.

**`await` the prefetch, never `void` it.** A pending dehydrated promise makes the Suspense
boundary suspend on the server; its content then streams in after the shell, and React gives
streamed-in content `useId` tree ids that do not match the ones hydration computes. Every
Radix `useId` inside the boundary mismatches and React discards and re-renders the subtree.
The page itself streaming in behind `loading.tsx` is fine, because what streams carries a
resolved query. With Chinese saved, that boundary used to be rendered on the client instead,
because the language switch reached it before it hydrated; it now hydrates in English like
everything else and switches after (see **Bilingual**). Hydrating it also lets a mismatch
inside it show, which the client render used to hide from Chinese-speaking admins: the orders
tables' dates, formatted in the browser's zone (#61).
Use `Promise.all` when a page prefetches several queries. `prefetch` and `useSuspenseQuery`
must be called with **identical** inputs or the cache key misses.

**Table** — TanStack Table v8 + shadcn `Table`; data via `const [x] = api.a.b.useSuspenseQuery()`.
Columns are a hook-style `export function GetXColumns(): ColumnDef<T>[]` that calls
`useLanguage()` and **returns a `useMemo`**. Without the memo every render rebuilds the inline
`cell` closures; `flexRender` calls those as components, so a new identity is a new component
type and React remounts every cell — closing any open row menu. Handlers passed in must be
`useCallback`'d, and destructure `mutate` out of a mutation rather than depending on the
mutation object, whose identity changes with its own state.

**Any derived `data` array must be memoised** before it reaches `useReactTable`. TanStack's
`autoResetPageIndex` watches `data` by reference, so an unmemoised `.filter()` sets state on
every render and loops until the tab freezes. See the comment in
`src/app/admin/offers/data-table.tsx`.

**Forms** — react-hook-form + `zodResolver`; schemas live centrally in
`src/app/components/schemas.tsx`. Controls come from `~/components/ui/form`
(`FormInput` is a project wrapper that reddens the border on error).

**A form whose shape differs from its mutation's gets both schemas there** — never a local
copy in the component. Three pairs differ over a date alone: an offer's window, a prize's
expiry and an announcement all hold the calendar control's `Date` on the form and send the
day the admin saw. Those are written as a private `xFields` object plus
`.omit({ theDate: true }).extend({ theDay: ... })`, so every other field is literally the
same schema object and a bound cannot be raised in one of them without the other. (An
announcement differs over two dates, its own and its end, and each of its row schemas is
refined, so `schemas.test.ts` reaches the shared fields through `innerType()`.)

The benefits pair cannot derive — the form wraps each row in an object because
`useFieldArray` keys rows on identity, and the wire sends bare strings — so it shares the
bound through `BENEFIT_MAX_LENGTH` instead. That is the weaker arrangement; prefer deriving
where the shapes allow it.

The announcements and benefits cards each declared their own copy first. `schemas.test.ts`
asserts the derived pair's shared fields are the *same objects*, which is the only thing that
catches a copy that agrees today and drifts later, and checks both members of each pair
against the same bounds.

**Dialogs reset on close** with a ref holding the previous open state and an effect that
clears when it goes from open to closed. Who owns that open state depends on where the
dialog is opened from:

- **Its own trigger** (`addProduct`, `editProduct`, `editCustomisationDialog`) — local
  `dialogOpen` state, and the ref is `prevDialogOpen`.
- **A table row or toolbar button** (`offerDialog`, `rewardDialog`, `settleMonthDialog`) —
  the parent owns it and passes `open`/`onOpenChange`, because it also has to say *which*
  row. The ref is `prevOpen`, on the prop. Copying the prop into local state as well would
  only add a second source of truth to fall out of step.

A dialog whose mutation can outlive the visit that started it — `settleMonthDialog`, which
waits on the order server — must check that visit is still on screen before showing the
answer in it.

**Mutations** — `api.useUtils()` + `await utils.<router>.invalidate()` in `onSuccess`, then
`toast()` from `~/hooks/use-toast`. Never `router.refresh()`.

**Bilingual** — no translation files. Every user-visible string is inline
`{language === "en" ? "…" : "…"}` via `useLanguage()`, which throws outside its provider, so
any component using it must be a client component.

`language` comes from `useSyncExternalStore` with a server snapshot of `"en"`, like
`useHydrated` in `~/lib/browserState`. The server renders English, since it cannot read
`localStorage`; a component renders English again while it hydrates, whenever that is, and
switches to the saved language straight after; one mounted later, after a navigation, renders
the saved language at once. So a full page load shows English until each part has hydrated -
accepted - and a navigation shows none.

- **Never switch the language in an effect.** It used to be state in the provider, set from
  `localStorage` in one, and that update reached a Suspense boundary streaming in after the
  shell before the boundary hydrated. The boundary then hydrated in Chinese against English
  HTML: a local production build logged React error #418 ("Hydration failed because the
  server rendered text didn't match the client") on almost every Chinese load of the home
  page, and elsewhere React quietly threw the boundary's HTML away and rendered it again.
  `src/app/components/language.test.ts` hydrates a late boundary to hold this.
- **A component that reads the language and renders a Suspense boundary inside itself** must
  make that boundary's element once, at module scope, not in its render. Otherwise the
  switch re-renders it, a fresh `<Suspense>` hands a boundary not yet hydrated new props,
  and React renders that boundary on the client instead: no error, and it looks the same,
  but the server's HTML is thrown away. The home page's app features did it on most Chinese
  loads (as did the hero's bowls, which now have no boundary at all - see the sharp edge on
  the home page's first paint); see `features` in `get-the-app.tsx` and
  `innerBoundaries.test.ts` beside it.

**No `alert-dialog` primitive exists.** Confirmations are composed from `Dialog` (or
`src/app/components/customDialog.tsx`) with a `variant="destructive"` button. There is no
date-picker primitive either — `src/app/components/dateField.tsx` composes Popover +
Calendar + Button, and its Clear button matters because most dates here are nullable.

Adding an admin page means adding a `<NavbarLink>` in `src/app/admin/layout.tsx`. The desktop
nav is `hidden xl:flex` inside a `max-w-7xl` container with the logo **absolutely positioned**
— the link row centres across the full width without knowing the logo is there, so admin
reserves the logo's width (`pl-64`) and tightens the gap. The language button is absolutely
positioned at the other end, so the row reserves that too (`pr-32`), and admin labels drop a
size at `xl`. The eighth link, Settings, ran under that button until it did, and a click on it
opened the language menu. Check any new link at 1280px, in both languages.

## Customer pages: the direction D redesign

The customer pages are on the customer app's design direction D, from a token file both repos
share. `REDESIGN.md` holds the plan and what the owner decided on 2026-11-20; read it before
changing how a customer page looks. The app's `eversweet-design` skill
(`eversweet_app/frontend/.claude/skills/eversweet-design/`) is the brief.

- **Released on 2026-11-20.** The five flows went into the long-lived `feat/website-redesign`
  as #54-#58, so customers never saw half the site in the new look, and that branch merged into
  `main` once, as #59. The branch is retired and `ci.yml` runs on `main` alone again; customer
  page changes now go to `main` like any other.
- **`src/styles/designTokens.json` is shared byte-for-byte** with
  `eversweet_app/frontend/lib/designTokens.json`, where the app's `lib/theme.ts` reads its
  colours from it, and `tailwind.config.ts` here takes every colour, the `seal`/`card`/`sheet`
  radii and the `cart-bar` shadow from it. Change both copies or neither, under one branch name.
  - `npm run verify:tokens` compares them, like `verify:legal` (`EVERSWEET_APP_REPO` points it
    at the app's checkout). It compares line endings as git stores them, since `core.autocrlf`
    can leave one checkout CRLF and the other LF.
  - CI runs it as a step in the `verify-legal` job, against the same checkout of the app and
    with the same 30-second retry, so a paired change pushed to one repo first waits for the
    other. The app's Frontend CI has a `verify-tokens` job that does the same the other way.
  - It is in `.prettierignore` beside the legal documents.
- **Names lead in the reader's language.** A dessert, category or customisation shows both
  names: the selected language's first and larger, the other second. Every other string stays in
  the selected language only. `ItemName` (`src/app/components/itemName.tsx`) draws a pair;
  Chinese is always `font-zh` (Noto Serif SC) at 600, since asking for bold gets the 900 the
  seal uses.

### What the foundation put in place

- **Colours come only from the token file.** `globals.css` keeps `--primary-dark` and
  `--primary-display` (the website-only caramels, which go once nothing uses them), the admin
  charts and `--radius`; `src/styles/themeTokens.test.ts` fails if it defines a colour the file
  owns, or if a colour in the file is not wired into the theme.
- **`accent` is red bean**, not shadcn's grey hover. The primitives hover, focus and select on
  `muted` (rice); `src/components/ui/accentSurfaces.test.ts` fails on an `accent` surface there.
- **Fonts:** Figtree (`font-sans`, with the system Chinese sans after it for Chinese interface
  text) and Noto Serif SC (`font-zh`), both through `next/font` in the root layout. The Chinese
  face arrives in unicode-range slices, so a page fetches only the characters it shows.
- **The primitives keep admin's shapes.** Their defaults changed colour only; direction D's
  shapes are opt-in: `Button` sizes `cta` (56px), `pill` (52), `pill-sm` (48), `chip` (44) and
  `round` (44, icon only) and the `inverse` and `destructive-soft` variants; `Input` and
  `Textarea` `variant="field"`; `Label variant="field"`; `Badge variant="soft"`. A redesigned
  page uses those; admin's layouts do not move (REDESIGN.md, decision 4).
- **`Sheet`** (`src/components/ui/sheet.tsx`) is the bottom sheet on a phone and the side panel
  on desktop. A caller picks the side per width (`useMinWidth(DESKTOP_MIN_WIDTH)`), because the
  slide direction cannot switch by breakpoint in classes.
- **The customer header is `SiteHeader`**, the footer `SiteFooter`, and the cart is `CartBar` plus
  `CartSheet`, all mounted in `(customerFacing)/layout.tsx`. The old `Navbar` is admin's alone now,
  laid out exactly as before. The cart bar shows on every customer page but checkout while the
  cart has anything in it; the footer and the scroll-to-top button make room for it through
  `useCartBarShown`.
- **Anything drawn from the cart waits for hydration** (`useHydrated` in `~/lib/browserState`).
  The cart provider reads localStorage in its first client render, so a count rendered straight
  away differs from the server's empty cart and React throws a hydration mismatch.
- **Reduced motion is honoured**: `MotionPreferences` gives framer-motion `reducedMotion="user"`
  (entrances fade instead of sliding), and `globals.css` cuts every CSS transition and animation
  to 0.01ms under the setting. The falling desserts already drew themselves landed.
- **`npm run check:tokens`** (`scripts/check-tokens.mjs`, run by CI) lists every finished file and
  fails on a hex or raw colour, a stock palette class, or `primary-dark`/`primary-display` in one.
  Each flow PR adds its files; nothing leaves the list.
- **Screenshots** for a flow PR come from a local `next dev` against `eversweet_dev`, never
  `npm run dev` here (`.env` is production): a wrapper that builds the environment itself and
  refuses any database but `127.0.0.1/eversweet_dev`.

### What the browse flow added

- **`Stepper`** (`src/components/ui/stepper.tsx`) is the one minus-count-plus: the cart, each
  customisation and the dialog's quantity. Each button is named by the caller in the reader's
  language ("One more Taro Bowl" / 多一份芋泥酪).
- **`Sheet` has a `center` side**, a desktop's dialog. The customise dialog is `center` from
  `md` and `bottom` below it; a menu board's full-size view is `center` everywhere.
- **What a promotion takes off is `promoDiscountInCents`** (`~/lib/dessertPricing`), which the
  menu, the popular choices and the customise dialog each wrote out inline before. Display and
  the cart line only; `src/server/pricing.ts` still decides what an order costs.
  `DessertPrice` and `dessertButtonLabel` (`src/app/components/dessertPrice.tsx`) show it.
- **"Open today until 10:00 pm"** is `openToday` (`~/lib/openToday`), from the same weekly hours
  and days off as checkout, in Auckland time. It and the opening hours' "Today" are drawn only once
  hydrated, since both depend on the minute the page is read. English times are written
  `timeOfDay`: "10:00 pm" in English, "10:00 PM" in Chinese as before.
- **A grid that holds truncated text needs `grid-cols-1`**, not a bare `grid`: an implicit column
  grows to the unwrapped width of its longest line. The menu's rows did, which made the page wider
  than a phone and pushed the fixed cart bar off screen.
- **Run Prettier on named files, never a glob** like `src/lib/*.ts`. Most of the repo is not
  Prettier-clean, and a glob reformats files the change has nothing to do with.

### What the checkout added

- **The pick-up time is a section of the page**, not a popover. ASAP or Pick up later is a radio
  group (arrow keys move the choice); a later time is a strip of the next 15 days and that day's
  times, twelve at first and the rest behind "Later times". The strip scrolls sideways on a
  phone and wraps from `sm`, because a mouse wheel cannot scroll it sideways. Days are Auckland
  day keys end to end: the month calendar it replaced converted through browser-local dates.
- **The words for a time are `~/lib/pickUpLabels`**: the estimate, the strip, the hours line
  and the summary's "Pick up Fri 20 Nov, about 6:42 pm". Spelled out from `nzDayKey` and
  `nzMinuteOfDay`, never formatted from a `Date`, and tested on instants whose UTC day differs.
- **The page's markup runs in the order a customer works through it** - when, what, who, pay -
  which is the phone's layout. From `lg` a grid moves the order summary into a column of its
  own; `grid-rows-[auto_auto_1fr]` gives any height it needs beyond the others to the last row.
- **Stripe's card fields are dressed by `stripeAppearance`** (`~/lib/stripeAppearance`), from
  the tokens, through `<Elements options>`; the site's CSS cannot reach Stripe's frame. Figtree
  is named there, not loaded: that frame cannot use the copy next/font serves, and fetching one
  from Google Fonts would add a third party the privacy policy does not name. The test fails on
  a colour outside the tokens or on any URL.
- **The payment section says it is waiting for the details**, rather than spinning, until
  `detailsComplete` (`checkout/_components/customerDetails.ts`) holds. It is the same check the
  page makes before it starts a payment.
- **Screenshots of the card form need Stripe's test keys**, which the local wrapper takes only
  when asked and only if both are test-mode. Filling in the details creates an incomplete test
  payment; nothing is held until a card is confirmed. Chrome does not paint a cross-origin frame
  below the viewport, so a full-page shot grows the viewport to the page instead.

### What the order page added

- **One page, four states**, chosen by `orderPageState` (`order/_components/orderDisplay.ts`):
  a cancelled or collected order says so however old it is; a missing one, a failed read, or
  one placed more than a day ago is "not found". The three that are not a receipt are drawn as
  the checkout's empty cart is - a circle, the page's heading, a line, the way home.
- **The 甜 seal heads the receipt**, the website's one achievement moment, as in the app.
- **Its two times are `~/lib/pickUpLabels`**: `orderPlacedLabel` ("20 Nov 2026, 6:28 pm") and
  `pickUpDateTimeLabel` ("6:42 pm, Friday 20 November"), built like the checkout's. They replaced
  `en-NZ` `Intl` formats, which wrote English dates on the Chinese page too.
- **The print view prints what it always has, in the same order**: the order number and date,
  the pick-up time, the details, the items and totals, the thank-you. `print:order-first` puts
  the details ahead of the items on paper, where the screen has them after. The pick-up card
  prints with a dashed edge, because a browser leaves backgrounds out of a print by default.
- **The site's chrome stays off paper**: printed, the header is the logo alone, and the footer,
  cart bar and back-to-top button do not print. The receipt used to end on a second sheet of
  footer links.
- **Screenshots of it need orders in `eversweet_dev`**, written by hand with `createdAt` now.
  The local cluster's session zone is `Pacific/Auckland` and Prisma's columns have none, so such
  an insert runs `SET TIME ZONE 'UTC'` first, or every time on the page is 13 hours out.

### What the rest added

- **Contact** is three columns divided by hairlines, stacked below `lg`, with the map in a framed
  corner. The phone number and email are links: `telHref` (`~/lib/shopSettings`) dials
  "09 949 1050" as `tel:099491050`.
- **Feedback's stars are five radio inputs** in a group named by the "Rating" heading, so the
  arrow keys move between them. Each was a button named "1 stars", in either language. Its
  errors are still the zod schema's English (OUTSTANDING.md).
- **The legal pages and delete account share `DocumentPage`** (`src/app/components/documentPage.tsx`):
  one 760px column, sections divided by hairlines, ink body text, links in red bean. Apricot
  links were 2.0:1 on cream.
- **The 404 is `src/app/not-found.tsx`**, outside the customer layout, so it carries the logo
  itself. Every `notFound()` lands there, a signed-out `/admin` included, so it must say nothing
  about admin.
- **The days-off notice** (`src/app/components/daysOffNotice.tsx`) is the `Dialog` primitive:
  focus stays inside, Escape closes it, and a click outside does not, as before. It lists
  closures - one day, or days in a row by their first and last - from `closures` and
  `closureLabel` (`~/lib/pickUpLabels`), read on the Auckland calendar. The old notice formatted
  each `Date` in the browser's zone, so anywhere west of Auckland was told the day before. Each
  day is kept whole on its line.
- **`DialogContent` takes `closeLabel`** for its ✕, which a screen reader heard as "Close" in
  English on every page.
- **The loader fills the screen under the header** rather than floating over the page, so a
  loading page keeps the footer below the fold instead of halfway up a phone. Its height
  subtracts the customer header's (65px, 81px from `md`); change one and change the other. It
  tells a screen reader it is loading.
- **A ticked checkbox is ink**, edged in `input`, admin's included.
- **Screenshots of the notice need days off in `eversweet_dev`**, and every other page needs
  none, or the notice covers it. Days off are cached for five minutes, so after adding or
  removing rows by hand, wait for `store.getDaysOff` to change before shooting.

### The app-offer pop-up

`AppOfferPopup` (`src/app/components/appOfferPopup.tsx`, mounted in the customer layout) sends
visitors to the customer app for its offer. The rules are `~/lib/appOffer`; the offer is
`~/server/appOffer`.

- **It advertises an app offer and must never suggest the website applies it.** Carts here are
  priced with `Promo`; nothing prices against an `Offer`. It says "App-only offer" and "Not
  available on this website" in both languages.
- **The offer is read live** - the website's first read of `Offer`. It shows only while a
  running, non-archived, percentage offer with no requirements sits on a category named like
  "sago" and still covers a bowl on the menu. The words (percentage, audience, limit, weekly)
  follow the row, so an edit in `/admin/offers` cannot leave it promising last month's terms.
  The bowls stay "selected", unnamed (the owner's choice, 2026-11-21).
- **Two-bowl combos come first** (`pickPairs`), replacing the sago offer while they run (the
  owner's choice for Christmas 2026: two mochi or two grass jelly bowls for the price of one,
  two sago bowls for $12, every customer once). It reads every running combo of two slots on
  one series, with no requirements, cheaper than the cheapest two bowls it keeps:
  - **Free**, "buy one, get one free", only when priced at **no more than the cheapest bowl
    either slot keeps**, so two bowls never cost more than one.
  - **At its own price** otherwise ("and two sago bowls for $12"; "selected" when its slots
    leave bowls out). The owner priced sago at $12 rather than $8.99, the cheapest bowl, so
    two $11.99 bowls would not go for less than one - which makes it a saving but not the
    price of one for the cheaper bowls.

  They are said as one offer, in menu order, from the combos sharing the most common terms
  (audience, limit, weekly), with the earliest end among them ("Until Thu 24 Dec."), read off
  the rows, so moving the end date in `/admin/offers` moves the pop-up's.
- **Cached five minutes under `app-offer`, which every offer write revalidates.** A row written
  by hand in `eversweet_dev` stays unseen until the five minutes pass or an offer is saved.
- **Every customer page but checkout, an order and Delete account; once per browser session**
  (session storage, wrapped in try/catch, with a page-load memory when storage is refused);
  **after three quiet seconds**: the count restarts while any Radix dialog or sheet is open or
  the tab is hidden, so it never stacks on the closure notice, the cart or the customise sheet.
- **It asks the server again before it opens**, because that wait has no limit and the offer
  may have ended, been paused or been edited meanwhile; it opens only on that answer, never on
  a failed one (React Query keeps the old data then). The answer takes a moment, so the page is
  looked at again when it comes, and a dialog opened or the tab left meanwhile sends it back to
  three quiet seconds. Left open, it closes at the offer's end.
- **Rendered closed on the server and through hydration**, and opened from a timer, so the home
  page's hero still paints in the first frame and stays the page's largest paint.
- **Screenshots of it need the offer in `eversweet_dev`**: insert one with `notifiedAt` set, so a
  local order server never announces it, and delete it afterwards.

## Sharp edges

- **An offer carries exactly one price: `itemPriceInCents` or `discountAmount`, never both
  and never neither.** `discountAmount` is whole percent 1–100 (an `Int` since the
  2026-09-12 migration; it was previously a `Decimal` fraction where `0.2` meant 20%).
  `itemPriceInCents` is cents and **0 is legal, meaning free** — both giveaway offers are
  stored that way, so null-check it, never truth-check it. A fixed price must also come in
  *under* the list price of what it covers; for a category-scoped offer that means under the
  **cheapest** item in the category it still covers, which is the only shape in production.
- **A category offer can leave desserts out** (`Offer.excludedDessertIds`, since
  `20261110000000_offer_excluded_desserts`): "50% off the Sago Series, except the Durian
  Sago". The offers router stores the list only against a category (an offer on one dessert
  keeps it empty), refuses an id outside the category and a list that leaves nothing, and
  leaves excluded desserts out of the price ceiling. The order server is what enforces it:
  it drops them from the app's list for the offer and refuses them at the cart
  (`lib/offerCoverage` there).
- **Those rules live in three places and only two of them are the database.** The first two
  are CHECK constraints (`20260914000000_offer_pricing_rules`) *and* `createOfferSchema`;
  the price ceiling cannot be a constraint at all, because it compares against another
  table and PostgreSQL CHECK forbids subqueries — it is `assertUnderListPrice` in the offers
  router, mirrored in `offerDialog.tsx` so the admin is told before submitting. Prisma
  cannot express a CHECK, so the constraints are invisible to it: `migrate diff` reports no
  drift and will not drop them, but **`prisma db push` never creates them**, so a test
  database built that way does not have them (this machine's was given them by hand - see
  the integration-test section - so a raw insert there needs a price). The suites prove the
  application layer either way; the constraints are defence against a writer that bypasses
  it.
- **A requirement asks for exactly one thing: so many of a dessert, so many from a category,
  or a minimum spend** (`OfferRequirement.minSpendInCents`, since
  `20261123000000_offer_requirement_min_spend`, whose `OfferRequirement_exactly_one_target`
  CHECK holds it). One order has to meet every row. The spend is what the card is charged for
  the order - after member discounts and promotions, with items from other offers counted at
  what they cost - while the dessert and category counts leave those items out; the owner chose
  that on 2026-11-23, since a free bowl adds nothing to a spend and so cannot feed the next
  reward. One spend per offer (the requirements schema refuses a second), typed in dollars on
  the form and stored in cents, with `quantity` stored as 1. The order server's
  `lib/offerUnlock` is what checks it, and an older order server never unlocks a spend row.
- **A combo is the third kind of price: one price for a set** ("any mochi + any sago for $15",
  `20261125000000_offer_combos`). `Offer.comboPriceInCents` plus 2-4 `OfferComboSlot`s, each a
  dessert or a category, with no dessert, category or exclusions on the offer itself.
  - **Where the rules live.** The shared schemas hold the count and the shape
    (`refineCombo`) and the three-way price (`hasExactlyOnePrice`). The router holds the
    ceiling (`assertComboUnderCeiling`: under the cheapest dessert each slot can take, added
    up, its message naming the sum).
  - **Slots are replaced on every save,** since no cart or order line keeps a slot id. So
    saves of one offer take turns: `updateOffer` locks the offer row first
    (`FOR NO KEY UPDATE`, never `FOR UPDATE`, which would hold up customers adding it).
    Two admins saving one combo used to collide on the (offer, position) key as a 500.
  - **A category part can leave desserts out** (`OfferComboSlot.excludedDessertIds`,
    `20261126000000_offer_combo_slot_exclusions`): "any sago but the durian", as a category
    offer can. `resolveComboSlots` settles each part's list by `resolveExclusions`' rules: none
    on a dessert part; an id outside the category refused unless it was stored, then dropped;
    never the whole category. A part sent without the list, from a dialog opened before
    exclusions existed, keeps what the stored part at its position had if that named the same
    category - so the slot schema's list is optional, not defaulted. The ceiling takes each
    part's cheapest from what it keeps, and the table counts what it leaves out ("Sago Series
    (except 1 item)"). The order server leaves them out of what it sends and refuses them.
  - **The kind is fixed once made.** `updateOffer` refuses a single offer turning into a
    combo or back, because every line under it would mean something else.
  - **Who serves it.** The order server prices, checks and serves combos, only to app builds
    that ask with `?combos=1`. It announces one in the new-offer push only once its
    `ANNOUNCE_COMBO_OFFERS` setting is on, raised at launch with the minimum app builds; until
    then a combo switched on reaches 1.1.0 testers alone, unannounced.
  - **Changing a running combo's price or slots,** or a single offer's price, takes it out of
    every cart holding it on the next load. The dialog says so on every edit.
  - **The order lines.** A combo's order lines share a `comboId`, each line carrying its
    share of the price as its discount, so `paidInCents` and the dashboard need nothing new.
  - **The app-offer pop-up** advertises a combo of two slots on one series: free when priced at
    no more than the cheapest bowl they keep, otherwise at its price (see **The app-offer
    pop-up**).
- **Never read an Auckland hour or day off a `Date`'s own getters, or out of an `Intl`
  format with no `timeZone`.** Vercel runs in UTC and a customer's browser can be anywhere.
  The pick-up picker, whose old helper called itself `getNowNZ` but returned `new Date()`,
  offered times after closing from 9:15 PM, and the confirmation email printed an 8:29 PM
  pick-up as 8:29 AM. See **Pick-up times**.
- **An offer's dates are whole Auckland days.** `startsAt` is midnight at the start of its
  day and `endsAt` the **last millisecond** of its day (23:59:59.999), and both apps compare
  them inclusively. The dialog sends the days the admin picked as `"2026-10-31"` strings,
  read in the browser with `pickedDay`, and the router pins them with
  `startOfDayNZ`/`endOfDayNZ` (`src/lib/aucklandDay.ts`). It used to store the calendar's
  `Date` as it came — midnight at the *start* of the end day — so every offer stopped a day
  early; `20260917000000_offer_ends_through_its_last_day` moved the rows written that way.
  Never read a day off a `Date` on the server: Vercel runs in UTC, where an Auckland
  midnight is still the day before.
- **`Offer.renewsWeekly` makes `limit` an allowance per week rather than per run.** The order
  server's `renewWeeklyOffers` cron clears `used` every Monday for exactly those offers. It
  used to be an `updateMany` with no WHERE clause, which reset every redemption row in the
  database — including requirement-gated offers a shop had deliberately closed the run on.
- **A schema change is not done until the order server is redeployed.** Prisma selects every
  scalar its client knows about, so a client built from a newer schema than the database asks
  for columns that do not exist and the read fails outright. Mirror the schema, regenerate,
  deploy — and give every query an explicit `select` so the blast radius is small when the two
  do drift.
- **Offers are never hard-deleted.** `OrderDessert.offer` and `CartItem.offer` both cascade
  *from* `Offer`, so deleting one takes the order lines that used it — and the sales history —
  with it. `OfferRequirement.offer` is RESTRICT, so a delete throws or eats history depending
  on unrelated state. Archive (`archivedAt`) instead.
- **`OfferRedemption.status` has no `@default`** — any `updateMany` touching those rows must
  set it explicitly.
- **What a customer paid for an order is `priceInCents - discountedAmountInCents`, never
  `priceInCents` alone.** The two channels fill the columns differently:
  - An app order stores its price before discounts and the discount beside it (member price,
    promotion, offer, points), and charges the difference (`calculateCartPrice` in the order
    server).
  - A website order stores what was paid and leaves the discount at 0.

  So the difference is right for both, and summing `priceInCents` counts app discounts as
  sales. The admin dashboard did until 2026-11-21, and the Orders and Past Orders tables
  showed it as each order's amount. All three now go through `paidInCents` in
  `~/lib/dashboard`, and the dashboard counts "today" as the Auckland day (`dashboardDay`).
- **A redemption row is not a redemption.** There is one per customer per offer, and it
  holds a `used` counter. The order server takes a use when the offer goes into the cart,
  and every way of handing it back (out of the cart, the cart swept, the order cancelled)
  lowers the counter and keeps the row. A gated offer's row is written when it is unlocked,
  before any use, and repeat uses of a weekly offer stay one row. So the Offers table's
  "Redeemed in orders" is `getOffers`' `orderCount`: the orders that used the offer, not
  cancelled, over every run. It used to be `_count.redemptions`, which counted customers who
  had touched the offer and under-counted repeat uses. `_count` is still what Close run's
  dialog reports, because that is what it deletes.
- `relationLoadStrategy: "join"` needs the `relationJoins` preview feature (enabled) and works
  on `findMany`/`findUnique` only. Without it Prisma issues one query per relation, each a
  fresh ~160ms round trip to a remote database.
- Image uploads POST FormData to `/admin/products/api/uploadImage` (Cloudinary,
  content-hash deduped). It files everything under `products/` and returns a public id that
  some callers discard.
- **The home page's hero paints in the first frame; keep it out of Suspense.** React streams
  a Suspense boundary separately from the shell - even one that has finished, once the HTML
  before it passes 12.8KB (`progressiveChunkSize`) - and reveals it only after the first
  paint, in batches. The page used to sit in a boundary with a spinner, and the hero's bowls
  in another: a phone painted the spinner, and the first bowl, the page's largest paint,
  some 400ms after its image had arrived. So `page.tsx` awaits the popular desserts the bowls
  are drawn from, `HomePage` has no boundary, and `HeroBowls` none either;
  `innerBoundaries.test.ts` checks the heading and the first bowl are in none.
- **The colours left in `globals.css` stay space-separated HSL** (`24 50% 54%`). An opacity
  modifier builds `hsl(var(--primary-display) / 0.1)`, which only that form can take.
  `--primary` and `--secondary` were written with commas until 2026-11-20, so every
  `bg-primary/10`, `border-primary/40` and the like was invalid at computed-value time and the
  browser dropped it: no fill or tint, and borders in the text colour, near-black. Those two
  are hex from the token file now, which Tailwind parses itself, so their modifiers cannot
  break that way again; `src/styles/themeTokens.test.ts` still fails on a comma in what is left.
- **The store badges are the stores' own artwork** (`public/badges`, `~/lib/appStores`), and
  both stores' guidelines govern them: Apple's black badge first, both the same height and
  never under 40px, a quarter of the height clear, localized on the Chinese site, nothing
  recoloured or stretched, and the trademark credit line in the footer. Draw them with
  `StoreBadges`; `src/lib/appStores.test.ts` pins the order and sizes.
