# GitHub Copilot Instructions (SSOT Bridge to AGENTS.md)

This Unreal Engine 4 repository uses root `AGENTS.md`, `.agents/rules/*.md`, and `.agents/skills/*/SKILL.md` as the single source of truth for team AI collaboration rules.

Before editing code, modifying assets, running builds, or committing changes:
1. Read and follow all global anti-conflict guardrails in `AGENTS.md`.
2. Load the matching domain rule file under `.agents/rules/` from the routing table in `AGENTS.md`.
3. Never auto-run `UnrealBuildTool` after C++ edits without explicit user confirmation, never use `git add .`, never kill a running `UE4Editor` process, and always report honest verification boundaries.
