# Hotel HMS — UI Redesign Plan

> **Status:** Plan only — **no code changes, no installs, no database changes yet.** Waiting for review before starting Slice U1.
> **Constraints honoured:** Tailwind v4 stays (`@theme` in `app/globals.css`); no heavy UI libraries; zero new network fonts; light bundles for a 4 GB RAM laptop; every Server Action, RLS policy, migration, and existing test untouched; accessible (WCAG AA contrast, `focus-visible` rings, 44 px tap targets, labels, icon + text + colour status); print styles preserved.

---

## 1. Inventory of Current Pages & Components

Measured directly across `app/` and `components/` (**13,083 lines total**):

| Metric | Count | Why it hurts the look & usability |
| --- | ---: | --- |
| `<svg>` icons anywhere in `app/` + `components/` | **0** | Pure text rectangles everywhere; status, nav, and actions have zero visual anchors. |
| `focus-visible:` utilities | **0** | Inconsistent keyboard navigation (`focus:` used 89 times without a unified visible ring). |
| `bg-slate-900` dark buttons/badges | **59** | Everything looks like the same flat charcoal box — no primary accent or action hierarchy. |
| `rounded-2xl border border-slate-200` boxes | **53** | Identical white cards floating on `slate-50`; no visual rhythm or grouping hierarchy. |
| Copy-pasted `<header>` blocks | **10** | Every route renders its own ad-hoc header with wrapping outlined links and no active state. |
| Raw `<table>` elements | **6** | Wide desktop tables squeezed onto phones without a shared mobile card fallback. |
| `print:hidden` classes | **1** | Only `guest-register-view.tsx` hides chrome on print; a new shell must add `print:hidden`. |
| `window.confirm` / `window.alert` | **0** | Good baseline — all confirmations already use in-page markup. |

### Root styling bugs found right now
1. **`app/globals.css` line 25 overrides Geist with Arial:** `body { font-family: Arial, Helvetica, sans-serif; }` defeats the `Geist` variable set in `app/layout.tsx`, so the whole app renders in raw Arial/Helvetica.
2. **`app/globals.css` lines 15–20 enable `@media (prefers-color-scheme: dark)`** flipping `--background: #0a0a0a; --foreground: #ededed;`, while `app/layout.tsx` hardcodes `bg-slate-50 text-slate-900`. Any element reading those tokens breaks under OS dark mode.
3. **`app/layout.tsx` imports `Geist` and `Geist_Mono` from `next/font/google`**, creating an external network dependency during `next build` (breaks offline/restricted builds).
4. **No shared `components/ui/` primitives** exist — every form, button, badge, alert, dialog, and empty state is hand-rolled inline.

### Current page & component inventory

| Route / Area | Page file (lines) | Main component file(s) (lines) | What looks worst today |
| --- | --- | --- | --- |
| `/` redirect | `app/page.tsx` (32) | — | Plain `"Loading..."` text fallback with no brand mark or skeleton. |
| `/auth/sign-in`, `/auth/sign-up`, `/auth/forgot-password`, `/auth/reset-password` | `app/auth/*/page.tsx` (31–73) + `app/auth/layout.tsx` (11) | `sign-in-form.tsx` (216), `sign-up-form.tsx` (130), `forgot-password-form.tsx` (89), `reset-password-form.tsx` (101) | Generic centred box with zero branding, weak hierarchy, Arial body text, stark black submit button. |
| `/invite/[token]` | `app/invite/[token]/page.tsx` (128) | `accept-invite-card.tsx` (52) | Plain slate box; button misses `min-h-11` (`py-2.5` only). |
| `/onboarding` | `app/onboarding/page.tsx` (65) | `onboarding-form.tsx` (226) | Single long ungrouped form; feels like a raw HTML questionnaire. |
| Restricted access | shared across protected pages | `restricted-notice-card.tsx` (51) | Plain bordered card, buttons miss `min-h-11`, no lock icon or clear recovery path. |
| `/dashboard` | `app/dashboard/page.tsx` (235) | inline in page | **Worst hierarchy in the app:** 7 outlined links + Sign out jammed into `<header>` (Staff/Settings/Audit/New org/Sign out miss `min-h-11`); body shows only Org / Active Property / Role metadata with **zero operational at-a-glance stats** (arrivals, departures, occupancy, dirty rooms). |
| `/rooms` | `app/rooms/page.tsx` (210) | `rooms-board.tsx` (**1,578**) | Very dense single file; cards mix cleaning status, occupancy, blocks, notes, and edit controls in stacked grey boxes; no compact summary strip. |
| `/rooms/types` | `app/rooms/types/page.tsx` (126) | `room-types-manager.tsx` (822) | Heavy inline forms stacked beside cards; poor visual distinction between active and inactive types and between rates vs limits. |
| `/reservations` | `app/reservations/page.tsx` (406) | `reservations-board.tsx` (403) | Raw `<table>` at line 304; flat filter links; overdue stays don't stand out clearly from routine rows; inconsistent action density. |
| `/reservations/new` | `app/reservations/new/page.tsx` (246) | `new-reservation-form.tsx` (**1,149**) | One giant vertically scrolling wall combining timing, guest search, inline guest creation, room picker, occupancy, walk-in ID, and price preview. Exhausting on a 390 px phone. |
| `/reservations/[id]` | `app/reservations/[id]/page.tsx` (574) | `reservation-detail.tsx` (843), `check-in-panel.tsx` (707), `stay-guests-editor.tsx` (483) | Long stacked cards without tabbed or anchored sections; planned vs actual times and overdue warnings lack clear typographic contrast. |
| `/reservations/availability` | `app/reservations/availability/page.tsx` (296) | `availability-grid.tsx` (212) | Raw `<table>` at line 108; bare `12px` text legend with colour squares only (no icons/pattern); plain button row. |
| `/reservations/register` | `app/reservations/register/page.tsx` (195) | `guest-register-view.tsx` (219) + `register-print.css` (25) | Print layout works functionally (A4 landscape), **must stay protected**; screen toolbar duplicates the ad-hoc header style. |
| `/staff` | `app/staff/page.tsx` (287) | `staff-management.tsx` (677) | Two raw `<table>` elements (lines 477, 602); copy-link button misses `min-h-11`; header sign-out button misses `min-h-11`. |
| `/settings` | `app/settings/page.tsx` (276) | `settings-forms.tsx` (932) | Very long mixed form (property profile, hotel settings, stay policy, read-only keys, danger zone) with weak visual separation between safe edits and destructive property deactivation. |
| `/audit-logs` | `app/audit-logs/page.tsx` (476) | `audit-log-viewer.tsx` (443) | Raw `<table>` at line 357; filter bar wraps clumsily; raw JSON `<pre>` blocks dominate row height on small screens. |

