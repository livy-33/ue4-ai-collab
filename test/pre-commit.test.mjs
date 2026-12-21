// pre-commit 端到端测试：在真实 Git + Git LFS 临时仓库里执行 git commit，验证批量 LFS 校验与路径红线。
// 仅依赖 LFS 的用例在未安装 git-lfs 时跳过。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { git, hasGitLfs, initRepo, mkTmp, runCli, write } from './helpers.mjs';

const skip = hasGitLfs() ? false : '未安装 git-lfs';
const POINTER_HDR = 'version https://git-lfs.github.com/spec/v1';

function setupRepo({ requireLfs = true, overlayDir } = {}) {
  const dir = initRepo(mkTmp('ue4c-pc-'));
  write(path.join(dir, 'Demo.uproject'), '{}');
  const args = ['init', '--target', dir, '--no-agent-hooks'];
  if (overlayDir) args.push('--overlay-dir', overlayDir);
  const init = runCli(args);
  assert.equal(init.status, 0, init.stderr);
  if (!requireLfs) {
    const cfgPath = path.join(dir, 'ue4-collab.config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.gitGuard.requireLfs = false;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
    assert.equal(runCli(['sync', '--target', dir]).status, 0);
  }
  // 只配置 LFS 过滤器，不让 git-lfs 往 .git/hooks 安装钩子
  if (requireLfs) git(dir, ['lfs', 'install', '--local', '--skip-repo']);
  git(dir, ['config', 'core.hooksPath', '.githooks']);
  write(
    path.join(dir, '.gitattributes'),
    requireLfs ? '*.uasset filter=lfs diff=lfs merge=lfs -text\n*.uexp filter=lfs diff=lfs merge=lfs -text\n' : ''
  );
  git(dir, ['add', '--', '.gitattributes', 'Demo.uproject']);
  const r = commit(dir);
  assert.equal(r.status, 0, r.stderr);
  return dir;
}

function commit(dir) {
  return git(dir, ['commit', '-q', '-m', 'test'], { allowFail: true });
}

function binary(size) {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i++) buf[i] = (i * 31 + 7) % 256;
  return buf;
}

test('正常 LFS 资产（含中文、空格、等号、- 开头文件名）批量提交通过', { skip }, () => {
  const dir = setupRepo();
  const names = ['Content/A.uasset', 'Content/中文 资产.uasset', 'Content/a=b.uasset', 'Content/-dash.uasset'];
  for (let i = 0; i < 200; i++) names.push(`Content/Bulk/Asset_${i}.uasset`);
  for (const n of names) write(path.join(dir, n), binary(4096));
  git(dir, ['add', '--', 'Content']);
  const r = commit(dir);
  assert.equal(r.status, 0, r.stderr);
});

test('构建残留与交付包被拦截', () => {
  const dir = setupRepo({ requireLfs: false });
  write(path.join(dir, 'Saved/Logs/x.log'), 'x');
  write(path.join(dir, 'Build/game.pak'), 'x');
  git(dir, ['add', '-f', '--', 'Saved/Logs/x.log', 'Build/game.pak']);
  const r = commit(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /禁止提交构建\/运行残留.*Saved\/Logs\/x\.log/);
  assert.match(r.stderr, /禁止提交交付安装包.*Build\/game\.pak/);
});

test('未命中 LFS 规则的二进制被拦截', { skip }, () => {
  const dir = setupRepo();
  write(path.join(dir, 'Content/T_Icon.png'), binary(64));
  git(dir, ['add', '--', 'Content/T_Icon.png']);
  const r = commit(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /未命中 \.gitattributes 的 Git LFS 规则（filter=unspecified）：Content\/T_Icon\.png/);
});

test('绕过 LFS 直接写入暂存区的原文件被拦截（大文件与小文件）', { skip }, () => {
  const dir = setupRepo();
  write(path.join(dir, 'Content/Big.uasset'), binary(5000));
  write(path.join(dir, 'Content/Invalid.uasset'), `${POINTER_HDR}\noid sha256:1234\nsize 42\n`);
  write(path.join(dir, 'Content/Small.uasset'), binary(300));
  write(path.join(dir, 'Content/Ok.uasset'), binary(300));
  // 绕过 clean 过滤器直接把原文件写入暂存区，模拟成员未执行 git lfs install
  for (const rel of ['Content/Big.uasset', 'Content/Small.uasset', 'Content/Invalid.uasset']) {
    const oid = git(dir, ['hash-object', '-w', '--no-filters', '--', rel]).stdout.trim();
    git(dir, ['update-index', '--add', '--cacheinfo', `100644,${oid},${rel}`]);
  }
  // 工作区是真实二进制，只有暂存区的指针有问题。
  write(path.join(dir, 'Content/Invalid.uasset'), binary(42));
  git(dir, ['add', '--', 'Content/Ok.uasset']);
  const r = commit(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /直接存入了 5000 字节原文件.*Content\/Big\.uasset/);
  assert.match(r.stderr, /不是合法 Git LFS 指针.*Content\/Invalid\.uasset/);
  assert.match(r.stderr, /不是合法 Git LFS 指针.*Content\/Small\.uasset/);
  assert.doesNotMatch(r.stderr, /Content\/Ok\.uasset/);
});

