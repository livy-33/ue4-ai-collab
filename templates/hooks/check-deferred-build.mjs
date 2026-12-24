#!/usr/bin/env node
// 跨工具 UE4 Stop 钩子（同时兼容 Antigravity 与 Claude Code）。
// 一轮对话结束时，若 Source/ 下存在尚未编入最新目标产物的 C++ 改动，
// 提醒 agent 不要自动启动 UnrealBuildTool，而是列出待编译文件，等待用户确认后统一增量编译。
//
// 设计约束：
// - 零外部依赖、快速（<500ms）、对仓库文件只读。
// - 通过 stop_hook_active / continuationActive + 按会话的指纹状态防止循环提醒。
// - 任何异常、配置缺失或超时均放行（fail-open），且按调用方协议输出合法放行结果。

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectProtocol, loadConfig, readStdinJson, resolveRepoRoot } from './hook-common.mjs';

const CPP_EXT_RE = /\.(cpp|h|hpp|inl|c|cc|mm|cs)$/i;
// 项目模块的编辑器二进制：含热重载产生的数字后缀（如 UE4Editor-MyGame-0042.dll）
const EDITOR_BIN_RE = /^(?:lib)?(UE4Editor|UnrealEditor)-.+\.(dll|dylib|so)$/i;
// Android 目标模块产物（如 MyGame-armv7-es2.so / MyGame-arm64-es2.so / libUE4.so）
const ANDROID_BIN_RE = /\.so$/i;
const STATE_TTL_MS = 7 * 24 * 3600 * 1000;

function emitAllow(protocol) {
  process.stdout.write(protocol === 'claude' ? '{}' : JSON.stringify({ decision: 'allow' }));
}

function emitRemind(protocol, reason) {
  const decision = protocol === 'claude' ? 'block' : 'continue';
  process.stdout.write(JSON.stringify({ decision, reason }));
}

function hostBinariesPlatform() {
  if (process.platform === 'win32') return 'Win64';
  if (process.platform === 'darwin') return 'Mac';
  return 'Linux';
}

function resolveSafeRelPath(repoRoot, relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) return null;
  const norm = relPath.replace(/\\/g, '/');
  if (/[\x00-\x1f]/.test(norm) || /^(?:\/|[a-z]:)/i.test(norm) || /(?:^|\/)\.\.(?:\/|$)/.test(norm)) {
    return null;
  }
  return path.join(repoRoot, ...norm.split('/'));
}

function scanDirLatestMtime(dir, pattern) {
  let latest = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!pattern.test(name)) continue;
      try {
        latest = Math.max(latest, fs.statSync(path.join(dir, name)).mtimeMs);
      } catch {
        // 文件被并发删除/锁定时忽略
      }
    }
  } catch {
    // 目录不存在
  }
  return latest;
}

/**
 * 取最近一次编译产出的模块二进制 mtime（跨宿主编辑器与配置的目标平台产物）。
 * 移动优先项目日常可只编译 Android .so 而不编 Win64 Editor DLL，取各候选产物的最大 mtime
 * 可避免因未编宿主编辑器而误报催编。找不到任何二进制时返回 0（视为从未编译）。
 */
function latestBuiltBinaryMtime(repoRoot, cfg) {
  const hostPlatform = hostBinariesPlatform();
  let latest = scanDirLatestMtime(path.join(repoRoot, 'Binaries', hostPlatform), EDITOR_BIN_RE);

  // 兼容旧配置：显式配置的 Win64 DLL 仍参与比较
  if (hostPlatform === 'Win64' && cfg.win64EditorDll) {
    const abs = resolveSafeRelPath(repoRoot, cfg.win64EditorDll);
    if (abs) {
      try {
        latest = Math.max(latest, fs.statSync(abs).mtimeMs);
      } catch {
        // 忽略
      }
    }
  }

  // Android 产物参与比较（当默认目标为 Android 或 platforms 包含 Android）
  const platforms = Array.isArray(cfg.platforms) ? cfg.platforms : [];
  if (cfg.defaultBuildPlatform === 'Android' || platforms.includes('Android')) {
    latest = Math.max(latest, scanDirLatestMtime(path.join(repoRoot, 'Binaries', 'Android'), ANDROID_BIN_RE));
  }

  // 允许项目在 hooks.deferredBuildBinaries 中登记额外目标产物相对路径（如独立游戏/服务端/iOS 产物）
  const extraBinaries = Array.isArray(cfg.hooks?.deferredBuildBinaries) ? cfg.hooks.deferredBuildBinaries : [];
  for (const rel of extraBinaries) {
    const abs = resolveSafeRelPath(repoRoot, rel);
    if (!abs) continue;
    try {
      latest = Math.max(latest, fs.statSync(abs).mtimeMs);
    } catch {
      // 忽略缺失文件
    }
  }

  return latest;
}

