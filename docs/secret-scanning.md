# Local secret scanning

Run the repository's dependency-free scanner with Node 24.15.0:

```sh
npm run secrets:staged
npm run secrets:tracked
npm run secrets:export -- out
npm run test:secrets
```

The staged mode reads staged Git blobs and should pass before every commit. Tracked mode scans files tracked by Git; export mode scans only the explicitly supplied directory, such as the production `out/` export. Findings return a non-zero exit code and include only a file path plus detection category. Credential values are never printed. Files above 25 MiB are reported as not scanned and fail closed.

The scanner is a lightweight heuristic, not a guarantee that a repository is secret-free. It detects private credential filenames, private-key blocks, credential-bearing database URLs, and common Google, OAuth, AWS, recovery-HMAC, vault-keyring, and object-storage patterns. It deliberately avoids scanning ignored private environment files. Review scanner findings without copying matched content into terminals, tickets, prompts, or logs. Add narrowly scoped patterns and synthetic tests when new credential formats are introduced; do not exclude broad paths to silence findings.

Keep `.env.example` and public client configuration tracked. Private local environment files, provider exports, recovery keys, vault keyrings, object-storage credentials, maintenance secrets, backups, and rotation artifacts must remain ignored. If a real credential is accidentally staged or exposed, treat it as compromised and use the provider's incident response process. Scanning and credential re-encryption do not revoke Google OAuth grants or refresh tokens; revocation is a separate operational action.

CI can run the explicit tracked-source command and scanner tests. Staged scanning is intended for local pre-commit checks; this repository does not install a Git hook automatically.
