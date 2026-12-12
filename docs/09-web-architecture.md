# 09 — Web Architecture

**Depends on:** `08-decisions.md` (decisions D-01…D-35)
**Scope:** architecture, folder structure, routing, data model, persistence, state, offline, integrations, security, testing, deployment. No implementation code.

**Current topology overlay (2026-12-11):** the original v1 client-only design remains the local-mode architecture below.
The repository now also contains the optional B1–B5 cloud path under `backend/`: Vercel continues to serve the static
export, while an explicit rewrite can route `/api/*` to a Neon Function using the existing origin. Cloud mode is enabled
with `NEXT_PUBLIC_PANAM_CLOUD_AUTH=true`; IndexedDB remains the offline replica, and Neon becomes authoritative only
after a verified cutover. Historical D-04/D-10/D-30 statements are preserved in `docs/08-decisions.md` and annotated
rather than silently rewritten.

---

## 1. System overview

```
┌────────────────────────────────────────────────────────────────────┐
│ Browser (PWA)                                                       │
│                                                                    │
│  ┌──────────────┐   ┌──────────────┐   ┌────────────────────────┐  │
│  │  Presentation│   │   Domain     │   │   Integrations         │  │
│  │  app/ routes │──▶│  pure TS     │◀──│  google, ai, pdf, ocr  │  │
│  │  components  │   │  services    │   │  speech, notifications │  │
│  └──────┬───────┘   └──────┬───────┘   └───────────┬────────────┘  │
│         │                  │                       │               │
│  ┌──────▼──────────────────▼───────────────────────▼────────────┐  │
│  │ State: Zustand (UI/session) + live queries (DB-derived)       │  │
│  └──────────────────────────┬───────────────────────────────────┘  │
│                             │                                      │
│  ┌──────────────────────────▼───────────────────────────────────┐  │
│  │ Local persistence: repositories → Dexie → IndexedDB           │  │
│  │ entities, derived events, settings, secrets, import/sync log │  │
│  └──────────────────────────┬───────────────────────────────────┘  │
│                             │ optional cloud-auth mode            │
│  ┌──────────────────────────▼───────────────────────────────────┐  │
│  │ Service worker: generated app-shell precache/offline fallback │  │
│  └──────────────────────────┬───────────────────────────────────┘  │
└──────────────────────────────┼─────────────────────────────────────┘
                               │ HTTPS
          ┌────────────────────┼────────────────────┐
          │                    │                    │
     Google APIs       Optional Neon API      AI provider
   Gmail / Drive       auth + owner-scoped    opt-in only
                       PostgreSQL + private
                       object storage
```

**Current invariants:** the domain layer never touches the network. In local mode, financial data leaves the browser
only through an explicitly invoked external feature such as a Google backup or an approved AI provider. In optional
cloud mode, explicitly migrated/synchronized owner data is stored in the owner-scoped backend; that backend is not an
independent backup and does not make local mode mandatory.

---

## 2. Layered architecture

| Layer                                              | Responsibility                                                                 | Must not                                                       |
| -------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| **Presentation** (`app/`, `components/`)           | Routes, layout, forms, charts, accessibility                                   | Contain business rules, read IndexedDB directly, compute money |
| **Application** (`state/`, `data/queries/`)        | Orchestrate commands, expose live queries, UI state                            | Implement accounting math                                      |
| **Domain** (`domain/`)                             | Entities, enums, money, periods, aggregation, generators, matchers, projectors | Import React, Dexie, or `fetch`                                |
| **Persistence** (`data/db/`, `data/repositories/`) | Schema, transactions, cascade semantics, codecs                                | Decide product rules                                           |
| **Integrations** (`integrations/`)                 | Google, AI, PDF, OCR, speech, notifications                                    | Write entities directly; they return domain DTOs               |
| **Platform** (`workers/`, optional `backend/`)     | Heavy compute and the separately deployed owner-scoped server API             | Hold state or bypass domain/repository contracts               |

**Dependency rule:** `presentation → application → domain`; `persistence` and `integrations` depend on `domain`; `domain` depends on nothing. Enforced with an ESLint `no-restricted-imports` boundary config.

---

## 3. Folder structure

```
panam-web/
├── backend/                       # optional Neon Function API: auth, sync, imports, private object storage
├── public/
│   ├── icons/                     # PWA icons (public/icons)
│   └── …
# manifest is src/app/manifest.ts (emitted as /manifest.webmanifest)
├── src/
│   ├── app/
│   │   ├── layout.tsx             # root: providers, theme, SW registration
│   │   ├── globals.css
│   │   ├── (auth)/
│   │   │   └── login/page.tsx
│   │   ├── (app)/
│   │   │   ├── layout.tsx         # AppShell: sidebar + bottom tabs + topbar
│   │   │   ├── today/page.tsx
│   │   │   ├── flow/
│   │   │   │   ├── page.tsx
│   │   │   │   ├── new/page.tsx
│   │   │   │   ├── detail/page.tsx      # ?id=<transactionId>
│   │   │   │   └── search/page.tsx
│   │   │   ├── analyze/page.tsx
│   │   │   ├── investments/…      # list, new, detail/{,edit,holding}
│   │   │   ├── accounts/…         # list, new, detail/{,edit}
│   │   │   ├── cards/…            # detail/{,payment,emi/new}
│   │   │   ├── recurring/…        # list, new, detail/{,edit,resume}
│   │   │   ├── loans/…            # list, new, detail
│   │   │   ├── emi/…              # list, detail/{,edit}
│   │   │   ├── lending/…          # list, detail/{,entry/{new,edit},settle}
│   │   │   ├── replay/page.tsx
│   │   │   ├── future/page.tsx
│   │   │   ├── email/
│   │   │   │   ├── page.tsx
│   │   │   │   ├── transactions/page.tsx
│   │   │   │   ├── statements/page.tsx
│   │   │   │   └── demat/
│   │   │   │       ├── page.tsx
│   │   │   │       └── match/page.tsx   # ?id=<candidateId>
│   │   │   ├── settings/…
│   │   │   ├── profile/page.tsx
│   │   │   ├── backup/page.tsx
│   │   │   ├── health/page.tsx    # data integrity & maintenance
│   │   │   └── chat/page.tsx      # deferred
│   │   └── (no api/)              # no Next.js API routes; optional cloud API lives in backend/
│   ├── components/
│   │   ├── ui/                    # shadcn primitives (owned)
│   │   ├── layout/                # Shell, Sidebar, BottomTabs, TopBar
│   │   ├── money/                 # MoneyText, MaskableAmount
│   │   ├── charts/                # Recharts wrappers, HeatMapGrid
│   │   ├── forms/                 # transaction, account, recurring, …
│   │   └── feedback/              # EmptyState, ErrorState, Toasts
│   ├── domain/
│   │   ├── models/                # entity types + enums
│   │   ├── money/                 # Paise helpers, allocation
│   │   ├── dates/                 # period resolver, tz helpers
│   │   ├── services/              # balance, aggregation, generators
│   │   ├── import/                # refund matcher, statement reconciler
│   │   ├── events/                # event projector
│   │   └── validation/            # Zod schemas for entities/backup
│   ├── data/
│   │   ├── db/
│   │   │   ├── schema.ts          # Dexie class + versions
│   │   │   └── migrations/        # version upgrade steps
│   │   ├── repositories/          # accounts, transactions, recurring, …
│   │   ├── queries/               # useLiveQuery hooks
│   │   └── backup/                # v1 import, v1/v2 export codecs
│   ├── state/                     # Zustand stores
│   ├── integrations/
│   │   ├── google/                # oauth, gmail, drive
│   │   ├── ai/                    # provider interface + implementations
│   │   ├── pdf/                   # pdfjs worker client
│   │   ├── ocr/                   # tesseract client
│   │   └── speech/                # web speech adapter
│   ├── workers/                   # pdf.worker.ts, ocr.worker.ts, parse.worker.ts
│   ├── lib/                       # result, ids, logger, assert, route/cloud contracts, utils
│   └── styles/
├── tests/
│   ├── unit/                      # Vitest, domain
│   ├── integration/               # Vitest + fake-indexeddb
│   ├── e2e/                       # Playwright
│   └── fixtures/                  # golden backups, statements, emails
├── e2e/
├── public/
├── next.config.ts
├── tailwind.config.ts
├── tsconfig.json                  # strict + noUncheckedIndexedAccess
├── vitest.config.ts
├── playwright.config.ts
└── package.json
```

---

## 4. Routing and navigation

### 4.1 Route map (every product screen)

