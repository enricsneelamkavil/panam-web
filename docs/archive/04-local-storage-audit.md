# 04 — Local Storage Audit

**Audit target:** `/Users/286013/Downloads/Panam` (read-only)
**Scope:** every place the iOS app persists data — SwiftData, UserDefaults/@AppStorage, Keychain, files, Drive, Gmail-derived caches, and background-task state.

> Findings are **verified** from source unless marked **Assumption** or **Unknown**.

---

## 1. Storage layers summary

| Layer                        | What it holds                                                                                       | Where                                    | Survives reinstall? | In Drive backup?                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------- | --------------------------------------------- |
| SwiftData SQLite             | All financial entities (16 models)                                                                  | App’s default SwiftData store            | No                  | **Mostly** — 15 of 16 models, with field gaps |
| UserDefaults / @AppStorage   | UI settings, sender lists, dashboard layout, migration flags, fetched-email IDs, auto-fetch notices | App container preferences                | No                  | **Only 4 lists**                              |
| Keychain                     | Auth mode, first-unlock flag, statement PDF passwords, demat PDF passwords                          | iOS Keychain, service `enric.Panam`      | No (normally)       | **No**                                        |
| Google Drive `appDataFolder` | `panam_backup.json`                                                                                 | User’s Google account                    | Yes                 | It **is** the backup                          |
| Gmail                        | Source emails, never written                                                                        | Google                                   | Yes                 | No (not app data)                             |
| Background URLSession        | In-flight statement PDF downloads                                                                   | System-managed                           | n/a                 | No                                            |
| Temporary files              | PDF copies for PDFKit parsing                                                                       | `FileManager.default.temporaryDirectory` | No                  | No                                            |
| In-memory only               | Fetched candidates, chat session, restore state, privacy toggle source                              | Process memory                           | No                  | No                                            |

---

## 2. SwiftData store

### 2.1 Configuration

```swift
let modelConfiguration = ModelConfiguration(
    schema: schema,
    isStoredInMemoryOnly: false
)
return try ModelContainer(for: schema, configurations: [modelConfiguration])
```

Source: `Panam/Models/SharedModelContainer.swift:31-36`.

**Verified facts**

- No explicit store URL is supplied, so the store lives at SwiftData’s default on-disk location inside the app container.
- No CloudKit configuration, no shared app group, no external database.
- The container is created once as a `static let` and injected into the app at `PanamApp.swift:234` via `.modelContainer(sharedModelContainer)`.
- App Intents and background tasks use the same container (`SharedModelContainer.main`), deliberately, to avoid cross-container invalidation. The doc comment explains this was a real crash source.

### 2.2 What is stored

All 16 `@Model` types from `03-data-models.md`. No binary blobs, no images, no PDFs are stored in SwiftData.

### 2.3 Deletion behavior

- User-initiated deletes are destructive.
- Account deletion uses `safelyDelete(account:context:)` to clean dependents.
- Restore calls `clearExistingData(context:)`, which deletes every record of every model, including `MoneyEvent`, one object at a time to avoid a SwiftData batch-delete constraint bug. (`DriveBackupManager.swift:905-940`)
- Orphan cleanups at startup repair dangling references left by earlier deletes. (`Panam/Models/TransactionOrphanCleanup.swift`, `AccountOrphanCleanup.swift`, `PersonOrphanCleanup.swift`, `LendingEntryOrphanCleanup.swift`)

### 2.4 Encryption / protection

**Verified:** no explicit file-protection attributes, no SQLCipher, no encrypted store configuration.

**Assumption:** the SQLite file relies on iOS default Data Protection (device passcode). This is not stated in source and cannot be confirmed without inspecting the built app’s entitlements/runtime behavior.

---

## 3. UserDefaults / @AppStorage

### 3.1 Settings keys (declared in `AppSettings`)

Source: `Panam/Models/AppSettings.swift`.

