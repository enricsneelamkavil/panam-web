# 06 — Native Dependencies

**Audit target:** `/Users/286013/Downloads/Panam` (read-only)
**Scope:** platform frameworks, third-party packages, permissions, entitlements, background modes, and capabilities the app relies on but does not implement itself.

> Every row is **verified** from `import` statements, `Info.plist`, `Panam.entitlements`, `project.pbxproj`, or `Package.resolved` unless marked otherwise.

---

## 1. Platform and toolchain

| Item                            | Value                                       | Source                                    |
| ------------------------------- | ------------------------------------------- | ----------------------------------------- |
| Language                        | Swift 5.0                                   | `Panam.xcodeproj/project.pbxproj:308,348` |
| UI                              | SwiftUI                                     | project-wide                              |
| Data                            | SwiftData                                   | 77 files import `SwiftData`               |
| Minimum iOS                     | **26.0** on the app target                  | `project.pbxproj:293,333`                 |
| Project-level deployment target | 27.0                                        | `project.pbxproj:203,262`                 |
| Device family                   | `TARGETED_DEVICE_FAMILY = 1` (iPhone)       | `project.pbxproj:309,349`                 |
| Bundle ID                       | `enric.Panam`                               | `project.pbxproj:299,339`                 |
| Marketing version               | 1.0                                         | `project.pbxproj:298,338`                 |
| Scene support                   | Single scene                                | `Info.plist`                              |
| Orientations                    | Portrait + landscape; iPad adds upside-down | `Info.plist`                              |

**Observed inconsistency:** the project targets iPhone only (`TARGETED_DEVICE_FAMILY = 1`) but the `Info.plist` contains iPad-specific orientation keys. Those keys are inert unless iPad is added to the target.

**Observed inconsistency:** comments in `GmailAuthManager.swift` reference a “Mac Catalyst sign-in failure,” but no Catalyst platform is declared in the build settings. Treat this as a development note, not a shipped target.

---

## 2. Apple framework inventory

| Framework                   | Used for                                                       | Representative files                                                           | Web portability                                                          |
| --------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| **SwiftUI**                 | Entire UI                                                      | all `Views/*.swift`                                                            | Replace with web UI framework                                            |
| **SwiftData**               | Persistence, queries, relationships                            | `Models/*.swift`                                                               | Replace with relational DB/ORM                                           |
| **Foundation**              | Types, dates, JSON, URLSession                                 | everywhere                                                                     | Native to web/runtime                                                    |
| **Observation**             | `@Observable` app state                                        | `AuthState`, `PrivacyState`, `EmailFetchCoordinator`, `DriveBackupManager`     | Replace with state library                                               |
| **FoundationModels**        | On-device LLM for parsing and chat                             | 6 parser/chat files                                                            | **No direct web equivalent** — needs server model or on-device WebGPU/ML |
| **Charts**                  | Swift Charts                                                   | `DetailedDashboardView`, `InvestmentsView`, `DashboardView`                    | Replace with chart library                                               |
| **PDFKit**                  | PDF loading, password detection, text extraction               | `StatementReconciler`                                                          | Replace with PDF.js/server parser                                        |
| **Vision**                  | OCR for receipt images                                         | `ReceiptScanSheet`, `ReceiptTransactionParser`                                 | Replace with OCR service or browser OCR                                  |
| **Speech**                  | Live voice transcription                                       | `VoiceEntrySheet`                                                              | Replace with Web Speech API or server STT                                |
| **AVFoundation / AVFAudio** | Microphone capture, audio session                              | `VoiceEntrySheet`                                                              | Browser MediaRecorder/Web Audio                                          |
| **PhotosUI**                | Photo-library picker                                           | `ReceiptScanSheet`                                                             | `<input type="file">` / File System Access                               |
| **UIKit**                   | Camera picker, document picker, app delegate, color conversion | `ReceiptScanSheet`, `EmailManagementView`, `PanamApp`, `CategoryColorAssigner` | Replace with web equivalents                                             |
| **UniformTypeIdentifiers**  | PDF content type for file picker                               | `EmailManagementView`                                                          | MIME types                                                               |
| **LocalAuthentication**     | Face ID / device passcode                                      | `AppLockView`                                                                  | WebAuthn / platform biometrics                                           |
| **Security**                | Keychain                                                       | `KeychainStore`                                                                | Server-side secrets / OS keychain                                        |
| **BackgroundTasks**         | BG app refresh for backup/email                                | `BackgroundBackupScheduler`, `AutoEmailFetchScheduler`                         | Server cron/queue                                                        |
| **UserNotifications**       | Local notifications                                            | `NotificationManager`                                                          | Web Push / email                                                         |
| **AppIntents**              | Siri / Shortcuts integration                                   | `PanamAppIntents`                                                              | No direct web equivalent                                                 |
| **GoogleSignIn**            | OAuth sign-in for Gmail + Drive                                | `GmailAuthManager`, login/profile                                              | Replace with Google OAuth web flow                                       |