/**
 * 解析 `git status --porcelain -z` 输出。
 * -z 模式下路径不做引号/八进制转义（中文文件名安全）；
 * 重命名/复制条目格式为 "XY 新路径\0旧路径\0"，需要跳过随后的旧路径。
 */
function parsePorcelainZ(out) {
  const tokens = out.split('\0');
  const paths = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok || tok.length < 4) continue;
    const xy = tok.slice(0, 2);
    paths.push(tok.slice(3));
    if (/[RC]/.test(xy)) i++;
  }
  return paths;
}

function getModifiedCppFiles(repoRoot, cfg) {
  let out = '';
  try {
    out = execFileSync(
      'git',
      ['-c', 'core.quotepath=false', 'status', '--porcelain', '-z', '-uall', '--', 'Source/'],
      { cwd: repoRoot, encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }
    );
  } catch {
    return [];
  }

  const binMtimeMs = latestBuiltBinaryMtime(repoRoot, cfg);
  const uncompiled = [];
  for (const relPath of parsePorcelainZ(out)) {
    if (!CPP_EXT_RE.test(relPath)) continue;
    let st;
    try {
      st = fs.statSync(path.join(repoRoot, relPath));
    } catch {
      continue; // 已删除的文件无需编译提醒
    }
    if (!st.isFile()) continue;
    if (binMtimeMs === 0 || st.mtimeMs > binMtimeMs) {
      uncompiled.push({ relPath, mtimeMs: st.mtimeMs, size: st.size });
    }
  }
  uncompiled.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return uncompiled;
}

function readCachedEngineRoot(repoRoot, cfg) {
  const defaultPlat = cfg.defaultBuildPlatform || 'HostEditor';
  const configured = Array.isArray(cfg.uhtManifests) ? cfg.uhtManifests.filter((p) => typeof p === 'string') : [];
  const candidates = [];

  // 非 HostEditor（例如 Android）优先检查对应平台的 uhtmanifest
  if (defaultPlat !== 'HostEditor') {
    for (const p of configured) {
      if (p.replace(/\\/g, '/').includes(`/${defaultPlat}/`)) candidates.push(p);
    }
    const targetName = cfg.primaryModule || cfg.projectName || '';
    if (targetName) {
      candidates.push(`Intermediate/Build/${defaultPlat}/${targetName}/Development/${targetName}.uhtmanifest`);
    }
  }

  for (const p of configured) candidates.push(p);
  if (typeof cfg.win64UhtManifest === 'string' && cfg.win64UhtManifest) {
    candidates.push(cfg.win64UhtManifest);
  }

  const seen = new Set();
  for (const rel of candidates) {
    if (!rel || seen.has(rel)) continue;
    seen.add(rel);
    const abs = resolveSafeRelPath(repoRoot, rel);
    if (!abs) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(abs, 'utf8'));
      if (parsed && typeof parsed.RootLocalPath === 'string' && parsed.RootLocalPath) {
        return parsed.RootLocalPath;
      }
    } catch {
      // 尝试下一个清单
    }
  }
  return '';
}

// ---------- 防重复提醒状态：每会话一个文件 + 原子写入 + 过期清理 ----------

