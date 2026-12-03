# Panam — Complete Product Experience Redesign

**Status:** design proposal only  
**Scope:** UX, information architecture, visual direction, reusable components, responsive strategy, implementation sequencing  
**No application code changes in this task. Stop for owner approval before implementation.**

---

## 1. Executive recommendation

Panam already has broad, real financial functionality. The largest product opportunity is not adding features; it is presenting the existing system as one coherent personal-finance experience.

Recommend **Direction A — Calm Precision**:

- a small, stable application shell;
- one restrained visual hierarchy rather than a collection of independently styled forms;
- **Overview**, **Transactions**, **Accounts**, **Investments**, and **Analyze** as primary destinations;
- **Credit cards**, **Commitments**, **Connected data**, and **Backup & data health** as clearly discoverable secondary destinations;
- compact financial summaries with tabular numerals and unambiguous signs;
- contextual detail rather than navigation for every small action;
- a global Add Transaction command;
- progressive disclosure for advanced transaction, card, loan, recurring, lending, investment, backup, and integration options;
- the same information hierarchy on desktop, tablet, and mobile, with platform-appropriate density.

Do **not** rename Panam, replace shadcn/Tailwind/Lucide, remove any route or capability, alter financial rules, or turn the redesign into a new product. Do not finalize colors, typography, or branding without owner approval.

**Recommended first implementation milestone, after approval:** application shell + **Overview** + **Transactions** + **Add Transaction**, preserving existing routes, data, app lock, offline PWA, and financial behavior. See §9.

---

## 2. Evidence policy and current-state audit

### 2.1 What was inspected

This proposal is based on a read-only audit of the checked-out repository, including:

- `src/app/`, especially `src/app/layout.tsx`, `src/app/(app)/`, and `src/app/login/page.tsx`;
- `src/components/layout/app-shell.tsx`, `nav.ts`, `app-lock.tsx`, `theme-toggle.tsx`, `wordmark.tsx`;
- `src/components/placeholder-page.tsx` and `reference-placeholder.tsx`;
- Today, Flow, transaction creation/edit/detail, accounts, credit cards, EMI, recurring, loans, lending, investments, Analyze, Replay, Outlook, settings, profile, backup, data health, Google/Drive/Gmail screens, and their forms;
- `src/app/globals.css`, current shadcn/ui primitives, Lucide usage, Recharts usage, responsive breakpoints, active/hover/focus styling, loading/empty/error/success patterns;
- `src/domain/models/entities.ts` and transaction types;
- `docs/13-functional-feature-checklist.md`, especially its 424-item scope, actual statuses, persistence gates, and known limitations;
- current active roadmap/deployment constraints.

A Chromium shell check was attempted against a running app. The shell/navigation rendered; local initialization was still shown as **“Opening Panam…”** in that check. No screenshot-based visual certification, accessibility audit, or responsive acceptance claim is made. Findings below distinguish **Observed** facts from **Hypothesis**. Competitor references inform principles only; no competitor screenshots or code were inspected.

### 2.2 Constraints retained

- No application code changes, financial-rule changes, database schema/persistence changes, data migration, or backup-format change in this proposal.
- No new novel product features. Simplification must not remove or conceal existing functionality.
- No unverified feature is marked complete. The active checklist remains **424 items with actual statuses unchanged**.
- No original iOS access; no Yours access or integration; no Gmail/Upstox live testing; no new cloud infrastructure.
- No Supabase, trusted cloud session, cloud database, or synchronization in this design task; current optional Google identity remains distinct from Drive/Gmail authorization. Real cloud work remains a separately approved later architecture.
- Preserve local-first IndexedDB behavior, offline PWA, backup/restore, app lock, existing static Next.js export, existing Vercel deployment, no custom domain, no product renaming/rebranding, and no remote push.
- Preserve `docs/13-functional-feature-checklist.md`, `docs/07-risks-and-issues.md`, `docs/14-known-issues.md`, D-01…D-35, D-09 corrections, and all known infrastructure conflicts; do not silently repair them in a UI redesign.
- Do not introduce a mandatory account. Local **Continue without an account** remains available; optional local Google profile is not cloud authorization or multi-user isolation.

### 2.3 Directly observed current state