| Product screen (original navigation reference: `docs/archive/02-screen-navigation.md`) | Web route                                                                                                             | Presentation                       |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Login gate                                                                             | `/login`                                                                                                              | Full page                          |
| App lock                                                                               | overlay on `(app)/*`                                                                                                  | Route guard + modal                |
| Today dashboard                                                                        | `/today`                                                                                                              | Root tab                           |
| Balance card / summary                                                                 | `/today`                                                                                                              | Sections                           |
| Upcoming dues list                                                                     | `/today/dues`                                                                                                         | Nested route or panel              |
| Category breakdown                                                                     | `/today/categories/?id=<categoryId>`                                                                                  | Panel on desktop, page on mobile   |
| Transactions list                                                                      | `/flow`                                                                                                               | Root tab                           |
| Add transaction                                                                        | `/flow/new`                                                                                                           | Intercepting modal; page on mobile |
| Edit transaction                                                                       | `/flow/detail/?id=<transactionId>`                                                                                    | Modal/page                         |
| Search                                                                                 | `/flow/search`                                                                                                        | Page                               |
| Categories                                                                             | `/settings/categories`                                                                                                | Page                               |
| Category edit                                                                          | `/settings/categories/detail/?id=<categoryId>`                                                                        | Modal                              |
| Icon picker                                                                            | inline dialog                                                                                                         | Dialog                             |
| Merchants                                                                              | `/settings/merchants`                                                                                                 | Page                               |
| Merchant drill-down                                                                    | `/settings/merchants/detail/?name=<merchant>`                                                                         | Page                               |
| UPI apps                                                                               | `/settings/upi-apps`                                                                                                  | Page                               |
| UPI app drill-down                                                                     | `/settings/upi-apps/detail/?app=<upiApp>`                                                                             | Page                               |
| Voice entry                                                                            | `/flow/new?mode=voice`                                                                                                | Panel                              |
| Receipt scan                                                                           | `/flow/new?mode=receipt`                                                                                              | Panel                              |
| Analyze dashboard                                                                      | `/analyze`                                                                                                            | Root tab                           |
| Investments list                                                                       | `/investments`                                                                                                        | Root tab                           |
| Investment detail                                                                      | `/investments/detail/?id=<investmentId>`                                                                              | Page                               |
| Add/edit investment                                                                    | `/investments/new`, `/investments/detail/edit/?id=<investmentId>`                                                     | Modal                              |
| Email holding picker                                                                   | `/investments/detail/holding/?id=<investmentId>`                                                                      | Dialog                             |
| Demat statements                                                                       | `/email/demat`                                                                                                        | Page                               |
| Accounts list                                                                          | `/accounts`                                                                                                           | Page (from Today)                  |
| Account detail                                                                         | `/accounts/detail/?id=<accountId>`                                                                                    | Page                               |
| Add/edit account                                                                       | `/accounts/new`, `/accounts/detail/edit/?id=<accountId>`                                                              | Page/modal                         |
| Credit card detail                                                                     | `/cards/detail/?id=<cardId>`                                                                                          | Page                               |
| Add card payment                                                                       | `/cards/detail/payment/?id=<cardId>`                                                                                  | Modal                              |
| Add/edit EMI                                                                           | `/cards/detail/emi/new/?id=<cardId>`, `/emi/detail/edit/?id=<emiId>`                                                  | Modal                              |
| EMI detail                                                                             | `/emi/detail/?id=<emiId>`                                                                                             | Page                               |
| Recurring list                                                                         | `/recurring`                                                                                                          | Page                               |
| Recurring detail                                                                       | `/recurring/detail/?id=<recurringId>`                                                                                 | Page                               |
| Add/edit recurring                                                                     | `/recurring/new`, `/recurring/detail/edit/?id=<recurringId>`                                                          | Page/modal                         |
| Resume subscription                                                                    | `/recurring/detail/resume/?id=<recurringId>`                                                                          | Dialog                             |
| Loans list                                                                             | `/loans`                                                                                                              | Page                               |
| Add loan                                                                               | `/loans/new`                                                                                                          | Modal                              |
| Loan detail                                                                            | `/loans/detail/?id=<loanId>`                                                                                          | Page                               |
| Lending ledger                                                                         | `/lending`                                                                                                            | Page                               |
| Person detail                                                                          | `/lending/detail/?id=<personId>`                                                                                      | Page                               |
| Add/edit lending entry                                                                 | `/lending/detail/entry/new/?personId=<personId>`, `/lending/detail/entry/edit/?personId=<personId>&entryId=<entryId>` | Modal                              |
| Settle up                                                                              | `/lending/detail/settle/?id=<personId>`                                                                               | Modal                              |
| Monthly replay                                                                         | `/replay`                                                                                                             | Page                               |
| 12-month outlook                                                                       | `/future`                                                                                                             | Page                               |
| Profile                                                                                | `/profile`                                                                                                            | Page                               |
| Email management hub                                                                   | `/email`                                                                                                              | Page                               |
| Transaction mails                                                                      | `/email/transactions`                                                                                                 | Page                               |
| Statement mails                                                                        | `/email/statements`                                                                                                   | Page                               |
| PDF password prompt                                                                    | inline dialog                                                                                                         | Dialog                             |
| Demat statements                                                                       | `/email/demat`                                                                                                        | Page                               |
| Demat investment picker                                                                | `/email/demat/match/?id=<candidateId>`                                                                                | Dialog                             |
| Finance chat                                                                           | `/chat`                                                                                                               | Page (deferred)                    |
| Settings                                                                               | `/settings`                                                                                                           | Page                               |
| Dashboard reorder                                                                      | `/settings/dashboard`                                                                                                 | Page                               |
| Backup/restore                                                                         | `/backup`                                                                                                             | Page                               |

**Route rule (D-29):** no route may use a dynamic path segment for entity data. Entity selection is a
query parameter on a static page, because the app is a static export and IDs exist only in the
browser.

### 4.2 Cross-cutting route behaviour

| Required behaviour                                   | Web equivalent                                                                                    |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Add tab opens a sheet then restores the previous tab | `/flow/new` as an intercepting route over the current page; closing returns to the previous route |
| Analyze heat map → Flow day filter                   | `/flow?date=2026-11-14`; Flow reads and clears the param after applying                           |
| Deep modal chains                                    | Nested routes keep the parent mounted on desktop; mobile uses a stack with back                   |
| Restore unmounts the app                             | `RestoreState` guard in `(app)/layout.tsx` shows a blocking screen and disables navigation        |
| No deep links in original app                        | All routes above are linkable, subject to local data                                              |

#### Entity ID resolution (D-29)

Every detail page is generated statically and resolves its record in the browser. Resolution must
never surface a host-level 404 and must never query storage until the ID is syntactically valid.

| Input                                                  | Behaviour                                                                                             |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Missing parameter (`/flow/detail/`)                    | Render a "missing reference" panel with a link back to the owning list. Do not read storage.          |
| Malformed value (not a UUID / empty after trim)        | Same panel, reason "invalid reference". Do not read storage.                                          |
| Well-formed but unknown ID                             | Render the shared not-found state ("This record no longer exists"), with links to the list and Today. |
| Soft-deleted record (`deletedAt` set)                  | Treated as unknown; no resurrection.                                                                  |
| Nested IDs partly valid (`personId` ok, `entryId` not) | Whole page renders not-found; no partial data.                                                        |
| Extra unknown query parameters                         | Ignored; never echoed into the DOM.                                                                   |

`/email/demat/match/?id=` and `/today/categories/?id=` follow the same table. The app never
redirects to a fallback silently, because that hides broken links.

### 4.3 Responsive navigation

| Breakpoint            | Navigation                                                                                                                                                                    |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `< 768px` (mobile)    | Bottom tab bar: Today, Flow, Analyze, Invest, plus a floating **Add** action. Detail screens are full-page. Sheets slide up.                                                  |
| `768–1023px` (tablet) | Left icon rail + content. Lists open details in a side panel where space allows.                                                                                              |
| `≥ 1024px` (desktop)  | Sidebar with labels, content column, optional right inspector for context (e.g. transaction details). Dialogs instead of sheets. Keyboard shortcuts + command palette (`⌘K`). |

**Rules**

- No horizontal scrolling at any width; tables become card lists on mobile.
- Charts get a minimum height and a text summary for screen readers.
- Touch targets ≥ 44 px; focus rings always visible.
- Amounts use tabular numerals; privacy mode masks them consistently.

---

## 5. TypeScript data model