function getStateDir(input) {
  if (input.artifactDirectoryPath) {
    return path.join(input.artifactDirectoryPath, 'scratch', 'ue4-collab-state');
  }
  return path.join(os.tmpdir(), 'ue4-ai-collab-state');
}

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function readState(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function writeStateAtomic(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    // 仅为去重的尽力而为，失败不影响主流程
  }
}

function pruneStaleState(stateDir) {
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(stateDir)) {
      if (!name.startsWith('deferred-build-')) continue;
      const p = path.join(stateDir, name);
      try {
        if (now - fs.statSync(p).mtimeMs > STATE_TTL_MS) fs.unlinkSync(p);
      } catch {
        // 并发清理时忽略
      }
    }
  } catch {
    // 目录不存在
  }
}

function main(input, protocol) {
  if (!input) return emitAllow(protocol);
  if (protocol === 'claude') {
    if (input.stop_hook_active) return emitAllow(protocol);
  } else {
    if (input.terminationReason && input.terminationReason !== 'NO_TOOL_CALL') {
      return emitAllow(protocol);
    }
    if (input.continuationActive || input.fullyIdle === false) return emitAllow(protocol);
  }

  const repoRoot = resolveRepoRoot(input, import.meta.url);
  const cfg = loadConfig(repoRoot);
  if (cfg.hooks && cfg.hooks.deferredBuild === false) return emitAllow(protocol);

  const uncompiled = getModifiedCppFiles(repoRoot, cfg);
  if (uncompiled.length === 0) return emitAllow(protocol);

  const stateDir = getStateDir(input);
  pruneStaleState(stateDir);
  const key = fingerprint([repoRoot, protocol, input.conversationId || input.session_id || 'default']);
  const stateFile = path.join(stateDir, `deferred-build-${key}.json`);
  // 只保留本会话上一次提醒的摘要，避免长会话反复累积完整文件列表。
  const current = fingerprint(uncompiled);
  if (readState(stateFile).last === current) return emitAllow(protocol);
  writeStateAtomic(stateFile, { last: current });

  const previewList = uncompiled
    .slice(0, 6)
    .map((f) => f.relPath)
    .join(', ');
  const extraCount =
    uncompiled.length > 6 ? ` 等共 ${uncompiled.length} 个文件` : `（共 ${uncompiled.length} 个文件）`;
  const cachedEngine = readCachedEngineRoot(repoRoot, cfg);
  const engineHint = cachedEngine ? `，当前缓存引擎为 ${cachedEngine}` : '';
  const defaultPlat = cfg.defaultBuildPlatform || 'HostEditor';
  const targetNote =
    defaultPlat !== 'HostEditor'
      ? `2) 本项目默认构建目标为 ${defaultPlat}，宿主编辑器仅在调试、PIE/蓝图调整或 Cook 需刷新宿主模块时按需编译；`
      : '';
  const stepList = defaultPlat !== 'HostEditor' ? '3)' : '2)';

  emitRemind(
    protocol,
    `检测到工作区存在尚未编入最新编译产物的 C++ 源码改动：${previewList}${extraCount}${engineHint}。` +
      `按 UE4 团队「先改码、待确认再统一增量编译」防冲突规范：` +
      `1) 切勿自动启动 UnrealBuildTool（避免多会话抢锁或参数漂移清空 PCH 触发全量重编）；` +
      targetNote +
      `${stepList} 请在回复中列出待编译的 C++ 文件清单，等待用户汇总多会话修改并确认后，再复用同一套五项锁定参数（同引擎路径 + 同编译器路径 + 不切换 -NoDebugInfo + 固定共享 UBT 配置目录并关闭自适应 Unity + 固定持久化 TEMP/TMP）统一执行一次增量总编译。` +
      `若你已在回复中说明待编译清单并等待确认，简要确认后即可结束。`
  );
}

// 先识别协议，保证异常兜底时也按调用方协议输出合法的放行结果
const input = readStdinJson();
const protocol = detectProtocol(input);
try {
  main(input, protocol);
} catch {
  emitAllow(protocol);
}