| Area | Observed in repository / browser | Product implication |
|---|---|---|
| **Route structure** | Next.js App Router static export; login plus app routes; full-page `/new`, `/edit`, detail, settings, replay, outlook, backup, health, and integration screens; static query-parameter references. | A shell redesign must preserve every route and unknown/invalid/missing record behavior. |
| **Current primary nav** | `primaryNav` has **Today, Flow, Analyze, Investments**; Add is separate. Desktop expanded sidebar uses `md` tablet rail + `lg` expanded layout; mobile has five-slot bottom nav with centered Add. | Primary navigation is already compact, but investments/analytics are elevated above core money management and secondary destinations are separated. |
| **Current secondary nav** | **Accounts, Recurring, Loans, Lending, Replay, Outlook, Profile, Settings** in “More.” | Credit cards `/cards`, EMI `/emi`, Backup `/backup`, Data health `/health`, Gmail/connected-data routes, and current integration panels are not consistently represented in sidebar navigation. |
| **Credit cards / EMI** | `/cards`, `/cards/detail`, payment, EMI creation; `/emi`, `/emi/detail`, `/emi/detail/edit`. | These are real features, not necessarily separate top-level products; grouping can improve discoverability without changing routes. |
| **Header** | Persistent app name/current-section title, Settings, ThemeToggle; current matching relies on nav items. | Unknown sections and deep detail routes can reduce contextual clarity. |
| **Overview — Today** | Real accounts, transactions, recurring, cards, EMIs, loans, investments, lending data; configurable sections; hide/move up/move down; custom/salary/monthly periods; privacy; Add transaction; separate Profile/Settings/Sections links; extra Investments section outside section management. | Strong feature coverage, but visually dense, repetitive, and text-heavy; section controls compete with content; several small buttons; no obvious single financial takeaway. |
| **Overview insights** | Net worth, total non-card, card due, income/expense/net, refunds, 7-day comparison, month-end commitments, safe-to-spend, salary/month/custom period, spending/categories, accounts, lending, recurring, loans, replay, dues, investments. | Information is available; hierarchy and grouping can reduce scanning. No metric should be removed. |
| **Transactions — Flow** | Day grouping; source/type/account/category/merchant filters; notes/UPI/merchant token search; date range; sorting; page size; pagination; Add; full-page search route; detail/edit; safe actions. | Filter toolbar and page actions dominate; advanced filters are always visible; context is not retained in a side panel. |
| **Add/Edit Transaction** | Nine actual transaction types: income, expense, self-transfer, refund, cash withdrawal, interest, dividend, tax & fee, adjustment. Full-page form; signed adjustment; source/account logic; someone-else-paid; payment methods; merchant/UPI suggestions; refund matching; splits (equal and explicit amount, locked shares, redistribution); note; preserved raw payment fields; saving/error states. | Essential fields and advanced fields share one long form. Required core can be clearer without dropping advanced fields. |
| **Form language** | Current forms mix human labels with internal terms such as `paymentMethodsRaw`, `additionalPaymentMethods`, `effectiveAmount`, `original + D-08`, `sum invariant`, `signed integer paise`, `knownUPIApps`, and raw backup/event terminology. | Internal precision can move to Advanced/help while keeping values editable and unchanged. |
| **Accounts** | bank, cash, wallet, credit-card types; balances; history; create/edit/delete-safe flows; credit-card details. | Account and card surfaces can share responsive list/detail patterns while preserving card-specific semantics. |
| **Credit cards** | statement/due/utilization/fee information; card payments; cash advance; optional source/fee/extra; settlement; safe reversal; EMI creation; raw safeguards. | Group card + EMI discovery; never simplify away payment reconstruction, reversal, fee, or accounting context. |
| **Recurring** | list/create/edit/delete/pause/resume; occurrence management; linked paid transaction behavior; detail/resume routes. | “Commitments” can link to recurring without changing lifecycle behavior. |
| **Loans + EMI** | loan CRUD; upfront monthly schedules; paid/unpaid; reversal; linked transactions; EMI equivalents. | Loans, EMI, and card EMI can share list/detail patterns while preserving distinct routes and rules. |
| **Lending** | people; per-person ledger; lending kinds; linked transactions; settlements; split-derived entries; safe reversal. | Group with commitments only as navigation; preserve person-centric workflow. |
| **Outlook + Replay** | `/future`, `/replay`; derived dues/outlook and completed-month replay. | Keep as distinct destinations, potentially under Analyze, without merging calculations. |
| **Investments** | create/edit/delete; investment types; lumpsum/SIP; occurrences; contribution/reversal; active/paused; current value only from confirmed match; holding; demat matching. | Use compact portfolio summary + detail; preserve confirmed-match and reversal semantics. |
| **Analyze** | periods; net worth; income/expense; spending; category trends; safe spend/burn; liquid; risk; commitments; cumulative; daily; heat map; Replay/Outlook links; Recharts. | Keep one aggregation engine; improve chart labeling/density, not metrics. |
| **Settings** | compact repetitive cards; salary; dashboard order/visibility; app lock; privacy; reminders; autopay; backup hour; email terms; UPI; categories; merchants; AI/provider placeholders; connected integrations. | Group settings by user intent; keep advanced options discoverable and preserve every setting. |
| **Backup / health** | local backup/restore; legacy/strict formats; Drive panel; `/health`; migration/integrity scans; no silent repair. | Give recovery a higher-information, calm layout; never hide data-loss warnings. |
| **Integrations** | current Google identity; Drive appdata; Gmail readonly; existing Gmail/PDF/email flows; existing Upstox read-only integration; no live verification performed. | One Connected data area can distinguish implemented, not configured, partial, blocked, and unverified states without implying success. |
| **App lock / identity** | local onboarding; optional Google profile; app lock separate; profile/settings surfaces. | Keep identity, Drive/Gmail permissions, and app lock visually and architecturally distinct. |
| **States** | app init loading/error/restoring; section loading/empty/error; saving; unknown invalid/missing references; privacy; offline/update; no mandatory empty-state hero everywhere. | Standardize state language and retry without hiding actual data-integrity limitations. |
| **Styling** | shadcn-compatible Card/Button; Tailwind; `.dark`; light/dark preference; monochrome-ish base tokens; `muted`; `destructive`; chart tokens; `.money` tabular numerals; current radius; `focus-visible`; no final brand system. | Establish a restrained semantic token layer and reusable patterns rather than per-screen styling. |
| **Keyboard** | No app-wide command palette, shortcut system, or global search shortcut found; app lock listens to keydown only for activity tracking. Native form keyboard behavior exists. | Proposed keyboard commands are additions to the design system, not claims about current behavior. |

### 2.4 Directly observed friction versus design hypotheses

#### Observed issues