---

## 2. Design System

**Visual direction:** Calm, crisp, operational hospitality desk software — high legibility in bright reception light, trustworthy muted palette, zero visual noise, clean black-and-white printing. **Light theme only** (remove the broken `prefers-color-scheme: dark` override in `app/globals.css`).

### 2.1 Icons & Fonts (Zero-Network, Lightweight)
- **Icons: inline SVG sprite module (`components/ui/icons.tsx`)** — **0 npm dependencies.**
  - *Why over `lucide-react` or other icon libraries:* The app needs roughly **25–30 simple 16 px / 20 px stroke icons** (`strokeWidth={1.75}`, `currentColor`, `aria-hidden="true"`). Inline React SVG components add `< 3 KB` gzipped, require zero installs, avoid barrel-export tree-shaking overhead on a 4 GB RAM laptop, work offline, and render reliably in old desktop browsers and budget Android WebViews.
  - *Fallback rule:* Only consider adding `lucide-react` (single small package) if the app later exceeds ~100 distinct icons.
- **Fonts: zero-network system font stack** (removes `next/font/google` from `app/layout.tsx`):
  - `--font-sans`: `ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif`
  - `--font-mono`: `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace`
  - Apply `tabular-nums` (`font-variant-numeric: tabular-nums`) to **every** rupee/paise amount, room number, date/time column, count, and receipt/invoice number so columns align vertically.

### 2.2 Colour Tokens (Tailwind v4 `@theme` in `app/globals.css`)

**Neutral greys** (cool slate for clean desk legibility):

| Token | Hex | Usage |
| --- | --- | --- |
| `--color-canvas` | `#F8FAFC` | App background behind cards (never dark) |
| `--color-surface` | `#FFFFFF` | Cards, inputs, dialogs, sidebar |
| `--color-surface-muted` | `#F1F5F9` | Table headers, secondary panels, hover wash, print-safe tint |
| `--color-border` | `#E2E8F0` | Hairline card/table dividers |
| `--color-border-strong` | `#CBD5E1` | Input/select/secondary button borders |
| `--color-ink` | `#0F172A` | Primary headings, numbers, body text (~17:1 on white) |
| `--color-ink-secondary` | `#334155` | Labels, table body, nav links (~10:1 on white) |
| `--color-ink-muted` | `#64748B` | Helper text, captions, placeholders (~4.7:1 on white — AA safe) |

**ONE Brand Accent — Deep Hospitality Teal:**

| Token | Hex | Usage |
| --- | --- | --- |
| `--color-accent` | `#0F766E` | Primary buttons, active nav rail, active tab indicator (~5.4:1 with white text — WCAG AA) |
| `--color-accent-hover` | `#115E59` | Primary button hover/active (~7.1:1 with white text) |
| `--color-accent-soft` | `#F0FDFA` | Active nav background, selected room card tint, subtle callout |
| `--color-accent-border` | `#99F6E4` | Selected/active card hairline |
| `--color-accent-ring` | `#0D9488` | Keyboard `focus-visible` ring (2 px ring + 2 px white offset) |

**Semantic feedback tokens** (forms, alerts, confirmations — paired with icons + text):

| State | BG | Border | Text / Icon | Icon |
| --- | --- | --- | --- | --- |
| Success | `#ECFDF5` | `#A7F3D0` | `#065F46` (~7.5:1) | `CheckCircleIcon` |
| Info | `#EFF6FF` | `#BFDBFE` | `#1E40AF` (~7.8:1) | `InfoIcon` |
| Warning | `#FFFBEB` | `#FDE68A` | `#92400E` (~7.0:1) | `AlertTriangleIcon` |
| Danger | `#FEF2F2` | `#FECACA` | `#991B1B` (~7.1:1) | `XCircleIcon` |

**Room & operational state tokens** (strictly keeping *physical cleaning status* separate from *occupancy/blocks/lifecycle* per `AGENTS.md`):

| Category | State key | Label | BG | Border | Text / Icon | Icon (never colour alone) |
| --- | --- | --- | --- | --- | --- | --- |
| Cleaning cycle (`rooms.status`) | `available` | Available | `#ECFDF5` | `#6EE7B7` | `#065F46` | `CheckCircleIcon` |
| Cleaning cycle (`rooms.status`) | `inspected` | Inspected | `#F0F9FF` | `#7DD3FC` | `#0C4A6E` | `ShieldCheckIcon` |
| Cleaning cycle (`rooms.status`) | `cleaned` | Cleaned | `#EEF2FF` | `#A5B4FC` | `#3730A3` | `SparklesIcon` |
| Cleaning cycle (`rooms.status`) | `cleaning` | Cleaning | `#FFFBEB` | `#FCD34D` | `#92400E` | `ClockIcon` |
| Cleaning cycle (`rooms.status`) | `dirty` | Dirty | `#FFF1F2` | `#FDA4AF` | `#9F1239` | `BrushIcon` |
| Occupancy (`list_room_occupancy`) | `occupied` | Occupied | `#EFF6FF` | `#93C5FD` | `#1E3A8A` | `BedIcon` |
| Occupancy (`list_room_occupancy`) | `due_out_today` | Due out today | `#FFFBEB` | `#FCD34D` | `#92400E` | `LogOutIcon` |
| Occupancy (`list_room_occupancy`) | `overdue` | Overdue | `#FEF2F2` | `#F87171` | `#991B1B` | `AlertTriangleIcon` |
| Occupancy (`list_room_occupancy`) | `reserved_today` | Arrival today | `#EEF2FF` | `#A5B4FC` | `#3730A3` | `CalendarIcon` |
| Occupancy (`list_room_occupancy`) | `vacant` | Vacant | `#F8FAFC` | `#CBD5E1` | `#334155` | `MinusCircleIcon` |
| Maintenance blocks (`kind = 'block'`) | `out_of_service` | Out of service | `#FFF7ED` | `#FDBA74` | `#9A3412` | `WrenchIcon` |
| Maintenance blocks (`kind = 'block'`) | `out_of_order` | Out of order | `#FEF2F2` | `#FCA5A5` | `#7F1D1D` | `BanIcon` |
| Inventory flag (`is_active = false`) | `retired` | Retired | `#F1F5F9` | `#CBD5E1` | `#475569` | `ArchiveIcon` |

