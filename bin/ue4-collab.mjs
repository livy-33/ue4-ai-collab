#!/usr/bin/env node
/**
 * ue4-collab — UE4 跨工具 AI 协作规范套件零依赖 CLI。
 * 支持 Codex、Claude Code、Antigravity (AGY)、Cursor、GitHub Copilot。
 *
 * 命令：
 *   init           向目标 UE4 仓库注入规范套件
 *   sync           基于已有 ue4-collab.config.json 重新同步模板与各工具桥接
 *   install-skills 将通用 UE4 Skills 安装到全局或项目目录
 *   doctor         体检：规则字节上限、桥接、钩子注册、LF 换行、本地修改漂移
 *
 * 写入安全模型（v1.1 起）：
 *   所有由本工具生成的文件都记录在目标仓库的 manifest（.agents/.ue4-collab-manifest.json）中，
 *   保存写入时的内容哈希。再次写入前比较磁盘内容：
 *   - 与 manifest 记录一致（未被手改）→ 安全更新；
 *   - 不一致或不在 manifest 中（用户自己的文件 / 本地定制）→ 记为 CONFLICT 并跳过，
 *     仅在显式 --force 时先备份为 *.ue4-collab.bak 再覆盖。
 *   需要合并的 JSON（.claude/settings.json、.agents/hooks.json）在任何写盘之前先预检，
 *   解析失败直接中止（fail-fast），绝不回退为空对象覆盖用户配置。
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const KIT_ROOT = path.resolve(SCRIPT_DIR, '..');
const TEMPLATES_DIR = path.join(KIT_ROOT, 'templates');
const SKILLS_DIR = path.join(KIT_ROOT, 'skills');
const VERSION = JSON.parse(fs.readFileSync(path.join(KIT_ROOT, 'package.json'), 'utf8')).version;

const ALL_TOOLS = ['codex', 'claude', 'agy', 'cursor', 'copilot'];
const DEFAULT_BUILD_PLATFORMS = ['HostEditor', 'Win64', 'Android', 'IOS', 'Mac', 'Linux'];
const LFS_FORWARD_HOOKS = ['post-checkout', 'post-commit', 'post-merge', 'pre-push'];
const POSIX_HOOK_FILES = ['pre-commit', ...LFS_FORWARD_HOOKS, 'install-githooks.sh'];
const AGENT_HOOK_FILES = [
  'hook-common.mjs',
  'command-guard-rules.mjs',
  'guard-dangerous-commands.mjs',
  'check-deferred-build.mjs',
  'check-rule-budget.mjs',
];
const PROJECT_MANIFEST_REL = '.agents/.ue4-collab-manifest.json';
const SKILLS_MANIFEST_NAME = '.ue4-collab-skills-manifest.json';
// 仅迁移旧模板的完整命令，含用户参数或其他命令的条目保持原样。
const LEGACY_CLAUDE_COMMANDS = {
  Stop: 'node .agents/hooks/check-deferred-build.mjs',
  SessionStart: 'node .agents/hooks/check-rule-budget.mjs',
};

const CUSTOM_BLOCK_RE =
  /(<!--\s*ue4-collab:project-custom-start\s*-->)[\s\S]*?(<!--\s*ue4-collab:project-custom-end\s*-->)/;

// 各命令允许的参数白名单：values 需要取值，flags 为布尔开关
const COMMAND_OPTIONS = {
  init: {
    values: ['target', 'name', 'ue', 'module', 'editor-target', 'default-platform', 'overlay-dir', 'tools'],
    flags: ['with-githooks', 'no-githooks', 'with-agent-hooks', 'no-agent-hooks', 'dry-run', 'force'],
  },
  sync: {
    values: ['target'],
    flags: ['with-githooks', 'no-githooks', 'with-agent-hooks', 'no-agent-hooks', 'dry-run', 'force'],
  },
  'install-skills': {
    values: ['tools', 'scope', 'target'],
    flags: ['dry-run', 'force'],
  },
  doctor: {
    values: ['target'],
    flags: ['self'],
  },
  help: { values: [], flags: [] },
};

function printHelp() {
  console.log(`ue4-collab v${VERSION} — UE4 跨工具 AI 协作规范套件 CLI

用法:
  node bin/ue4-collab.mjs init --target <UE4项目路径> [选项]
  node bin/ue4-collab.mjs sync --target <UE4项目路径> [--dry-run] [--force]
  node bin/ue4-collab.mjs install-skills [--tools agy,claude,codex] [--scope global|project] [--target <路径>] [--force]
  node bin/ue4-collab.mjs doctor (--self | --target <UE4项目路径>)

init / sync 常用选项:
  --target <dir>          目标 UE4 项目根目录（必需）
  --name <ProjectName>    项目名称（省略时自动从目标目录 *.uproject 推断）
  --ue <version>          UE4 版本号（默认: 4.27.2）
  --module <ModuleName>   主 C++ 模块名（默认同 --name）
  --editor-target <Name>  Editor 编译目标名（默认: <name>Editor）
  --default-platform <P>  默认日常构建/预览平台: HostEditor(默认)、Win64、Android、IOS、Mac、Linux
  --overlay-dir <relDir>  可选固定覆盖层相对路径（例如 Packaging/CurrentOverlay，默认空）
  --tools <list>          目标 AI 工具: all 或逗号分隔 (codex,claude,agy,cursor,copilot)，默认 all
  --with-githooks         同时注入跨平台 POSIX .githooks 与 LFS 转发钩子（init 默认开启）
  --no-githooks           跳过 .githooks 注入
  --with-agent-hooks      同时注入 Agent 生命周期/命令拦截钩子（init 默认开启）
  --no-agent-hooks        跳过 Agent 钩子注入
  --dry-run               仅预览将要写入/更新/跳过的文件，不实际写盘
  --force                 覆盖存在本地修改或非本工具生成的同名文件（覆盖前自动备份为 *.ue4-collab.bak）
`);
}

// ---------------------------------------------------------------------------
// 参数解析
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = argv.slice(2);
  let cmd = 'help';
  if (args[0] && !args[0].startsWith('-')) {
    cmd = args.shift();
  } else if (args[0] === '--help' || args[0] === '-h') {
    args.shift();
  }
  const spec = COMMAND_OPTIONS[cmd];
  if (!Object.hasOwn(COMMAND_OPTIONS, cmd)) {
    throw new Error(`未知命令 "${cmd}"，可选: ${Object.keys(COMMAND_OPTIONS).join(', ')}`);
  }

  const opts = {};
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith('--')) {
      throw new Error(`无法识别的参数 "${token}"（选项须以 -- 开头）`);
    }
    const eqIdx = token.indexOf('=');
    const key = eqIdx > 0 ? token.slice(2, eqIdx) : token.slice(2);
    if (spec.flags.includes(key)) {
      if (eqIdx > 0) throw new Error(`开关 --${key} 不接受取值`);
      opts[key] = true;
      continue;
    }
    if (spec.values.includes(key)) {
      let value;
      if (eqIdx > 0) {
        value = token.slice(eqIdx + 1);
      } else {
        value = args[i + 1];
        if (value === undefined || value.startsWith('--')) {
          throw new Error(`选项 --${key} 缺少取值`);
        }
        i++;
      }
      opts[key] = value;
      continue;
    }
    const allowed = [...spec.values, ...spec.flags].map((k) => `--${k}`).join(', ') || '（无）';
    throw new Error(`命令 ${cmd} 不支持选项 --${key}。可用选项: ${allowed}`);
  }

  for (const name of ['githooks', 'agent-hooks']) {
    if (opts[`with-${name}`] && opts[`no-${name}`]) {
      throw new Error(`--with-${name} 与 --no-${name} 不能同时使用`);
    }
  }
  if (cmd === 'doctor' && opts.self && opts.target) throw new Error('--self 与 --target 不能同时使用');
  return { cmd, opts };
}

function parseTools(raw, fallback = ALL_TOOLS) {
  if (!raw || raw === 'all') return [...fallback];
  const parsed = String(raw)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const t of parsed) {
    if (!fallback.includes(t)) {
      throw new Error(`不支持的工具标识 "${t}"，可选值: ${fallback.join(', ')}, all`);
    }
  }
  return parsed.length > 0 ? [...new Set(parsed)] : [...fallback];
}

function parseDefaultBuildPlatform(raw, fallback = 'HostEditor') {
  if (!raw) return fallback;
  const key = String(raw).trim().toLowerCase();
  const matched = DEFAULT_BUILD_PLATFORMS.find((p) => p.toLowerCase() === key);
  if (!matched) {
    throw new Error(`不支持的默认构建平台 "${raw}"，可选值: ${DEFAULT_BUILD_PLATFORMS.join(', ')}`);
  }
  return matched;
}

function validateRelativePathList(list, fieldName) {
  if (list === undefined) return;
  if (!Array.isArray(list)) throw new Error(`配置中的 ${fieldName} 必须是相对路径字符串数组`);
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new Error(`配置中的 ${fieldName} 不能包含空路径`);
    }
    const norm = item.replace(/\\/g, '/');
    if (
      /[\x00-\x1f]/.test(norm) ||
      /^(?:\/|[a-z]:)/i.test(norm) ||
      /(?:^|\/)\.\.(?:\/|$)/.test(norm)
    ) {
      throw new Error(`配置中的 ${fieldName} 包含非法或越界路径: ${item}`);
    }
  }
}

// ---------------------------------------------------------------------------
// 通用工具
// ---------------------------------------------------------------------------

function detectProjectName(targetDir) {
  if (!fs.existsSync(targetDir)) return null;
  for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.uproject')) {
      return entry.name.slice(0, -'.uproject'.length);
    }
  }
  return null;
}

function renderTemplate(content, vars) {
  return content.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key) => {
    return Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match;
  });
}

function normalizeEol(text, eol = 'lf') {
  const lf = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return eol === 'crlf' ? lf.replace(/\n/g, '\r\n') : lf;
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function toPosix(rel) {
  return rel.split(path.sep).join('/');
}

/**
 * 计算用于「是否被用户修改」判断的内容哈希：
 * - 统一换行为 LF（Windows autocrlf 检出不算修改）；
 * - AGENTS.md 的项目自定义区内容不参与比较（该区本就允许团队编辑，sync 会原样保留）。
 */