1. **Primary nav omits several existing destinations**, especially credit cards and EMI; discoverability depends on links inside pages.
2. **Overview is a long stack of repetitive sections**, with equal visual weight, many small buttons, and inline editing controls for order/visibility.
3. **Flow has a dense permanent filter toolbar**, separate full-page Search, and full-page Add/Edit.
4. **Add Transaction is a single long 688-line form**, mixing essential information, optional details, splitting, payment-method preservation, and technical raw fields.
5. **Detail/edit is fragmented across many full-page routes**, increasing back-navigation and context loss; no unified contextual pattern is visible.
6. **Create/edit forms repeat layouts but do not share one evident responsive/form system.**
7. **Small actions use repeated `outline` buttons**, producing visual noise; hierarchy between primary, secondary, destructive, and quiet actions is not consistently expressed.
8. **Financial labels expose implementation details** alongside user-facing terms.
9. **Settings uses repeated nested bordered cards**, making a long page harder to scan.
10. **Today has `reloadKey = 0` and no observed retry action for its local data load**, despite an error state.
11. **Copy has stale/inconsistent wording in places**, e.g. profile text about profile photos/secrets versus current optional Google profile presentation and unrelated roadmap copy. Redesign copy needs verification against actual behavior.
12. **No app-wide search/command interaction is present.**

#### Design hypotheses requiring owner review

- Users will benefit from **Overview / Transactions / Accounts / Investments / Analyze** naming and a **More/Commitments** grouping.
- **Contextual detail** will reduce page transitions and preserve filters; it must not eliminate shareable static routes.
- **Progressive disclosure** will reduce form intimidation without hiding required functionality.
- **A quiet, dense premium system** will serve expert users better than large cards, gradients, and decorative chrome.
- **A global Add Transaction** will shorten the most frequent action.
- **A command palette** will improve keyboard workflows, but is not justified without usage evidence and should be implemented after core navigation.
- **Separate Overview section management** from content will make customization understandable; no removal of current controls is implied.
- Users may prefer plain-language metric labels with technical/accounting notes available on demand; no financial meaning should be changed.

---

## 3. Principles for the redesign

1. **Answer “What is happening with my money?” before showing controls.**
2. **Every number needs context:** period, account scope, currency, sign, exclusions, data quality, and last-known/source meaning where relevant.
3. **Primary action first; advanced action still accessible.**
4. **One visual hierarchy across all screens.** Cards are containers, not decoration.
5. **Simplify presentation, never semantics.** No dropping split fields, reversal paths, correction fields, raw compatibility, app lock, backup verification, or known warnings.
6. **Use progressive disclosure.** Advanced options appear inline when relevant, in a sheet, or under Advanced; never in a disconnected hidden feature.
7. **Preserve context.** Filters, selected record, scroll position, and return destination survive detail/edit where technically possible.
8. **Use stable layout.** No dense grid requires horizontal page scrolling; avoid layout shift and moving controls during loading.
9. **Design empty, loading, error, success, unknown, offline, restoring, and app-locked states deliberately.**
10. **Accessibility is not an after-state.** Keyboard, screen-reader, focus, contrast, zoom, reduced motion, touch target, safe-area, and non-color cues are baseline requirements.
11. **Responsive means reorganizing, not shrinking.** Mobile keeps essential information and actions; desktop uses space for comparison, not unnecessary width.
12. **Personal finance should feel calm and trustworthy.** No gamification, hype, dark patterns, hidden costs, or celebration that obscures correctness.
13. **Keep financial precision.** `money`/tabular numerals, INR, `Asia/Kolkata`, `LocalDate`, explicit signs, no silent approximation, no invented data.
14. **Do not make cloud features look complete.** Current local/offline behavior and integration status must remain honest.

---

## 4. Rethought information architecture

### 4.1 Organize around user goals, not database entities

The current domain entities remain unchanged underneath. Navigation and page composition should use user intent. Names below are proposed labels; **routes need not change in the first implementation.**

| User goal | Proposed destination | Current routes/capabilities retained |
|---|---|---|
| Understand current position | **Overview** | `/today`, dashboard settings, privacy, periods, dues, replay/outlook links |
| See and manage money movements | **Transactions** | `/flow`, `/flow/new`, `/flow/detail`, `/flow/search`, nine types, filters, pagination, splits, refunds, safe edit/delete |
| Manage where money is held | **Accounts** | `/accounts`, `/accounts/new`, `/accounts/detail`, `/accounts/detail/edit`, history, bank/cash/wallet |
| Manage credit obligations | **Credit Cards** | `/cards`, `/cards/detail`, `/cards/detail/payment`, `/cards/detail/emi/new`, `/emi`, `/emi/detail`, `/emi/detail/edit`, existing routes |
| See future obligations | **Commitments** (navigation grouping, not a new data model) | `/recurring`, `/recurring/new`, `/recurring/detail`, `/recurring/detail/edit`, `/recurring/detail/resume`, `/loans`, `/loans/new`, `/loans/detail`, `/loans/detail/edit`, `/emi`, `/future`, `/lending`, `/lending/detail`, `/lending/detail/settle`, entry routes |
| Manage people and shared expenses | **People & Lending** (subsection/link) | `/lending`, `/lending/detail`, `/lending/detail/entry/new`, `/lending/detail/entry/edit`, `/lending/detail/settle`, split-derived entries |
| Manage portfolio | **Investments** | `/investments`, `/investments/new`, `/investments/detail`, `/investments/detail/edit`, `/investments/detail/holding`, occurrences, contribution/reversal, `/email/demat`, `/email/demat/match` |
| Understand trends | **Analyze** | `/analyze`, `/replay`, `/future`, category/due drill-downs, `/today/categories`, `/today/dues`, existing `/future` links |
| Recover and maintain local data | **Backup & data health** | `/backup`, `/health`, v1 import, v1-compatible export, strict v2, restore, migrations, scans, no silent repair; future mobile-backup discovery remains separate unverified scope |
| Connect external data | **Connected data** (subsection) | `/email`, `/email/transactions`, `/email/statements`, `/email/demat`, `/email/demat/match`, Drive/Gmail panels, existing Upstox read-only integration (`src/integrations/upstox.ts`), explicit statuses |
| Configure application | **Settings** | `/settings`, `/settings/dashboard`, categories, merchants, UPI, profile, app lock, privacy, local profile, existing integration settings |
| Personal identity/security | **Profile & security** (settings subsection) | `/profile`, `/login`, optional local Google profile, app lock, sign-out, existing local-first messaging |
| Finance chat | no redesign promotion | `/chat` currently deferred placeholder; do not imply a working feature |