**Import counts (verified):** SwiftData 77, Foundation 65, SwiftUI 46, GoogleSignIn 9, FoundationModels 8, Observation 5, UIKit 4, PDFKit 4, Charts 3, UserNotifications 2, BackgroundTasks 2, Vision 1, UniformTypeIdentifiers 1, Speech 1, Security 1, PhotosUI 1, LocalAuthentication 1, AppIntents 1, AVFoundation 1, AVFAudio 1.

---

## 3. Third-party Swift packages

**Source:** `Panam.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`

| Package                       | Version | Role                                   |
| ----------------------------- | ------- | -------------------------------------- |
| `GoogleSignIn-iOS`            | 9.2.0   | Google OAuth sign-in, token management |
| `GoogleUtilities`             | 8.1.2   | Transitive Google SDK support          |
| `AppAuth-iOS`                 | 2.1.0   | OAuth 2.0 / OIDC primitives            |
| `GTMAppAuth`                  | 5.0.0   | Google auth integration for AppAuth    |
| `AppCheck`                    | 11.3.1  | Transitive Google SDK support          |
| `gtm-session-fetcher`         | 3.5.0   | Authorized session/token refresh       |
| `Promises`                    | 2.4.1   | Transitive Google SDK support          |
| `interop-ios-for-google-sdks` | 101.0.0 | Transitive Google SDK support          |

**No other third-party runtime dependencies were found.** There is no analytics SDK, crash reporter, ads SDK, payment SDK, or networking library beyond `URLSession`.

**Verified absence:** no RevenueCat, Firebase, Sentry, Mixpanel, Amplitude, Segment, or similar packages in `Package.resolved`.

---

## 4. Google integration

### 4.1 OAuth client

`GmailAuthManager.clientID` is **hardcoded**:

```
323017888629-31n5drtdfkqeereedhl3ea2h55368otg.apps.googleusercontent.com
```

Source: `Panam/Models/GmailAuthManager.swift:15`.

The matching reversed client ID is the only `CFBundleURLSchemes` entry in `Info.plist`:

```
com.googleusercontent.apps.323017888629-31n5drtdfkqeereedhl3ea2h55368otg
```

### 4.2 Scopes

| Scope                                            | Purpose                                   |
| ------------------------------------------------ | ----------------------------------------- |
| `https://www.googleapis.com/auth/gmail.readonly` | Read transaction/statement/demat emails   |
| `https://www.googleapis.com/auth/drive.appdata`  | Read/write the hidden `panam_backup.json` |

Source: `GmailAuthManager.swift:49-55`.

**Verified:** no Gmail write scope, no Drive full-file scope, no Contacts/Calendar scope.

### 4.3 REST usage

| API             | Base                                               | Source                         |
| --------------- | -------------------------------------------------- | ------------------------------ |
| Gmail v1        | `https://gmail.googleapis.com/gmail/v1/users/me`   | `GmailFetcher.swift:67`        |
| Drive v3 files  | `https://www.googleapis.com/drive/v3/files`        | `DriveBackupManager.swift:526` |
| Drive v3 upload | `https://www.googleapis.com/upload/drive/v3/files` | `DriveBackupManager.swift:527` |

All calls use `URLSession` directly; no Google API client library is used.

### 4.4 Migration implications

- The hardcoded client ID and URL scheme are tied to one Google Cloud project. A web app needs its own OAuth client, consent screen, redirect URIs, and scope verification.
- `drive.appdata` is an app-private scope. A web backend cannot read the iOS app’s `appDataFolder` unless it uses the same OAuth client/project and the user re-consents.
- Gmail `readonly` is a **restricted scope** under Google’s API policy. Production use requires verification and may require a security assessment. **Status unknown** — not determinable from source.

---

## 5. Permissions and privacy strings

**Source:** `Panam/Info.plist`

| Key                                   | String                                                            | Feature     |
| ------------------------------------- | ----------------------------------------------------------------- | ----------- |
| `NSCameraUsageDescription`            | “Panam uses the camera to photograph receipts for scanning.”      | Receipt OCR |
| `NSMicrophoneUsageDescription`        | “Panam uses the microphone to let you add entries by voice.”      | Voice entry |
| `NSSpeechRecognitionUsageDescription` | “Panam uses speech recognition to transcribe your voice entries.” | Voice entry |
| `NSFaceIDUsageDescription`            | “Panam uses Face ID to securely unlock the app.”                  | App lock    |

