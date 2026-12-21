// 测试公共工具：临时目录、git 调用、CLI / 钩子子进程封装（仅使用 Node 标准库）。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CLI = path.join(KIT_ROOT, 'bin', 'ue4-collab.mjs');

const tempDirs = new Set();
process.on('exit', () => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

/** 干净的子进程环境：去掉宿主会话可能注入的 CLAUDE_PROJECT_DIR 等变量，避免测试被外部环境影响。 */
export function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  delete env.UE4_COLLAB_GUARD;
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return { ...env, ...extra };
}

export function mkTmp(prefix = 'ue4c-') {
  // realpath：macOS 的 /var -> /private/var 软链接会导致路径比较不一致
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.add(dir);
  return dir;
}

export function git(cwd, args, opts = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv(opts.env), input: opts.input });
  if (!opts.allowFail && r.status !== 0) {
    throw new Error(`git ${args.join(' ')} 失败 (${r.status}): ${r.stderr}`);
  }
  return r;
}

export function initRepo(dir) {
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.name', 'ue4c-test']);
  git(dir, ['config', 'user.email', 'ue4c-test@example.invalid']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  return dir;
}

export function runCli(args, opts = {}) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: cleanEnv(opts.env), cwd: opts.cwd });
}

export function runHook(scriptPath, input, opts = {}) {
  const r = spawnSync(process.execPath, [scriptPath], {
    encoding: 'utf8',
    input: typeof input === 'string' ? input : JSON.stringify(input),
    env: cleanEnv(opts.env),
    cwd: opts.cwd,
  });
  return r;
}

export function hasGitLfs() {
  const r = spawnSync('git', ['lfs', 'version'], { encoding: 'utf8' });
  return r.status === 0;
}

export function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