### 4.2 Proposed navigation

**Do not change routes in the first pass. Change labels, grouping, and where links appear.**

```text
Primary
  Overview                    /today
  Transactions                /flow
  Accounts                    /accounts
  Investments                 /investments
  Analyze                     /analyze
  [+ Add transaction]         /flow/new

Accounts
  Bank / Cash / Wallet        existing account routes
  Credit Cards                /cards
  Card & EMI detail           existing routes

More / Commitments
  Recurring                   /recurring
  Loans                       /loans
  EMI                         /emi
  Lending                     /lending
  Outlook                     /future
  Monthly Replay              /replay

More / Workspace
  Connected data              /email + current integration panels
  Backup                      /backup
  Data health                 /health
  Profile                     /profile
  Settings                    /settings
```

- Keep **Analyze** visible in desktop nav; currently it is a primary destination and must not disappear.
- On narrow screens preserve existing five-slot bottom nav convention; proposed slots can remain **Overview, Transactions, Add, Accounts, More** while retaining current routes. **No reduction in destination access.**
- Use **More** sheet/drawer for secondary destinations rather than relying on a permanently expanded list.
- Show **current section title + context** in the header on detail pages, not only top-level names.
- Keep Settings and backup accessible on mobile; do not require returning to Overview.
- Preserve `aria-current`, titles, keyboard access, dark mode, compact-tablet icon-only behavior with `sr-only` labels, and mobile safe areas.

### 4.3 Proposed sitemap delta

No new routes are required for approval. Existing route names remain stable. If contextual presentation is later added, retain these full routes as direct links/fallbacks:

- all current `/today/*`, `/flow/*`, `/accounts/*`, `/cards/*`, `/emi/*`, `/recurring/*`, `/loans/*`, `/lending/*`, `/investments/*`, `/email/*`, `/settings/*` routes;
- `/analyze`, `/replay`, `/future`, `/backup`, `/health`, `/profile`, `/settings`, `/login`;
- static query-param `id` references and existing invalid/missing/not-found states;
- `/chat` remains deferred, not promoted.

Any later combined **Commitments** landing would be a presentation addition requiring explicit scope approval; it must link to, not replace, current detail routes.

---

## 5. Current-to-proposed screen mapping

Every current capability remains available. “Contextual + full-page fallback” means progressive presentation, not route removal.

| Current screen / route | Purpose now | Proposed redesign | Functionality preservation |
|---|---|---|---|
| `/login` | local onboarding; optional Google; local data safeguards | Calm focused auth panel; local-first copy; optional identity clearly separate; app-lock independence | Continue without account; existing data preserved; no token/scope changes |
| `/` | app entry/redirect | no visual work until redirect verified | unchanged |
| `/today` | financial Overview + configurable sections | primary Overview; compact summary; customizable sections in settings; clear drill-downs; retry | all 8 sections + current investments + periods + privacy + hide/move controls + dues/add |
| `/today/dues` | upcoming obligations | aligned Commitments list | all due source/filter/paid/reversal behavior retained |
| `/today/categories` | category breakdown | consistent analysis list | category totals + uncategorized invariant retained |
| `/flow` | transaction list/filter/search/page | Transactions; compact search; collapsible advanced filters; contextual detail; stable toolbar | all types/filters/sort/page-size/pagination + routes |
| `/flow/new` | add transaction | global Add; essential-first shared transaction form; advanced disclosure; contextual sheet/full-page fallback | all fields and atomic write behavior retained |
| `/flow/detail` | inspect transaction | consistent detail + action hierarchy + financial effects | safe edit/delete/reversal + related records retained |
| `/flow/search` | full-page search | can share Transactions search; direct route retained | no token/filter loss |
| `/accounts`, `/accounts/new`, `/accounts/detail`, `/accounts/detail/edit` | account management | shared list/detail/form; balance + history + account actions | all account fields + safe delete/card semantics retained |
| `/cards`, `/cards/detail`, `/cards/detail/payment`, `/cards/detail/emi/new` | card management | Credit Cards; shared detail + payment/EMI progressive sections | statement/due/utilization/fee/waiver/payment/fee/extra/source/reversal + `cardTransactionId` limits unchanged |
| `/emi`, `/emi/detail`, `/emi/detail/edit` | standalone EMI | Credit Cards/Commitments + shared schedule | routes + lifecycle + linked payment behavior retained |
| `/recurring`, `/recurring/new`, `/recurring/detail`, `/recurring/detail/edit`, `/recurring/detail/resume` | recurring lifecycle | Commitments + shared schedule/form; next occurrence + linked-paid context | active/paused/cancel/resume + paid occurrence + safe reversal retained |
| `/loans`, `/loans/new`, `/loans/detail`, `/loans/detail/edit` | loan management | Commitments + shared loan schedule | fields + upfront monthly `tenureMonths` + paid/unpaid + linked expense + reverse retained |
| `/lending`, `/lending/detail`, `/lending/detail/entry/new`, `/lending/detail/entry/edit`, `/lending/detail/settle` | person lending | People & Lending; person-centric timeline + settlement | four kinds + linked/no-linked + read-only split-derived + safe reversal + settle retained |
| `/investments`, `/investments/new`, `/investments/detail`, `/investments/detail/edit`, `/investments/detail/holding` | investment management | portfolio list + detail; compact occurrence section; confirmed-match context | all instruments + lumpsum/SIP + active/paused + contribution/reversal + current-value rule retained |
| `/analyze` | charts and metrics | readable chart cards + table alternatives + filters | one aggregation engine + all current metrics retained |
| `/replay` | completed-month review | Analyze > Monthly Replay | all current sections unchanged |
| `/future` | 12-month outlook | Analyze > Outlook | current source inclusion/exclusion rules unchanged |
| `/backup` | local backup/restore + Drive | Backup & data health; preflight + result clarity | local + legacy/strict backup + Drive panel + no silent loss + no rollback claims unchanged |
| `/health` | data integrity | Data health; plain summary + technical detail | scans + known issues + no silent repair + no `repairOrphans` |
| `/settings` | preferences + integrations | grouped Settings; progressive disclosure; search if later approved | every persisted setting retained |
| `/settings/dashboard` | Overview customization | Overview settings; preview optional | current order/visibility + amounts hidden retained |
| `/settings/categories`, `/settings/categories/detail` | category management | shared master-data list/form | categories + icons + colors retained |
| `/settings/merchants`, `/settings/merchants/detail` | merchant management | shared master-data list/form | merchant behavior retained |
| `/settings/upi-apps`, `/settings/upi-apps/detail` | UPI app management | shared master-data list/form | known UPI behavior retained |
| `/profile` | local profile + identity | Profile & security | local profile + optional Google + logout/disconnect + no data deletion |
| `/email` | Gmail/connected-data hub | Connected data | current existing routes/status; no new authorization/scope; no live testing now |
| `/email/transactions`, `/email/statements`, `/email/demat`, `/email/demat/match` | import candidate/statement/demat flows | shared review workflow + contextual detail | candidate review + safe transaction creation + matching rules retained |
| `/health` / backup integrity | data recovery support | as above | no additional redesign-only repair |
| `/chat` | deferred placeholder | leave deferred | no claim of working finance chat |