> Every status badge renders **`[Icon] [Text label]`** inside a bordered pill with AA contrast — readable in black-and-white print and for colour-blind staff.

### 2.3 Type Scale

| Role | Tailwind classes | Size / Line height | Weight | Extra |
| --- | --- | --- | --- | --- |
| Page title (`h1`) | `text-2xl font-semibold tracking-tight` | 24 px / 32 px | 600 | One `h1` per page |
| Stat KPI value | `text-2xl sm:text-3xl font-semibold tabular-nums` | 24–30 px / 32–36 px | 600 | Never shrink below 24 px |
| Section heading (`h2`) | `text-lg font-semibold` | 18 px / 26 px | 600 | Clear break between panels |
| Card title (`h3`) | `text-base font-semibold` | 16 px / 24 px | 600 | Room # / form group title |
| Body / table cell | `text-sm` | 14 px / 20 px | 400 | Default UI text |
| Control / button | `text-sm font-medium` | 14 px / 20 px | 500 | Never uppercase buttons |
| Label | `text-sm font-medium text-ink-secondary` | 14 px / 20 px | 500 | Paired with `htmlFor` |
| Eyebrow / table header | `text-xs font-semibold uppercase tracking-wide` | 12 px / 16 px | 600 | Muted colour |
| Helper / meta | `text-xs text-ink-muted` | 12 px / 16 px | 400 | Never smaller than 12 px (except `11px` print tables) |
| Codes / IDs / TZ | `font-mono text-xs tabular-nums` | 12 px / 16 px | 500 | Reservation codes, slugs, GSTIN, TZ |

### 2.4 Spacing, Width, Radius & Elevation
- **Base grid:** 4 px (`gap-1`..`gap-8`).
- **Control height:** **`min-h-11` (44 px)** on *every* button, nav link, input, select, and tappable row/cell (desktop & mobile) — satisfies Android thumb targets.
- **Input padding:** `px-3.5 py-2.5`. Use `text-base sm:text-sm` on `<input>`, `<select>`, and `<textarea>` so budget phones/iOS don't auto-zoom on focus.
- **Card padding:** `p-4 sm:p-5` (compact), `p-5 sm:p-6` (default). Form field vertical gap: `space-y-4`. Section gap: `space-y-6`.
- **Page container:** `max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-6`. Forms & reading pages clamp inner width (`max-w-3xl`) so lines stay readable (~65–75 chars).
- **Radius:** Buttons/inputs/alerts `rounded-lg` (8 px); Cards/dialogs/tables `rounded-xl` (12 px); Badges `rounded-full`. Drop the overuse of `rounded-2xl`.
- **Shadows:** Flat hairline borders (`border border-border`) by default; `shadow-xs` on interactive cards only; `shadow-lg` on modal `Dialog` and mobile drawer overlay only. Zero heavy shadows, zero blur/backdrop-filter effects (keeps budget Android scrolling smooth!).

### 2.5 Accessibility & Print Baseline
- Global focus style in `globals.css` (and shared component classes): `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface`.
- Skip link (`"Skip to main content"`) first inside `<body>`.
- All form fields connect `htmlFor`/`id`, `aria-invalid={Boolean(error)}`, and `aria-describedby={errorId}` + `role="alert"` error text.
- Respect `prefers-reduced-motion: reduce` (CSS transitions ≤ 150 ms, zero JS animation libraries).
- Print: `@media print` forces pure `#FFFFFF` background, `#000000` text, `1px solid #94A3B8` borders, and hides app shell (`print:hidden`) so `/reservations/register` (A4 landscape) and future invoices/credit notes (A4 portrait) stay sharp and ink-friendly.

---

## 3. Shared Components to Build (`components/ui/*`)

All components stay small, typed, dependency-free, and preserve native HTML attributes (`name`, `value`, `defaultValue`, `required`, `disabled`, `formAction`, etc.) so existing Server Actions and Zod forms wire straight in.

