#!/usr/bin/env node
// 跨工具 SessionStart 钩子（同时兼容 Antigravity 与 Claude Code）。
// 检查 AGENTS.md 与 .agents/rules/*.md 是否超过单文件字节上限，避免关键红线被静默截断。

import fs from 'node:fs';
import path from 'node:path';
import { detectProtocol, loadConfig, readStdinJson, resolveRepoRoot } from './hook-common.mjs';

function collectRuleFiles(repoRoot) {
  const files = [];
  const rootAgents = path.join(repoRoot, 'AGENTS.md');
  if (fs.existsSync(rootAgents)) files.push({ rel: 'AGENTS.md', abs: rootAgents });

  const rulesDir = path.join(repoRoot, '.agents', 'rules');
  if (fs.existsSync(rulesDir)) {
    for (const entry of fs.readdirSync(rulesDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        files.push({ rel: `.agents/rules/${entry.name}`, abs: path.join(rulesDir, entry.name) });
      }
    }
  }
  return files;
}

function emitMessage(protocol, msg) {
  if (protocol === 'claude') {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: msg },
      })
    );
  } else {
    process.stdout.write(
      JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: msg } }] })
    );
  }
}

function main(input, protocol) {
  if (!input) return process.stdout.write('{}');
  const repoRoot = resolveRepoRoot(input, import.meta.url);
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
      `[ue4-collab][INFO] 以下规则文件接近 ${maxBytes} B 上限（>${warnBytes} B）：${nearLimit.join('; ')}`
    );
  }
  emitMessage(protocol, parts.join('\n'));
}

const input = readStdinJson();
const protocol = detectProtocol(input);
try {
  main(input, protocol);
} catch {
  process.stdout.write('{}');
}