### 5.1 Reusable master-data and settings patterns

Categories, merchants, UPI apps, recurring cadence, loans, EMIs, and people must not become one-off forms. Reuse a **MasterDataList + MasterDataForm** pattern while preserving distinct fields and validation. Preserve current `CategoryIcon`, existing category palette, unknown-category display, safe deletion, and no invented preset claims. Any stale roadmap copy about category seeding must be reconciled separately; it is not a visual issue.

---

## 6. Three distinct visual directions

No palette or typeface is final. “Neutral,” “surface,” and “accent” below describe roles, not selected colors.

### Direction A — Calm Precision **(recommended)**

**Intent:** premium consumer finance with high clarity and moderate density.

- Quiet neutral canvas; subtly layered cards; one restrained accent; semantic success/danger/neutral; no gradients or decorative badges.
- Clear type scale; human sentence case; strong page/section/field hierarchy; tabular financial numerals; compact muted metadata.
- 8-point spacing rhythm; consistent 8–12px radii; hairline borders; restrained shadows; no repeated nested cards.
- Compact sidebar; stable toolbars; thin table dividers; clear active state; subtle 120–180ms transitions only, with reduced-motion support.
- Overview hierarchy: net-worth/summary band → key actions → insights → commitments → customizable sections.
- Transactions hierarchy: page header + add → search + active filters → day-grouped list → quiet pagination → contextual detail.
- Use charts as labeled comparisons with table alternatives, not decoration.
- Mobile removes secondary columns, keeps essential amount/date/context and actions; comfortable touch targets.
- Strong empty/error/loading states; skeletons only where layout can be stable.

**Tradeoff:** more careful information design work; avoids “quiet” becoming under-specified.

### Direction B — Quiet Ledger

**Intent:** extremely minimal, high-density expert interface.

- Near-flat surfaces; typography + hairline separators replace many cards; one accent; compact rows; no shadows.
- Editorial restraint; larger tables; minimal imagery; numeric-heavy Overview.
- Strong keyboard support; dense desktop; simplified mobile cards.
- Best for users who scan many records, but risks lower approachability and harder discovery.
- Preserve advanced fields under disclosure; no tiny text or reduced touch targets.

**Tradeoff:** less warmth and consumer polish; more responsive work for dense tables.

### Direction C — Soft Premium

**Intent:** warm, spacious, consumer-app clarity.

- Softer surfaces; larger radii; gentle shadows; roomier spacing; clear distinct sidebar; optional category chips.
- Friendly type scale; stronger primary action; calm semantic colors; less dense data.
- Better onboarding/mobile first impression; risk losing financial density and expert efficiency.
- Keep detailed financial tables/advanced forms available; don’t turn records into large marketing cards.

**Tradeoff:** more whitespace and possibly more scrolling; not best for expert scanning.

### Recommendation

**Choose Direction A, Calm Precision.** It best serves Panam’s existing depth without looking like a generic admin template. Offer owner-controlled density later only if evidence supports it. Do not commit brand colors/fonts until owner review.

### Design principles to evaluate in review

- Neutral semantic tokens for background, surface, elevated surface, foreground, muted, border, focus, selection, primary action, destructive, income, expense, warning, offline, disabled.
- Keep **income/expense not color-only**; use signs, labels, icons, and text.
- Keep card debt vs available balance explicit; preserve canonical net-worth semantics.
- No hardcoded financial values in visuals; no fake chart data.
- Existing Recharts tokens can be mapped to the approved semantic palette later; no chart redesign in this task.

---

## 7. Reusable component requirements

### 7.1 Existing primitives to retain

Current `Button`, `Card`/`CardHeader`/`CardContent`, `ThemeToggle`, `Wordmark`, `CategoryIcon`, `NavLink`, route-reference handling, `money` utility, `.money`, Lucide, native form controls, app-lock controller, and current app states should be reused, not duplicated. Keep repositories/`UnitOfWork` outside presentation.

### 7.2 Proposed shared system

