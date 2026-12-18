#!/usr/bin/env node
/**
 * ue4-collab — Zero-dependency CLI for UE4 cross-tool AI collaboration governance.
 * Supports Codex, Claude Code, Antigravity (AGY), Cursor, and GitHub Copilot.
 *
 * Commands:
 *   init           Inject UE4 AI collaboration kit into a target UE4 repository
 *   sync           Re-sync templates & tool bridges using existing ue4-collab.config.json
 *   install-skills Install generic UE4 Agent Skills globally or into a project
 *   doctor         Validate rule byte limits (<24KB), tool bridges, JSON hooks, and POSIX LF
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const KIT_ROOT = path.resolve(SCRIPT_DIR, '..');
const TEMPLATES_DIR = path.join(KIT_ROOT, 'templates');
const SKILLS_DIR = path.join(KIT_ROOT, 'skills');

const ALL_TOOLS = ['codex', 'claude', 'agy', 'cursor', 'copilot'];
const POSIX_HOOK_FILES = [
  'pre-commit',
  'post-checkout',
  'post-commit',
  'post-merge',
  'pre-push',
  'install-githooks.sh',
];

const CUSTOM_BLOCK_RE =
  /(<!--\s*ue4-collab:project-custom-start\s*-->)[\s\S]*?(<!--\s*ue4-collab:project-custom-end\s*-->)/;

function printHelp() {
  console.log(`ue4-collab v1.0.0 — UE4 跨工具 AI 协作规范套件 CLI

用法:
  node bin/ue4-collab.mjs init --target <UE4项目路径> [选项]
  node bin/ue4-collab.mjs sync --target <UE4项目路径> [--dry-run]
  node bin/ue4-collab.mjs install-skills [--tools agy,claude,codex] [--scope global|project] [--target <路径>]
  node bin/ue4-collab.mjs doctor (--self | --target <UE4项目路径>)

init / sync 常用选项:
  --target <dir>          目标 UE4 项目根目录（必需）
  --name <ProjectName>    项目名称（省略时自动从目标目录 *.uproject 推断）
  --ue <version>          UE4 版本号（默认: 4.27.2）
  --module <ModuleName>   主 C++ 模块名（默认同 --name）
  --editor-target <Name>  Editor 编译目标名（默认: <name>Editor）
  --overlay-dir <relDir>  可选固定覆盖层相对路径（例如 Packaging/CurrentOverlay，默认空）
  --tools <list>          目标 AI 工具: all 或逗号分隔 (codex,claude,agy,cursor,copilot)，默认 all
  --with-githooks         同时注入跨平台 POSIX .githooks 与 LFS 转发钩子（init 默认开启）
  --no-githooks           跳过 .githooks 注入
  --with-agent-hooks      同时注入 AGY / Claude Code 双协议生命周期钩子（init 默认开启）
  --no-agent-hooks        跳过 Agent 生命周期钩子注入
  --dry-run               仅预览将要写入/更新的文件，不实际写盘
`);
}

function parseArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0] && !args[0].startsWith('-') ? args.shift() : 'help';
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith('--')) continue;
    const eqIdx = token.indexOf('=');
    if (eqIdx > 0) {
      opts[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      continue;
    }
    const key = token.slice(2);
    const next = args[i + 1];
    if (next && !next.startsWith('--')) {
      opts[key] = next;
      i++;
    } else {
      opts[key] = true;
    }
  }
  return { cmd, opts };
}

function parseTools(raw, fallback = ALL_TOOLS) {
  if (!raw || raw === true || raw === 'all') return [...ALL_TOOLS];
  const parsed = String(raw)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const t of parsed) {
    if (!ALL_TOOLS.includes(t)) {
      throw new Error(`不支持的工具标识 "${t}"，可选值: ${ALL_TOOLS.join(', ')}, all`);
    }
  }
  return parsed.length > 0 ? [...new Set(parsed)] : [...fallback];
}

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

function writeTextFile(destPath, content, { eol = 'lf', executable = false, dryRun = false } = {}) {
  const normalized = normalizeEol(content, eol);
  const exists = fs.existsSync(destPath);
  const status = exists ? 'UPDATE' : 'CREATE';
  if (dryRun) {
    console.log(`  [DRY-RUN][${status}] ${destPath}`);
    return;
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, normalized, 'utf8');
  if (executable && process.platform !== 'win32') {
    try {
      fs.chmodSync(destPath, 0o755);
    } catch {
      // Ignore on filesystems without POSIX mode bits
    }
  }
  console.log(`  [${status}] ${destPath}`);
}

function copyDirRecursive(srcDir, destDir, { dryRun = false } = {}) {
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath, { dryRun });
    } else if (entry.isFile()) {
      const content = fs.readFileSync(srcPath, 'utf8');
      writeTextFile(destPath, content, { eol: 'lf', dryRun });
    }
  }
}

function mergeAgyHooks(destPath, templateObj, { dryRun = false } = {}) {
  let existing = {};
  if (fs.existsSync(destPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(destPath, 'utf8'));
    } catch {
      existing = {};
    }
  }
  const merged = { ...existing, ...templateObj };
  writeTextFile(destPath, JSON.stringify(merged, null, 2) + '\n', { eol: 'lf', dryRun });
}

function mergeClaudeSettings(destPath, templateObj, { dryRun = false } = {}) {
  let existing = {};
  if (fs.existsSync(destPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(destPath, 'utf8'));
    } catch {
      existing = {};
    }
  }
  const merged = { ...existing };
  merged.hooks = merged.hooks && typeof merged.hooks === 'object' ? { ...merged.hooks } : {};

  for (const [eventName, entries] of Object.entries(templateObj.hooks || {})) {
    const curList = Array.isArray(merged.hooks[eventName]) ? [...merged.hooks[eventName]] : [];
    for (const entry of entries) {
      const cmd = entry?.hooks?.[0]?.command;
      const alreadyPresent = curList.some((item) =>
        Array.isArray(item?.hooks) && item.hooks.some((h) => h?.command === cmd)
      );
      if (!alreadyPresent) curList.push(entry);
    }
    merged.hooks[eventName] = curList;
  }

  writeTextFile(destPath, JSON.stringify(merged, null, 2) + '\n', { eol: 'lf', dryRun });
}

function buildVarsFromConfig(cfg) {
  const projectName = cfg.projectName || 'MyUE4Project';
  const primaryModule = cfg.primaryModule || projectName;
  const editorTarget = cfg.editorTarget || `${projectName}Editor`;
  const uprojectFile = cfg.uprojectFile || `${projectName}.uproject`;
  const overlayDir = (cfg.gitGuard && cfg.gitGuard.overlayDir) || '';
  const requireLfs = cfg.gitGuard && cfg.gitGuard.requireLfs === false ? '0' : '1';
  const ruleMaxBytes = (cfg.hooks && cfg.hooks.ruleBudgetMaxBytes) || 24000;

  return {
    PROJECT_NAME: projectName,
    PROJECT_NAME_LOWER: projectName.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
    UPROJECT_FILE: uprojectFile,
    UE_VERSION: cfg.ueVersion || '4.27.2',
    PRIMARY_MODULE: primaryModule,
    EDITOR_TARGET: editorTarget,
    OVERLAY_DIR: overlayDir.replace(/\\/g, '/').replace(/\/+$/, ''),
    REQUIRE_LFS: requireLfs,
    RULE_MAX_BYTES: String(ruleMaxBytes),
  };
}

function applyProjectInjection(targetDir, cfg, { withGitHooks, withAgentHooks, dryRun }) {
  const vars = buildVarsFromConfig(cfg);
  const tools = parseTools(cfg.tools ? cfg.tools.join(',') : 'all');

  console.log(`\n[ue4-collab] 目标项目: ${targetDir}`);
  console.log(`[ue4-collab] 项目名=${vars.PROJECT_NAME}, UE=${vars.UE_VERSION}, Tools=${tools.join(',')}`);

  // 1. Write ue4-collab.config.json
  writeTextFile(
    path.join(targetDir, 'ue4-collab.config.json'),
    JSON.stringify(cfg, null, 2) + '\n',
    { eol: 'lf', dryRun }
  );

  // 2. Render AGENTS.md while preserving project-custom block if present
  const agentsDest = path.join(targetDir, 'AGENTS.md');
  let agentsRendered = renderTemplate(
    fs.readFileSync(path.join(TEMPLATES_DIR, 'AGENTS.md'), 'utf8'),
    vars
  );
  if (fs.existsSync(agentsDest)) {
    const prevAgents = fs.readFileSync(agentsDest, 'utf8');
    const prevCustom = prevAgents.match(CUSTOM_BLOCK_RE);
    if (prevCustom) {
      agentsRendered = agentsRendered.replace(CUSTOM_BLOCK_RE, prevCustom[0]);
    }
  }
  writeTextFile(agentsDest, agentsRendered, { eol: 'lf', dryRun });

  // 3. Render .agents/rules/*.md (never overwrite existing local-environment.md)
  const rulesSrcDir = path.join(TEMPLATES_DIR, 'rules');
  const rulesDestDir = path.join(targetDir, '.agents', 'rules');
  for (const entry of fs.readdirSync(rulesSrcDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const raw = fs.readFileSync(path.join(rulesSrcDir, entry.name), 'utf8');
    const rendered = renderTemplate(raw, vars);
    writeTextFile(path.join(rulesDestDir, entry.name), rendered, { eol: 'lf', dryRun });
  }

  // 4. Copy Skills into .agents/skills/ (native for Codex & AGY)
  copyDirRecursive(SKILLS_DIR, path.join(targetDir, '.agents', 'skills'), { dryRun });

  // 5. Generate tool-specific thin bridges
  if (tools.includes('claude')) {
    const claudeMd = fs.readFileSync(path.join(TEMPLATES_DIR, 'adapters', 'CLAUDE.md'), 'utf8');
    writeTextFile(path.join(targetDir, 'CLAUDE.md'), claudeMd, { eol: 'lf', dryRun });
    copyDirRecursive(SKILLS_DIR, path.join(targetDir, '.claude', 'skills'), { dryRun });
  }
  if (tools.includes('cursor')) {
    const cursorMdc = fs.readFileSync(
      path.join(TEMPLATES_DIR, 'adapters', 'cursor-ue4-collab.mdc'),
      'utf8'
    );
    writeTextFile(path.join(targetDir, '.cursor', 'rules', 'ue4-collab.mdc'), cursorMdc, {
      eol: 'lf',
      dryRun,
    });
  }
  if (tools.includes('copilot')) {
    const copilotMd = fs.readFileSync(
      path.join(TEMPLATES_DIR, 'adapters', 'copilot-instructions.md'),
      'utf8'
    );
    writeTextFile(path.join(targetDir, '.github', 'copilot-instructions.md'), copilotMd, {
      eol: 'lf',
      dryRun,
    });
  }

  // 6. Agent lifecycle hooks (AGY + Claude Code dual protocol)
  if (withAgentHooks) {
    const hooksSrcDir = path.join(TEMPLATES_DIR, 'hooks');
    const hooksDestDir = path.join(targetDir, '.agents', 'hooks');
    for (const entry of fs.readdirSync(hooksSrcDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const raw = fs.readFileSync(path.join(hooksSrcDir, entry.name), 'utf8');
      writeTextFile(path.join(hooksDestDir, entry.name), raw, {
        eol: 'lf',
        executable: true,
        dryRun,
      });
    }
    if (tools.includes('agy')) {
      const agyHooksTpl = JSON.parse(
        fs.readFileSync(path.join(TEMPLATES_DIR, 'adapters', 'agy-hooks.json'), 'utf8')
      );
      mergeAgyHooks(path.join(targetDir, '.agents', 'hooks.json'), agyHooksTpl, { dryRun });
    }
    if (tools.includes('claude')) {
      const claudeHooksTpl = JSON.parse(
        fs.readFileSync(
          path.join(TEMPLATES_DIR, 'adapters', 'claude-settings.hooks.json'),
          'utf8'
        )
      );
      mergeClaudeSettings(path.join(targetDir, '.claude', 'settings.json'), claudeHooksTpl, {
        dryRun,
      });
    }
  }

  // 7. Cross-platform POSIX .githooks + LFS forwarders
  if (withGitHooks) {
    const gitHooksSrc = path.join(TEMPLATES_DIR, 'githooks');
    const gitHooksDest = path.join(targetDir, '.githooks');
    for (const entry of fs.readdirSync(gitHooksSrc, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const raw = fs.readFileSync(path.join(gitHooksSrc, entry.name), 'utf8');
      const rendered = renderTemplate(raw, vars);
      const isPs1 = entry.name.toLowerCase().endsWith('.ps1');
      writeTextFile(path.join(gitHooksDest, entry.name), rendered, {
        eol: isPs1 ? 'crlf' : 'lf',
        executable: !isPs1,
        dryRun,
      });
    }
  }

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
  if (!opts.target) {
    throw new Error('缺少必需参数 --target <UE4项目路径>');
  }
  const targetDir = path.resolve(String(opts.target));
  const dryRun = Boolean(opts['dry-run']);
  if (!dryRun) fs.mkdirSync(targetDir, { recursive: true });

  const detectedName = detectProjectName(targetDir);
  const projectName = String(opts.name || detectedName || path.basename(targetDir));
  const ueVersion = String(opts.ue || '4.27.2');
  const primaryModule = String(opts.module || projectName);
  const editorTarget = String(opts['editor-target'] || `${projectName}Editor`);
  const tools = parseTools(opts.tools || 'all');

  const rawCfgTpl = fs.readFileSync(path.join(TEMPLATES_DIR, 'ue4-collab.config.json'), 'utf8');
  const renderedCfg = renderTemplate(rawCfgTpl, {
    PROJECT_NAME: projectName,
    PROJECT_NAME_LOWER: projectName.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
    UPROJECT_FILE: `${projectName}.uproject`,
    UE_VERSION: ueVersion,
    PRIMARY_MODULE: primaryModule,
    EDITOR_TARGET: editorTarget,
  });
  const cfg = JSON.parse(renderedCfg);
  cfg.tools = tools;
  if (opts['overlay-dir']) {
    cfg.gitGuard.overlayDir = String(opts['overlay-dir']).replace(/\\/g, '/').replace(/\/+$/, '');
  }

  const withGitHooks = opts['no-githooks'] ? false : true;
  const withAgentHooks = opts['no-agent-hooks'] ? false : true;

  applyProjectInjection(targetDir, cfg, { withGitHooks, withAgentHooks, dryRun });
}

function cmdSync(opts) {
  if (!opts.target) {
    throw new Error('缺少必需参数 --target <UE4项目路径>');
  }
  const targetDir = path.resolve(String(opts.target));
  const cfgPath = path.join(targetDir, 'ue4-collab.config.json');
  if (!fs.existsSync(cfgPath)) {
    throw new Error(`未找到 ${cfgPath}，请先执行 init。`);
  }
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const dryRun = Boolean(opts['dry-run']);
  const withGitHooks = opts['no-githooks']
    ? false
    : opts['with-githooks']
      ? true
      : fs.existsSync(path.join(targetDir, '.githooks'));
  const withAgentHooks = opts['no-agent-hooks']
    ? false
    : opts['with-agent-hooks']
      ? true
      : fs.existsSync(path.join(targetDir, '.agents', 'hooks'));

  applyProjectInjection(targetDir, cfg, { withGitHooks, withAgentHooks, dryRun });
}

function cmdInstallSkills(opts) {
  const scope = String(opts.scope || 'global').toLowerCase();
  const dryRun = Boolean(opts['dry-run']);
  const tools = parseTools(opts.tools || 'agy,claude,codex', ['agy', 'claude', 'codex']);
  const home = os.homedir();

  const destinations = new Set();
  if (scope === 'global') {
    for (const tool of tools) {
      if (tool === 'agy') destinations.add(path.join(home, '.gemini', 'config', 'skills'));
      if (tool === 'claude') destinations.add(path.join(home, '.claude', 'skills'));
      if (tool === 'codex') destinations.add(path.join(home, '.codex', 'skills'));
    }
  } else if (scope === 'project') {
    if (!opts.target) throw new Error('--scope project 必须提供 --target <UE4项目路径>');
    const targetDir = path.resolve(String(opts.target));
    if (tools.includes('agy') || tools.includes('codex')) {
      destinations.add(path.join(targetDir, '.agents', 'skills'));
    }
    if (tools.includes('claude')) {
      destinations.add(path.join(targetDir, '.claude', 'skills'));
    }
  } else {
    throw new Error(`不支持的 --scope "${scope}"，可选 global 或 project`);
  }

  for (const dest of destinations) {
    console.log(`\n[ue4-collab] 安装通用 UE4 Skills -> ${dest}`);
    copyDirRecursive(SKILLS_DIR, dest, { dryRun });
  }
}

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
  } catch (err) {
    results.fail.push(`${label} JSON 解析失败: ${err.message}`);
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

function printDoctorResults(title, results) {
  console.log(`\n=== ue4-collab doctor: ${title} ===`);
  for (const p of results.pass) console.log(`  [PASS] ${p}`);
  for (const w of results.warn) console.log(`  [WARN] ${w}`);
  for (const f of results.fail) console.error(`  [FAIL] ${f}`);
  console.log(
    `\n汇总: ${results.pass.length} PASS, ${results.warn.length} WARN, ${results.fail.length} FAIL`
  );
  if (results.fail.length > 0) process.exitCode = 1;
}

function cmdDoctor(opts) {
  const results = { pass: [], warn: [], fail: [] };

  if (opts.self) {
    checkByteSize(path.join(TEMPLATES_DIR, 'AGENTS.md'), 'templates/AGENTS.md', { warnBytes: 12000, maxBytes: 24000 }, results);
    for (const entry of fs.readdirSync(path.join(TEMPLATES_DIR, 'rules'), { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        checkByteSize(
          path.join(TEMPLATES_DIR, 'rules', entry.name),
          `templates/rules/${entry.name}`,
          { warnBytes: 20000, maxBytes: 24000 },
          results
        );
      }
    }
    checkJsonFile(path.join(KIT_ROOT, 'package.json'), 'package.json', results);
    checkJsonFile(path.join(TEMPLATES_DIR, 'ue4-collab.config.json'), 'templates/ue4-collab.config.json', results);
    checkJsonFile(path.join(TEMPLATES_DIR, 'adapters', 'agy-hooks.json'), 'templates/adapters/agy-hooks.json', results);
    checkJsonFile(
      path.join(TEMPLATES_DIR, 'adapters', 'claude-settings.hooks.json'),
      'templates/adapters/claude-settings.hooks.json',
      results
    );
    for (const h of POSIX_HOOK_FILES) {
      checkLfOnly(path.join(TEMPLATES_DIR, 'githooks', h), `templates/githooks/${h}`, results);
    }
    checkSkillsDir(SKILLS_DIR, 'skills', results);
    printDoctorResults('self (kit templates & skills)', results);
    return;
  }

  if (!opts.target) {
    throw new Error('doctor 需要指定 --self 或 --target <UE4项目路径>');
  }
  const targetDir = path.resolve(String(opts.target));

  // 1. Config & AGENTS.md
  const cfgPath = path.join(targetDir, 'ue4-collab.config.json');
  let cfg = {};
  if (fs.existsSync(cfgPath)) {
    checkJsonFile(cfgPath, 'ue4-collab.config.json', results);
    try {
      cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    } catch {
      cfg = {};
    }
  } else {
    results.warn.push('缺少 ue4-collab.config.json（尚未通过 ue4-collab init 标准化配置）');
  }

  const maxBytes = (cfg.hooks && Number(cfg.hooks.ruleBudgetMaxBytes)) || 24000;
  const warnBytes = (cfg.hooks && Number(cfg.hooks.ruleBudgetWarnBytes)) || 20000;

  const agentsPath = path.join(targetDir, 'AGENTS.md');
  if (fs.existsSync(agentsPath)) {
    checkByteSize(agentsPath, 'AGENTS.md', { warnBytes: 12000, maxBytes }, results);
  } else {
    results.fail.push('缺少根目录 AGENTS.md');
  }

  // 2. Rules directory
  const rulesDir = path.join(targetDir, '.agents', 'rules');
  if (fs.existsSync(rulesDir)) {
    for (const entry of fs.readdirSync(rulesDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        checkByteSize(
          path.join(rulesDir, entry.name),
          `.agents/rules/${entry.name}`,
          { warnBytes, maxBytes },
          results
        );
      }
    }
  } else {
    results.fail.push('缺少 .agents/rules/ 目录');
  }

  // 3. Skills & Multi-tool adapters
  checkSkillsDir(path.join(targetDir, '.agents', 'skills'), '.agents/skills', results);

  const claudeMdPath = path.join(targetDir, 'CLAUDE.md');
  if (fs.existsSync(claudeMdPath)) {
    const claudeContent = fs.readFileSync(claudeMdPath, 'utf8');
    if (claudeContent.includes('@AGENTS.md')) {
      results.pass.push('CLAUDE.md 已通过 @AGENTS.md 桥接唯一真源');
    } else {
      results.warn.push('CLAUDE.md 未包含 @AGENTS.md 导入，存在与 AGENTS.md 漂移风险');
    }
  } else {
    results.warn.push('未检测到 CLAUDE.md（Claude Code 用户无法自动载入 AGENTS.md）');
  }

  const agyHooksPath = path.join(targetDir, '.agents', 'hooks.json');
  if (fs.existsSync(agyHooksPath)) checkJsonFile(agyHooksPath, '.agents/hooks.json', results);

  const claudeSettingsPath = path.join(targetDir, '.claude', 'settings.json');
  if (fs.existsSync(claudeSettingsPath)) {
    checkJsonFile(claudeSettingsPath, '.claude/settings.json', results);
  }

  // 4. .githooks integrity & core.hooksPath status
  const gitHooksDir = path.join(targetDir, '.githooks');
  if (fs.existsSync(gitHooksDir)) {
    for (const h of POSIX_HOOK_FILES) {
      const p = path.join(gitHooksDir, h);
      if (!fs.existsSync(p)) {
        results.fail.push(`缺少 .githooks/${h}`);
      } else {
        checkLfOnly(p, `.githooks/${h}`, results);
      }
    }
    if (fs.existsSync(path.join(targetDir, '.git'))) {
      try {
        const hooksPath = execFileSync('git', ['config', '--local', '--get', 'core.hooksPath'], {
          cwd: targetDir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        if (hooksPath === '.githooks') {
          results.pass.push('git config core.hooksPath = .githooks');
        } else {
          results.warn.push(`git config core.hooksPath 当前为 "${hooksPath}"，请运行 .githooks 安装脚本启用`);
        }
      } catch {
        results.warn.push('当前仓库尚未设置 core.hooksPath = .githooks，请运行 .githooks 安装脚本启用');
      }
    }
  } else {
    results.warn.push('未检测到 .githooks/ 机械门禁目录');
  }

  printDoctorResults(targetDir, results);
}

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
    case 'help':
    case '--help':
    case '-h':
    default:
      printHelp();
      break;
  }
} catch (err) {
  console.error(`[ue4-collab][ERROR] ${err.message}`);
  process.exit(1);
}
