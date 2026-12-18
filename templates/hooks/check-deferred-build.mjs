#!/usr/bin/env node
// Cross-tool UE4 Stop hook (supports both Antigravity and Claude Code).
// When a turn ends with uncompiled C++ source changes under Source/, reminds the agent
// NOT to kick off UnrealBuildTool automatically and instead list pending C++ files for
// user-confirmed batch incremental compilation with locked build parameters.
//
// Design guarantees:
// - Zero external dependencies, fast (<500ms), read-only against repository files.
// - Debounces via continuationActive / stop_hook_active + fingerprint state so it never loops.
// - Fails open on any error, missing config, or timeout.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CPP_EXT_RE = /\.(cpp|h|hpp|inl|c|cc|mm|cs)$/i;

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
    Object.prototype.hasOwnProperty.call(input, 'stop_hook_active') ||
    Object.prototype.hasOwnProperty.call(input, 'hook_event_name') ||
    Object.prototype.hasOwnProperty.call(input, 'session_id')
  ) {
    return 'claude';
  }
  return 'agy';
}

function emitAllow(protocol) {
  if (protocol === 'claude') {
    process.stdout.write('{}');
  } else {
    process.stdout.write(JSON.stringify({ decision: 'allow' }));
  }
}

function emitRemind(protocol, reason) {
  if (protocol === 'claude') {
    process.stdout.write(JSON.stringify({ decision: 'block', reason }));
  } else {
    process.stdout.write(JSON.stringify({ decision: 'continue', reason }));
  }
}

function loadConfig(repoRoot) {
  const cfgPath = path.join(repoRoot, 'ue4-collab.config.json');
  try {
    return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch {
    return {};
  }
}

function getModifiedCppFiles(repoRoot, dllRelPath) {
  let out = '';
  try {
    out = execFileSync('git', ['status', '--porcelain', '-uall', '--', 'Source/'], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return [];
  }

  let dllMtimeMs = 0;
  if (dllRelPath) {
    try {
      dllMtimeMs = fs.statSync(path.join(repoRoot, dllRelPath)).mtimeMs;
    } catch {
      dllMtimeMs = 0;
    }
  }

  const uncompiled = [];
  for (const rawLine of out.split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    let relPath = rawLine.slice(3).trim();
    const arrowIdx = relPath.indexOf(' -> ');
    if (arrowIdx >= 0) relPath = relPath.slice(arrowIdx + 4).trim();
    relPath = relPath.replace(/^"|"$/g, '');
    if (!CPP_EXT_RE.test(relPath)) continue;

    const absPath = path.join(repoRoot, relPath);
    let st;
    try {
      st = fs.statSync(absPath);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (dllMtimeMs === 0 || st.mtimeMs > dllMtimeMs + 1000) {
      uncompiled.push({ relPath, mtimeSec: Math.floor(st.mtimeMs / 1000) });
    }
  }
  uncompiled.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return uncompiled;
}

function readCachedEngineRoot(repoRoot, manifestRelPath) {
  if (!manifestRelPath) return '';
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(repoRoot, manifestRelPath), 'utf8'));
    return parsed && typeof parsed.RootLocalPath === 'string' ? parsed.RootLocalPath : '';
  } catch {
    return '';
  }
}

function getStatePath(input) {
  if (input.artifactDirectoryPath) {
    return path.join(input.artifactDirectoryPath, 'scratch', '.ue4_deferred_build_state.json');
  }
  return path.join(os.tmpdir(), 'ue4-ai-collab-deferred-build-state.json');
}

function alreadyReminded(statePath, convId, key) {
  if (!statePath || !convId) return false;
  try {
    const data = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return Boolean(data && data[convId] && data[convId][key]);
  } catch {
    return false;
  }
}

function markReminded(statePath, convId, key) {
  if (!statePath || !convId) return;
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    let data = {};
    try {
      data = JSON.parse(fs.readFileSync(statePath, 'utf8')) || {};
    } catch {
      data = {};
    }
    if (!data[convId] || typeof data[convId] !== 'object') data[convId] = {};
    data[convId][key] = Date.now();
    fs.writeFileSync(statePath, JSON.stringify(data, null, 2), 'utf8');
  } catch {
    // Best-effort debounce only
  }
}

function main() {
  const input = readStdinJson();
  const protocol = detectProtocol(input);

  if (protocol === 'claude') {
    if (input.stop_hook_active) {
      emitAllow(protocol);
      return;
    }
  } else {
    if (input.terminationReason && input.terminationReason !== 'NO_TOOL_CALL') {
      emitAllow(protocol);
      return;
    }
    if (input.continuationActive || input.fullyIdle === false) {
      emitAllow(protocol);
      return;
    }
  }

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const defaultRepoRoot = path.resolve(scriptDir, '..', '..');
  const repoRoot =
    (Array.isArray(input.workspacePaths) && input.workspacePaths[0]) ||
    input.cwd ||
    defaultRepoRoot;

  const cfg = loadConfig(repoRoot);
  if (cfg.hooks && cfg.hooks.deferredBuild === false) {
    emitAllow(protocol);
    return;
  }

  const uncompiled = getModifiedCppFiles(repoRoot, cfg.win64EditorDll || '');
  if (uncompiled.length === 0) {
    emitAllow(protocol);
    return;
  }

  const statePath = getStatePath(input);
  const convId = input.conversationId || input.session_id || 'default';
  const fingerprint = uncompiled.map((f) => `${f.relPath}:${f.mtimeSec}`).join('|');
  if (alreadyReminded(statePath, convId, fingerprint)) {
    emitAllow(protocol);
    return;
  }
  markReminded(statePath, convId, fingerprint);

  const previewList = uncompiled
    .slice(0, 6)
    .map((f) => f.relPath)
    .join(', ');
  const extraCount =
    uncompiled.length > 6
      ? ` 等共 ${uncompiled.length} 个文件`
      : `（共 ${uncompiled.length} 个文件）`;
  const cachedEngine = readCachedEngineRoot(repoRoot, cfg.win64UhtManifest || '');
  const engineHint = cachedEngine ? `，当前缓存引擎为 ${cachedEngine}` : '';

  emitRemind(
    protocol,
    `检测到工作区存在尚未编入编辑器二进制的 C++ 源码改动：${previewList}${extraCount}${engineHint}。` +
      `按 UE4 团队「先改码、待确认再统一增量编译」防冲突规范：` +
      `1) 切勿自动启动 UnrealBuildTool（避免多会话抢锁或参数漂移清空 PCH 触发全量重编）；` +
      `2) 请在回复中列出待编译的 C++ 文件清单，等待用户汇总多会话修改并确认后，再复用同一套锁定参数（同引擎路径 + 同编译器路径 + 不切换 -NoDebugInfo + 固定共享 UBT 配置目录）统一执行一次增量总编译。` +
      `若你已在回复中说明待编译清单并等待确认，简要确认后即可结束。`
  );
}

try {
  main();
} catch {
  emitAllow('agy');
}