| Component | Required behavior |
|---|---|
| `AppShell` | stable header, nav, content, safe areas, skip link, app-lock slot, offline slot; no per-page redesign |
| `NavLink` / `NavSection` | active, hover, focus, disabled, compact label behavior; `aria-current`; no duplicate route lists |
| `PageHeader` | title, optional back/breadcrumb, context, primary action, overflow; stable hierarchy |
| `ActionBar` | primary + secondary + quiet + destructive; mobile sticky only when safe |
| `CommandPalette` *(proposal)* | global search + navigation + Add Transaction; keyboard, escape, focus trap/return; no backend |
| `SearchField` / `FilterToolbar` | label, clear, active-filter chips, reset, responsive collapse, URL-preserving filters where already supported |
| `SegmentedControl` / `Tabs` | keyboard, selected state, mobile overflow without clipping |
| `FormField` | label, description, required/optional, error, hint, `aria-describedby`, invalid, disabled, saving |
| `MoneyInput` | existing integer-paise conversion at boundary; INR; signed adjustment support; no floating money |
| `Money` / `FinancialMetric` | `.money`, tabular numerals, sign, period, scope, context, null/empty meaning |
| `Select` / `Combobox` | native-quality keyboard; suggestions; create-new affordance; empty; no custom inaccessible replacement |
| `DetailSection` / `AdvancedDisclosure` | progressive disclosure; advanced preserved fields; no hidden required validation |
| `ContextPanel` / `Sheet` | right inspector on wide; bottom sheet on mobile; scroll/focus management; direct full-page fallback |
| `ConfirmDialog` | destructive/financial confirmation, clear reversal effects, focus trap, keyboard escape, no silent data loss |
| `EmptyState` | purposeful next action; distinguish no data vs filtered-out vs not configured vs not implemented |
| `LoadingState` / `Skeleton` | stable layout; `aria-busy`; no false “no data”; app restoring distinct |
| `ErrorState` | safe message; retry; recovery; offline vs corrupted vs unknown vs not found; no raw secrets |
| `SuccessState` / `Toast` | only after actual persistence; undo/reversal where supported; no false completion |
| `StatusBadge` | text + icon; current actual integration/status vocabulary; no invented verified state |
| `DataTable` / `RecordList` | responsive mobile conversion, stable columns, tabular numbers, empty, selection, row actions |
| `ChartCard` | title, period, scope, accessible text/table, empty/error, no decorative chart |
| `PeriodSelector` | existing salary cycle/monthly/custom semantics |
| `PrivacyControl` | existing amounts-hidden behavior; no implication of encryption |
| `SecurityPanel` | app lock independent; identity/integration separate |
| `CategoryBadge` / `MasterDataField` | existing category icons/colors + unknown handling |

### 7.3 Transaction-specific reusable pieces

- `TransactionTypePicker` with all nine current types.
- `AccountPicker`, `CategoryPicker`, `MerchantPicker`, `UPIAppPicker`, `PersonPicker`.
- `PaymentMethodControls`, preserving raw/additional fields.
- `SomeoneElsePaidControls`.
- `RefundMatchControls`, preserving auto-match + original selection.
- `SplitEditor`, preserving equal/amount, locked, my-portion, redistribution, exact shares.
- `ScheduleEditor`, `InstallmentSchedule`, `PaymentReversalActions`.
- `AdvancedTransactionFields`; no capability loss.
- Shared **create/edit** rendering where safe; keep separate routes.

---

## 8. Core user journeys

### Journey 1 — Understand current financial position

1. Open **Overview**.
2. See period, net worth, cash/card distinction, income/expense, safe-to-spend, commitments, recent activity, and customization without reading technical notes.
3. Select any metric → correctly filtered Transactions/Analyze/Commitments/account; return with context.
4. Adjust period/privacy → existing calculations update; no hidden data loss.
5. Customize sections in a settings surface; preserve hide/order; retry if local data fails.

### Journey 2 — Add a transaction quickly, without losing power

1. Invoke global **+ Add transaction**, keyboard command, or current route.
2. Choose type; enter amount/date/account/category; see live contextual validation; save once.
3. For transfer show from/to; for refund show original matching; for adjustment require note/sign; for someone-else-paid show lending consequence; for split expense open split editor; preserve optional payment fields.
4. Advanced settings remain available; no required field is hidden by progressive disclosure.
5. Save → confirm actual persistence; show relevant linked effects; allow safe undo/reversal only where supported; return to prior context.

### Journey 3 — Find, inspect, edit, reverse

1. Search Transactions; combine filters; see active filters; reset.
2. Open record in contextual panel or full detail.
3. Inspect linked account/category/person/payment/occurrence relationships and financial effect.
4. Edit safely or use supported reversal; preserve unknown/raw fields.
5. Return to same filters/page/scroll; no silent orphan repair.

### Journey 4 — Manage accounts and credit cards

1. See balances + account type; add/edit account; inspect history; safe delete.
2. See card debt/statement/due/utilization/fee status distinctly.
3. Make card payment; choose source/fee/extra; understand settlement vs real spend; reverse safely.
4. Add EMI; inspect schedule; mark/reverse paid; preserve linked transactions.
5. Use current card/EMI routes and exact reversal warnings.

### Journey 5 — Plan recurring and manage obligations

1. Open **Commitments**; see upcoming, overdue, active/paused, recurring, loans, EMI, lending, outlook.
2. Use shared schedule editing; pause/resume/cancel; inspect occurrence.
3. Mark paid or reverse using current linked-payment behavior; do not duplicate transaction.
4. Review **Outlook** and **Monthly Replay** without confusing projections with paid history.

### Journey 6 — Lending and shared expenses

1. Create/inspect person; review per-person ledger; add relevant lending kind.
2. Use linked or intentionally no-linked transaction; respect split-derived read-only rules.
3. Settle full/partial; preserve current unresolved/overpayment semantics; reverse safely.