| Component | File | Props (key API) | Key states & rules |
| --- | --- | --- | --- |
| **Icons** | `components/ui/icons.tsx` | `{ className?: string; title?: string }` | ~28 inline stroke SVGs (`Home`, `Bed`, `Calendar`, `Grid`, `Users`, `Settings`, `History`, `FileText`, `Menu`, `X`, `Plus`, `Search`, `ChevronDown`, `ChevronRight`, `CheckCircle`, `AlertTriangle`, `XCircle`, `Info`, `ShieldCheck`, `Sparkles`, `Clock`, `Brush`, `LogOut`, `Wrench`, `Ban`, `Archive`, `Printer`, `Copy`, `Lock`, `Building`). `aria-hidden` unless `title` given. |
| **Button** | `components/ui/button.tsx` | `variant?: "primary" \| "secondary" \| "ghost" \| "danger"`, `size?: "sm" \| "md" \| "lg"`, `loading?: boolean`, `fullWidth?: boolean`, `leftIcon?: ReactNode`, native `<button>` props (plus `buttonClasses()` helper for `<Link>`) | `min-h-11` on `md`/`lg` (`min-h-10` allowed only in dense table headers if ≥44 px tap wrapper exists — prefer `min-h-11` everywhere). Disabled `opacity-60 cursor-not-allowed`. `loading` shows subtle CSS spinner + keeps button width stable. `primary` = accent teal; `danger` = `#B91C1C`. |
| **Input** | `components/ui/input.tsx` | `label: string`, `id: string`, `error?: string`, `hint?: string`, `required?: boolean`, `srOnlyLabel?: boolean`, native `<input>` props | Renders `<label>` + `<input>` + helper + `role="alert"` error. Automatic `aria-invalid`, `aria-describedby`, `min-h-11`, `text-base sm:text-sm`. |
| **Select** | `components/ui/select.tsx` | `label: string`, `id: string`, `error?: string`, `hint?: string`, `required?: boolean`, `children`, native `<select>` props | Consistent chevron styling (`appearance-none` + inline `ChevronDown` or native arrow for max old-browser reliability — **use styled native `<select>`** so budget Android picker works natively!). |
| **Textarea** | `components/ui/textarea.tsx` | `label: string`, `id: string`, `error?: string`, `hint?: string`, `rows?: number`, native `<textarea>` props | `min-h-24`, `resize-y`, identical label/error/focus contract. |
| **Badge** | `components/ui/badge.tsx` | `tone: "neutral" \| "accent" \| "success" \| "info" \| "warning" \| "danger" \| RoomStatus \| RoomOccupancyState \| "out_of_service" \| "out_of_order" \| "retired"`, `icon?: ReactNode`, `children: ReactNode` | Always renders icon (default per room/occupancy/block tone) + concise text label. `whitespace-nowrap`. |
| **Card** | `components/ui/card.tsx` | `padding?: "none" \| "sm" \| "md"`, `header?: ReactNode`, `title?: string`, `description?: string`, `actions?: ReactNode`, `footer?: ReactNode`, `tone?: "default" \| "warning" \| "danger"`, `className?`, `children` | `rounded-xl border border-border bg-surface`. Hairline border divider under header/above footer. |
| **Table** | `components/ui/table.tsx` | Generic `DataTable<T>`: `columns: Array<{ key: string; header: string; align?: "left" \| "right"; className?: string; render: (row: T) => ReactNode }>`, `rows: T[]`, `rowKey: (row: T) => string`, `renderMobileCard: (row: T) => ReactNode`, `emptyState?: ReactNode`, `caption?: string` | Renders semantic `<table>` at `md:` (`≥768px`) and **stacked accessible cards** below `768 px` via `renderMobileCard` (never hides data or forces tiny pinched zoom on Android!). Sticky grey header (`bg-surface-muted`), `tabular-nums` for right-aligned money/number columns. |
| **Tabs** | `components/ui/tabs.tsx` | `items: Array<{ id: string; label: string; href?: string; count?: number; icon?: ReactNode }>`, `activeId: string`, `onChange?: (id: string) => void`, `ariaLabel: string` | Supports both `<Link>` URL tabs (server-filtered views like `/reservations`) and stateful client tabs. `min-h-11`, horizontal scroll strip with zero wrapping on 390 px phones, teal bottom border on active tab, `aria-current="page"` or `aria-selected`. |
| **Dialog** | `components/ui/dialog.tsx` | `open: boolean`, `onClose: () => void`, `title: string`, `description?: string`, `size?: "sm" \| "md" \| "lg"`, `footer?: ReactNode`, `children` | Uses native `<dialog>` or lightweight fixed portal with Escape-to-close, focus trap/return, `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, scroll lock, `print:hidden`. Replaces ad-hoc inline confirmation panels for destructive actions (cancel reservation, void charge/invoice, deactivate property). |
| **Alert** | `components/ui/alert.tsx` | `tone: "info" \| "success" \| "warning" \| "danger"`, `title?: string`, `children`, `actions?: ReactNode`, `live?: "polite" \| "assertive"` | Auto-renders matching icon, `role="alert"` for `danger`/`warning` (`role="status"` otherwise), soft semantic tint + dark AA text. |
| **EmptyState** | `components/ui/empty-state.tsx` | `icon?: ReactNode`, `title: string`, `description: string`, `action?: ReactNode` | Centred calm prompt with icon circle, short copy, and optional primary CTA button. |
| **PageHeader** | `components/ui/page-header.tsx` | `eyebrow?: string`, `title: string`, `description?: string`, `backHref?: string`, `backLabel?: string`, `badges?: ReactNode`, `actions?: ReactNode` | Replaces all 10 copy-pasted `<header>` blocks! Clean responsive stack on mobile, side-by-side title + action buttons on desktop. `print:hidden` option for register/invoice screens. |
| **StatCard** | `components/ui/stat-card.tsx` | `label: string`, `value: string \| number`, `hint?: string`, `icon?: ReactNode`, `tone?: "default" \| "accent" \| "warning" \| "danger"`, `href?: string` | Dashboard & rooms KPI tile. Optional link turns the entire tile into an accessible click/tap target (`min-h-24`) with subtle border hover. `tabular-nums`. |

---

## 4. App Shell (`components/layout/*`)

Shared persistent shell wrapped around every authenticated operational route (`/dashboard`, `/rooms`, `/rooms/types`, `/reservations`, `/reservations/new`, `/reservations/[id]`, `/reservations/availability`, `/staff`, `/settings`, `/audit-logs`).

- **Excluded from shell:** `/auth/*`, `/invite/[token]` (keep crisp focused card), `/onboarding` (minimal top bar with brand + sign out), and `/design-preview` (uses its own preview frame).
- **Print behaviour:** Entire sidebar, mobile top bar, and mobile drawer carry `print:hidden`. `/reservations/register` renders only its print root on paper (`A4 landscape`), with the screen toolbar reusing `PageHeader` inside `print:hidden`.

### 4.1 Desktop layout (`lg:` / ≥ 1024 px)
- Fixed left sidebar (`w-60`, `240px`), white surface (`bg-surface border-r border-border`), full viewport height, `print:hidden`:
  1. **Brand header:** small inline SVG crest + `Hotel HMS` wordmark + active org name (truncated cleanly).
  2. **Property / Org Switcher:** compact dropdown card backed by the **existing `switchTenantAction`** (unchanged!). Shows active property name + `CODE · TZ · INR`; single property displays read-only label cleanly (no useless button). If org/property count > 1, submits directly via form (`Switch` button or clean inline submit — keep explicit accessible `Switch` button so it works even with slow networks / JS lag!).
  3. **Role-aware navigation groups** (links hidden strictly using the *existing* permission helpers in `lib/*/permissions.ts` — never duplicating rules):

| Group | Nav item | Route | Icon | Visible when (existing helper) |
| --- | --- | --- | --- | --- |
| Operations | Dashboard | `/dashboard` | `Home` | All authenticated members |
| Operations | Rooms | `/rooms` | `Bed` | All authenticated members (housekeeping sees cleaning board only) |
| Operations | Reservations | `/reservations` | `Calendar` | `canViewReservationsPage(role)` (hidden for housekeeping) |
| Operations | Availability | `/reservations/availability` | `Grid` | `canViewReservationsPage(role)` (hidden for housekeeping) |
| Operations | Daily Register | `/reservations/register` | `FileText` | `canViewDailyRegister(role)` (hidden for housekeeping & accounting) |
| Setup | Room Types | `/rooms/types` | `Layers` | `canViewRoomTypesPage(role)` (hidden for housekeeping) |
| Setup | Staff & Invites | `/staff` | `Users` | `canViewStaffPage(role)` (owner, org_admin, property_manager only) |
| Setup | Settings | `/settings` | `Settings` | `canViewSettingsPage(role)` (owner, org_admin, property_manager only) |
| Setup | Audit Logs | `/audit-logs` | `History` | `canViewAuditLogsPage(role)` (owner, org_admin, property_manager only) |
| *(Future 3a)* | *Invoices & Billing* | *(not built yet — do not add dead link!)* | `Receipt` | *Hidden until Phase 3a screens exist* |

  4. **Sidebar footer:** current user email, role `Badge`, `New organization` link (`/onboarding`), and `Sign out` form button (`signOutAction`, `min-h-11`).
- **Active nav state:** `pathname === href` (or nested match for `/reservations/[id]` → Reservations, excluding sibling routes `/reservations/availability` & `/reservations/register`!). Styled with `bg-accent-soft text-accent font-semibold border-l-[3px] border-accent` + `aria-current="page"`.
- **Main content area:** `flex-1 min-w-0 bg-canvas` with `max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6`.

### 4.2 Mobile & Tablet layout (`< 1024 px`)
- Compact sticky top bar (`h-14` / 56 px, `bg-surface border-b border-border`, `print:hidden`):
  - Left: Menu button (`44×44 px`, `aria-label="Open menu"`, `aria-expanded={open}`).
  - Centre: Active property name + concise current page title.
  - Right: Primary quick action when applicable (e.g. `+ New` icon link to `/reservations/new` for front_desk/managers on reservation pages, or compact role pill).
- Slide-over drawer (`<div role="dialog" aria-modal="true">`, CSS `transform` only — no heavy JS library): contains exact same property switcher, role-aware nav groups, and user footer; closes on Escape, backdrop tap, or route click.
- **No-active-property banner:** If `activeProperty === null` (e.g. user's only property is deactivated), render a clear warning `Alert` right above page content explaining next steps.

### 4.3 Layout ASCII sketch

```text
Desktop (1280px)                                   Mobile (390px)
+------------------+-----------------------------+ +-----------------------------+
| [H] Hotel HMS    | PageHeader     [+ New Res]  | | [=] Sample Hotel     [+New] |
| [Org / Prop v]   |-----------------------------+ +-----------------------------+
|                  | [Stat] [Stat] [Stat] [Stat] | | PageHeader                  |
| OPERATIONS       |-----------------------------+ | [Stat]  [Stat]              |
| | Dashboard      | Main content card / Table   | | [Stat]  [Stat]              |
|   Rooms          |                             | |-----------------------------|
|   Reservations   |                             | | Stacked mobile row card     |
|   Availability   |                             | | Stacked mobile row card     |
|   Daily Register |                             | +-----------------------------+
| SETUP            |
|   Room Types     |   (All nav + topbar have print:hidden)
|   Staff          |
|   Settings       |
|   Audit Logs     |
|------------------|
| user@hotel.test  |
| [Owner] Sign out |
+------------------+-----------------------------+
```

---

## 5. Page-by-Page Redesign Notes

1. **Dashboard (`/dashboard`)** — *Owner & desk at a glance (no fake data, no DB migration required):*
   - Top row of 4 clickable `StatCard`s (derived cleanly from existing read queries scoped by `org_id`/`property_id` & property timezone):
     - **Today's Arrivals** (links to `/reservations?view=arrivals`) — hidden for housekeeping.
     - **Today's Departures** (links to `/reservations?view=departures`) — hidden for housekeeping.
     - **Occupied / Total Rooms** (from `list_room_occupancy` — safe for all 6 roles, zero guest data!).
     - **Dirty / Cleaning Rooms** (from `rooms.status` — links straight to `/rooms?status=dirty` for housekeeping & managers!).
   - Second row: compact alert strip when **overdue stays** or **active out-of-order blocks** exist (`Alert tone="warning"` / `"danger"` linking straight to filtered views — hidden if zero!).
   - Housekeeping sees a streamlined cleaning-first dashboard: Dirty / Cleaning / Cleaned counts + `"Open cleaning board"` primary button.
   - Lower compact card: Property info (`code · timezone · currency`) + role-verified quick links for actions not in the main stats (e.g., `+ New reservation`, `Daily register`, `Availability grid`).
   - *Note:* Reuses existing `rooms`, `reservations`, and `list_room_occupancy` reads — **zero new RPCs or migrations needed**. If an org has zero rooms/bookings yet, show a clean onboarding checklist card (`EmptyState` pointing to Room Types → Rooms → New Reservation).

2. **Rooms Board (`/rooms`) & Room Types (`/rooms/types`)**:
   - `/rooms`: Compact status-count filter bar (`All`, `Dirty`, `Cleaning`, `Cleaned`, `Inspected`, `Available`, `Blocked`, `Retired`) with horizontal scroll on mobile.
   - Each room card uses a clear **3-band visual hierarchy**: (1) Room number (`text-xl font-semibold tabular-nums`) + floor/wing + primary cleaning `Badge` (icon + text); (2) Separate Occupancy `Badge` + any `Out of service` / `Out of order` block `Badge` (never merged into cleaning status!); (3) Big `min-h-11` role-allowed next-step transition button(s) (`Start cleaning`, `Mark cleaned`, `Mark inspected`, `Mark available`), plus History/Block/Edit controls neatly grouped behind compact secondary buttons or a `Dialog`.
   - Split the huge `1,578`-line `rooms-board.tsx` into focused presentational sub-components (`room-card.tsx`, `room-dialogs.tsx`, `room-filters.tsx`) **without changing any Server Action or logic**.
   - `/rooms/types`: Clean `DataTable` / card grid separating Commercial Rates (`₹ / 24h`, extra adult/child in `tabular-nums`) from Occupancy Limits and Amenities pills. Create/Edit slides into a clean `Dialog` (or collapsible `Card`) instead of cluttering the top of the page.

3. **Reservations List (`/reservations`)**:
   - `PageHeader` with primary `+ New reservation` button (teal) and secondary `Daily register` / `Availability` links.
   - Horizontal scrollable `Tabs` for `Today`, `Arrivals`, `Departures`, `In-house`, `Upcoming`, `Reserved`, `Closed` with live counts.
   - Clean search bar (parameterised server search untouched) with inline `Search` icon and `Clear` link.
   - `DataTable`: Desktop columns = `Code / Source`, `Guest`, `Rooms`, `Stay window (12h TZ)`, `Status`, `Total (before tax)`, `Action`. Mobile cards show Guest + Code + Status/Overdue badge prominently on row 1, rooms + dates on row 2, `Check in` / `View` button (`min-h-11`) on row 3.
   - Overdue stays get a crisp red `AlertTriangle` badge + subtle left border accent (`border-l-4 border-red-600`).

4. **New Reservation Flow (`/reservations/new`) — Guided 4-Step Stepper**:
   - Break the `1,149`-line vertical wall into **4 visual steps** inside ONE client component (all state stays mounted so **idempotency keys are still generated once per mount**, and every existing Server Action remains untouched!):
     - **Step 1 — Stay timing & source:** Phone vs Walk-in segmented control (`min-h-11`), arrival date/time, days counter (`-` / `+` buttons + number input), live computed check-out preview banner in property timezone (`12-hour AM/PM`), optional `"Reserve and check in now"` walk-in card.
     - **Step 2 — Guest:** Mobile lookup (`+91` normalization untouched) returning clickable guest match cards; clean `"Create new guest"` toggle/card with clear `"Last 4 characters only — never type the full ID number"` notice.
     - **Step 3 — Rooms & occupants:** Available rooms grouped by room type (only from `list_available_rooms`), selectable cards with per-room rate (`tabular-nums`, `"before tax"` label), adults/children steppers, and walk-in primary ID fields when checking in immediately.
     - **Step 4 — Review & confirm:** Clean summary card of timing, guest, rooms, itemized pre-tax total, and single primary submit button with loading state.
   - **Mobile sticky footer bar:** On `< 1024px`, shows running pre-tax total + `Back` / `Next` (or `Confirm booking`) button (`min-h-11`), staying clear of form errors.
   - Users can jump back to any completed step with one tap without losing inputs or idempotency keys.

5. **Reservation Detail (`/reservations/[id]`)**:
   - `PageHeader` with reservation code (`font-mono`), status `Badge`, overdue `Alert` if applicable, and primary contextual CTA (`Check in` / `Check out` / `Cancel`).
   - Summary strip comparing **Planned vs Actual** times side by side (`Planned arrival → departure` | `Actual check-in → due out / check-out` + overstay preview).
   - Clean `Tabs` (or anchored sections on wide desktop): `Overview & Rooms`, `Check-in / Stay Guests` (hidden & unfetched for accounting!), `Notes`, `History` (vertical timeline with icons & UTC→TZ 12h timestamps), and a clean reserved slot for Phase 3a `Folio & Billing` (do **not** render dead buttons or fake figures!).
   - Cancel, No-show, and Check-out confirmations use the shared `Dialog` component with required reason validation inline.

6. **Availability Grid (`/reservations/availability`)**:
   - Clean toolbar `Card` (`← Prev`, `Today`, `Next →` + `7d / 14d` segmented toggle).
   - Legend with **both colour AND icon/symbol**: Free (`✓`), Reserved (`●`), Blocked (`✕`) — readable in grayscale!
   - Matrix table stays horizontally scrollable with a crisp **sticky left room column** (`Room #` + type code, `min-w-28`), `min-h-11` tappable cells (`44px` tall on touch screens), strong vertical divider on `Today` column, and clear subtle shading on weekend columns.

