#!/usr/bin/env node
// Cross-tool SessionStart hook (supports both Antigravity and Claude Code).
// Checks AGENTS.md and .agents/rules/*.md against the 24,000-byte per-file rule cap
// so critical guardrails are never silently truncated.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function detectProtocol(input) {
  if (
    Object.prototype.hasOwnProperty.call(input, 'hook_event_name') ||
    Object.prototype.hasOwnProperty.call(input, 'session_id')
  ) {
    return 'claude';
  }
  return 'agy';
}

function loadConfig(repoRoot) {
  try {
    return JSON.parse(fs.readFileSync(path.join(repoRoot, 'ue4-collab.config.json'), 'utf8'));
  } catch {
    return {};
  }
}

function collectRuleFiles(repoRoot) {
  const files = [];
  const rootAgents = path.join(repoRoot, 'AGENTS.md');
  if (fs.existsSync(rootAgents)) files.push({ rel: 'AGENTS.md', abs: rootAgents });

  const rulesDir = path.join(repoRoot, '.agents', 'rules');
  if (fs.existsSync(rulesDir)) {
    for (const entry of fs.readdirSync(rulesDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        files.push({
          rel: `.agents/rules/${entry.name}`,
          abs: path.join(rulesDir, entry.name),
        });
      }
    }
  }
  return files;
}

function main() {
  const input = readStdinJson();
  const protocol = detectProtocol(input);

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const defaultRepoRoot = path.resolve(scriptDir, '..', '..');
  const repoRoot =
    (Array.isArray(input.workspacePaths) && input.workspacePaths[0]) ||
    input.cwd ||
    defaultRepoRoot;

  const cfg = loadConfig(repoRoot);
  const maxBytes = (cfg.hooks && Number(cfg.hooks.ruleBudgetMaxBytes)) || 24000;
  const warnBytes = (cfg.hooks && Number(cfg.hooks.ruleBudgetWarnBytes)) || 20000;

  const exceeded = [];
  const nearLimit = [];
  for (const f of collectRuleFiles(repoRoot)) {
    let size = 0;
    try {
      size = fs.statSync(f.abs).size;
    } catch {
      continue;
    }
    if (size > maxBytes) {
      exceeded.push(`${f.rel} (${size} B > ${maxBytes} B)`);
    } else if (size > warnBytes) {
      nearLimit.push(`${f.rel} (${size} B)`);
    }
  }

  if (exceeded.length === 0 && nearLimit.length === 0) {
    process.stdout.write('{}');
    return;
  }

  const parts = [];
  if (exceeded.length > 0) {
    parts.push(
      `[ue4-collab][WARN] 以下规则文件超出 ${maxBytes} B 截断上限（尾部内容在 Antigravity 等工具中可能被静默截断，建议尽快拆分）：${exceeded.join('; ')}`
    );
  }
  if (nearLimit.length > 0) {
    parts.push(
      `[ue4-collab][INFO] 以下规则文件接近 24 KB 上限（>${warnBytes} B）：${nearLimit.join('; ')}`
    );
  }
  const msg = parts.join('\n');

  if (protocol === 'claude') {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: msg,
        },
      })
    );
  } else {
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: msg,
            },
          },
        ],
      })
    );
  }
}

try {
  main();
} catch {
  process.stdout.write('{}');
}