### Journey 7 — Manage investments

1. Review portfolio + invested amount + confirmed current value separately.
2. Create/edit investment; schedule occurrence; mark contributed/reverse; inspect holding.
3. Review demat matching; only confirmed match updates current value.
4. Keep active/paused and unknown data explicit.

### Journey 8 — Analyze

1. Choose period/account/source scope.
2. Compare income/expense/net worth/spending/category/net-worth history; inspect uncategorized; drill into Flow.
3. Use safe-spend/burn/outlook with existing caveats; no invented forecasts.
4. Switch chart/table; **Monthly Replay**; no redesign of aggregation.

### Journey 9 — Restore and maintain local data

1. Open **Backup & data health**; inspect local status and existing backup; choose backup.
2. Preflight format/version; show explicit warnings; confirm all-or-nothing restore; report actual results; no silent partial restore or rollback claim.
3. Run existing integrity scans; see known issues/unresolved legacy; no silent repair.
4. Preserve offline local data; no IndexedDB clearing; no cloud sync claim.
5. Existing mobile-backup discovery/restoration remains separately tracked Phase-1 work, not something this visual proposal claims is implemented.

### Journey 10 — Connect external data safely

1. Open **Connected data**; see implemented vs not configured vs authorization required vs partial vs blocked vs unverified.
2. Explicitly connect; show separate identity, Drive, Gmail, and any integration permissions; no hidden scope expansion.
3. Import candidate; inspect source; review/edit; confirm safe transaction creation; no silent loss.
4. Disconnect without deleting financial data; local app continues.
5. No live Gmail/Upstox testing in this task; no new backend.

### Journey 11 — Secure local application

1. App lock independently protects UI using current local mechanism.
2. App-lock settings remain separate from Google/Drive/Gmail.
3. Sign-out/return-to-login preserves local data; disconnect preserves financial data.
4. Offline/restoring states don’t bypass app lock or imply server authentication.

---

## 9. Responsive layout strategy

### 9.1 Breakpoints and shell

- **Desktop `lg+`:** expanded stable sidebar; page max-width appropriate to content; optional `xl` contextual panel; dense tables; keyboard-first.
- **Tablet `md`:** icon-only compact rail currently supported; preserve `sr-only` labels; simpler forms; no horizontal app scroll; contextual panel as sheet.
- **Mobile:** bottom navigation + More; global Add; single-column; full-page or sheet details; safe-area padding; no lost advanced fields.
- Keep native responsive `md`/`lg` conventions; add `xl` only for optional contextual layout.
- Content order should remain meaningful in DOM and on mobile; never rely on CSS order for required financial warnings.
- Tables can have a readable narrow mode; horizontal scrolling inside a data region is acceptable only if clearly keyboard accessible, never page-level horizontal scrolling.

### 9.2 Component behavior

- Overview custom section order stays stable; move controls need accessible names and mobile-friendly targets.
- Filter toolbars collapse to **Filters + active count**, not permanently dense selects.
- Detail/edit uses contextual panel on wide + full route fallback; no route removal.
- Forms use one column on mobile; two only when short fields benefit; actions remain reachable; sticky submit only when it doesn’t cover content.
- Bottom nav and safe-area remain; app lock/offline banners don’t shift critical actions dangerously.
- Charts use responsive width; provide table/text alternative; labels don’t rely on tiny type.
- Preserve keyboard focus, `focus-visible`, `sr-only`, `aria-current`, `aria-busy`, `aria-live`, labels, error association, disabled/saving semantics.

### 9.3 Interaction and keyboard direction

Current native controls and app-lock keyboard activity should remain. Proposed, not currently claimed:

- `Cmd/Ctrl+K` command palette.
- `N` Add Transaction; `/` search; `Esc` close panel/dialog; `Cmd/Ctrl+Enter` submit form where appropriate; `J/K` record navigation after panel patterns exist.
- Clear focus restoration; no shortcut inside text inputs without modifier; no shortcut conflicts with app lock; reduced-motion.
- Preserve direct links; no hidden route needed for keyboard.

---

## 10. Reusable state, financial, and trust language

### 10.1 State matrix

Every data screen should deliberately define:

- **Loading / restoring / opening local data**;
- **Empty** vs **filtered empty** vs **not configured** vs **not implemented** vs **blocked**;
- **Error** with safe message + retry + recovery;
- **Unknown record**, **invalid reference**, **missing reference**, **not found**;
- **Offline**, **network-only action paused**, **service-worker update available**;
- **Saving**, **success after persistence**, **warning**, **partial/blocked**, **no silent success**;
- **App locked**, **local identity disconnected**, **integration disconnected**;
- **Known limitation / unresolved legacy**, not disguised as success.

### 10.2 Financial presentation

- Reuse `money`, `.money`, `formatPaise`, existing INR and `Asia/Kolkata` behavior; no screen-local accounting.
- Use clear **Income / Expense / Net / Refund / Transfer / Adjustment / Card due / Net worth** distinctions; transfers/adjustments/lending/card settlement exclusions remain.
- Preserve card-positive-debt and canonical net-worth semantics; do not display misleading totals.
- Show scope + period + source; safe-to-spend/outlook retain caveats; unknown is not zero.
- Use `—` or explicit unknown where current logic returns null; no fabricated 0, percentage, current value, forecast, or chart point.
- Existing privacy hiding must not imply encryption; app lock must not imply cloud security.
- **All advanced fields and unresolved raw values remain accessible**, even if collapsed.

### 10.3 Trust and language

- Plain user-facing labels; technical/accounting note on demand.
- No stale claims about completed integrations, cloud sync, verified features, backups, or original behavior.
- Error copy display-safe; no secrets/raw tokens.
- Local-first/offline wording remains accurate; no claims of cloud backup unless actual local backup/Drive status says so.
- Current known issues and data-loss warnings are not hidden by visual simplification.