7. **Daily Guest Register (`/reservations/register`)**:
   - Screen toolbar (`print:hidden`) uses `PageHeader`, date picker, `Print A4 landscape` primary button with `Printer` icon.
   - Paper output keeps `register-print.css` intact (`@page a4-landscape`, crisp thin black/grey borders, high-contrast black text, `"ID missing"` markers, statutory disclaimer footer preserved verbatim).

8. **Staff & Invitations (`/staff`)**:
   - `PageHeader` with `"Invite staff"` primary button (toggles clean form `Card` or opens `Dialog`).
   - One-time raw invite link callout uses `Alert tone="warning"` + monospace read-only box + `min-h-11` `Copy link` button (`Copied!` state with check icon).
   - `Tabs`: `Active & Inactive Staff` | `Pending Invitations` (with live counts).
   - `DataTable` with mobile card fallback; self-row shows `"You"` pill and disabled controls with clear helper tooltip text. Deactivate/Revoke uses `Dialog`.

9. **Settings (`/settings`)**:
   - Grouped into clear navigable `Card` sections (or `Tabs` on desktop):
     - `Property Profile` (name, address, phone, email + read-only `code`, `timezone`, `currency_code` with `Lock` icon + short explanation).
     - `Hotel & Stay Settings` (legal name, GSTIN with `"Format check only, not verified against the GST portal."` helper, check-in/out times, prefixes with amber warning on edit, date format, rolling-24h stay policy, turnaround minutes, early-checkout toggle).
     - `Danger Zone` (`border-red-200`, clearly separated at bottom; owner/org_admin only) for property deactivate/reactivate via `Dialog`.
   - Clean `"Last updated by <name> at <time in TZ>"` meta line at top of settings card.
   - Future Phase 3a Tax Rules card slots cleanly under a `Tax Rules` tab when approved (no placeholder buttons today).

