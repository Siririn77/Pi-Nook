# Security model

- **Secrets**: LLM API keys and auth live only in the main process / `<agentDir>/auth.json` (0600). Renderer only gets masked key status. Verbose logs redact `sk-*`, Bearer tokens, authorization headers and sensitive keys. Agent Profile export/import never includes `auth.json`, `models.json`, settings or keys.
- **Strict read-only modes**: Ask/Plan hide and block edit/write/bash/delegation/background process tools. They cannot mutate files or spawn processes.
- **Path guards**: attachments, background process cwd, Stage worktrees, profiles and workspace file reads validate paths; symlinks resolved where relevant; profile/Stage paths must stay inside their roots.
- **Browser**: embedded Chromium views use sandbox/contextIsolation/no node integration; permissions denied; downloads opt-in; only http/https; arbitrary page evaluate is intentionally not exposed. Agent tools go through a loopback bridge with bearer token. Vision diff caps images at 12 MB and body at 16 MB.
- **Scraping/search**: SSRF guard resolves DNS, rejects private/loopback/link-local/metadata/CGNAT and revalidates redirects; size/time limits; hosted scrapers opt-in.
- **Git operations**: timeouts, `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`, read-only inspector; Stage promote and Swarm apply require conflict check + mandatory safety checkpoint; checkpoints use shadow refs and never touch ignored files or normal branches.
- **Checkpoints/Rewind**: restore always creates a safety snapshot first and never dirties the main index.
- **Agent Profiles**: export/import carries only `SOUL.md`, `USER.md`, `AGENTS.md`; profile directories are 0700 and metadata 0600.
- **Reporting**: see `SECURITY.md`.