---

## 11. Risks to existing functionality

| Risk | Mitigation / acceptance requirement |
|---|---|
| Lost capabilities during simplification | map every current route and field; progressive disclosure only; no removal; compare 424-item checklist; no status changes |
| Financial semantic changes | no logic edits; keep integer paise, INR, `Asia/Kolkata`, transaction types, reversal, splits, canonical net worth, D-09; reuse existing engine |
| Persistence/data-loss regression | no schema/persistence changes; preserve all-or-nothing restore; no silent repair; no IndexedDB clearing; no backup format changes |
| Static route breakage | keep existing paths + query params + trailing slash/static export; direct detail still works; unknown states retained |
| App-lock bypass | preserve independent app-lock state/focus/overlay; no identity/integration shortcut |
| Google permission confusion | separate identity vs Drive/Gmail; explicit scope; no token display; no new auth in this task |
| PWA/offline regression | preserve production-only service worker, generated precache, offline fallback, update behavior; no unsupported offline promises |
| Contextual panels replacing accessible pages | always full-page fallback; keyboard/focus; no route-only functionality |
| Search/command palette adding complexity | proposal only; first milestone can defer; preserve existing search |
| Overview customization loss | retain hide/order + `/settings/dashboard`; don’t merge calculations |
| Master-data simplification | preserve categories/merchants/UPI/people and safe delete; no invented seeding claims |
| Integration statuses misrepresented | current actual status vocabulary; no live testing; no cloud infrastructure |
| Mobile density | responsive testing required later; no hiding required data; mobile bottom nav + safe areas |
| Accessibility regression | WCAG 2.2 AA target; keyboard/focus/contrast/zoom/reduced motion; final audit later |
| Known issues silently dropped | preserve `docs/07`, `docs/14`, checklist §5/§6; no silent fixes; FP-15 later |
| Original iOS / Yours scope creep | no access/integration; no original parity assumption beyond repository |
| Unrelated cloud direction | no new cloud work in redesign; separate architecture approval |

---

## 12. Screen-by-screen redesign sequence

### Milestone 0 — design-system groundwork (after approval)

1. Document semantic tokens (without choosing final palette/fonts).
2. Codify PageHeader, Button hierarchy, FormField, Money, FinancialMetric, Card, state components, ContextPanel, Sheet, ConfirmDialog.
3. Preserve routes, domain, persistence, app lock, PWA; no financial changes.

### Milestone 1 — **Application shell + Overview + Transactions + Add Transaction** *(first implementation milestone)*

1. Stable responsive shell/navigation; current nav + current routes; clear context.
2. **Overview** calm hierarchy + existing sections + correct drill-downs + retry.
3. **Transactions** compact search/filter + stable pagination + shared detail.
4. **Add Transaction** essential-first + advanced disclosure + all nine types + full fields + safe reversal effects.
5. Preserve local/offline/app-lock; no cloud or data reset.
6. Owner visual review in light/dark + desktop/tablet/mobile; then accessibility smoke.

### Milestone 2 — Accounts + Credit Cards + EMI

Shared account/card/list/detail/form patterns; card payment + EMI; no accounting changes.

### Milestone 3 — Commitments + Lending

Recurring + loans + EMI + lending + outlook + replay grouping; shared schedules; no lifecycle changes.

### Milestone 4 — Investments

Portfolio/detail/occurrences/confirmed match; shared forms; no valuation rule changes.

### Milestone 5 — Analyze + Monthly Replay + Outlook

Readable charts/tables; existing one aggregation engine; no metric changes.

### Milestone 6 — Settings + Connected data + Backup + Data health + Profile/security

Grouped settings; safe integration status; calm recovery; no permission/scope/data changes.

### Milestone 7 — Owner review + later FP-15 / production hardening

Comprehensive testing belongs at the end. Existing known issues are not erased. No unrelated feature work.

---

## 13. Owner review questions

The proposal can be approved as direction now; implementation should resolve these without removing capabilities:

1. Is **Calm Precision** the preferred direction, or should Quiet Ledger/Soft Premium be explored visually?
2. Is **Overview** preferred over retaining “Today” as the visible label while keeping `/today`?
3. Should **Credit Cards** and **EMI** have separate top-level entries or be grouped under Accounts/Commitments?
4. Is a single **Commitments** navigation group preferable to separate Recurring, Loans, Lending, Outlook, Replay entries?
5. Should Analyze remain a primary destination?
6. Should **Backup**, **Data health**, and **Connected data** be separate or grouped under a workspace/settings area?
7. Should contextual panels/sheets be used first for Transactions, or full-page editing retained initially?
8. What **Overview defaults** should be used, while preserving existing user-specific saved section order/visibility?
9. What **brand palette/typography** should be selected, and what semantic colors for income/expense/warning/offline are acceptable in both modes?
10. What mobile slots should replace current Today/Flow/Add/Analyze/Investments ordering while retaining More access?
11. Which advanced fields are “Advanced” versus always visible for financial safety?
12. Is command palette/keyboard shortcut scope approved after Milestone 1?
13. Are any currently visible technical/raw fields required to remain prominent for compatibility?
14. Which current stale copy/layout issues should be handled during shell migration versus separately?

---

## 14. Approval boundary

This document is a **design proposal only**. No source files, routes, components, tokens, financial logic, schemas, backups, integrations, app-lock behavior, PWA behavior, checklist statuses, Vercel settings, or deployment configuration are changed.

**Stop now. Wait for explicit owner approval before implementation.** First implementation, if approved, should target Milestone 1 only. No cloud infrastructure, Gmail/Upstox live testing, original iOS work, Yours work, exhaustive testing, rebranding, custom domain, or remote push is authorized by this document.