10. **Audit Logs (`/audit-logs`)**:
    - Compact collapsible filter `Card` (on mobile starts neatly collapsed behind a `"Filters (N active)"` toggle so rows are immediately visible!). Timezone label stays visible for org-wide viewers.
    - `DataTable` with compact metadata preview (`max 2 lines` in table cell + `"View details"` button opening a clean `Dialog` showing formatted escaped JSON — easier to read than stretching table rows!). Never uses `dangerouslySetInnerHTML`.
    - Clean `Previous` / `Next` pagination footer (`min-h-11`).

11. **Auth, Invite & Onboarding Pages**:
    - `/auth/*` layout upgrades from a plain box to a calm split/centred hospitality auth card: subtle inline crest + `Hotel HMS` title + one-line description above the form, crisp spacing, AA errors, `min-h-11` buttons, and inline `"Resend confirmation"` card styled with `Alert tone="warning"`.
    - `/invite/[token]` keeps identical security headers (`Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex`) and gets `min-h-11` Accept button + crisp email confirmation callout.
    - `/onboarding` becomes a calm 2-group card (`1. Organization details`, `2. First property details`) explaining that `code`, `timezone`, and `currency` lock after creation.
    - `RestrictedNoticeCard` gets a `Lock` icon badge and `min-h-11` buttons.