| Key                         | Type                  | Default                                            | Used by                           |
| --------------------------- | --------------------- | -------------------------------------------------- | --------------------------------- |
| `salaryDay`                 | Int                   | `1`                                                | Dashboard, Settings               |
| `salaryDayMode`             | String                | `"first"` (`first` / `last` / `custom`)            | Dashboard, Settings               |
| `autoLockMinutes`           | Int                   | `5` (`0` = never)                                  | App lock, Settings                |
| `biometricLockEnabled`      | Bool                  | `true`                                             | App lock, Settings                |
| `autoBackupEnabled`         | Bool                  | `false`                                            | Profile, background scheduler     |
| `autoBackupHour`            | Int                   | `3`                                                | Profile, background scheduler     |
| `lastAutoBackupDate`        | Date                  | none                                               | `AutoBackupCoordinator`           |
| `autopayHour`               | Int                   | `6`                                                | Settings, `AutopayCoordinator`    |
| `lastAutopayRunDate`        | Date                  | none                                               | `AutopayCoordinator`              |
| `autoEmailFetchEnabled`     | Bool                  | `true`                                             | `AutoEmailFetchScheduler`         |
| `lastAutoEmailFetchDate`    | Date                  | none                                               | `AutoEmailFetchScheduler`         |
| `gmailSenderTerms`          | String (newline list) | 6 Indian bank/card alert senders                   | Transaction Mails, auto-fetch     |
| `dailyReminderEnabled`      | Bool                  | `false`                                            | Settings, notifications           |
| `dailyReminderHour`         | Int                   | `22`                                               | Settings, notifications           |
| `dailyReminderMinute`       | Int                   | `0`                                                | Settings, notifications           |
| `gmailStatementSenderTerms` | String (newline list) | `""`                                               | Statement Mails, auto-fetch       |
| `gmailDematSenderTerms`     | String (newline list) | `""`                                               | Demat Statements, investment form |
| `knownUPIApps`              | String (newline list) | Google Pay, PhonePe, Paytm, BHIM, Amazon Pay, CRED | UPI Apps, transaction form        |

**Auto email fetch hour is not user-configurable:** `AppSettings.autoEmailFetchHour = 22` is a constant, not a key. (`AppSettings.swift:61`)

### 3.2 UI-only / feature-local keys

| Key                             | Type        | Owner                                   | Purpose                                |
| ------------------------------- | ----------- | --------------------------------------- | -------------------------------------- |
| `dashboardSectionOrder`         | JSON string | `DashboardReorderView`, `DashboardView` | Section order                          |
| `dashboardHiddenSections`       | JSON string | same                                    | Hidden sections                        |
| `hideAutoRecurringTransactions` | Bool        | `TransactionsView`                      | Hide daily recurring entries           |
| `amountsHidden`                 | Bool        | `PrivacyState`                          | Privacy mode persisted across launches |
| `categoryColorPaletteOrder`     | `[Int]`     | `CategoryColorAssigner`                 | One-time shuffled palette order        |
| `driveBackupLastDate`           | Date        | `DriveBackupManager`                    | Informational last backup time         |

### 3.3 Operational caches

| Key                                                   | Type       | Owner                     | Purpose                                  |
| ----------------------------------------------------- | ---------- | ------------------------- | ---------------------------------------- |
| `gmailImportedMessageIDs`                             | `[String]` | `GmailFetcher`            | Prevents re-importing the same email     |
| `statementAutoFetchNotices`                           | JSON data  | `StatementAutoFetchStore` | Pending per-card statement-check notices |
| `statementAutoFetchLastChecked.<account-backup-uuid>` | Date       | `StatementAutoFetchStore` | Per-card last check                      |

**Verified risk:** `gmailImportedMessageIDs` grows forever with no pruning. It is a plain string array in UserDefaults, not a set or database table.

### 3.4 One-time migration / cleanup flags

| Key                                          | Owner                       |
| -------------------------------------------- | --------------------------- |
| `authModeBackfillComplete`                   | `AuthModeBackfill`          |
| `backupIDBackfillComplete`                   | `BackupIDBackfill`          |
| `moneyEventMigrationComplete_v2`             | `MoneyEventMigration`       |
| `moneyEventSourceBackfillComplete`           | `MoneyEventMigration`       |
| `moneyEventInvestmentSourceBackfillComplete` | `MoneyEventMigration`       |
| `transactionOrphanCleanupComplete`           | `TransactionOrphanCleanup`  |
| `accountOrphanCleanupComplete_v1`            | `AccountOrphanCleanup`      |
| `personOrphanCleanupComplete_v1`             | `PersonOrphanCleanup`       |
| `lendingEntryOrphanCleanupComplete_v1`       | `LendingEntryOrphanCleanup` |

**Restore interaction:** `MoneyEventMigration.resetForRestore()` clears the three MoneyEvent flags after a restore, so the derived events are rebuilt for the restored data. (`MoneyEventMigration.swift:204-212`)