> Naming: `id` is the stable identity (legacy v1 backups call it `backupID`; mapped on import). All money is `Paise` (integer). All dates are `Instant` (epoch ms) plus `localDate` (`YYYY-MM-DD`, Asia/Kolkata).

### 5.1 Primitives and enums

```ts
export type UUID = string;
export type Paise = number; // integer minor units
export type Instant = number; // epoch milliseconds
export type LocalDate = string; // 'YYYY-MM-DD' in Asia/Kolkata

export type AccountType = "bank" | "cash" | "wallet" | "creditCard";
export type CardNetwork = "visa" | "mastercard" | "rupay" | "amex" | "diners";

export type TransactionType =
  | "income"
  | "expense"
  | "selfTransfer"
  | "refund"
  | "cashWithdrawal"
  | "interest"
  | "dividend"
  | "taxAndFee"
  | "adjustment";

export type PaymentMethod = "cash" | "upi" | "card" | "netBanking" | "wallet" | "other";

export type Cadence = "daily" | "monthly" | "quarterly" | "halfYearly" | "yearly";

export type InstrumentType =
  | "mutualFund"
  | "stock"
  | "epf"
  | "gold"
  | "silver"
  | "chitFund"
  | "recurringDeposit"
  | "platinum"
  | "other";

export type LendingKind = "lent" | "repaymentReceived" | "borrowed" | "repaymentMade";

export type CardPaymentType = "billPayment" | "cashAdvance";

export type EventType =
  | "expense"
  | "income"
  | "creditCardPurchase"
  | "creditCardPayment"
  | "emi"
  | "subscription"
  | "insurancePremium"
  | "investment"
  | "lending"
  | "borrowing"
  | "splitExpense"
  | "transfer"
  | "refund"
  | "cashWithdrawal"
  | "interest"
  | "dividend"
  | "loan"
  | "adjustment"
  | "taxAndFee";
```

### 5.2 Entity interfaces

```ts
export interface BaseEntity {
  id: UUID; // stable id; legacy v1 `backupID` maps here
  createdAt: Instant;
  updatedAt: Instant;
  deletedAt?: Instant; // soft delete (D-24)
  deviceId: string;
}

export interface Account extends BaseEntity {
  name: string;
  type: AccountType;
  balanceMinor: Paise; // cards: positive = owed
  creditLimitMinor?: Paise;
  statementDay?: number; // 1–31
  dueDay?: number;
  network?: CardNetwork;
  annualFeeMinor?: Paise;
  feeWaiverSpendTargetMinor?: Paise;
  feeYearStartDate?: LocalDate;
  lastFourDigits?: string;
  statementFetchDay?: number;
}

export interface Category extends BaseEntity {
  name: string;
  icon: string; // Lucide icon name
  isPreset: boolean;
  groupName?: string;
  colorIndex: number; // -1 until assigned
}

export interface Transaction extends BaseEntity {
  amountMinor: Paise; // full bill
  occurredAt: Instant;
  localDate: LocalDate;
  note: string;
  type: TransactionType;
  merchantName?: string;
  accountId?: UUID;
  toAccountId?: UUID;
  categoryId?: UUID;
  paymentMethod?: PaymentMethod;
  paymentMethodsRaw?: string;
  additionalPaymentMethods?: AdditionalPaymentMethod[];
  upiApp?: string;
  paidByPersonId?: UUID;
  isSplit: boolean;
  myPortionMinor?: Paise;
  isLendingRepayment: boolean;
  isCardPaymentSettlement: boolean;
  refundedTransactionId?: UUID;
}

export interface AdditionalPaymentMethod {
  method: PaymentMethod;
  detail: string;
  amountMinor?: Paise;
  upiApp: string;
  accountId?: UUID;
}

export interface Person extends BaseEntity {
  name: string;
}

export interface LendingEntry extends BaseEntity {
  amountMinor: Paise;
  occurredAt: Instant;
  localDate: LocalDate;
  note: string;
  kind: LendingKind;
  personId?: UUID;
  linkedTransactionId?: UUID;
  sourceTransactionId?: UUID;
}

export interface SplitAllocation extends BaseEntity {
  amountMinor: Paise;
  personId?: UUID;
  transactionId?: UUID;
  lendingEntryId?: UUID;
}

export interface RecurringPayment extends BaseEntity {
  name: string;
  expectedAmountMinor: Paise;
  cadence: Cadence;
  startDate: LocalDate;
  categoryId?: UUID;
  accountId?: UUID;
  isSubscription: boolean;
  isNecessary?: boolean;
  isActive: boolean;
  autopayEnabled: boolean;
  isIncome: boolean;
  cancelledDate?: LocalDate;
  isPaused: boolean;
  pausedDate?: LocalDate;
  personId?: UUID;
}

export interface RecurringOccurrence extends BaseEntity {
  parentId?: UUID;
  dueDate: LocalDate;
  expectedAmountMinor: Paise;
  actualAmountMinor?: Paise;
  isPaid: boolean;
  paidDate?: LocalDate;
  isBounced: boolean;
  bouncedDate?: LocalDate;
  linkedTransactionId?: UUID;
}

export interface Investment extends BaseEntity {
  instrumentType: InstrumentType;
  name: string;
  amountMinor: Paise;
  date: LocalDate;
  note: string;
  accountId?: UUID;
  linkedTransactionId?: UUID;
  isRecurring: boolean;
  isActive: boolean;
  isPaused: boolean;
  pausedDate?: LocalDate;
  cadence?: Cadence;
  autopayEnabled: boolean;
  priorAmountMinor: Paise;
  currentValueMinor?: Paise;
  lastValuationDate?: LocalDate;
  upstoxHoldingName?: string;
}

export interface InvestmentOccurrence extends BaseEntity {
  parentId?: UUID;
  dueDate: LocalDate;
  expectedAmountMinor: Paise;
  actualAmountMinor?: Paise;
  isContributed: boolean;
  contributedDate?: LocalDate;
  isBounced: boolean;
  bouncedDate?: LocalDate;
  isPaused: boolean;
  pausedDate?: LocalDate;
  linkedTransactionId?: UUID;
}

export interface CreditCardEMI extends BaseEntity {
  name: string;
  accountId?: UUID;
  principalAmountMinor: Paise;
  monthlyAmountMinor: Paise;
  tenureMonths: number;
  startDate: LocalDate;
  isActive: boolean;
}

export interface EMIInstallment extends BaseEntity {
  parentId?: UUID;
  installmentNumber: number;
  dueDate: LocalDate;
  amountMinor: Paise;
  isPaid: boolean;
  paidDate?: LocalDate;
  linkedTransactionId?: UUID;
}

export interface Loan extends BaseEntity {
  name: string;
  principalAmountMinor: Paise;
  interestRate?: number; // informational only
  emiAmountMinor: Paise;
  tenureMonths: number;
  startDate: LocalDate;
  accountId?: UUID;
  isActive: boolean;
}

export interface LoanInstallment extends BaseEntity {
  parentId?: UUID;
  installmentNumber: number;
  dueDate: LocalDate;
  amountMinor: Paise;
  isPaid: boolean;
  paidDate?: LocalDate;
  linkedTransactionId?: UUID;
}

export interface CardPayment extends BaseEntity {
  type: CardPaymentType;
  amountMinor: Paise;
  feeAmountMinor?: Paise;
  extraUnloggedAmountMinor: Paise;
  extraAmountCategoryId?: UUID;
  date: LocalDate;
  note: string;
  cardId?: UUID;
  sourceAccountId?: UUID;
  cardTransactionId?: UUID;
  sourceTransactionId?: UUID;
  feeTransactionId?: UUID;
}

export interface MoneyEvent extends BaseEntity {
  type: EventType;
  amountMinor: Paise;
  occurredAt: Instant;
  localDate: LocalDate;
  note: string;
  accountId?: UUID;
  toAccountId?: UUID;
  categoryId?: UUID;
  merchant?: string;
  personId?: UUID;
  paymentMethod?: PaymentMethod;
  upiApp?: string;
  isSplit: boolean;
  myPortionMinor?: Paise;
  sourceType:
    "transaction" | "recurring" | "investment" | "emi" | "loan" | "cardPayment" | "lending";
  sourceId: UUID;
  tokens: string[]; // lowercase search tokens (multiEntry)
}
```

### 5.3 Supporting tables

