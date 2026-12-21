// ue4-collab Agent 钩子公共模块（零依赖）。
// 供 check-deferred-build.mjs / check-rule-budget.mjs / guard-dangerous-commands.mjs 共用：
// - stdin JSON 读取
// - AGY / Claude Code 协议识别
// - 仓库根目录解析（兼容会话 cd 到子目录、CLAUDE_PROJECT_DIR）
// - 项目配置读取

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    const input = raw ? JSON.parse(raw) : null;
    return input && typeof input === 'object' && !Array.isArray(input) ? input : null;
  } catch {
    return null;
  }
}

/**
 * 根据 stdin 字段特征识别调用方协议。
 * Claude Code 的输入固定带 hook_event_name / session_id；其余视为 Antigravity。
 */
export function detectProtocol(input) {
  // stdin 损坏时仍可通过 Claude 注入的环境变量选择放行格式。
  if (!input) return process.env.CLAUDE_PROJECT_DIR ? 'claude' : 'agy';
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
  if (has('hook_event_name') || has('session_id') || has('stop_hook_active')) {
    return 'claude';
  }
  return 'agy';
}

/**
 * 解析仓库根目录。
 * 优先级：CLAUDE_PROJECT_DIR 环境变量 → AGY workspacePaths[0] → 输入 cwd → 钩子脚本所在仓库。
 * 得到候选目录后再用 `git rev-parse --show-toplevel` 归一化，
 * 避免会话 cd 到 Source/ 等子目录后相对路径全部错位。
 */
export function resolveRepoRoot(input, scriptUrl) {
  const scriptDir = path.dirname(fileURLToPath(scriptUrl));
  const candidates = [
    process.env.CLAUDE_PROJECT_DIR,
    Array.isArray(input.workspacePaths) ? input.workspacePaths[0] : undefined,
    input.cwd,
    path.resolve(scriptDir, '..', '..'),
  ].filter((p) => typeof p === 'string' && p.length > 0);

  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    try {
      const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (top) return path.resolve(top);
    } catch {
      // 不是 Git 仓库：直接使用该目录
    }
    return path.resolve(dir);
  }
  return path.resolve(scriptDir, '..', '..');
}

export function loadConfig(repoRoot) {
  try {
    return JSON.parse(fs.readFileSync(path.join(repoRoot, 'ue4-collab.config.json'), 'utf8'));
  } catch {
    return {};
  }
}