function managedHash(rel, content) {
  let view = normalizeEol(content, 'lf');
  if (rel === 'AGENTS.md') {
    view = view.replace(CUSTOM_BLOCK_RE, '$1$2');
  }
  return sha256(view);
}

/** 递归列出目录下所有文件的相对路径（POSIX 分隔符）。 */
function listFilesRecursive(rootDir) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile()) out.push(toPosix(path.relative(rootDir, abs)));
    }
  };
  if (fs.existsSync(rootDir)) walk(rootDir);
  return out.sort();
}

function readJsonStrict(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new Error(
      `无法解析 ${filePath}（${err.message}）。为避免覆盖其中已有配置，本次操作已中止且未写入任何文件；请修正该 JSON（不支持注释）后重试。`
    );
  }
}

// ---------------------------------------------------------------------------
// 受 manifest 保护的文件写入器
// ---------------------------------------------------------------------------

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// 清单来自目标项目。拒绝越界、非规范路径和链接，包括尚无目标的符号链接。
function managedPath(rootDir, rel) {
  const parts = rel.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..' || /[\\:\x00-\x1f]/.test(p))) {
    throw new Error(`非法托管路径：${rel}`);
  }
  let current = rootDir;
  for (const part of parts) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new Error(`托管路径包含符号链接：${current}`);
  }
  return current;
}

function readManifest(rootDir, file) {
  const data = readJsonStrict(file);
  if (data?.tool !== 'ue4-ai-collab' || !isRecord(data.files)) throw new Error(`无效的托管清单：${file}`);
  for (const [rel, hash] of Object.entries(data.files)) {
    managedPath(rootDir, rel);
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new Error(`无效的托管记录：${rel}`);
  }
  return data;
}