```ts
export interface Settings {
  id: "app";
  salaryDay: number;
  salaryDayMode: "first" | "last" | "custom";
  autoLockMinutes: number;
  biometricLockEnabled: boolean;
  autoBackupEnabled: boolean;
  autoBackupHour: number;
  autopayHour: number;
  autoEmailFetchEnabled: boolean;
  autoEmailFetchHour: number; // fixed 22
  dailyReminderEnabled: boolean;
  dailyReminderHour: number;
  dailyReminderMinute: number;
  gmailSenderTerms: string;
  gmailStatementSenderTerms: string;
  gmailDematSenderTerms: string;
  knownUPIApps: string;
  dashboardSectionOrder: string[]; // replaces the JSON-in-UserDefaults hack
  dashboardHiddenSections: string[];
  hideAutoRecurringTransactions: boolean;
  amountsHidden: boolean;
  categoryColorPaletteOrder: number[];
  timezone: string; // default 'Asia/Kolkata'
  currency: "INR";
  aiProvider: "none" | "server" | "byok";
  onboardingCompleted: boolean; // FP-1.1 local onboarding; no app identity
  updatedAt: Instant;
}

export interface SecretRecord {
  id: UUID;
  kind: "pdfStatement" | "pdfDemat" | "aiApiKey" | "oauth";
  refId?: string; // e.g. card last-4 or sender
  ciphertext: ArrayBuffer;
  iv: Uint8Array;
  createdAt: Instant;
}

export interface ImportBatch {
  id: UUID;
  kind: "email" | "statement" | "demat";
  status: "fetching" | "review" | "done" | "failed" | "expired";
  createdAt: Instant;
  sourceLabel: string;
  error?: string;
}

export interface ImportCandidate {
  id: UUID;
  batchId: UUID;
  kind: "transaction" | "statementLine" | "holding";
  status: "pending" | "accepted" | "rejected" | "edited";
  fingerprint: string; // dedupe key
  payload: unknown; // typed per kind, validated by Zod
  createdAt: Instant;
}

export interface JobRun {
  id: string; // 'autopay' | 'autoBackup' | 'autoEmailFetch' | 'statementCheck:<id>'
  lastRunAt?: Instant;
  lastRunLocalDate?: LocalDate;
  lastResult: "ok" | "error" | "skipped";
  error?: string;
}

export interface SyncLogEntry {
  id: UUID;
  entity: string;
  entityId: UUID;
  op: "upsert" | "delete";
  at: Instant;
  deviceId: string;
}
```

### 5.4 Legacy-backup entity mapping (v1 → web)

| Legacy v1 / original app       | Web                                                | Notes                                                |
| ------------------------------ | -------------------------------------------------- | ---------------------------------------------------- |
| `backupID: UUID` (v1)          | `id: UUID`                                         | 1:1, preserved on import                             |
| `Double` rupees (v1)           | `*Minor: Paise`                                    | exact integer conversion `Math.round(x*100)` (D-02)  |
| `Date`                         | `occurredAt` + `localDate`                         | split for querying                                   |
| Optional relationships         | `*Id?: UUID`                                       | flat, resolved in repositories                       |
| `paymentMethodsRaw` + JSON     | `paymentMethodsRaw?` + `additionalPaymentMethods?` | preserve both; v2 keeps them; v1 export omits extras |
| `MoneyEvent`                   | `events` (derived)                                 | not authoritative (D-01)                             |
| `UserDefaults` keys (original) | `settings` row                                     | single source (D-22)                                 |

---

## 6. IndexedDB schema (Dexie)

### 6.1 Tables and indexes

```ts
// illustrative: src/data/db/schema.ts
this.version(1).stores({
  accounts: "id, type, name, createdAt, deletedAt",
  categories: "id, name, groupName, isPreset",
  transactions:
    "id, localDate, type, accountId, toAccountId, categoryId, paidByPersonId, merchantName, refundedTransactionId, [localDate+type], [accountId+localDate], [categoryId+localDate], [localDate+accountId]",
  people: "id, name, createdAt",
  lendingEntries:
    "id, personId, localDate, kind, linkedTransactionId, sourceTransactionId, [personId+localDate]",
  splitAllocations: "id, transactionId, personId, lendingEntryId, [transactionId+personId]",
  recurringPayments:
    "id, name, cadence, isActive, isPaused, accountId, categoryId, [isActive+isPaused]",
  recurringOccurrences:
    "id, parentId, dueDate, isPaid, isBounced, [parentId+dueDate], [isPaid+dueDate]",
  investments: "id, instrumentType, name, isRecurring, isActive, isPaused",
  investmentOccurrences:
    "id, parentId, dueDate, isContributed, isBounced, isPaused, [parentId+dueDate], [isContributed+dueDate]",
  creditCardEMIs: "id, accountId, isActive, name",
  emiInstallments: "id, parentId, dueDate, isPaid, [parentId+dueDate], [isPaid+dueDate]",
  loans: "id, isActive, name",
  loanInstallments: "id, parentId, dueDate, isPaid, [parentId+dueDate], [isPaid+dueDate]",
  cardPayments: "id, cardId, sourceAccountId, localDate, type",
  events:
    "id, localDate, type, accountId, categoryId, personId, sourceType, sourceId, *tokens, [type+localDate], [localDate+type]",
  settings: "id",
  secrets: "id, kind, refId",
  importBatches: "id, kind, status, createdAt",
  importCandidates: "id, batchId, status, fingerprint, [batchId+status]",
  jobRuns: "id",
  meta: "key",
  syncLog: "id, at, entity, entityId",
});
```

### 6.2 Why these indexes

| Query                        | Index                                       |
| ---------------------------- | ------------------------------------------- |
| Transactions for a day/month | `localDate`, `[localDate+type]`             |
| Transactions for an account  | `[accountId+localDate]`                     |
| Category spend in a period   | `[categoryId+localDate]`                    |
| Pending dues                 | `[isPaid+dueDate]` on each occurrence table |
| Person ledger                | `[personId+localDate]`                      |
| Event search                 | `*tokens` multiEntry + `[type+localDate]`   |
| Import queue                 | `[batchId+status]`                          |

**Dexie limitations accepted:** no joins, no `SUM`, no `LIKE` (use token index). Aggregations run in the domain layer over indexed ranges.

### 6.3 Migrations

Rules:

1. Every schema change increments the Dexie version and adds an `.upgrade()` function.
2. Migrations are pure and tested with fixtures.
3. Data migrations that change units (e.g. rupees → paise) are explicit, logged, and idempotent.
4. A `meta.schemaVersion` row mirrors the Dexie version for the backup codec.

Example shape (illustrative):

```ts
this.version(2)
  .stores({
    transactions: "id, localDate, type, accountId, ... , *tokens",
  })
  .upgrade(async (tx) => {
    await tx
      .table("transactions")
      .toCollection()
      .modify((t) => {
        t.tokens = buildTokens(t); // additive, idempotent
      });
  });
```

### 6.4 Cascade and transaction semantics

IndexedDB has no foreign keys. Repositories implement:

| Parent delete            | Behaviour                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `Transaction`            | delete `splitAllocations`, then their `lendingEntries`; nullify `refundedTransactionId` on refunds                  |
| `Person`                 | delete `lendingEntries` and `splitAllocations`; nullify references                                                  |
| `RecurringPayment`       | delete `recurringOccurrences`                                                                                       |
| `Investment`             | delete `investmentOccurrences`                                                                                      |
| `CreditCardEMI` / `Loan` | delete installments                                                                                                 |
| `Account`                | safe-delete: nullify references (transactions kept, not destroyed), then account (user-approved; see `accounts.ts`) |
| `Category`               | nullify `categoryId` on transactions/recurring; warn if in use                                                      |

All multi-table mutations run inside `db.transaction('rw', tables, fn)` and update `events` in the same transaction.

**New-write reference validation (Checkpoint 2B, `src/data/repositories/transactions.ts`):** `transactions.create`/`update`
reject a write that would introduce a dangling reference — `accountId`, `toAccountId`, `categoryId`, `paidByPersonId`,
`refundedTransactionId` must resolve — instead of silently skipping the balance effect; atomic abort. `applyBalance`
silently no-ops on a missing account only on already-created rows during reversal/cascade, never on `create`/`update`.
Imported/restored legacy rows go through `put`/`bulkPut` and may carry missing links (see §6.5); they are preserved,
not fabricated.