### 3.5 What UserDefaults does **not** back up

The Drive backup’s `SettingsBackup` includes only:

- `gmailSenderTerms`
- `gmailStatementSenderTerms`
- `gmailDematSenderTerms`
- `knownUPIApps`

Everything else in §3.1–§3.4 is **not** backed up. That means a reinstall/restore loses:

- salary day/mode,
- lock and auto-lock settings,
- autopay hour and last-run state,
- auto email fetch toggle and last-run state,
- daily reminder settings,
- dashboard order/hidden sections,
- privacy mode,
- palette order,
- imported-email IDs,
- pending auto-fetch notices,
- all migration flags.

**Verified in source:** `SettingsBackup` struct and `DriveBackupManager.apply` restore only those four keys. (`DriveBackupManager.swift:96-115, 888-898`)

---

## 4. Keychain

**Service:** `enric.Panam` (`Panam/Models/KeychainStore.swift:5`)

| Key                         | Type                             | Written by                          | Notes                                                     |
| --------------------------- | -------------------------------- | ----------------------------------- | --------------------------------------------------------- |
| `authMode`                  | String (`none`/`guest`/`google`) | `AuthState.authMode` didSet         | Gates login screen                                        |
| `hasCompletedFirstUnlock`   | Bool                             | `AuthState.hasCompletedFirstUnlock` | Currently informational only                              |
| `hasCompletedGoogleLogin`   | Bool                             | Legacy auth flag                    | Read by `AuthModeBackfill`, never written by current code |
| `statementPassword_<last4>` | String                           | Statement Mails password prompt     | Per-card PDF password                                     |
| `dematPassword_<sender>`    | String                           | Demat password prompt               | Per-broker PDF password                                   |

**Verified security properties**

- Passwords are stored in Keychain only, never in SwiftData or UserDefaults. (`KeychainStore.swift` doc comments)
- `KeychainStore` uses `kSecClassGenericPassword`, `kSecAttrService`, and `kSecAttrAccount`.
- No access-group or `kSecAttrAccessible` attribute is set, so the default accessibility applies.

**Assumption:** because no explicit accessibility class is set, the items use iOS’s default Keychain accessibility, which may allow access after first unlock. This is not configured in source.

---

## 5. Google Drive backup

### 5.1 File

| Property      | Value                             | Source                             |
| ------------- | --------------------------------- | ---------------------------------- |
| File name     | `panam_backup.json`               | `DriveBackupManager.swift:527`     |
| Location      | Drive `appDataFolder`             | `DriveBackupManager.swift:530-535` |
| Format        | JSON, ISO-8601 dates, sorted keys | `DriveBackupManager.swift:950-960` |
| Version field | `1`                               | `BackupPayload.version`            |
| Scope         | `drive.appdata`                   | `GmailAuthManager.swift:49-55`     |
| Transport     | Drive v3 REST, multipart upload   | `DriveBackupManager.swift`         |

### 5.2 Backup contents

15 model mirrors + `SettingsBackup`. See `03-data-models.md` §6 for the exact field gaps.

### 5.3 Restore semantics

1. Download and decode JSON.
2. Set `RestoreState.shared.isRestoring = true`; the root view swaps to a spinner and unmounts all `@Query`-holding views.
3. Sleep 400 ms to let SwiftUI tear down views.
4. Delete every record of every model, including `MoneyEvent`.
5. Insert all records in pass 1, resolve relationships by `backupID` in pass 2.
6. Save.
7. Reset MoneyEvent migration flags and rebuild `MoneyEvent`.
8. Restore the four UserDefaults lists.

Source: `DriveBackupManager.swift:555-900`.

**Verified limitations**

- Restore is destructive with no merge or undo.
- Restore does not restore Keychain values.
- Restore does not restore `Category.colorIndex`, `Account.statementFetchDay`, `RecurringPayment.isPaused`, or several other fields (see `03-data-models.md` §6).
- Restore is a single-user, single-device snapshot; no conflict handling.

---

## 6. Gmail-derived state