function backupFile(abs) {
  for (let n = 0; ; n++) {
    const bak = abs + (n ? `.${n}` : '') + '.ue4-collab.bak';
    try {
      fs.copyFileSync(abs, bak, fs.constants.COPYFILE_EXCL);
      return bak;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
}

class ManagedWriter {
  /**
   * @param {string} rootDir     写入根目录
   * @param {string} manifestAbs manifest 文件绝对路径
   * @param {{dryRun:boolean, force:boolean}} options
   */
  constructor(rootDir, manifestAbs, { dryRun = false, force = false } = {}) {
    this.rootDir = rootDir;
    this.manifestAbs = managedPath(rootDir, toPosix(path.relative(rootDir, manifestAbs)));
    this.pending = [];
    this.dryRun = dryRun;
    this.force = force;
    this.prevFiles = fs.existsSync(manifestAbs) ? readManifest(rootDir, manifestAbs).files : {};
    this.nextFiles = Object.create(null);
    this.planned = new Set();
    this.conflicts = [];
    this.counts = { CREATE: 0, UPDATE: 0, UNCHANGED: 0, CONFLICT: 0, DELETE: 0 };
  }

  log(status, rel, extra = '') {
    this.counts[status] = (this.counts[status] || 0) + 1;
    if (status === 'UNCHANGED') return; // 未变化的文件不刷屏
    const prefix = this.dryRun ? '[DRY-RUN]' : '';
    console.log(`  ${prefix}[${status}] ${rel}${extra}`);
  }

  ensureExecutable(abs, executable) {
    if (!executable || this.dryRun || process.platform === 'win32') return;
    try {
      fs.chmodSync(abs, 0o755);
    } catch {
      // 不支持 POSIX 权限位的文件系统上忽略
    }
  }

  // 先收集并校验所有目标路径，避免到最后一个文件才发现链接或配置错误。
  write(rel, content, options = {}) {
    const abs = managedPath(this.rootDir, rel);
    this.pending.push(() => this.writeManaged(abs, rel, content, options));
  }

  merge(rel, data, { backup = false, registerHooks = false } = {}) {
    const abs = managedPath(this.rootDir, rel);
    const content = JSON.stringify(data, null, 2) + '\n';
    this.pending.push(() => {
      if (registerHooks && this.conflicts.some(({ path }) => path.startsWith('.agents/hooks/'))) {
        console.warn(`  [SKIP] ${rel}  —— 钩子脚本冲突，保留原有注册`);
        return;
      }
      const exists = fs.existsSync(abs);
      if (exists && fs.readFileSync(abs, 'utf8') === content) return;
      if (!this.dryRun) {
        if (backup && exists) console.log(`  [BACKUP] ${backupFile(abs)}`);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, 'utf8');
      }
      this.log(exists ? 'MERGE' : 'CREATE', rel);
    });
  }

  writeManaged(abs, rel, content, { eol = 'lf', executable = false }) {
    const normalized = normalizeEol(content, eol);
    const newHash = managedHash(rel, normalized);
    this.planned.add(rel);

    if (!fs.existsSync(abs)) {
      if (!this.dryRun) {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, normalized, 'utf8');
      }
      this.ensureExecutable(abs, executable);
      this.nextFiles[rel] = newHash;
      this.log('CREATE', rel);
      return;
    }

    const current = fs.readFileSync(abs, 'utf8');
    if (current === normalized) {
      this.ensureExecutable(abs, executable);
      this.nextFiles[rel] = newHash;
      this.log('UNCHANGED', rel);
      return;
    }

    const curHash = managedHash(rel, current);
    const untouched = this.prevFiles[rel] === curHash || curHash === newHash;
    if (!untouched && !this.force) {
      // 保留旧记录，后续 sync 仍能识别该文件存在本地修改
      if (this.prevFiles[rel]) this.nextFiles[rel] = this.prevFiles[rel];
      const reason = this.prevFiles[rel] ? '存在本地修改' : '非本工具生成的同名文件';
      this.conflicts.push({ path: rel, reason });
      this.log('CONFLICT', rel, `  —— ${reason}，已跳过`);
      return;
    }

    let extra = '';
    if (!untouched) {
      extra = this.dryRun ? '  —— --force 将先备份再覆盖'
        : `  —— --force 覆盖，原文件备份至 ${toPosix(path.relative(this.rootDir, backupFile(abs)))}`;
    }
    if (!this.dryRun) fs.writeFileSync(abs, normalized, 'utf8');
    this.ensureExecutable(abs, executable);
    this.nextFiles[rel] = newHash;
    this.log('UPDATE', rel, extra);
  }

  /**
   * 收尾：清理不再生成的旧文件（仅限 cleanupPrefixes 范围内、且未被手改），写回 manifest。
   * 不在 cleanupPrefixes 范围内的旧记录原样保留（例如本次 --no-githooks 跳过的组件）。
   */
  finalize({ cleanupPrefixes = [] } = {}) {
    for (const apply of this.pending) apply();
    const inScope = (rel) => cleanupPrefixes.some((p) => !p || (p.endsWith('/') ? rel.startsWith(p) : rel === p));
    for (const [rel, oldHash] of Object.entries(this.prevFiles)) {
      if (this.planned.has(rel)) continue;
      if (!inScope(rel)) {
        this.nextFiles[rel] = oldHash;
        continue;
      }
      const abs = path.join(this.rootDir, ...rel.split('/'));
      if (!fs.existsSync(abs)) continue;
      if (managedHash(rel, fs.readFileSync(abs, 'utf8')) === oldHash) {
        if (!this.dryRun) fs.unlinkSync(abs);
        this.log('DELETE', rel, '  —— 上游已移除且无本地修改');
      } else {
        console.log(`  [KEEP] ${rel}  —— 上游已移除，但存在本地修改，保留且不再托管`);
      }
    }

    if (!this.dryRun) {
      const sorted = Object.fromEntries(
        Object.entries(this.nextFiles).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      );
      fs.mkdirSync(path.dirname(this.manifestAbs), { recursive: true });
      fs.writeFileSync(
        this.manifestAbs,
        JSON.stringify({ tool: 'ue4-ai-collab', version: VERSION, files: sorted }, null, 2) + '\n',
        'utf8'
      );
    }

    const c = this.counts;
    console.log(
      `\n[ue4-collab] 文件汇总: ${c.CREATE} 新建, ${c.UPDATE} 更新, ${c.UNCHANGED} 未变化, ${c.DELETE} 删除, ${c.CONFLICT} 冲突跳过${this.dryRun ? '（dry-run 未写盘）' : ''}`
    );
    if (this.conflicts.length > 0) {
      console.error('\n[ue4-collab][WARN] 以下文件因存在本地修改或非本工具生成而被跳过：');
      for (const item of this.conflicts) console.error(`  - ${item.path}（${item.reason}）`);
      console.error(
        '  确认可以覆盖时，重新执行并追加 --force（覆盖前自动备份为 *.ue4-collab.bak）；' +
          '项目专属内容建议写入 AGENTS.md 的 ue4-collab:project-custom 区或 local-environment.md。'
      );
      process.exitCode = 1;
    }
  }
}

// ---------------------------------------------------------------------------
// JSON 合并
// ---------------------------------------------------------------------------

function mergeAgyHooks(existing, templateObj) {
  const merged = { ...existing };
  for (const [name, events] of Object.entries(templateObj)) {
    if (name in merged && !isRecord(merged[name])) throw new Error(`.agents/hooks.json 中 ${name} 必须是对象`);
    const group = { ...merged[name] };
    for (const [event, hooks] of Object.entries(events)) {
      if (event in group && !Array.isArray(group[event])) throw new Error(`.agents/hooks.json 中 ${event} 必须是数组`);
      const list = [...(group[event] || [])];
      for (const hook of hooks) {
        if (!list.some((h) => h?.type === hook.type && h.command === hook.command)) list.push(hook);
      }
      group[event] = list;
    }
    merged[name] = group;
  }
  return merged;
}

function claudeRegistered(list, entry) {
  return Array.isArray(list) && list.some((item) =>
    (item?.matcher || '') === (entry.matcher || '') &&
    Array.isArray(item?.hooks) && item.hooks.some((h) => h?.type === 'command' && h.command === entry.hooks[0].command)
  );
}

function mergeClaudeSettings(existing, templateObj) {
  if ('hooks' in existing && !isRecord(existing.hooks)) throw new Error('.claude/settings.json 中 hooks 必须是对象');
  const hooks = { ...existing.hooks };
  for (const [event, entries] of Object.entries(templateObj.hooks)) {
    if (event in hooks && !Array.isArray(hooks[event])) throw new Error(`.claude/settings.json 中 ${event} 必须是数组`);
    const legacy = LEGACY_CLAUDE_COMMANDS[event];
    const list = (hooks[event] || []).map((item) => {
      if (!Array.isArray(item?.hooks)) throw new Error(`.claude/settings.json 中 ${event} 的 hooks 必须是数组`);
      if (!legacy || item.matcher) return item;
      const kept = item.hooks.filter((h) => !(h?.type === 'command' && h.command === legacy));
      return kept.length === item.hooks.length ? item : kept.length ? { ...item, hooks: kept } : null;
    }).filter(Boolean);
    for (const entry of entries) if (!claudeRegistered(list, entry)) list.push(entry);
    hooks[event] = list;
  }
  return { ...existing, hooks };
}