**Verified absence:**

- No `NSPhotoLibraryUsageDescription` — the app uses `PHPickerViewController`, which does not require it.
- No `NSContactsUsageDescription`, `NSLocationWhenInUseUsageDescription`, or `NSUserTrackingUsageDescription`.
- No `NSCalendarsUsageDescription`.
- No `NSBluetoothUsageDescription`.

**Runtime permission requests:**

- Camera: `UIImagePickerController` triggers the system prompt.
- Microphone: `AVAudioApplication.requestRecordPermission`.
- Speech: `SFSpeechRecognizer.requestAuthorization`.
- Face ID: `LAContext.deviceOwnerAuthentication`.
- Notifications: `UNUserNotificationCenter.requestAuthorization` (alert, sound, badge).

---

## 6. Entitlements

**File:** `Panam/Panam.entitlements`

```xml
<key>keychain-access-groups</key>
<array>
    <string>$(AppIdentifierPrefix)enric.Panam</string>
</array>
```

**Verified:** the only entitlement is a Keychain access group. There is no:

- App Groups entitlement,
- iCloud/CloudKit entitlement,
- Push Notifications entitlement,
- Associated Domains entitlement,
- Background Modes entitlement beyond `UIBackgroundModes` in Info.plist,
- Sign in with Apple entitlement,
- HealthKit, HomeKit, Wallet, or Siri entitlement.

---

## 7. Background execution

**Source:** `Panam/Info.plist`, `BackgroundBackupScheduler.swift`, `AutoEmailFetchScheduler.swift`, `BackgroundDownloadManager.swift`

### 7.1 Declared background modes

`UIBackgroundModes` contains only `fetch`. There is **no** `processing` mode and **no** `remote-notification` mode.

### 7.2 BGTaskScheduler identifiers

| Identifier                   | Purpose                       | Earliest start                 |
| ---------------------------- | ----------------------------- | ------------------------------ |
| `enric.Plush.autoBackup`     | Daily Drive backup            | Configured hour, default 03:00 |
| `enric.Plush.autoEmailFetch` | Daily Gmail transaction fetch | 22:00                          |

**Verified inconsistency:** the bundle ID is `enric.Panam`, but the BG task IDs and the background URLSession ID use `enric.Plush`. This works because BG identifiers are arbitrary strings declared in `Info.plist`, but the naming mismatch is a migration and maintenance risk. `BackgroundDownloadManager.sessionIdentifier = "enric.Plush.statementAttachmentDownload"`.

### 7.3 Background URLSession

- Used for Gmail statement PDF downloads.
- Survives app suspension, **not** process termination. (`BackgroundDownloadManager.swift:28-38`)

### 7.4 Scheduling behavior

- iOS controls actual BGTask run time; the app documents this as best-effort.
- The app adds foreground catch-up checks on scene activation.
- Token refresh/session restore is attempted inside the background task.

**Migration implication:** a web app cannot rely on client timers. Auto-backup, auto-email-fetch, and autopay need a server-side scheduler or an explicitly documented “runs when the app is opened” limitation.

---

## 8. Apple Intelligence / FoundationModels

**Files:** `FinanceChatSession.swift`, `EmailTransactionParser.swift`, `StatementReconciler.swift`, `DematHoldingExtractor.swift`, `ReceiptTransactionParser.swift`, `VoiceTransactionParser.swift`, `FinanceTools.swift`

### 8.1 Availability checks

Every parser checks:

```swift
switch SystemLanguageModel.default.availability {
case .available: ...
case .unavailable(.deviceNotEligible): "This device doesn't support Apple Intelligence."
case .unavailable(.appleIntelligenceNotEnabled): "Turn on Apple Intelligence in Settings..."
case .unavailable(.modelNotReady): "The on-device model isn't ready yet..."
...
}
```

**Verified:** the app has **no server-side LLM fallback**. If the on-device model is unavailable, the feature throws a user-facing error.

**Exception:** email transaction parsing has a deterministic fallback parser (`DeterministicEmailParser`) on a safety refusal, but not on device ineligibility.

### 8.2 Capabilities used

- `LanguageModelSession` with instructions.
- `@Generable` structured output schemas.
- `Tool` protocol for read-only finance chat tools.
- Streaming responses in chat.

### 8.3 Hardware dependency

Apple Intelligence requires supported hardware and the user enabling it. This makes email/statement/demat/receipt/voice parsing **device-dependent**, which is a significant behavioral constraint for a web migration.

---

## 9. Hardware- and OS-dependent features

