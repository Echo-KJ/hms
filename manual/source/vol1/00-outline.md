# Volume 1 — Project Map: Outline

Target reader: 21-year-old B.Com student developer, studying on A4 paper.
Verification rule: Every claim cites a repo file/test and carries `[VERIFIED]`, `[REPORTED]`, or `[NOT VERIFIED]`. Zero real hotel/guest data.

## Frontmatter (`00-frontmatter.html`)
- Cover page (title, Volume 1, "Sample project: Hotel Management System", generation date `2026-12-17`)
- How to use this volume and print it (study guide + print settings)
- Table of Contents (all 11 chapters and their sections)

## Chapters
1. `01-what-this-project-is.html` — What This Project Is
   - Purpose and real-world hotel scope built so far
   - The 6 fixed staff roles (`owner`, `org_admin`, `property_manager`, `front_desk`, `housekeeping`, `accounting`)
   - What the software automates vs. what remains manual or NOT IMPLEMENTED YET
   - Tech stack (`Next.js`, `React`, `TypeScript`, `Tailwind`, `Supabase`, `Zod`, `Vitest`) and why each piece is used here
2. `02-architecture.html` — Architecture & Defense in Depth
   - Folder map (`app/`, `components/`, `lib/`, `supabase/migrations/`, `tests/`, `scripts/`)
   - ASCII diagram: browser to database request flow
   - Authentication flow (`proxy.ts`, `@supabase/ssr`, `auth/callback`, `getUser()`)
   - Authorization in 3 layers (`proxy.ts`, Server Actions + Zod, PostgreSQL RLS + grants + triggers)
   - Environments: `hms-test` (`.env.test.local`) vs. `hms-dev` (`.env.local`) and key separation
3. `03-navigation-tree.html` — Navigation Tree per Role
   - All real App Router routes (`/`, `/auth/*`, `/onboarding`, `/dashboard`, `/staff`, `/invite/[token]`, `/settings`, `/audit-logs`, `/rooms`, `/rooms/types`, `/reservations`, `/reservations/new`, `/reservations/[id]`, `/reservations/availability`, `/reservations/register`)
   - For each route: path, allowed roles (with permission helper citation), UI shown, buttons/forms -> Server Action -> RPC/table, success/error behaviour, links
   - Role-by-Page Access Matrix
4. `04-database-reference.html` — Database Reference (Migrations `0001`–`0006`)
   - ASCII Entity-Relationship overview diagram
   - All 13 tables in plain words: columns, money in paise, timestamps in UTC, CHECKs, unique/composite FKs (`ON DELETE RESTRICT`), indexes, triggers, RLS policies
   - All RPC functions (`create_org_with_owner`, `accept_invitation`, `write_audit_log`, `transition_room_status`, `bulk_create_rooms`, `list_available_rooms`, `create_reservation`, `cancel_reservation`, `mark_reservation_no_show`, `check_in_reservation`, `update_stay_guests`, `check_out_reservation`, `list_room_occupancy`) with inputs, checks, and error codes
5. `05-key-flows.html` — Key Flows Step by Step
   - Sign-up & onboarding (`create_org_with_owner`)
   - Staff invitation (`createInvitationAction` -> SHA-256 hash -> `accept_invitation`)
   - Reservation creation & double-booking prevention (exclusion constraint, idempotency key, two receptionists racing)
   - Check-in with overrides & same-type swap (`check_in_reservation`)
   - Check-out & dirty handoff (`check_out_reservation` -> `hms.allow_checkout_dirty`)
   - Cancel & no-show
   - Physical room cleaning cycle (`dirty -> cleaning -> cleaned -> inspected -> available`)
   - Guest ID privacy (`id_last4` omitted from `audit_logs`, hidden from `accounting` & `housekeeping`)
   - Audit logging (`audit_table_changes`, redaction, keyset cursor pagination)
   - Rolling 24-hour stay math & overdue checked-in room blocking
6. `06-technical-concepts.html` — 25 Technical Concepts Explained Through This Repo
   - Route, component, Server Action, RPC, HTTP request/response, JSON, Zod validation, cookie/session, `proxy.ts`, environment variable, migration, RLS, foreign key, transaction, idempotency, mutation check, column-level grant, trigger, concurrency, CRUD, `npm`/`package.json`, build, Git commit, status codes, database index (each: definition, why it exists, repo location, concrete example, what breaks if done wrong)
7. `07-tests-and-quality.html` — Tests and Quality Verification
   - Table of all 21 unit test files (111 tests) and 4 RLS test files (76 tests) + 2 mutation check scripts
   - Exact `[VERIFIED]` output of `typecheck`, `lint`, and `npm test` run today (`2026-12-17`)
   - `[REPORTED]` output of `test:rls` and `next build`
   - Untested areas (Playwright E2E, deployment, live email delivery, backups)
8. `08-completion-report.html` — Completion Report & Pilot-Readiness Checklist
   - Module status table (`Complete`, `Partially complete`, `Not started`, `Broken`, `Not verified`)
   - Rough completion estimate (~57%) with explicit weighting rubric
   - Pilot-Readiness Checklist (12 items covering hosting, prod DB, backups, email, rate limit, monitoring, invoices/GST, time corrections, E2E, legal confirmation, guest privacy plan, known bugs)
9. `09-known-bugs-and-gaps.html` — Known Bugs, Risks, and Security Gaps
   - Sign-in / sign-up dropping `next` paths except `/invite/*` and `/staff`
   - `getRequestOrigin()` header trust when `NEXT_PUBLIC_APP_URL` is unset
   - Remaining table-wide `INSERT` grants (`hotel_settings`, `properties`, `staff_invitations`)
   - Guest names and mobiles copied into `audit_logs` via shared trigger
   - Test data piling up in `hms-test`
   - Google Fonts network dependency during `next build`
10. `10-glossary.html` — 40-Term Software & Hotel Glossary
    - 40 plain-language definitions with a concrete project example each
11. `11-next-five-tasks.html` — Next Five Tasks in Order
    - Prioritized sequence with technical & hotel rationale

## Assembly
`cat manual/source/vol1/00-frontmatter.html manual/source/vol1/01-*.html ... 11-*.html > manual/source/vol1/vol1-project-map.html` wrapped with print CSS `<head>`.