test('工作区为未拉取的 LFS 指针时被拦截', { skip }, () => {
  const dir = setupRepo();
  const pointer = `${POINTER_HDR}\noid sha256:${'a'.repeat(64)}\nsize 12345\n`;
  write(path.join(dir, 'Content/Unpulled.uasset'), pointer);
  git(dir, ['add', '--', 'Content/Unpulled.uasset']);
  const r = commit(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /未拉取的 Git LFS 文本指针.*Content\/Unpulled\.uasset/);
});

test('AI 规则文件超过字节上限被拦截', () => {
  const dir = setupRepo({ requireLfs: false });
  write(path.join(dir, 'AGENTS.md'), 'x'.repeat(25000));
  git(dir, ['add', '--', 'AGENTS.md']);
  const r = commit(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /AI 规则文件超过 24000 字节上限/);
});

test('LFS 规则以暂存区 .gitattributes 为准', { skip }, () => {
  const dir = setupRepo();
  const attrs = path.join(dir, '.gitattributes');
  write(path.join(dir, 'Content/Icon.png'), binary(5000));
  fs.appendFileSync(attrs, '*.png filter=lfs diff=lfs merge=lfs -text\n');
  git(dir, ['add', '--', 'Content/Icon.png']);
  const r = commit(dir);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /未命中 .*Git LFS 规则.*Content\/Icon\.png/);
  git(dir, ['add', '--', '.gitattributes']);
  write(attrs, '');
  const staged = commit(dir);
  assert.equal(staged.status, 0, staged.stderr);
});

test('覆盖层要求配对、源资产同步、删除不留孤儿，源资产重命名也按删除旧路径处理', () => {
  const overlayDir = 'Packaging/Fixed Assets';
  const dir = setupRepo({ requireLfs: false, overlayDir });
  const src = 'Content/Textures/开场 图.uasset';
  const cooked = `${overlayDir}/Demo/${src}`;
  const peer = cooked.replace('.uasset', '.uexp');
  const stage = (rel) => {
    write(path.join(dir, rel), binary(128));
    git(dir, ['add', '--', rel]);
  };
  const reject = (reason) => {
    const r = commit(dir);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, reason);
  };
  stage(cooked);
  reject(/覆盖层烘焙产物缺少配对文件.*开场 图\.uexp/);
  stage(peer);
  reject(/覆盖层资产缺少对应 Content\/ 源资产/);
  stage(src);
  const initial = commit(dir);
  assert.equal(initial.status, 0, initial.stderr);

  write(path.join(dir, src), binary(256));
  write(path.join(dir, cooked), binary(256));
  write(path.join(dir, peer), binary(256));
  git(dir, ['add', '--', cooked]);
  reject(/覆盖层配对文件在工作区有未暂存改动/);
  git(dir, ['add', '--', peer]);
  reject(/对应源资产 .*在工作区有未暂存改动/);
  git(dir, ['add', '--', src]);
  const update = commit(dir);
  assert.equal(update.status, 0, update.stderr);

  git(dir, ['mv', '--', src, 'Content/Renamed.uasset']);
  reject(/删除源资产 .*会遗留孤立覆盖层资产/);
  git(dir, ['rm', '--', peer]);
  reject(/必须同时删除配对文件/);
  git(dir, ['rm', '--', cooked]);
  const cleanup = commit(dir);
  assert.equal(cleanup.status, 0, cleanup.stderr);
});

test('覆盖层阻止可热更 UMG 蓝图和目录外 Cook 派生文件', () => {
  const overlayDir = 'Packaging/Overlay';
  const dir = setupRepo({ requireLfs: false, overlayDir });
  const wb = `${overlayDir}/Demo/Content/Widgets/Login_WB.uasset`;
  write(path.join(dir, wb), binary(128));
  write(path.join(dir, 'Content/Leaked.uexp'), binary(128));
  git(dir, ['add', '--', wb, 'Content/Leaked.uexp']);
  const r = commit(dir);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /禁止将可热更 UMG 蓝图/);
  assert.match(r.stderr, /禁止在 Packaging\/Overlay\/ 之外提交 Cook 产物/);
});

test('requireLfs=false 时允许普通二进制提交，安装脚本和 4 个转发钩子均关闭 LFS', () => {
  const dir = setupRepo({ requireLfs: false });
  write(path.join(dir, 'Content/Plain.uasset'), binary(5000));
  git(dir, ['add', '--', 'Content/Plain.uasset']);
  const r = commit(dir);
  assert.equal(r.status, 0, r.stderr);
  for (const hook of ['pre-push', 'post-checkout', 'post-merge', 'post-commit', 'install-githooks.sh']) {
    assert.match(fs.readFileSync(path.join(dir, '.githooks', hook), 'utf8'), /REQUIRE_LFS="0"/);
  }
  assert.match(fs.readFileSync(path.join(dir, '.githooks', 'Install-GitHooks.ps1'), 'utf8'), /\$requireLfs = '0'/);
  // Git 自己定位 sh，Windows 的 PATH 里没有 Git Bash 也能运行。
  git(dir, ['hook', 'run', 'pre-push', '--', 'nonexistent-remote', 'x']);
  if (process.platform !== 'win32') {
    const sh = spawnSync('sh', ['.githooks/install-githooks.sh', '--check-only'], { cwd: dir, encoding: 'utf8' });
    assert.equal(sh.status, 0, sh.stderr);
  }
});