| Feature                 | Dependency                                   | Web equivalent                                             |
| ----------------------- | -------------------------------------------- | ---------------------------------------------------------- |
| Face ID / passcode lock | `LocalAuthentication`, Secure Enclave        | WebAuthn platform authenticator; passcode fallback differs |
| Camera receipt capture  | `UIImagePickerController`, camera permission | `getUserMedia` / file upload                               |
| Photo library           | `PHPickerViewController`                     | File input                                                 |
| Voice entry             | `AVAudioEngine`, `SFSpeechRecognizer`        | Web Speech API / server STT                                |
| Siri / Shortcuts        | `AppIntents`                                 | No direct equivalent                                       |
| Local notifications     | `UNUserNotificationCenter`                   | Web Push (permission and delivery differ)                  |
| Background fetch        | `BGTaskScheduler`                            | Server scheduler                                           |
| Keychain                | `Security` framework                         | Server secrets / WebCrypto                                 |
| Charts                  | Swift Charts                                 | Web chart library                                          |
| PDF parsing             | PDFKit                                       | PDF.js / server parser                                     |

---

## 10. APIs with **no direct web equivalent**

| Native capability                   | Why it cannot be ported 1:1                   | Migration consequence                                       |
| ----------------------------------- | --------------------------------------------- | ----------------------------------------------------------- |
| **FoundationModels**                | On-device Apple LLM; no browser equivalent    | Must choose server LLM, WASM/WebGPU model, or drop features |
| **AppIntents / Siri**               | OS-level assistant integration                | Not portable; needs a separate shortcut/assistant strategy  |
| **Face ID via LocalAuthentication** | Platform biometric API                        | Use WebAuthn; behavior and fallback differ                  |
| **BGTaskScheduler**                 | OS-controlled background execution            | Server cron/queue required for parity                       |
| **Keychain**                        | OS credential store                           | Server-side secret storage or browser credential API        |
| **PDFKit password unlock**          | Native PDF decryption                         | Server-side PDF library or client PDF.js                    |
| **`drive.appdata`**                 | App-private Drive folder tied to OAuth client | Same Google project or a new storage model                  |
| **`GIDSignIn` SDK**                 | Native OAuth flow                             | Standard OAuth 2.0 web flow                                 |

---

## 11. Version and API constraints

| Constraint                  | Detail                                     | Risk                                                      |
| --------------------------- | ------------------------------------------ | --------------------------------------------------------- |
| iOS 26.0 minimum            | Very new; excludes older devices           | Large addressable-audience reduction                      |
| Project-level 27.0          | Some build settings target 27.0            | Inconsistency; verify actual build                        |
| `#available(iOS 27.0, ...)` | BGTaskScheduler `submitTaskRequest` branch | Uses deprecated API on older OS                           |
| Swift 5.0                   | Not Swift 6 strict concurrency             | Concurrency assumptions may not hold on a modern rewrite  |
| FoundationModels            | Requires Apple Intelligence hardware       | Feature availability is device-dependent                  |
| iPhone-only target          | `TARGETED_DEVICE_FAMILY = 1`               | iPad layout exists in plist but is not a supported target |

---

## 12. Privacy and data-flow summary

| Data                 | Leaves device?          | Destination                   | Notes                             |
| -------------------- | ----------------------- | ----------------------------- | --------------------------------- |
| Financial records    | Only on backup          | Google Drive `appDataFolder`  | User-initiated or auto-backup     |
| Gmail message bodies | No                      | Read from Gmail into memory   | Not stored server-side by the app |
| Statement PDFs       | No                      | Downloaded to memory/temp     | Parsed on-device                  |
| Receipt images       | No                      | Processed on-device           | No upload found                   |
| Voice audio          | No                      | Processed by Speech framework | No upload found                   |
| Chat prompts         | No                      | On-device FoundationModels    | No server chat                    |
| OAuth tokens         | Managed by GoogleSignIn | Google                        | SDK-managed                       |
| Crash/analytics      | None found              | None                          | No analytics SDK                  |

**Assumption:** Apple’s Speech framework may use server-based recognition depending on device settings and language. The app does not force on-device recognition (`requiresOnDeviceRecognition` was not seen). This should be verified before claiming fully on-device voice processing.

---

## 13. Explicit unknowns

| Unknown                                                      | Why it matters                     |
| ------------------------------------------------------------ | ---------------------------------- |
| Google Cloud project ownership and quota                     | Needed for any web OAuth migration |
| Gmail restricted-scope verification status                   | Blocks production Gmail import     |
| Whether `drive.appdata` data can be read by a new web client | Depends on OAuth client/project    |
| Actual FoundationModels quality and latency                  | Runtime behavior                   |
| Whether Speech uses on-device recognition                    | Privacy claim depends on it        |
| App Store distribution status                                | Not determinable from source       |
| Whether the iPad plist keys are aspirational                 | Target family says iPhone only     |
