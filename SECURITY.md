# Security Policy

Pi Nook is a local-first desktop agent with access to shell commands, files and LLM credentials. Please treat it as powerful developer tooling.

## Supported versions

The latest `0.5.x` release receives security fixes.

## Reporting a vulnerability

Do **not** open a public issue for a vulnerability. Report it privately via GitHub Security Advisories on `Siririn77/Pi-Nook` (or a direct message to the maintainer) with steps to reproduce and affected version.

We aim to acknowledge reports within a few days. Please give us reasonable time to ship a fix before disclosure.

## What is out of scope

- Model behavior / prompt injection from web pages or repositories (we mitigate with read-only modes, path guards, SSRF guards and explicit tool approval boundaries, but local agent tools are inherently powerful).
- Issues in third-party LLM providers.
- Lost credentials from users pasting them into issues or logs.