**(Checkpoint 2B additions.)** `recurringOccurrences`/`investmentOccurrences`/`emiInstallments`/`loanInstallments`
`create`/`update` reject a dangling `parentId` and dangling `linkedTransactionId` (not `put`, the restore/legacy path;
not `remove`); combined with `transactions` checks no _new_ write introduces an invalid payment relationship; legacy/
restored rows remain + are reported (`scanOrphans`/`unresolvedLegacyLinks`), not fabricated. `create`/`update` also
reject invalid monetary values and mismatched relationships:
`amountMinor` must be a finite safe-integer paise and **non-negative unless `type:"adjustment"`** (adjustment carries a
signed amount; `05` §2); `assertPaise`. A refund cannot reference itself (`refundedTransactionId !== id`); a
transfer-like row cannot target its own source account (`toAccountId !== accountId`); same-account transfer is a no-op
net-zero in `applyTransfer`/`reverseTransfer` (never creates/destroys money). Invalid monetary values are reported
(`scanAmounts`, integer paise + non-finite + illegitimate-negative; adjustment `amountMinor` exempt) and are
**never silently recalculated/repaired**; `recalculateBalances` is read-only preview and **skips** corrupt stored
rows instead of crashing.

**Linked-payment relationship contracts (Checkpoint 2B, `src/data/repositories/linked-payments.ts`):** bounded atomic
commands for recurring occurrences, investment contributions, credit-card-EMI installments and loan installments.
`record*` creates the payment `Transaction`, moves balance, syncs `events`, sets `linkedTransactionId` to the created
transaction, all in ONE `write()`; **idempotent** (already paid/contributed → no duplicate transaction/balance/event);
**reversal** `reverse*` uses the stored `linkedTransactionId` (not a caller-supplied id) to reverse the ORIGINAL
transaction exactly once via `transactions.remove`, clears `isPaid`/`isContributed` + date + `actualAmountMinor` +
`linkedTransactionId`, removes the event, restores balance; **repeated reversal is a no-op**; **missing or mismatched
references fail safely** (`not-found`; `validation`; linked transaction absent OR **shared by more than one row**;
`parentId` unresolvable; caller-supplied `payment`/`investment`/`emi`/`loan` id must equal `parentId`; `accountId`/
`categoryId` must resolve), never silently unpaid, never reverse twice; **legacy paid rows without
`linkedTransactionId` are preserved + reported** (`unresolvedLegacyLinks()`; also reports dangling target and shared
target), reversal reverses nothing; **explicit no-transaction** payments (`createTransaction:false`) are distinguished
(`status:"no-transaction"`, no transaction/balance, `linkedTransactionId` unset; reversal `reversed-unlinked-legacy`
reverses nothing); reversal status `reversed-unlinked-legacy`;
amount/type/date/category rules unchanged (reuse `markOccurrencePaid`/`markOccurrenceContributed`/
`markEmiInstallmentPaid`/`markLoanInstallmentPaid`); no financial-rule or architecture change; no Phase-3 UI; `Result`
returned, never throws across layers. `transactions.remove` already nullifies `linkedTransactionId` + un-pays
occurrences/installments when a payment transaction is deleted (D-01).

### 6.5 Integrity and recovery

- `health` page runs (`src/data/repositories/integrity.ts` `runIntegrityCheck`): orphan scan (missing FK targets,
  including `linkedTransactionId`, `cardTransactionId`, `sourceTransactionId`, `feeTransactionId`,
  `refundedTransactionId`, `linkedTransactionId` source etc.), duplicate `id`, **invalid monetary values**
  (non-finite/NaN; **non-integer / non-safe-integer paise**; negative on fields that cannot be negative;
  **legitimate signed `adjustment` `amountMinor` NOT flagged**),
  `events` drift count, balance recalculation diff. **Classification:** structural corruption (orphans/duplicates) vs
  invalid monetary values (`amountProblems`) vs **legitimate signed adjustments** vs **legacy balance discrepancies**
  (`balanceDiffs`, from-zero recompute vs stored incl. manual/initial balance; NOT `ok`-blocking, NOT auto-repaired) vs
  **invalid payment relationships** (`scanOrphans` `linkedTransactionId` dangling + `unresolvedLegacyLinks`
  paid-without-link) vs **derived event drift** (`eventsDrift`). **Read-only; never silently recalculates, repairs, or
  overwrites financial data**; `ok` = no orphan/duplicate/amount/drift (not `balanceDiffs`); separate legacy unresolved
  links reported. `unresolvedLegacyLinks()` preserves + reports legacy missing links; nothing is fabricated.
- `rebuildEvents()` regenerates the projection from source entities.
- `repairOrphans()`: **documented but NOT implemented** in `src` (no such function). Orphans are **reported** read-only
  (`scanOrphans`); **no automatic orphan repair**; nothing silently recalculated/repaired/overwritten. (Known defect
  `11` W-27; `07`.) Do not claim `repairOrphans()`.
- Restore procedure (Checkpoint 2B.1, D-07): parse-first → **ONE all-store `rw`** restore transaction containing
  clear → insert → rebuild `events` → settings → **structural verification** → **abort**; **no post-commit rollback**
  (`rollbackTo` removed). `snapshotDatabase` retained for consistent reads; `applyParsedBackupCore` shared;
  `applyParsedBackup` retained standalone. On any failure nothing commits; existing financial data intact.
- **Restore acceptance (Checkpoint 2B.1 Task 2; `restore.ts` `verifyRestore`):** parse-first; **strict monetary
  validation for native V2** in `v2.ts` BEFORE any write (reject non-finite/NaN; non-safe-integer; fractional paise;
  prohibited negative `amountMinor`+fields; only `adjustment.amountMinor` signed; **`accounts.balanceMinor` may be
  negative** [overdraft/overpaid-card]; lending amounts non-negative but net `personNetBalanceMinor` can be signed);
  **structural** problems (counts, orphans, duplicate ids, `events` drift) FAIL → abort; **balance-reconstruction
  discrepancies (`balanceDiffs`) + amount findings remain INFORMATIONAL** unless a verified invariant violation;
  nothing silently recalculated/repaired/overwritten. **V1 retained PERMISSIVE** with explicit `V1ParseReport`;
  recoverable legacy issues reported, not silently repaired. See `07-risks-and-issues.md`.
- **Restore concurrency (Checkpoint 2B.1):** single all-store `rw` + IndexedDB cross-connection serialization.
  No concurrent `rw` can commit during snapshot+replacement+verification; verification on consistent state; no rollback
  → **no rollback can overwrite unrelated changes; no concurrent-during-restore write silently erased**; concurrent
  `rw` from another tab is serialized and applied AFTER; **restore replaces the DB**; a concurrent write committed
  before restore acquires `rw` is part of pre-restore state replaced by backup (not silently; restore intent); no
  `navigator.locks`/`BroadcastChannel`/version-CAS added; **not fully atomic across external `verifyAfter` async**
  (`verifyAfter` runs inside `rw`, must only read IndexedDB / be synchronous; no external async; Dexie `write` rules).
  **Browser limitation:** relies on IndexedDB `rw` serialization across connections/tabs (supported browsers); NOT
  claiming real-browser tab-kill recovery; simulated tests only. `navigator.locks` not required. Unsupported
  IndexedDB → restore unavailable (app requires IndexedDB; no compatibility change).

---

## 7. Financial calculation precision

### 7.1 Rules

1. All monetary values are integer paise.
2. No `toFixed`, no `parseFloat` in domain code; parsing happens once at the boundary.
3. Display formatting: `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })` on `minor / 100`.
4. Percentages/ratios may be floating point, computed from integers, and used only for display/thresholds.
5. Comparisons use exact integer equality; reconciliation tolerance is `0` paise (legacy `0.01` becomes exact after paise conversion).
6. Currency conversion is out of scope.

### 7.2 Split allocation (largest remainder; exact integer sums)

Largest-remainder method makes allocations sum exactly:

```
allocate(total, weights[]):
  raw[i] = total * weight[i] / sum(weights)
  base[i] = floor(raw[i])
  remainder = total - sum(base)
  distribute +1 paise to the `remainder` entries with the largest fractional part
  ties broken by index
```

Used for: equal splits, percentage splits, and proportional refund allocation.

### 7.3 Balance semantics (must match `Account+BalanceAdjustment`)

```
balanceDelta(amount, type, accountType):
  if type == 'adjustment': return amount
  direction = isIncomeLike(type) ? +1 : -1
  if accountType in (bank, cash, wallet): return amount * direction
  if accountType == creditCard:            return -amount * direction
```

- Transfers: `applyTransfer` = expense-like on source + income-like on destination, atomic.
- Editing/deleting: reverse old delta, apply new delta, in one transaction.
- Card payments: settlement legs excluded from flow; fee/extra legs are real spend.

### 7.4 Period engine