---

## 6. Dev-Only `/design-preview` Route

**Purpose:** Review every shared component and key layout visually at **390 px** and **1280 px** without needing Supabase data or logging in.

- **Location:** `app/design-preview/page.tsx` + `components/design-preview/preview-client.tsx` + `components/design-preview/mock-data.ts`.
- **Hard production guard:**
  - First line of the Server Component page:
    ```ts
    if (process.env.NODE_ENV === "production") {
      notFound();
    }
    ```
  - Also export `robots: { index: false, follow: false }` metadata.
  - Keep `/design-preview` **out of** `PROTECTED_PREFIXES` in `proxy.ts`, **out of** the app sidebar/nav, and **out of** `sanitizeNextPath` (no auth, no DB queries, zero imports of Supabase clients!).
  - Notice: in Next.js 16, `next build` runs in `production` mode, so `/design-preview` automatically returns **404** in production builds while remaining live under `npm run dev`! (Double-check with `curl` against `next start` during verification.)
- **Clear mock-data banner:** Persistent top `Alert tone="info"` stating: *"Design preview — Sample Hotel mock data only (no real guest or hotel data)."* (Complies with `AGENTS.md` honesty rule.)
- **Contents shown:**
  1. **Color & typography swatches** (neutrals, teal accent, semantic alerts, all 5 cleaning statuses + 5 occupancy states + 2 blocks + retired).
  2. **Component gallery** (all 13 shared components in every variant/state: disabled, loading, error, empty, with icon, interactive `Dialog` demo, interactive `Tabs` demo, `DataTable` desktop + 390 px card preview).
  3. **Key layout previews** (tabs inside preview):
     - App Shell + Owner Dashboard (with sample Arrivals / Departures / Occupancy / Dirty counts + overdue alert)
     - Rooms Board (sample rooms across every status + block badge + housekeeping view)
     - Reservations List (sample rows including overdue + mobile card fallback)
     - New Reservation 4-step stepper (interactive step switch)
     - Auth Sign-In card
- **Viewport checking:** Built-in toggle button inside the preview toolbar (`Full (1280px)` / `Phone (390px)`) that constrains a preview container to `max-w-[390px]` (for quick desktop inspection), **plus** real viewport captures at `390×844` and `1280×800` in headless Firefox for genuine media-query verification.

---

## 7. Four-Slice Implementation & Verification Plan