/** 用模板默认值补齐旧配置中缺失的字段（仅补缺，不覆盖已有值；数组视为整体值）。 */
function fillMissingDefaults(target, defaults) {
  const out = Array.isArray(target) ? [...target] : { ...target };
  for (const [key, defVal] of Object.entries(defaults)) {
    if (!(key in out)) {
      out[key] = defVal;
    } else if (
      defVal && typeof defVal === 'object' && !Array.isArray(defVal) &&
      out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])
    ) {
      out[key] = fillMissingDefaults(out[key], defVal);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 注入流程
// ---------------------------------------------------------------------------

function buildVarsFromConfig(cfg) {
  if (!isRecord(cfg)) throw new Error('ue4-collab.config.json 顶层必须是 JSON 对象');
  for (const key of ['gitGuard', 'hooks', 'delivery']) {
    if (key in cfg && !isRecord(cfg[key])) throw new Error(`配置中的 ${key} 必须是对象`);
  }
  if ('tools' in cfg && (!Array.isArray(cfg.tools) || !cfg.tools.every((t) => ALL_TOOLS.includes(t)))) {
    throw new Error('配置中的 tools 必须是已知工具名称的数组');
  }
  if (cfg.gitGuard?.requireLfs !== undefined && typeof cfg.gitGuard.requireLfs !== 'boolean') {
    throw new Error('gitGuard.requireLfs 必须是布尔值');
  }
  for (const field of ['ruleBudgetMaxBytes', 'ruleBudgetWarnBytes']) {
    const value = cfg.hooks?.[field];
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) {
      throw new Error(`hooks.${field} 必须是正整数`);
    }
  }
  for (const key of ['projectName', 'primaryModule', 'editorTarget', 'uprojectFile', 'ueVersion']) {
    if (key in cfg && (typeof cfg[key] !== 'string' || !cfg[key].trim())) throw new Error(`配置中的 ${key} 必须是非空字符串`);
  }
  if (cfg.defaultBuildPlatform !== undefined && !DEFAULT_BUILD_PLATFORMS.includes(cfg.defaultBuildPlatform)) {
    throw new Error(
      `配置中的 defaultBuildPlatform 必须是以下值之一: ${DEFAULT_BUILD_PLATFORMS.join(', ')}`
    );
  }
  validateRelativePathList(cfg.uhtManifests, 'uhtManifests');
  validateRelativePathList(cfg.hooks?.deferredBuildBinaries, 'hooks.deferredBuildBinaries');
  const projectName = cfg.projectName || 'MyUE4Project';
  const primaryModule = cfg.primaryModule || projectName;
  const editorTarget = cfg.editorTarget || `${projectName}Editor`;
  const uprojectFile = cfg.uprojectFile || `${projectName}.uproject`;
  const defaultBuildPlatform = cfg.defaultBuildPlatform || 'HostEditor';
  const defaultBuildTargetDesc =
    defaultBuildPlatform === 'HostEditor'
      ? `当前宿主平台的 \`${editorTarget} / Development\``
      : `\`${defaultBuildPlatform} / Development\`（宿主编辑器 \`${editorTarget}\` 默认不编译，仅在本机/网络调试、PIE/蓝图调整或 C++ 反射改动导致 Cook 需刷新宿主模块时按需编译）`;
  const rawOverlay = cfg.gitGuard?.overlayDir ?? '';
  if (typeof rawOverlay !== 'string' || /^[\\/]/.test(rawOverlay)) throw new Error('overlayDir 必须是相对路径');
  const overlayDir = rawOverlay.replace(/\\/g, '/').replace(/\/+$/, '').replace(/^\.\//, '');
  if (/[\x00-\x1f]/.test(projectName + overlayDir) || /^(?:\/|[a-z]:)|(?:^|\/)\.\.(?:\/|$)/i.test(overlayDir)) {
    throw new Error('项目名和覆盖层目录不能含控制字符，overlayDir 必须是项目内相对路径');
  }
  const requireLfs = cfg.gitGuard && cfg.gitGuard.requireLfs === false ? '0' : '1';
  const ruleMaxBytes = (cfg.hooks && cfg.hooks.ruleBudgetMaxBytes) || 24000;

  return {
    PROJECT_NAME: projectName,
    PROJECT_NAME_LOWER: projectName.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
    UPROJECT_FILE: uprojectFile,
    UE_VERSION: cfg.ueVersion || '4.27.2',
    DEFAULT_BUILD_PLATFORM: defaultBuildPlatform,
    DEFAULT_BUILD_TARGET_DESC: defaultBuildTargetDesc,
    PRIMARY_MODULE: primaryModule,
    EDITOR_TARGET: editorTarget,
    OVERLAY_DIR: overlayDir,
    REQUIRE_LFS: requireLfs,
    RULE_MAX_BYTES: String(ruleMaxBytes),
  };
}

function renderConfigTemplate(vars) {
  const raw = fs.readFileSync(path.join(TEMPLATES_DIR, 'ue4-collab.config.json'), 'utf8');
  // 只在字符串值内展开占位符，保证引号等字符不会改写 JSON 结构。
  return JSON.parse(raw, (_, value) => typeof value === 'string' ? renderTemplate(value, vars) : value);
}

function readTemplate(...segments) {
  return fs.readFileSync(path.join(TEMPLATES_DIR, ...segments), 'utf8');
}

/** 把技能目录写入 <destRel>/ 下（受 manifest 保护）。 */
function writeSkills(writer, destRel) {
  for (const rel of listFilesRecursive(SKILLS_DIR)) {
    const content = fs.readFileSync(path.join(SKILLS_DIR, ...rel.split('/')), 'utf8');
    writer.write(destRel ? `${destRel}/${rel}` : rel, content);
  }
}

/**
 * 预检：在写任何文件之前读取并校验所有需要合并的 JSON，任何一个解析失败都直接中止。
 */
function preflight(targetDir, tools, withAgentHooks) {
  const parsed = {};
  const check = (rel) => {
    const abs = managedPath(targetDir, rel);
    parsed[rel] = fs.existsSync(abs) ? readJsonStrict(abs) : {};
    if (!parsed[rel] || typeof parsed[rel] !== 'object' || Array.isArray(parsed[rel])) {
      throw new Error(`${abs} 的顶层必须是 JSON 对象，已中止且未写入任何文件。`);
    }
  };
  if (withAgentHooks && tools.includes('agy')) check('.agents/hooks.json');
  if (withAgentHooks && tools.includes('claude')) check('.claude/settings.json');
  return parsed;
}

function applyProjectInjection(targetDir, cfg, { withGitHooks, withAgentHooks, dryRun, force, reinit = false }) {
  const vars = buildVarsFromConfig(cfg);
  cfg.gitGuard.overlayDir = vars.OVERLAY_DIR;
  const tools = cfg.tools ?? ALL_TOOLS;

  console.log(`\n[ue4-collab] 目标项目: ${targetDir}`);
  console.log(`[ue4-collab] 项目名=${vars.PROJECT_NAME}, UE=${vars.UE_VERSION}, Tools=${tools.join(',')}`);

  const jsonTargets = preflight(targetDir, tools, withAgentHooks);
  const writer = new ManagedWriter(
    targetDir,
    path.join(targetDir, ...PROJECT_MANIFEST_REL.split('/')),
    { dryRun, force }
  );

  // 1. ue4-collab.config.json（合并型文件，不受 manifest 管理）
  writer.merge('ue4-collab.config.json', cfg, { backup: reinit });

  // 2. AGENTS.md：保留项目自定义区
  let agentsRendered = renderTemplate(readTemplate('AGENTS.md'), vars);
  const agentsAbs = managedPath(targetDir, 'AGENTS.md');
  if (fs.existsSync(agentsAbs)) {
    const prevCustom = fs.readFileSync(agentsAbs, 'utf8').match(CUSTOM_BLOCK_RE);
    if (prevCustom) {
      // 使用函数替换，避免自定义区中的 $& / $1 等被当作替换模式解析
      agentsRendered = agentsRendered.replace(CUSTOM_BLOCK_RE, () => prevCustom[0]);
    }
  }
  writer.write('AGENTS.md', agentsRendered);

  // 3. .agents/rules/*.md
  for (const entry of fs.readdirSync(path.join(TEMPLATES_DIR, 'rules'), { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    writer.write(`.agents/rules/${entry.name}`, renderTemplate(readTemplate('rules', entry.name), vars));
  }

  // 4. Skills -> .agents/skills/（Codex 与 AGY 原生路径）
  writeSkills(writer, '.agents/skills');

  // 5. 各工具薄桥接
  if (tools.includes('claude')) {
    writer.write('CLAUDE.md', readTemplate('adapters', 'CLAUDE.md'));
    writeSkills(writer, '.claude/skills');
  }
  if (tools.includes('cursor')) {
    writer.write('.cursor/rules/ue4-collab.mdc', readTemplate('adapters', 'cursor-ue4-collab.mdc'));
  }
  if (tools.includes('copilot')) {
    writer.write('.github/copilot-instructions.md', readTemplate('adapters', 'copilot-instructions.md'));
  }

  // 6. Agent 钩子（AGY + Claude Code）
  if (withAgentHooks) {
    for (const name of AGENT_HOOK_FILES) {
      writer.write(`.agents/hooks/${name}`, readTemplate('hooks', name), { executable: true });
    }
    if (tools.includes('agy')) {
      const merged = mergeAgyHooks(jsonTargets['.agents/hooks.json'], JSON.parse(readTemplate('adapters', 'agy-hooks.json')));
      writer.merge('.agents/hooks.json', merged, { registerHooks: true });
    }
    if (tools.includes('claude')) {
      const merged = mergeClaudeSettings(
        jsonTargets['.claude/settings.json'],
        JSON.parse(readTemplate('adapters', 'claude-settings.hooks.json'))
      );
      writer.merge('.claude/settings.json', merged, { registerHooks: true });
    }
  }

  // 7. 跨平台 POSIX .githooks（4 个 LFS 转发钩子由同一模板生成）
  if (withGitHooks) {
    // POSIX 模板使用双引号赋值，保护项目路径中的 shell 特殊字符。
    const quote = (v) => v.replace(/[\\"$`]/g, (c) => '\\' + c);
    const shVars = { ...vars, PROJECT_NAME: quote(vars.PROJECT_NAME), OVERLAY_DIR: quote(vars.OVERLAY_DIR) };
    for (const name of ['pre-commit', 'install-githooks.sh']) {
      writer.write(`.githooks/${name}`, renderTemplate(readTemplate('githooks', name), shVars), { executable: true });
    }
    writer.write('.githooks/Install-GitHooks.ps1', renderTemplate(readTemplate('githooks', 'Install-GitHooks.ps1'), vars), {
      eol: 'crlf',
    });
    const forwarder = readTemplate('githooks', 'lfs-forwarder.template');
    for (const hook of LFS_FORWARD_HOOKS) {
      writer.write(`.githooks/${hook}`, renderTemplate(forwarder, { ...vars, LFS_HOOK: hook }), { executable: true });
    }
  }

  // 本次处理过的组件才参与旧文件清理；被 --no-* 跳过的组件保留原状
  const cleanupPrefixes = [
    'AGENTS.md', '.agents/rules/', '.agents/skills/', 'CLAUDE.md', '.claude/skills/',
    '.cursor/rules/ue4-collab.mdc', '.github/copilot-instructions.md',
  ];
  if (withAgentHooks) cleanupPrefixes.push('.agents/hooks/');
  if (withGitHooks) cleanupPrefixes.push('.githooks/');
  writer.finalize({ cleanupPrefixes });
  if (writer.conflicts.length || dryRun) return;

  console.log('\n[ue4-collab] 注入/同步完成。后续推荐步骤:');
  if (withGitHooks) {
    console.log('  1. 启用仓库 Git 门禁:');
    console.log('     - Windows: powershell -ExecutionPolicy Bypass -File .githooks\\Install-GitHooks.ps1');
    console.log('     - macOS/Linux/Git Bash: sh .githooks/install-githooks.sh');
  }
  console.log(
    '  2. 复制 .agents/rules/local-environment.template.md 为 .agents/rules/local-environment.md 并填写真实本机路径（建议加入 .gitignore）。'
  );
  console.log(`  3. 运行体检: node "${path.join(KIT_ROOT, 'bin', 'ue4-collab.mjs')}" doctor --target "${targetDir}"`);
}

function cmdInit(opts) {
  if (!opts.target) throw new Error('缺少必需参数 --target <UE4项目路径>');
  const targetDir = path.resolve(String(opts.target));
  const dryRun = Boolean(opts['dry-run']);
  const force = Boolean(opts.force);

  const cfgPath = path.join(targetDir, 'ue4-collab.config.json');
  if (fs.existsSync(cfgPath) && !force) {
    throw new Error(
      `目标已初始化（存在 ${cfgPath}）。升级请使用 sync；如确需按新参数重新初始化，请追加 --force。`
    );
  }
  if (fs.existsSync(cfgPath) && force) {
    const existing = readJsonStrict(managedPath(targetDir, 'ue4-collab.config.json'));
    if (!isRecord(existing)) throw new Error('现有配置必须是 JSON 对象');
  }

  const detectedName = detectProjectName(targetDir);
  const projectName = String(opts.name || detectedName || path.basename(targetDir));
  const defaultBuildPlatform = parseDefaultBuildPlatform(opts['default-platform'], 'HostEditor');
  const cfg = renderConfigTemplate({
    PROJECT_NAME: projectName,
    PROJECT_NAME_LOWER: projectName.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
    UPROJECT_FILE: `${projectName}.uproject`,
    UE_VERSION: String(opts.ue || '4.27.2'),
    DEFAULT_BUILD_PLATFORM: defaultBuildPlatform,
    PRIMARY_MODULE: String(opts.module || projectName),
    EDITOR_TARGET: String(opts['editor-target'] || `${projectName}Editor`),
  });
  cfg.tools = parseTools(opts.tools || 'all');
  if (opts['overlay-dir']) {
    cfg.gitGuard.overlayDir = String(opts['overlay-dir']).replace(/\\/g, '/');
  }

  applyProjectInjection(targetDir, cfg, {
    reinit: force,
    withGitHooks: !opts['no-githooks'],
    withAgentHooks: !opts['no-agent-hooks'],
    dryRun,
    force,
  });
}

function cmdSync(opts) {
  if (!opts.target) throw new Error('缺少必需参数 --target <UE4项目路径>');
  const targetDir = path.resolve(String(opts.target));
  const cfgPath = path.join(targetDir, 'ue4-collab.config.json');
  if (!fs.existsSync(cfgPath)) throw new Error(`未找到 ${cfgPath}，请先执行 init。`);

  let cfg = readJsonStrict(managedPath(targetDir, 'ue4-collab.config.json'));
  // 配置迁移：用当前模板默认值补齐旧版本配置中缺失的字段
  const defaults = renderConfigTemplate(buildVarsFromConfig(cfg));
  if ('schemaVersion' in cfg && (!Number.isInteger(cfg.schemaVersion) || cfg.schemaVersion > defaults.schemaVersion)) {
    throw new Error(`不支持配置 schemaVersion=${cfg.schemaVersion}，请核对套件版本`);
  }
  cfg = fillMissingDefaults(cfg, defaults);
  if ((Number(cfg.schemaVersion) || 0) < defaults.schemaVersion) cfg.schemaVersion = defaults.schemaVersion;

  const dryRun = Boolean(opts['dry-run']);
  const pick = (name, existsRel) =>
    opts[`no-${name}`] ? false : opts[`with-${name}`] ? true : fs.existsSync(path.join(targetDir, existsRel));

  applyProjectInjection(targetDir, cfg, {
    withGitHooks: pick('githooks', '.githooks'),
    withAgentHooks: pick('agent-hooks', path.join('.agents', 'hooks')),
    dryRun,
    force: Boolean(opts.force),
  });
}

function cmdInstallSkills(opts) {
  const scope = String(opts.scope || 'global').toLowerCase();
  const dryRun = Boolean(opts['dry-run']);
  const force = Boolean(opts.force);
  const tools = parseTools(opts.tools || 'agy,claude,codex', ['agy', 'claude', 'codex']);
  const home = os.homedir();

  if (scope === 'global') {
    const destinations = new Set();
    for (const tool of tools) {
      if (tool === 'agy') destinations.add(path.join(home, '.gemini', 'config', 'skills'));
      if (tool === 'claude') destinations.add(path.join(home, '.claude', 'skills'));
      if (tool === 'codex') destinations.add(path.join(home, '.codex', 'skills'));
    }
    const writers = [...destinations].map((dest) =>
      new ManagedWriter(dest, path.join(dest, SKILLS_MANIFEST_NAME), { dryRun, force })
    );
    for (const writer of writers) {
      const dest = writer.rootDir;
      console.log(`\n[ue4-collab] 安装通用 UE4 Skills -> ${dest}`);
      writeSkills(writer, '');
    }
    // 所有安装目标的清单和路径都通过预检后才写入。
    for (const writer of writers) writer.finalize({ cleanupPrefixes: [''] });
    return;
  }

  if (scope === 'project') {
    if (!opts.target) throw new Error('--scope project 必须提供 --target <UE4项目路径>');
    const targetDir = path.resolve(String(opts.target));
    const writer = new ManagedWriter(targetDir, path.join(targetDir, ...PROJECT_MANIFEST_REL.split('/')), {
      dryRun,
      force,
    });
    const cleanupPrefixes = [];
    if (tools.includes('agy') || tools.includes('codex')) {
      console.log(`\n[ue4-collab] 安装通用 UE4 Skills -> ${path.join(targetDir, '.agents', 'skills')}`);
      writeSkills(writer, '.agents/skills');
      cleanupPrefixes.push('.agents/skills/');
    }
    if (tools.includes('claude')) {
      console.log(`\n[ue4-collab] 安装通用 UE4 Skills -> ${path.join(targetDir, '.claude', 'skills')}`);
      writeSkills(writer, '.claude/skills');
      cleanupPrefixes.push('.claude/skills/');
    }
    writer.finalize({ cleanupPrefixes });
    return;
  }

  throw new Error(`不支持的 --scope "${scope}"，可选 global 或 project`);
}

// ---------------------------------------------------------------------------
// doctor
// ---------------------------------------------------------------------------

function checkByteSize(filePath, label, { warnBytes, maxBytes }, results) {
  const bytes = fs.statSync(filePath).size;
  if (bytes > maxBytes) {
    results.fail.push(`${label} 超过硬上限 (${bytes} B > ${maxBytes} B)`);
  } else if (bytes > warnBytes) {
    results.warn.push(`${label} 接近上限 (${bytes} B > ${warnBytes} B)`);
  } else {
    results.pass.push(`${label} (${bytes} B)`);
  }
}

function checkLfOnly(filePath, label, results) {
  const buf = fs.readFileSync(filePath);
  if (buf.includes(13)) {
    results.fail.push(`${label} 包含 CRLF (CR=0x0D)，在 macOS/Linux/Git Bash 下会失败`);
  } else {
    results.pass.push(`${label} (LF OK)`);
  }
}

function checkJsonFile(filePath, label, results) {
  try {
    JSON.parse(fs.readFileSync(filePath, 'utf8'));
    results.pass.push(`${label} (JSON OK)`);
    return true;
  } catch (err) {
    results.fail.push(`${label} JSON 解析失败: ${err.message}`);
    return false;
  }
}

function checkNodeSyntax(filePath, label, results) {
  try {
    execFileSync(process.execPath, ['--check', filePath], { stdio: ['ignore', 'ignore', 'pipe'] });
    results.pass.push(`${label} (语法 OK)`);
  } catch (err) {
    results.fail.push(`${label} 语法错误: ${String(err.stderr || err.message).split('\n')[0]}`);
  }
}

function checkSkillsDir(skillsRoot, labelPrefix, results) {
  if (!fs.existsSync(skillsRoot)) {
    results.fail.push(`缺少技能目录: ${labelPrefix}`);
    return;
  }
  const skillDirs = fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  if (skillDirs.length === 0) {
    results.warn.push(`${labelPrefix} 中未发现任何技能`);
    return;
  }
  for (const name of skillDirs) {
    const skillMd = path.join(skillsRoot, name, 'SKILL.md');
    const openaiYaml = path.join(skillsRoot, name, 'agents', 'openai.yaml');
    if (!fs.existsSync(skillMd)) {
      results.fail.push(`${labelPrefix}/${name} 缺少 SKILL.md`);
      continue;
    }
    const text = fs.readFileSync(skillMd, 'utf8');
    const hasFm = /^---\r?\n[\s\S]*?\r?\n---/.test(text);
    const hasName = /^name:\s*\S+/m.test(text);
    const hasDesc = /^description:\s*/m.test(text);
    if (!hasFm || !hasName || !hasDesc) {
      results.fail.push(`${labelPrefix}/${name}/SKILL.md 缺少合法 YAML frontmatter (name/description)`);
    } else {
      results.pass.push(`${labelPrefix}/${name}/SKILL.md (frontmatter OK)`);
    }
    if (!fs.existsSync(openaiYaml)) {
      results.warn.push(`${labelPrefix}/${name} 缺少 agents/openai.yaml（Codex 展示元数据）`);
    }
  }
}

/** 比较两份技能副本是否一致（.agents/skills 与 .claude/skills）。 */
function checkSkillsInSync(dirA, dirB, labelA, labelB, results) {
  const filesA = listFilesRecursive(dirA);
  const filesB = listFilesRecursive(dirB);
  const drift = [];
  for (const rel of new Set([...filesA, ...filesB])) {
    const a = path.join(dirA, ...rel.split('/'));
    const b = path.join(dirB, ...rel.split('/'));
    if (!fs.existsSync(a) || !fs.existsSync(b)) {
      drift.push(`${rel}（仅存在于 ${fs.existsSync(a) ? labelA : labelB}）`);
    } else if (managedHash(rel, fs.readFileSync(a, 'utf8')) !== managedHash(rel, fs.readFileSync(b, 'utf8'))) {
      drift.push(`${rel}（内容不一致）`);
    }
  }
  if (drift.length === 0) {
    results.pass.push(`${labelA} 与 ${labelB} 内容一致`);
  } else {
    results.warn.push(`${labelA} 与 ${labelB} 存在漂移，请执行 sync：${drift.slice(0, 5).join('; ')}${drift.length > 5 ? ` 等 ${drift.length} 处` : ''}`);
  }
}

function checkManifestDrift(targetDir, results) {
  const manifestAbs = path.join(targetDir, ...PROJECT_MANIFEST_REL.split('/'));
  if (!fs.existsSync(manifestAbs)) {
    results.warn.push(`缺少 ${PROJECT_MANIFEST_REL}（v1.0 注入的项目首次 sync 后生成；生成前所有同名文件均按「非本工具生成」处理）`);
    return;
  }
  let data;
  try {
    data = readManifest(targetDir, managedPath(targetDir, PROJECT_MANIFEST_REL));
  } catch (err) {
    results.fail.push(`${PROJECT_MANIFEST_REL} 校验失败: ${err.message}`);
    return;
  }
  const files = (data && data.files) || {};
  const missing = [];
  const modified = [];
  for (const [rel, hash] of Object.entries(files)) {
    const abs = path.join(targetDir, ...rel.split('/'));
    if (!fs.existsSync(abs)) missing.push(rel);
    else if (managedHash(rel, fs.readFileSync(abs, 'utf8')) !== hash) modified.push(rel);
  }
  if (missing.length > 0) results.warn.push(`托管文件缺失（sync 可恢复）：${missing.join(', ')}`);
  if (modified.length > 0) {
    results.warn.push(`托管文件存在本地修改（sync 将跳过，--force 才会覆盖）：${modified.join(', ')}`);
  }
  if (missing.length === 0 && modified.length === 0) {
    results.pass.push(`${Object.keys(files).length} 个托管文件与 manifest 一致（v${data.version || '?'}）`);
  }
}

function checkClaudeHookRegistration(settings, results) {
  const template = JSON.parse(readTemplate('adapters', 'claude-settings.hooks.json'));
  for (const [eventName, entries] of Object.entries(template.hooks)) {
    for (const entry of entries) {
      const cmd = entry.hooks[0].command;
      if (claudeRegistered(settings?.hooks?.[eventName], entry)) {
        results.pass.push(`.claude/settings.json 已注册 ${eventName} 钩子`);
      } else {
        results.warn.push(`.claude/settings.json 未注册（或为旧版写法）${eventName} 钩子：${cmd}，请执行 sync`);
      }
    }
  }
}

function checkAgyHookRegistration(settings, results) {
  const template = JSON.parse(readTemplate('adapters', 'agy-hooks.json'));
  for (const [name, events] of Object.entries(template)) {
    for (const [event, hooks] of Object.entries(events)) {
      const list = settings?.[name]?.[event];
      if (Array.isArray(list) && hooks.every((hook) => list.some((h) => h?.type === hook.type && h.command === hook.command))) {
        results.pass.push(`.agents/hooks.json 已注册 ${event} 钩子`);
      } else {
        results.warn.push(`.agents/hooks.json 未注册 ${event} 钩子，请执行 sync`);
      }
    }
  }
}

function printDoctorResults(title, results) {
  console.log(`\n=== ue4-collab doctor: ${title} ===`);
  for (const p of results.pass) console.log(`  [PASS] ${p}`);
  for (const w of results.warn) console.log(`  [WARN] ${w}`);
  for (const f of results.fail) console.error(`  [FAIL] ${f}`);
  console.log(`\n汇总: ${results.pass.length} PASS, ${results.warn.length} WARN, ${results.fail.length} FAIL`);
  if (results.fail.length > 0) process.exitCode = 1;
}

function doctorSelf(results) {
  checkByteSize(path.join(TEMPLATES_DIR, 'AGENTS.md'), 'templates/AGENTS.md', { warnBytes: 12000, maxBytes: 24000 }, results);
  for (const entry of fs.readdirSync(path.join(TEMPLATES_DIR, 'rules'), { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.md')) {
      checkByteSize(path.join(TEMPLATES_DIR, 'rules', entry.name), `templates/rules/${entry.name}`, { warnBytes: 20000, maxBytes: 24000 }, results);
    }
  }
  checkJsonFile(path.join(KIT_ROOT, 'package.json'), 'package.json', results);
  checkJsonFile(path.join(TEMPLATES_DIR, 'ue4-collab.config.json'), 'templates/ue4-collab.config.json', results);
  checkJsonFile(path.join(TEMPLATES_DIR, 'adapters', 'agy-hooks.json'), 'templates/adapters/agy-hooks.json', results);
  checkJsonFile(path.join(TEMPLATES_DIR, 'adapters', 'claude-settings.hooks.json'), 'templates/adapters/claude-settings.hooks.json', results);
  for (const h of ['pre-commit', 'install-githooks.sh', 'lfs-forwarder.template']) {
    checkLfOnly(path.join(TEMPLATES_DIR, 'githooks', h), `templates/githooks/${h}`, results);
  }
  for (const name of AGENT_HOOK_FILES) {
    const p = path.join(TEMPLATES_DIR, 'hooks', name);
    if (!fs.existsSync(p)) results.fail.push(`缺少 templates/hooks/${name}`);
    else checkNodeSyntax(p, `templates/hooks/${name}`, results);
  }
  checkNodeSyntax(path.join(KIT_ROOT, 'bin', 'ue4-collab.mjs'), 'bin/ue4-collab.mjs', results);
  checkSkillsDir(SKILLS_DIR, 'skills', results);
}

function doctorTarget(targetDir, results) {
  // 1. 配置与 AGENTS.md
  const cfgPath = path.join(targetDir, 'ue4-collab.config.json');
  let cfg = {};
  if (fs.existsSync(cfgPath)) {
    if (checkJsonFile(cfgPath, 'ue4-collab.config.json', results)) {
      cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      try {
        const tplSchema = renderConfigTemplate(buildVarsFromConfig(cfg)).schemaVersion;
        if ((Number(cfg.schemaVersion) || 0) < tplSchema) {
          results.warn.push(`配置 schemaVersion=${cfg.schemaVersion} 低于当前模板 ${tplSchema}，请执行 sync 迁移`);
        } else if (cfg.schemaVersion !== tplSchema) {
          results.fail.push(`不支持配置 schemaVersion=${cfg.schemaVersion}，请核对套件版本`);
        }
      } catch (err) {
        results.fail.push(`ue4-collab.config.json 配置错误: ${err.message}`);
        cfg = {};
      }
    }
  } else {
    results.warn.push('缺少 ue4-collab.config.json（尚未通过 ue4-collab init 标准化配置）');
  }
  const tools = Array.isArray(cfg.tools) ? cfg.tools : ALL_TOOLS;
  const maxBytes = (cfg.hooks && Number(cfg.hooks.ruleBudgetMaxBytes)) || 24000;
  const warnBytes = (cfg.hooks && Number(cfg.hooks.ruleBudgetWarnBytes)) || 20000;

  const agentsPath = path.join(targetDir, 'AGENTS.md');
  if (fs.existsSync(agentsPath)) checkByteSize(agentsPath, 'AGENTS.md', { warnBytes: 12000, maxBytes }, results);
  else results.fail.push('缺少根目录 AGENTS.md');

  // 2. 规则目录
  const rulesDir = path.join(targetDir, '.agents', 'rules');
  if (fs.existsSync(rulesDir)) {
    for (const entry of fs.readdirSync(rulesDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        checkByteSize(path.join(rulesDir, entry.name), `.agents/rules/${entry.name}`, { warnBytes, maxBytes }, results);
      }
    }
  } else {
    results.fail.push('缺少 .agents/rules/ 目录');
  }

  // 3. manifest 漂移
  checkManifestDrift(targetDir, results);

  // 4. Skills 与多工具桥接
  const agentsSkills = path.join(targetDir, '.agents', 'skills');
  checkSkillsDir(agentsSkills, '.agents/skills', results);
  const claudeSkills = path.join(targetDir, '.claude', 'skills');
  if (tools.includes('claude') && fs.existsSync(agentsSkills)) {
    if (fs.existsSync(claudeSkills)) checkSkillsInSync(agentsSkills, claudeSkills, '.agents/skills', '.claude/skills', results);
    else results.warn.push('缺少 .claude/skills/（Claude Code 无法发现项目技能），请执行 sync');
  }

  const claudeMdPath = path.join(targetDir, 'CLAUDE.md');
  if (fs.existsSync(claudeMdPath)) {
    if (fs.readFileSync(claudeMdPath, 'utf8').includes('@AGENTS.md')) {
      results.pass.push('CLAUDE.md 已通过 @AGENTS.md 桥接唯一真源');
    } else {
      results.warn.push('CLAUDE.md 未包含 @AGENTS.md 导入，存在与 AGENTS.md 漂移风险');
    }
  } else if (tools.includes('claude')) {
    results.warn.push('未检测到 CLAUDE.md（Claude Code 用户无法自动载入 AGENTS.md）');
  }

  // 5. Agent 钩子
  const hooksDir = path.join(targetDir, '.agents', 'hooks');
  if (fs.existsSync(hooksDir)) {
    for (const name of AGENT_HOOK_FILES) {
      const p = path.join(hooksDir, name);
      if (fs.existsSync(p)) results.pass.push(`.agents/hooks/${name} 存在`);
      else results.fail.push(`缺少 .agents/hooks/${name}（钩子将无法运行），请执行 sync`);
    }
  }
  for (const [tool, rel, check] of [
    ['agy', '.agents/hooks.json', checkAgyHookRegistration],
    ['claude', '.claude/settings.json', checkClaudeHookRegistration],
  ]) {
    if (!tools.includes(tool)) continue;
    const file = path.join(targetDir, rel);
    if (fs.existsSync(file)) {
      if (checkJsonFile(file, rel, results) && fs.existsSync(hooksDir)) check(readJsonStrict(file), results);
    } else if (fs.existsSync(hooksDir)) {
      results.warn.push(`已注入 .agents/hooks/ 但缺少 ${rel}，${tool} 钩子未注册`);
    }
  }

  // 6. .githooks 完整性、可执行权限与 core.hooksPath
  const gitHooksDir = path.join(targetDir, '.githooks');
  if (fs.existsSync(gitHooksDir)) {
    for (const h of POSIX_HOOK_FILES) {
      const p = path.join(gitHooksDir, h);
      if (!fs.existsSync(p)) {
        results.fail.push(`缺少 .githooks/${h}`);
        continue;
      }
      checkLfOnly(p, `.githooks/${h}`, results);
      if (process.platform !== 'win32' && h !== 'install-githooks.sh' && (fs.statSync(p).mode & 0o111) === 0) {
        results.warn.push(`.githooks/${h} 缺少可执行权限，请运行 sh .githooks/install-githooks.sh`);
      }
    }
    if (fs.existsSync(path.join(targetDir, '.git'))) {
      try {
        const hooksPath = execFileSync('git', ['config', '--local', '--get', 'core.hooksPath'], {
          cwd: targetDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        if (hooksPath === '.githooks') results.pass.push('git config core.hooksPath = .githooks');
        else results.warn.push(`git config core.hooksPath 当前为 "${hooksPath}"，请运行 .githooks 安装脚本启用`);
      } catch {
        results.warn.push('当前仓库尚未设置 core.hooksPath = .githooks，请运行 .githooks 安装脚本启用');
      }
    }
  } else {
    results.warn.push('未检测到 .githooks/ 机械门禁目录');
  }
}

function cmdDoctor(opts) {
  const results = { pass: [], warn: [], fail: [] };
  if (opts.self) {
    doctorSelf(results);
    printDoctorResults('self (kit templates & skills)', results);
    return;
  }
  if (!opts.target) throw new Error('doctor 需要指定 --self 或 --target <UE4项目路径>');
  const targetDir = path.resolve(String(opts.target));
  doctorTarget(targetDir, results);
  printDoctorResults(targetDir, results);
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

try {
  const { cmd, opts } = parseArgs(process.argv);
  switch (cmd) {
    case 'init':
      cmdInit(opts);
      break;
    case 'sync':
      cmdSync(opts);
      break;
    case 'install-skills':
      cmdInstallSkills(opts);
      break;
    case 'doctor':
      cmdDoctor(opts);
      break;
    default:
      printHelp();
      break;
  }
} catch (err) {
  console.error(`[ue4-collab][ERROR] ${err.message}`);
  process.exit(1);
}