```
resolvePeriod(mode, settings, now):
  salaryCycle:
    day = mode=='first' ? 1 : mode=='last' ? lastDayOfMonth(now) : clamp(settings.salaryDay,1,31)
    start = day <= today ? dateInMonth(now, day) : dateInMonth(previousMonth(now), day)
    end = addMonths(start, 1)
  monthly: startOfMonth(now) .. startOfNextMonth(now)
  custom: startOfDay(from) .. addDays(startOfDay(to), 1)
```

All boundaries are `LocalDate`; comparisons use inclusive-start/exclusive-end.

### 7.5 Aggregation contract

```
flowTotals(txns):
  income  = Σ effectiveAmount where isIncomeLike && type != refund && !isLendingRepayment && !isCardPaymentSettlement
  expense = Σ effectiveAmount where isExpenseLike && !isExcludedFromFlow
  refunds = Σ effectiveAmount where type == refund
  netExpense = expense - refunds
  net = income - netExpense
```

Category totals: expense-like + refund netting per category, using `effectiveAmount`; uncategorized included so `Σcategories + uncategorized == netExpense`.

**One implementation**, used by Today, Analyze, Replay, and chat tools. No screen-local math.

### 7.6 EMI / loan generation

```
for n in 0..<tenure:
  dueDate = addMonths(startDate, n)
  amount  = monthlyAmount
```

Month-end behaviour uses the integer civil-date `addMonths` clamp (Jan 31 + 1 → Feb 28/29). This is an explicit assumption; no original-app runtime is executed to compare.

---

## 8. Domain services

| Service                      | Responsibility                                      | Ported from                                |
| ---------------------------- | --------------------------------------------------- | ------------------------------------------ |
| `balanceService`             | apply/reverse transaction, transfers, card payments | `Account+BalanceAdjustment`, `CardPayment` |
| `periodService`              | salary cycle, monthly, custom                       | `DashboardView.activeInterval`             |
| `aggregationService`         | flow, category, uncategorized, trends               | `DashboardView`, `DetailedDashboardView`   |
| `splitService`               | allocation + lending entry drafts                   | `AddEditTransactionView`                   |
| `lendingService`             | ledger signs, settle-up drafts                      | `Person`, `LendingEntry`, `SettleUpView`   |
| `recurringService`           | generate 12 months, pause/cancel/restart            | `RecurringOccurrenceGenerator`             |
| `autopayService`             | due detection, eligibility, idempotency             | `AutopayProcessor`                         |
| `emiService` / `loanService` | upfront schedules, pay/unpay                        | generators                                 |
| `investmentService`          | invested value, contribution, valuation             | `Investment`                               |
| `refundMatcher`              | 30-day, amount, merchant, direction                 | `EmailTransactionParser.matchRefund`       |
| `statementReconciler`        | ±1 day, exact amount, direction, last-4             | `StatementReconciler`                      |
| `eventProjector`             | source → `events`                                   | `MoneyEventSync`                           |
| `cardService`                | statement period, utilization, fee waiver           | `CreditCardDetailView`                     |
| `replayService`              | monthly replay + insights                           | `MonthlyReplayView`                        |
| `duesService`                | upcoming dues, commitments, 12-month outlook        | `DashboardView`, `FutureView`              |

### 8.1 Event projection (documented mapping)

| Source                           | Condition                          | Event type           |
| -------------------------------- | ---------------------------------- | -------------------- |
| Transaction                      | `expense` + `isSplit`              | `splitExpense`       |
| Transaction                      | `expense` on card                  | `creditCardPurchase` |
| Transaction                      | `selfTransfer`                     | `transfer`           |
| Transaction                      | `refund`                           | `refund`             |
| RecurringOccurrence paid         | category name contains "insurance" | `insurancePremium`   |
| RecurringOccurrence paid         | parent `isIncome`                  | `income`             |
| RecurringOccurrence paid         | otherwise                          | `subscription`       |
| InvestmentOccurrence contributed | —                                  | `investment`         |
| EMIInstallment paid              | —                                  | `emi`                |
| LoanInstallment paid             | —                                  | `loan`               |
| CardPayment                      | `cashAdvance`                      | `cashWithdrawal`     |
| CardPayment                      | `billPayment`                      | `creditCardPayment`  |
| LendingEntry                     | `lent` / `repaymentMade`           | `lending`            |
| LendingEntry                     | `borrowed` / `repaymentReceived`   | `borrowing`          |

**Note:** the coarse mapping keeps event queries simple, but the `events` table also stores `sourceType`/`sourceId` so a richer filter is always possible.

---

## 9. State management

### 9.1 Store inventory

| Store             | Contents                                                     | Persistence            |
| ----------------- | ------------------------------------------------------------ | ---------------------- |
| `useSessionStore` | auth mode (`guest`/`google`), google connected, token expiry | `settings` (mode only) |
| App-lock gate     | Verified grant scoped to the active database and owner       | memory                 |
| `useUIStore`      | sidebar, command palette, theme, density                     | `settings`             |
| `usePrivacyStore` | amounts hidden                                               | `settings`             |
| `useRestoreStore` | restoring flag + progress                                    | memory                 |
| `useImportStore`  | active batch id, selection                                   | memory (data in DB)    |
| `useToastStore`   | transient messages                                           | memory                 |

### 9.2 Data flow

```
User action
  → form (react-hook-form + Zod)
  → command (domain service)
  → repository transaction (Dexie rw)
      → entity write
      → balance update
      → event projection
  → useLiveQuery re-renders affected screens
```

- No component writes Dexie directly.
- No store caches query results.
- Optimistic UI is unnecessary because IndexedDB writes resolve in milliseconds; show a pending state only for multi-table operations.

**Optional cloud flow:** an explicit workspace migration publishes a validated local snapshot through the authenticated
backend, which records owner-scoped durable changes and ordered revisions. A downloaded cloud copy is hydrated into an
owner-specific IndexedDB database. Subsequent local changes may publish as durable commands and receive revisioned
updates; conflict review is explicit, not whole-database last-write-wins. The cloud path does not remove the local
repositories, `UnitOfWork`, financial invariants, or offline behavior.

---

## 10. Offline-first and PWA