| Item                     | Persistence                             | Notes                                          |
| ------------------------ | --------------------------------------- | ---------------------------------------------- |
| OAuth tokens             | Managed by GoogleSignIn SDK             | Not in app source; SDK persistence not audited |
| Imported message IDs     | UserDefaults `gmailImportedMessageIDs`  | Unbounded array                                |
| Fetched candidates       | In-memory `EmailFetchCoordinator`       | Lost on app termination                        |
| Statement PDF bytes      | Downloaded into memory / temporary file | Not persisted as app data                      |
| Demat holding candidates | In-memory                               | Lost on termination                            |

**Verified:** `GmailFetcher` only reads Gmail; there are no Gmail write scopes or write calls. (`GmailFetcher.swift` doc comment; `GmailAuthManager.swift:49-55`)

---

## 7. Background and ephemeral state

| Item                   | Storage                               | Notes                                     |
| ---------------------- | ------------------------------------- | ----------------------------------------- |
| Auto-backup claim      | UserDefaults `lastAutoBackupDate`     | Check-then-set, not a lock                |
| Autopay claim          | UserDefaults `lastAutopayRunDate`     | Same pattern                              |
| Auto email fetch claim | UserDefaults `lastAutoEmailFetchDate` | Same pattern                              |
| BG task registrations  | iOS BGTaskScheduler                   | Must be re-registered each launch         |
| Background URLSession  | System                                | `enric.Plush.statementAttachmentDownload` |
| Restore state          | In-memory singleton                   | Unmounts UI                               |
| Privacy toggle         | UserDefaults + in-memory observable   | Persisted                                 |
| Finance chat session   | In-memory                             | No history persisted                      |

**Verified limitation:** `BackgroundDownloadManager` survives suspension but **not** process termination; the doc comment states this explicitly. (`BackgroundDownloadManager.swift:28-38`)

---

## 8. Data lifecycle and retention

| Event                    | Effect                                                                    |
| ------------------------ | ------------------------------------------------------------------------- |
| App launch               | Run migrations/backfills/cleanups; register BG tasks; schedule next tasks |
| User logs out            | `authMode = .none`; local financial data remains                          |
| User restores backup     | All local financial data is deleted and replaced                          |
| User deletes account     | `safelyDelete` removes dependents                                         |
| User deletes transaction | Cascades split allocations and their lending entries                      |
| User deletes category    | Transactions become uncategorized; no cascade                             |
| Reinstall                | SwiftData, UserDefaults, and Keychain are lost; only Drive backup remains |
| Automatic backup         | Overwrites the single `panam_backup.json`; no version history             |

**Verified:** there is no trash, no soft delete, no automatic local backup, and no export other than Drive.

---

## 9. Storage risks relevant to migration

1. **Two sources of truth for settings** — `AppSettings` constants plus ad-hoc `@AppStorage` keys; there is no central settings model. A web port needs one.
2. **Most settings are not backed up** — the Drive snapshot restores only four lists. Users who rely on restore silently lose preferences.
3. **Backup is lossy at the field level** — several important fields are not mirrored (paused state, card statement fetch day, category colors, valuation fields).
4. **`gmailImportedMessageIDs` is unbounded** — it can grow indefinitely and has no cleanup.
5. **No schema versioning** — SwiftData lightweight migration is implicit; there is no version number or migration plan to port.
6. **Keychain secrets are device-bound** — PDF passwords and auth mode do not migrate with the Drive backup.
7. **No at-rest encryption is configured in source** — the app relies on platform defaults for the SQLite file.
8. **Single-user, single-device model** — no server identity, no multi-device merge, no conflict resolution. A web app with accounts will need a new data-ownership model.
9. **Ephemeral fetch results** — email/statement review candidates vanish if the app is killed; only imported results persist.
10. **Background work is best-effort** — BGTaskScheduler timing is not guaranteed, and the app has explicit foreground catch-up logic. A web equivalent needs a server-side scheduler or clearly documented limitations.

---

## 10. Explicit unknowns

| Unknown                                                | Why it matters                                                               |
| ------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Exact on-disk filename/location of the SwiftData store | Default location is used, but the concrete path is not configured in source. |
| iOS Data Protection class applied to the SQLite file   | Not set in source; depends on platform defaults and entitlements.            |
| GoogleSignIn SDK token storage details                 | External SDK; not audited here.                                              |
| Whether Keychain items sync via iCloud Keychain        | No `kSecAttrSynchronizable` is set; behavior depends on defaults.            |
| Whether the app ever writes receipt images to disk     | No evidence found; receipt scanning appears OCR-only.                        |
| App Store review status of Gmail/Drive scopes          | External to source.                                                          |
