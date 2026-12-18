# Database Privilege & Hardening Backlog (Observed on `hms-test`)

Audit date: 2026-12-16 (inspected via `information_schema.table_privileges` and `information_schema.column_privileges` on `hms-test` after migration `0006`).

## Remaining Table-Wide Write Privileges (`authenticated`)

These tables still have table-wide `INSERT` privileges for `authenticated`, even though triggers/RLS validate or overwrite some system columns. Replace each with explicit column-level `INSERT` grants in a future hardening migration:

1. **`public.hotel_settings` (`INSERT`)**
   - Current state: `authenticated` has table-wide `INSERT`, exposing `updated_by`, `updated_at`, and `extra_settings`.
   - Later hardening: `REVOKE INSERT ON public.hotel_settings FROM authenticated;` then `GRANT INSERT (org_id, property_id, legal_name, gstin, check_in_time, check_out_time, cancellation_cutoff_hours, invoice_prefix, receipt_prefix, date_format, stay_policy, turnaround_minutes, release_room_on_early_checkout) ON public.hotel_settings TO authenticated;` (do NOT include `updated_by`, `updated_at`, or `extra_settings`).

2. **`public.properties` (`INSERT`)**
   - Current state: `authenticated` has table-wide `INSERT`, exposing `id`, `created_at`, `updated_at`, and `is_active`.
   - Later hardening: `REVOKE INSERT ON public.properties FROM authenticated;` then grant explicit `INSERT` columns (`org_id, name, code, timezone, currency_code, address_line1, city, state, postal_code, country_code, phone, email`) — omitting `created_at`, `updated_at`, and optionally `id` (`DEFAULT gen_random_uuid()`).

3. **`public.staff_invitations` (`INSERT`)**
   - Current state: `authenticated` has table-wide `INSERT`, exposing `id`, `created_at`, and `accepted_at` (currently mitigated by `0002` `invites_insert` RLS requiring `accepted_at IS NULL` and `0003` trigger pinning `created_at := now()`).
   - Later hardening: `REVOKE INSERT ON public.staff_invitations FROM authenticated;` then `GRANT INSERT (org_id, property_id, email, role, token_hash, invited_by, expires_at) ON public.staff_invitations TO authenticated;` (keep `DELETE` strictly gated by `invites_delete` RLS for revoking unaccepted invitations).

## Other Verified Tables (Already Scoped)

- **`profiles` (`UPDATE`)**: `full_name, avatar_url` only.
- **`organizations` (`UPDATE`)**: `name` only.
- **`staff_memberships` (`UPDATE`)**: `role, is_active` only; no `INSERT`/`DELETE`.
- **`room_types` (`INSERT`/`UPDATE`)**, **`rooms` (`INSERT`/`UPDATE`)**, **`room_allocations` (`INSERT`/`UPDATE`)**, **`guests` (`INSERT`/`UPDATE`)**, **`guest_identities` (`INSERT`/`UPDATE`)**, **`reservations` (`UPDATE` only)**: already scoped via column-level grants.
- **`stay_guests`**, **`reservation_rooms`**, **`reservation_history`**, **`room_status_logs`**, **`audit_logs`**: zero `INSERT`/`UPDATE`/`DELETE` privileges for `authenticated` (`SELECT` only via RLS).
- **`anon` and `PUBLIC`**: zero write privileges across all `public.*` tables.

## Additional Schema & UX Hardening Backlog

1. **Stricter database check on Indian `+91` mobile numbers (`public.guests.mobile`)**
   - Current state: `chk_guests_mobile_format` enforces `mobile ~ '^\+?[0-9]{8,15}$'`, while app-level `guestSchema` and `parseAndNormalizeGuestMobile` validate Indian `+91[6-9]XXXXXXXXX` rules and normalize before saving.
   - Later hardening migration: add/tighten the database `CHECK` constraint so `+91` rows must match `^\+91[6-9][0-9]{9}$` (`NOT (mobile LIKE '+91%' AND mobile !~ '^\+91[6-9][0-9]{9}$')`).

2. **Replace browser history entry after successful reservation creation**
   - Current state: `NewReservationForm` navigates with `router.push(\`/reservations/${id}\`)` on success, leaving `/reservations/new` in browser history.
   - UX improvement: switch to `router.replace(\`/reservations/${id}\`)` after a successful reservation (or walk-in + check-in) so pressing the browser Back button does not return to a filled booking form.