| Concern            | Strategy                                                                                                                                                                                                                                                                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App shell          | Generated precache manifest + `public/sw.js`; registration remains enabled. FR6.2, CL7.1 and CL8 record local browser results. Installed-PWA, physical-device and hosted verification remain open in `docs/14-known-issues.md` |
| Navigation         | Network-first navigation with cached-shell/offline fallback                                                                                                                                                                                                                                                                                                      |
| Data               | IndexedDB remains the offline working store; optional cloud mode adds an authenticated owner-scoped replica/sync path                                                                                                                                                                                                                                            |
| Icons/images       | Cache-first, versioned                                                                                                                                                                                                                                                                                                                                           |
| Updates            | `skipWaiting` + toast "New version available"                                                                                                                                                                                                                                                                                                                    |
| Install            | `src/app/manifest.ts` (emitted `manifest.webmanifest`), icons 192/512/maskable, standalone                                                                                                                                                                                                                                                                       |
| Storage durability | **Checkpoint 2D:** `src/data/storage.ts` minimal helper `navigator.storage.estimate()`/`persisted()`/**explicit `persist()`**; unsupported handled; **NOT auto-requested on startup/first-write**; **no claim persistent prevents all loss**; quota-error classified; **backups recommended; browser eviction; private-browsing**; `docs/07-risks-and-issues.md` |
| Background Sync    | Only for flushing a future outbox; never scheduling                                                                                                                                                                                                                                                                                                              |
| Push               | Deferred (D-17)                                                                                                                                                                                                                                                                                                                                                  |

**Offline acceptance:** with the network disabled, the user can open the app, view all screens, add/edit/delete every entity, run reports, import a local PDF/file, and export a backup. Only Google and AI actions fail, with explicit messages.

In cloud mode, offline access requires an installed, selected owner cache and a matching marker that expires with
the fixed seven-day server session. Revalidation leaves session expiry fixed. An expired or rejected session locks
the workspace and preserves pending commands. Valid same-owner authentication resumes replay through existing
revision, conflict and idempotency checks. The marker gates application access. App lock and IndexedDB at-rest
encryption remain deferred. [D-CL-10 through D-CL-12](08-decisions.md#6-approval-record)

---

## 11. Google integration

Two implementations coexist by mode. **Local mode** uses the browser GIS flow below. **Optional cloud mode** uses the
separate B1/B3 backend flow with server-side OAuth state, same-subject Google sign-in, encrypted same-subject Gmail
consent, and token refresh. Cloud Gmail ingestion remains authorization- and verification-gated; the local flow does not
imply that public Gmail launch approval (D-11) has been granted.

### 11.1 Local-mode OAuth (historical D-10 option A)

```
User clicks "Connect Google"
  → GIS initTokenClient({ client_id, scope, callback })
  → access token in memory (never persisted)
  → token expiry tracked; on 401, request a new token (may prompt)
```

Scopes:

- `https://www.googleapis.com/auth/gmail.readonly`
- `https://www.googleapis.com/auth/drive.appdata`

Rules:

- Token lives in a module-level variable + `useSessionStore` expiry, not `localStorage`.
- A context-loss (reload) requires re-consent; acceptable for v1.
- The OAuth client is configured via `NEXT_PUBLIC_GOOGLE_CLIENT_ID`.
- Self-hosters supply their own client; the app never ships a secret.

### 11.2 Gmail

| Operation   | Endpoint                                                          |
| ----------- | ----------------------------------------------------------------- |
| Search      | `GET /gmail/v1/users/me/messages?q=...`                           |
| Get message | `GET /gmail/v1/users/me/messages/{id}?format=full`                |
| Attachment  | `GET /gmail/v1/users/me/messages/{id}/attachments/{attachmentId}` |

- Search window: `newer_than:30d` for transactions, `newer_than:6m` for statements.
- Dedupe: `importedMessageIds` in `meta` (bounded: keep last 5,000 with timestamps; prune older).
- Batched with concurrency 3 and exponential backoff on 429/5xx.

### 11.3 Drive

- File: `panam_backup.json` in `spaces=appDataFolder`.
- List → match by name → `files.update` or `files.create`.
- Multipart upload; `alt=media` for download.
- Backup includes `exportedAt`, `version`, `deviceId`.

**Important (G-02, Q-2):** Google documents `appDataFolder` as accessible only to the application that created it. Whether a **second OAuth client in the same Google Cloud project** inherits access is **unverified** — reports conflict. The owner controls the Google Cloud project, so the plan is to add a Web client there and test with `files.list(spaces=appDataFolder)` before building Drive UI (Phase 9 gate). If access fails, users must re-enter data or transfer a backup file by other means, and the limitation must be disclosed. Do not tell users their old backup is readable until the spike proves it.

### 11.4 Failure handling

| Failure            | Behaviour                                 |
| ------------------ | ----------------------------------------- |
| No token / expired | Prompt to reconnect; do not silently fail |
| 401                | Clear token, retry once after re-auth     |
| 403 scope          | Explain which scope is missing            |
| 429                | Backoff, show retry                       |
| Offline            | Queue nothing; show "requires connection" |

---

## 12. PDF, OCR, and AI

### 12.1 PDF pipeline

```
File/attachment bytes
  → pdf.worker (pdfjs-dist)
  → password? → prompt → retry
  → text per page (with positions)
  → chunk (≈2,500 chars, 250 overlap)
  → deterministic line extractor → optional AI extractor
  → StatementLineItem[] → reconciler → ImportCandidate[]
```

- Encrypted PDFs: `getDocument({ data, password })`; `onPassword` callback.
- Scanned PDFs with no text layer → OCR path.
- Temp files: none; bytes stay in memory/worker. Blob URLs revoked after use.

### 12.2 OCR

- `tesseract.js` worker, `eng` + numeric whitelist.
- Lazy-loaded on first use; progress UI.
- Image never uploaded.

### 12.3 AI provider interface

```ts
export interface AiParseRequest<T> {
  kind: "email" | "statement" | "demat" | "receipt" | "voice";
  text: string;
  schema: ZodSchema<T>;
  instructions: string;
}

export interface AiProvider {
  readonly id: "none" | "server" | "byok";
  isAvailable(): Promise<boolean>;
  parse<T>(req: AiParseRequest<T>): Promise<T[]>;
  chat?(messages: ChatMessage[], tools: ReadonlyTool[]): AsyncIterable<ChatChunk>;
}
```

Implementations:

- `NoAiProvider`: always unavailable → deterministic-only UI.
- `ServerAiProvider`: POST to `/api/ai/parse` (approved only).
- `ByokAiProvider`: key decrypts from `secrets`, calls provider directly.

**Guardrails:** every AI output is validated by Zod and cross-checked against the source text (amount appears in source, name appears in source) before becoming a candidate. AI never writes entities directly.

### 12.4 Voice

`SpeechRecognition` adapter → transcript → same parser pipeline. If unsupported, a text field with the same command grammar.

---

## 13. Automation and notifications

### 13.1 Scheduler

```
App start / visibilitychange → runDueJobs(now):
  for job in [autopay, autoBackup, autoEmailFetch, statementCheck]:
    if job.enabled && now.localHour >= job.hour && job.lastRunLocalDate != today:
      acquire run lock (jobRuns, compare-and-set)
      execute
      record result
```

- Idempotent per local day.
- Each job runs in a Dexie transaction where it mutates data.
- Missed days are not replayed in bulk (one catch-up run).
- A visible "last run" status lives in Settings.

### 13.2 Notifications

| Type                        | v1                                        |
| --------------------------- | ----------------------------------------- |
| In-app toast/banner         | Yes                                       |
| Notification API while open | Yes (permission requested on user action) |
| Daily reminder              | In-app + Notification API while open      |
| Web Push (closed tab)       | Deferred (needs backend)                  |

**Honest limitation:** "remind me at 22:00 even if the browser is closed" is not achievable without push infrastructure. The UI must say so.

---

## 14. Backup import/export

### 14.1 Import v1 (`panam_backup.json`)

Steps:

1. Parse JSON, validate with a permissive Zod schema (`version: 1`).
2. Convert rupees → paise (`Math.round(x * 100)`).
3. Map `backupID` → `id`.
4. Insert entities in dependency order; resolve FKs by ID.
5. Apply documented defaults:

| Missing field                   | Default                                          |
| ------------------------------- | ------------------------------------------------ |
| `Category.colorIndex`           | `-1`, then assign from palette deterministically |
| `Account.statementFetchDay`     | `undefined` (no auto statement check)            |
| `RecurringPayment.isPaused`     | `false`                                          |
| `Investment.currentValue`       | `undefined` (no return shown)                    |
| `Transaction.paymentMethodsRaw` | derive from `paymentMethod`                      |
| `RecurringOccurrence.isBounced` | `false`                                          |
| Settings (except four lists)    | app defaults                                     |
| `MoneyEvent`                    | rebuild from sources                             |

6. Rebuild `events`.
7. Report a summary: imported counts + fields that were defaulted.

**Never silently discard:** the summary lists every lossy field so the user can re-enter data.

### 14.2 Export

| Format                     | Contents                                                        | Use                                              |
| -------------------------- | --------------------------------------------------------------- | ------------------------------------------------ |
| **v2 (default)**           | All entities, all fields, settings, `schemaVersion`, `deviceId` | Full fidelity, future web import                 |
| **v1-compatible (legacy)** | Exactly the legacy v1 mirror shape                              | Legacy-compatible restore; no new iOS dependency |

Both are deterministic JSON (sorted keys, ISO dates for v1, `amount` in rupees).

### 14.3 Round-trip test

A golden fixture: legacy v1 backup → import → export v1 → structural diff against the original (ignoring known-lossy fields) must be empty. This is a blocking test for Phase 2.

---

## 15. Security and privacy

### 15.1 Threat model

| Threat                          | Mitigation                                                              |
| ------------------------------- | ----------------------------------------------------------------------- |
| XSS reading financial data      | Strict CSP, no third-party scripts, sanitized HTML only, React escaping |
| Token theft                     | Tokens in memory, short-lived, never in storage                         |
| Secret exposure                 | AES-GCM encryption, non-extractable key, optional passphrase            |
| Device theft                    | App lock is a UI gate only; encrypted local secrets do **not** encrypt the IndexedDB ledger |
| Malicious backup file           | Zod validation, size limits, no code execution                          |
| Malicious PDF                   | PDF.js sandboxed; no JS execution from PDFs; worker isolation           |
| Prompt injection via email text | AI output validated + source cross-check; AI cannot write               |
| Supply chain                    | Lockfile, `npm audit`, minimal deps, SRI for external assets            |
| Data exfiltration by extension  | Out of scope; documented                                                |

### 15.2 Headers

```
Content-Security-Policy: default-src 'self';
  script-src 'self';
  style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob:;
  connect-src 'self' https://*.googleapis.com;
  frame-ancestors 'none';
  object-src 'none';
Strict-Transport-Security: max-age=63072000; includeSubDomains
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Permissions-Policy: camera=(self), microphone=(self), geolocation=()
```

`'unsafe-inline'` for styles is required by some chart/library patterns; if avoidable, remove it.

### 15.3 Data classification

| Class       | Examples                              | Storage                                              |
| ----------- | ------------------------------------- | ---------------------------------------------------- |
| Critical    | PDF passwords, API keys, OAuth tokens | Encrypted / memory only                              |
| Sensitive   | Amounts, notes, merchants, balances   | IndexedDB plaintext (device-protected by OS profile) |
| Operational | Settings, job runs                    | IndexedDB                                            |
| Public      | App assets                            | Cache                                                |

**Explicit limitation (confirmed 2026-12-01, Q-4):** IndexedDB is not encrypted at rest beyond the OS profile. Only secrets (PDF passwords, AI keys) are AES-GCM encrypted. A passphrase-encrypted vault is a future option, not v1.

---

## 16. Error handling and recovery

### 16.1 Error taxonomy

| Kind               | Example                                  | UX                                 |
| ------------------ | ---------------------------------------- | ---------------------------------- |
| `ValidationError`  | amount ≤ 0, missing account              | inline field error                 |
| `DomainError`      | overpay beyond balance, invalid transfer | inline + explanation               |
| `NotFoundError`    | deleted record                           | recover to list                    |
| `StorageError`     | quota exceeded, blocked DB               | blocking banner + export advice    |
| `IntegrationError` | Google 401/429, AI unavailable           | retry + settings link              |
| `ImportError`      | malformed backup, encrypted PDF          | detailed report, no partial import |

### 16.2 Patterns

- Commands return `Result<T, AppError>`; no thrown strings.
- Every route has an `error.tsx` boundary and a `not-found.tsx`.
- All writes are transactional; a failed multi-step write leaves no partial state.
- Restore is all-or-nothing (**single all-store `rw` + abort; NO rollback**; Checkpoint 2B.1/2D; `snapshot + rollback` superseded).
- Import is staged: validate everything, then commit.
- A global `unhandledrejection` handler logs locally (no network) and shows a recovery dialog.

### 16.3 Recovery tools (`/health`)

- Rebuild events.
- Orphan scan (read-only report; **`repairOrphans()` NOT implemented; no automatic orphan repair**).
- Recalculate balances from transactions (with diff preview).
- Verify backup integrity.
- Reset app (double confirmation, requires export).

---

## 17. Testing strategy

### 17.1 Pyramid

| Level       | Tool                    | Scope                                                        | Target                  |
| ----------- | ----------------------- | ------------------------------------------------------------ | ----------------------- |
| Unit        | Vitest                  | money, periods, aggregation, generators, matchers, projector | ~70% of domain branches |
| Property    | fast-check              | allocation sums, refunds never exceed debit, invariants      | key invariants          |
| Integration | Vitest + fake-indexeddb | repositories, cascades, migrations, backup codecs            | all repositories        |
| Component   | Testing Library         | forms, validation, masking, empty states                     | critical forms          |
| E2E         | Playwright              | onboarding, CRUD, offline, import, responsive                | core journeys           |
| A11y        | axe-core                | every route                                                  | no serious violations   |
| Visual      | Playwright screenshots  | dashboards at 3 breakpoints                                  | optional gate           |

### 17.2 Golden fixtures

| Fixture                                              | Purpose                                 | Status                                                        |
| ---------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------- |
| `src/data/backup/fixtures/backup-v1-minimal.json`    | import smoke                            | present                                                       |
| `src/data/backup/fixtures/backup-v1-full.json`       | every entity, every optional field      | present                                                       |
| domain golden dataset `src/domain/testing/golden.ts` | aggregation outputs for period fixtures | present                                                       |
| email text cases (6 Indian senders)                  | deterministic parser cases              | **planned, Phase 8** (not in repo yet; no dangling reference) |
| statement PDFs (text/encrypted/scanned)              | PDF pipeline cases                      | **planned, Phase 8**                                          |
| demat PDFs (holdings-table variants)                 | demat pipeline cases                    | **planned, Phase 8**                                          |

### 17.3 Critical E2E journeys

1. First run → seed categories → add account → add expense → Today totals update.
2. Split expense → allocations → person balance → settle up.
3. Transfer → balances move → excluded from flow.
4. Credit card purchase → card debt → pay bill → no double-count.
5. Recurring template → generate 12 months → mark paid → linked transaction.
6. Autopay after configured hour → idempotent on second open.
7. EMI/loan creation → installments → pay/unpay.
8. Import v1 backup → counts + totals match fixture.
9. Export v1 → re-import → no diff (except documented defaults).
10. Offline: disable network → full CRUD + report.
11. Restore: corrupt file → no data loss.
12. Responsive: same journey at 390/768/1440 px.

### 17.4 Verification gates

- Domain coverage ≥ 85% on `domain/services` and `domain/money`.
- No `any` in `domain/` and `data/`.
- Lint boundary rule passes.
- Playwright runs against a production build.
- Bundle budget enforced in CI.

---

## 18. Deployment

| Item          | Requirement                                                                                                                                                    |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host          | The existing Vercel origin serves the static export. Local mode needs no backend. Optional cloud mode adds a `/api/*` rewrite to a separately deployed Neon Function. |
| HTTPS         | Required (SW, WebAuthn, sessions, cookies, clipboard)                                                                                                         |
| Env vars      | Browser: `NEXT_PUBLIC_GOOGLE_CLIENT_ID` and optional `NEXT_PUBLIC_PANAM_CLOUD_AUTH`. Server-only database/Auth/vault/Google/object-storage/containment variables are documented in `backend/.env.example` and `docs/backend-b1-setup.md`. |
| Build         | `next build`; static assets immutable, hashed                                                                                                                  |
| Headers       | CSP/HSTS as §15.2                                                                                                                                              |
| Observability | Client-side error log in IndexedDB; no telemetry by default                                                                                                   |
| Backups       | User-driven local/Drive exports remain required for an independent recovery copy; optional cloud storage is not itself an independent backup |
| Rollback      | Vercel deployment rollback; cloud workspace rollback/recovery uses the separate B2 rehearsal/cutover gates; IndexedDB schema is forward-only |

**Current deployment shape:** `output: "export"` remains the build profile. The later B0 direction adds an optional
server path without forking the static app: `NEXT_PUBLIC_PANAM_CLOUD_AUTH=true` enables cloud-auth UI, and the
Vercel rewrite maps `/api/*` to the Neon Function at the existing origin. No production authoritative cutover,
production migration, or custom-domain change is claimed by this documentation checkpoint.

---

## 19. Performance

| Area                    | Budget / approach                              |
| ----------------------- | ---------------------------------------------- |
| Initial JS              | ≤ 200 KB gzip per route                        |
| TTI on mid-range mobile | ≤ 3 s on 4G                                    |
| Transaction list        | virtualize > 200 rows                          |
| Charts                  | lazy-load Recharts per route                   |
| PDF/OCR                 | worker + dynamic import                        |
| Dexie writes            | batch per user action; no per-keystroke writes |
| Live queries            | narrow ranges; avoid full-table scans          |
| Images                  | no user images stored; avatars optional        |

---

## 20. Open architecture questions

All resolved 2026-12-01. No question in this table blocks Phase 0.

| #   | Question                                                            | Status                                                                                                     | Blocks        |
| --- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------- |
| Q-1 | Is a minimal server acceptable for OAuth refresh + AI? (D-10/D-13)  | **Historical 2026-12-01 resolution — no server in v1**; later superseded for the optional cloud path by the approved B0 direction | —             |
| Q-2 | Does the owner control the existing Google Cloud project?           | **Resolved — yes, same project.** Add a Web client there; verify `appDataFolder` access in a Phase 9 spike | Phase 9 only  |
| Q-3 | Are original-app defects preserved or fixed? (D-09)                 | **Resolved — fix all six; no `parityMode`**                                                                | —             |
| Q-4 | Is a passphrase vault required, or is OS-profile protection enough? | **Resolved — OS profile + encrypted secrets only**                                                         | —             |
| Q-5 | Target browser floor (Safari 16.4? Chrome 110?)                     | **Resolved — Safari 16.4, Chrome/Edge 110, Firefox 115 ESR**                                               | —             |
| Q-6 | Real data volume (transactions, emails) for index tuning            | **Resolved — ~50k transactions, 100k headroom**                                                            | —             |
| Q-7 | Legal/regulatory constraints on storing financial data in a browser | **Historical resolution — personal/local first; compliance before public release**; the optional cloud path requires its own owner/data-policy review | Public launch |

The **Q-2 cross-client access question is not a fact**; it is a hypothesis to test. See `08-decisions.md` §8 for the caveat and fallback.
