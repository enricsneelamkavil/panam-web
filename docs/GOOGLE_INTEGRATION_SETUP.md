# Google integration setup (owner action; no credentials in chat)

Panam Web remains **local-first and usable without Google**. Google integration is optional. Do not paste OAuth tokens, access tokens, client secrets, PDF passwords, or Google keys into chat, commits, backups, URLs, or logs. The browser model uses a **public web OAuth client ID**, never a confidential client secret. No refresh token is requested or supported. No backend is added.

## Owner actions

1. In **Google Cloud Console**, create or select a project.
2. Enable **Google Drive API** (`appDataFolder`) and **Gmail API**. Enable only APIs you will use.
3. Configure **OAuth consent screen**: app name, support email, authorized domains; choose test-user vs published app appropriately. Local development can use test users.
4. Create an **OAuth 2.0 Web application** client.
   - **Authorized JavaScript origins**: `http://localhost:3000` plus the exact production origin (no trailing path).
   - **Authorized redirect URIs**: add only any actually used callback URI; browser GIS token-client flow does not require a Panam-Web backend. No secret belongs in browser code.
5. Copy **public client ID** only into local `.env.local` / hosted public environment as `NEXT_PUBLIC_GOOGLE_CLIENT_ID=...`. `.env.example` contains no real value. Rebuild/restart after changing.
6. Gmail restricted scope `https://www.googleapis.com/auth/gmail.readonly`: no send/modify/delete; no retrieved email to external AI. **Personal development** test users can be used. **Public-release Gmail** may require Google verification and additional restricted-scope assessment/video; this is not claimed complete.
7. `https://www.googleapis.com/auth/drive.appdata`: app-private `appDataFolder`; no Google Drive full-file access. No novel permission.

## Connect / test

- Start Panam Web. Open `/backup` for Drive or `/email/transactions` + `/email/statements` for Gmail. Optional local use remains unaffected.
- **Connect Google**, user authorization, status, **Reauthorize**, **Disconnect**. Expired access tokens require reauthorization; no refresh-token fallback.
- **Drive:** `/backup`; appDataFolder discovery; metadata; upload `panam-web-v2.json` (V2 default) or separate `panam-web-v1.json`; download; validate; explicit replace; atomic `restoreBackup`. **Read-only mobile diagnostic** lists `panam_backup.json`; it does not modify/delete mobile backup; **cross-client appDataFolder compatibility remains unverified** until tested with owner Google account. Do not modify/delete existing mobile backups.
- **Gmail:** read-only query; sender/date; `newer_than`; statement/transaction discovery; attachment retrieval; local PDF/OCR + reconciliation; persisted review; no auto-save. **Live Gmail connection remains unverified without owner OAuth**.
- **Automatic backup/fetch:** only while app open; existing `autoBackup*`/`autoEmailFetch*` + `jobRuns`; configured hour; authorization required; no silent success; no closed-tab; no service worker/push.
- **Upstox:** no confidential `api_secret` in browser; no backend. Supported ephemeral/encrypted access-token flow can be used only where Upstox CORS allows; confidential token exchange needs separate backend approval. Manual demat import always works. No trading.

## Upstox owner/API requirements

Review current Upstox API docs/version at integration time. A `api_key`, `api_secret`, `redirect_uri`, `code`, or confidential `access_token` exchange must **not** be bundled. No `UPSTOX_API_SECRET` in browser. No novel endpoint. No insecure CORS proxy. No holdings/valuation invention. No novel `FP-EX` ID. `FP-EX-023/024/025` applies. `FP-EX-026/027` overlaps existing smart features. `no FP-15`.