| Slice | Scope | Files touched / added | Verification gate |
| --- | --- | --- | --- |
| **U1 — Foundation, Shell & Auth** | Update `app/globals.css` (Tailwind v4 `@theme` tokens, remove dark-mode flip & Arial override, print-safe rules). Remove `next/font/google` from `app/layout.tsx` (system font stack). Build `components/ui/*` (13 components + `icons.tsx`). Build `components/layout/app-shell.tsx` + `property-switcher.tsx`. Build dev-only `/design-preview`. Restyle `/auth/*`, `/invite/[token]`, `/onboarding`, `RestrictedNoticeCard`. | `app/globals.css`, `app/layout.tsx`, `components/ui/*`, `components/layout/*`, `app/design-preview/*`, `components/design-preview/*`, `app/auth/layout.tsx`, `components/auth/*`, `components/invite/*`, `components/onboarding/*` | `typecheck`, `lint`, `npm test`, `npm run build` (must succeed offline!), confirm `/design-preview` returns **404** in `next start`, capture **390 px & 1280 px** screenshots of `/design-preview` in `next dev` using `/usr/bin/firefox --headless` (already installed). |
| **U2 — Dashboard & Rooms** | Redesign `/dashboard` with role-aware KPI `StatCard`s (real queries, zero new DB RPCs), overdue/block alerts, and housekeeping view. Wrap `/rooms` and `/rooms/types` in `AppShell`; split `rooms-board.tsx` into readable sub-components with 3-band room cards and `Dialog` modals; restyle `room-types-manager.tsx`. | `app/dashboard/page.tsx`, `app/rooms/page.tsx`, `app/rooms/types/page.tsx`, `components/rooms/*` | `typecheck`, `lint`, `npm test`, `npm run build`; verify dashboard & rooms layouts in `/design-preview` at 390 px & 1280 px; manual spot-check on `hms-dev` for owner + housekeeping roles. |
| **U3 — Reservations & Print Register** | Wrap all `/reservations/*` routes in `AppShell` (`print:hidden`). Redesign `/reservations` (`Tabs` + `DataTable`), `/reservations/new` (4-step stepper keeping single-mount idempotency keys!), `/reservations/[id]` (planned vs actual + tabs + dialogs), `/reservations/availability` (icon+colour legend + 44 px sticky matrix), and `/reservations/register` screen toolbar (keep `register-print.css` intact!). | `app/reservations/**/page.tsx`, `components/reservations/*` | `typecheck`, `lint`, `npm test`, `npm run build`; verify A4 landscape print preview of `/reservations/register` shows **zero sidebar/topbar**; screenshots of `/design-preview` reservation views at 390 px & 1280 px; confirm two-tab/double-tap idempotency & Back button behavior unchanged. |
| **U4 — Admin & Future Billing Patterns** | Wrap `/staff`, `/settings`, `/audit-logs` in `AppShell`. Redesign `staff-management.tsx` (tabs + `DataTable` + copy alert + dialogs), `settings-forms.tsx` (grouped sections + danger zone + lock icons), `audit-log-viewer.tsx` (collapsible mobile filters + JSON modal). Document/preview reusable Phase 3a billing templates inside `/design-preview` only (Payments/Folio panel, Tax Rules table, A4 portrait Invoice/Credit Note print layout) — real Phase 3a screens wait for separate approval. | `app/staff/page.tsx`, `app/settings/page.tsx`, `app/audit-logs/page.tsx`, `components/staff/*`, `components/settings/*`, `components/audit/*`, `components/design-preview/*` | `typecheck`, `lint`, `npm test`, `npm run build`; screenshots of `/design-preview` admin & invoice print mock at 390 px & 1280 px; full manual checklist for all 6 roles on `hms-dev` + A4 print test. |

### Headless browser note (no install needed)
- Checked on this laptop: **`/usr/bin/firefox` is already installed** (no Chromium/Chrome/wkhtmltopdf).
- Capture `/design-preview` screenshots sequentially (one command at a time to respect 4 GB RAM, ask user to close heavy tabs first):
  - `firefox --headless --window-size=390,844 --screenshot=... http://localhost:3000/design-preview`
  - `firefox --headless --window-size=1280,800 --screenshot=... http://localhost:3000/design-preview`
- **Do not install Playwright/Chromium** during this UI redesign.

---

## 8. Risks & How to Avoid Them

| Risk | Impact | Mitigation |
| --- | --- | --- |
| **Accidental logic/action regression** while restyling large files (`rooms-board.tsx` 1,578 L, `new-reservation-form.tsx` 1,149 L) | Broken form submission, lost idempotency key, wrong field `name=` | Keep every `action`, `useActionState`, `name=` attribute, hidden input, and permission check verbatim. Move only JSX/markup into `components/ui/*` and sub-components; never alter `app/**/actions.ts` or `lib/**`. Run `npm test` after every slice. |
| **Print layout breakage** on `/reservations/register` (and future invoices) | Sidebar, nav bar, or grey/dark fills wasted on paper | Apply `print:hidden` on sidebar, mobile header, drawer, and toolbars. Keep light theme only (zero dark backgrounds). Re-verify A4 landscape PDF/print preview in Slice U3 before finishing. |
| **Long tables unreadable on 390 px Android phones** | Clipped columns, horizontal page scroll, tiny tap targets | Every data table uses `DataTable` with a mandatory `renderMobileCard` fallback below `768 px`. Only the time-by-room availability matrix keeps deliberate horizontal scroll with a sticky left room column. Enforce `min-h-11` (44 px) on every button/link/cell. |
| **Idempotency key reset** when splitting `/reservations/new` into steps | Double-tap creates duplicate booking | Render all 4 steps inside ONE mounted `NewReservationForm` client component (toggle visibility via CSS/state, keeping `useState(() => crypto.randomUUID())` at the root — never unmount step state or regenerate keys on Next/Back!). |
| **Next.js 16 `cacheComponents: true` / prerender errors** | `next dev` throws blocking-route errors even if `next build` passes | Read `node_modules/next/dist/docs/` before editing layouts; keep `getTenantContext()` / `cookies()` inside `<Suspense>` boundaries; keep `/design-preview` pure mock data with zero `Date.now()`/cookies during prerender. |
| **Hydration mismatches** | React errors on Android / desktop browsers | Avoid runtime `Intl` list generation, `Date.now()`, or browser-only window widths during SSR render; use pure CSS responsive breakpoints (`md:`, `lg:`). |
| **`/design-preview` accidentally exposed in production** | Unauthenticated mock route visible to real users | Guard with `if (process.env.NODE_ENV === "production") notFound();`, add `noindex`, exclude from nav & `proxy.ts`, and verify **404** against `next start` in Slice U1. |
| **4 GB RAM laptop slowdown / OOM** | Slow builds or crashed browser | Zero heavy UI/icon/animation dependencies, remove `next/font/google`, keep Server Components as default, run headless Firefox screenshots one viewport at a time. |
| **Dashboard slowness or role data leak** | Housekeeping sees guest data or page feels sluggish | Reuse existing RLS-scoped reads (`list_room_occupancy` returns zero guest data for housekeeping/accounting!). Never pass guest counts/names to housekeeping. Wrap non-critical dashboard summary cards cleanly in server loaders. |
| **Colour-only status reliance** | Hard to read for colour-blind staff or B&W printouts | Every status badge and availability cell pairs **icon/symbol + text label + bordered colour tint** with WCAG AA contrast. |

---

## Ready for Review

Please confirm:
1. Accent colour choice (**deep teal `#0F766E`**) and light-only theme.
2. Inline SVG icons (`components/ui/icons.tsx`, zero new installs) over adding `lucide-react`.
3. Building in **U1 → U2 → U3 → U4** order, starting with **Slice U1** once you give the OK.
