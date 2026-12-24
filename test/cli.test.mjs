// CLI 集成测试：init / sync / install-skills / doctor 的写入安全与迁移行为。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { mkTmp, runCli, write } from './helpers.mjs';

const read = (p) => fs.readFileSync(p, 'utf8');

function freshProject() {
  const dir = mkTmp('ue4c-cli-');
  write(path.join(dir, 'Demo.uproject'), '{}');
  return dir;
}

function init(dir, extra = []) {
  return runCli(['init', '--target', dir, ...extra]);
}

test('init 生成全部文件与 manifest，doctor 无 FAIL', () => {
  const dir = freshProject();
  const r = init(dir);
  assert.equal(r.status, 0, r.stderr);
  for (const rel of [
    'AGENTS.md',
    'CLAUDE.md',
    '.agents/.ue4-collab-manifest.json',
    '.agents/hooks/guard-dangerous-commands.mjs',
    '.agents/hooks/hook-common.mjs',
    '.claude/skills/ue4-preflight-build/SKILL.md',
    '.githooks/pre-push',
    '.githooks/pre-commit',
  ]) {
    assert.ok(fs.existsSync(path.join(dir, rel)), rel);
  }
  const cfg = JSON.parse(read(path.join(dir, 'ue4-collab.config.json')));
  assert.equal(cfg.projectName, 'Demo');
  const settings = JSON.parse(read(path.join(dir, '.claude/settings.json')));
  assert.ok(settings.hooks.PreToolUse[0].hooks[0].command.includes('$CLAUDE_PROJECT_DIR'));

  const d = runCli(['doctor', '--target', dir]);
  assert.equal(d.status, 0, d.stdout + d.stderr);
  assert.match(d.stdout, /0 FAIL/);
});

test('已有 CLAUDE.md 不会被静默覆盖；--force 时先备份', () => {
  const dir = freshProject();
  write(path.join(dir, 'CLAUDE.md'), '# 团队自有规则\n');
  const r = init(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /\[CONFLICT\] CLAUDE\.md/);
  assert.equal(read(path.join(dir, 'CLAUDE.md')), '# 团队自有规则\n');
  // 其余文件照常写入
  assert.ok(fs.existsSync(path.join(dir, 'AGENTS.md')));

  const r2 = runCli(['sync', '--target', dir, '--force']);
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(read(path.join(dir, 'CLAUDE.md')), /@AGENTS\.md/);
  assert.equal(read(path.join(dir, 'CLAUDE.md.ue4-collab.bak')), '# 团队自有规则\n');
});

test('settings.json 无法解析时 fail-fast，不写入任何文件', () => {
  const dir = freshProject();
  const bad = '{\n  // 注释\n  "permissions": {"allow": ["Bash(ls)"]}\n}\n';
  write(path.join(dir, '.claude/settings.json'), bad);
  const r = init(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /无法解析/);
  assert.equal(read(path.join(dir, '.claude/settings.json')), bad);
  assert.ok(!fs.existsSync(path.join(dir, 'AGENTS.md')));
  assert.ok(!fs.existsSync(path.join(dir, 'ue4-collab.config.json')));
});

test('合并 settings.json 时保留用户配置并替换旧版钩子写法', () => {
  const dir = freshProject();
  write(
    path.join(dir, '.claude/settings.json'),
    JSON.stringify({
      permissions: { allow: ['Bash(ls)'] },
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: 'node .agents/hooks/check-deferred-build.mjs' }] },
          { hooks: [{ type: 'command', command: 'echo user-hook' }] },
        ],
      },
    })
  );
  assert.equal(init(dir).status, 0);
  const s = JSON.parse(read(path.join(dir, '.claude/settings.json')));
  assert.deepEqual(s.permissions, { allow: ['Bash(ls)'] });
  const stopCmds = s.hooks.Stop.flatMap((i) => i.hooks.map((h) => h.command));
  assert.ok(stopCmds.includes('echo user-hook'));
  assert.ok(!stopCmds.includes('node .agents/hooks/check-deferred-build.mjs'));
  assert.equal(stopCmds.filter((c) => c.includes('check-deferred-build')).length, 1);
});

test('未知/拼错的参数直接报错', () => {
  const dir = freshProject();
  const r = runCli(['init', '--target', dir, '--no-githook']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /不支持选项 --no-githook/);
  assert.ok(!fs.existsSync(path.join(dir, '.githooks')));

  assert.equal(runCli(['init', '--target']).status, 1);
  assert.equal(runCli(['bogus']).status, 1);
  assert.equal(runCli(['init', '--target', dir, '--with-githooks', '--no-githooks']).status, 1);
});

test('重复 init 提示改用 sync', () => {
  const dir = freshProject();
  assert.equal(init(dir).status, 0);
  const r = init(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /sync/);
});

test('sync 幂等；AGENTS.md 自定义区编辑被保留且不算冲突', () => {
  const dir = freshProject();
  assert.equal(init(dir).status, 0);
  const agentsPath = path.join(dir, 'AGENTS.md');
  const edited = read(agentsPath).replace(
    /(<!--\s*ue4-collab:project-custom-start\s*-->)[\s\S]*?(<!--\s*ue4-collab:project-custom-end\s*-->)/,
    // 用函数替换写入字面量 $& / $1，验证 sync 不会把它们当作替换模式展开
    (_m, start, end) => `${start}\n- 自定义约定 $& $1 原样保留\n${end}`
  );
  fs.writeFileSync(agentsPath, edited);

  const r = runCli(['sync', '--target', dir]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /0 新建, 0 更新, \d+ 未变化, 0 删除, 0 冲突/);
  assert.equal(read(agentsPath), edited);
});

test('托管文件被手改后 sync 跳过，doctor 报告漂移', () => {
  const dir = freshProject();
  assert.equal(init(dir).status, 0);
  const rule = path.join(dir, '.agents/rules/build-win64.md');
  fs.appendFileSync(rule, '\n本地补充\n');
  const r = runCli(['sync', '--target', dir]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /\[CONFLICT\] \.agents\/rules\/build-win64\.md/);
  assert.match(read(rule), /本地补充/);
  const d = runCli(['doctor', '--target', dir]);
  assert.match(d.stdout, /存在本地修改.*build-win64\.md/);
});

test('CRLF 检出不视为本地修改', () => {
  const dir = freshProject();
  assert.equal(init(dir).status, 0);
  const rule = path.join(dir, '.agents/rules/ui-and-fonts.md');
  fs.writeFileSync(rule, read(rule).replace(/\n/g, '\r\n'));
  const r = runCli(['sync', '--target', dir]);
  assert.equal(r.status, 0, r.stdout);
  assert.ok(!read(rule).includes('\r\n'));
});

test('缩减工具列表后清理未修改的旧桥接文件', () => {
  const dir = freshProject();
  assert.equal(init(dir).status, 0);
  // 修改 config 中的工具列表后 sync
  const cfgPath = path.join(dir, 'ue4-collab.config.json');
  const cfg = JSON.parse(read(cfgPath));
  cfg.tools = ['codex', 'claude'];
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  fs.appendFileSync(path.join(dir, '.github/copilot-instructions.md'), '\n本地修改\n');

  const r = runCli(['sync', '--target', dir]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(path.join(dir, '.cursor/rules/ue4-collab.mdc')));
  // 有本地修改的旧文件保留
  assert.ok(fs.existsSync(path.join(dir, '.github/copilot-instructions.md')));
  assert.match(r.stdout, /\[KEEP\] \.github\/copilot-instructions\.md/);
});

test('sync --no-githooks 不会删除已有 .githooks', () => {
  const dir = freshProject();
  assert.equal(init(dir).status, 0);
  const r = runCli(['sync', '--target', dir, '--no-githooks']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(dir, '.githooks/pre-commit')));
  // manifest 仍托管这些文件
  const manifest = JSON.parse(read(path.join(dir, '.agents/.ue4-collab-manifest.json')));
  assert.ok(manifest.files['.githooks/pre-commit']);
});

test('sync 迁移旧配置：补齐缺失字段且保留已有值', () => {
  const dir = freshProject();
  assert.equal(init(dir).status, 0);
  const cfgPath = path.join(dir, 'ue4-collab.config.json');
  const cfg = JSON.parse(read(cfgPath));
  delete cfg.defaultBuildPlatform;
  delete cfg.uhtManifests;
  delete cfg.hooks.deferredBuildBinaries;
  delete cfg.hooks.ruleBudgetWarnBytes;
  delete cfg.delivery;
  cfg.gitGuard.requireLfs = false;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

  assert.equal(runCli(['sync', '--target', dir]).status, 0);
  const migrated = JSON.parse(read(cfgPath));
  assert.equal(migrated.defaultBuildPlatform, 'HostEditor');
  assert.ok(Array.isArray(migrated.uhtManifests) && migrated.uhtManifests.length >= 2);
  assert.deepEqual(migrated.hooks.deferredBuildBinaries, []);
  assert.equal(migrated.hooks.ruleBudgetWarnBytes, 20000);
  assert.ok(migrated.delivery);
  assert.equal(migrated.gitGuard.requireLfs, false);
  // requireLfs=false 渲染进 LFS 转发钩子与安装脚本
  assert.match(read(path.join(dir, '.githooks/pre-push')), /REQUIRE_LFS="0"/);
  assert.match(read(path.join(dir, '.githooks/install-githooks.sh')), /REQUIRE_LFS="0"/);
});

test('init --default-platform android 正确写入配置与 AGENTS.md 默认构建目标说明', () => {
  const dir = freshProject();
  const r = init(dir, ['--default-platform', 'android']);
  assert.equal(r.status, 0, r.stderr);
  const cfg = JSON.parse(read(path.join(dir, 'ue4-collab.config.json')));
  assert.equal(cfg.defaultBuildPlatform, 'Android');
  const agents = read(path.join(dir, 'AGENTS.md'));
  assert.match(agents, /`Android \/ Development`（宿主编辑器 `DemoEditor` 默认不编译/);
  const d = runCli(['doctor', '--target', dir]);
  assert.equal(d.status, 0, d.stdout + d.stderr);
  assert.match(d.stdout, /0 FAIL/);
});

test('dry-run 不写盘', () => {
  const dir = freshProject();
  const r = init(dir, ['--dry-run']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\[DRY-RUN\]\[CREATE\] AGENTS\.md/);
  assert.ok(!fs.existsSync(path.join(dir, 'AGENTS.md')));
  assert.ok(!fs.existsSync(path.join(dir, '.agents')));
});

test('install-skills --scope project 不影响其他托管文件', () => {
  const dir = freshProject();
  assert.equal(init(dir).status, 0);
  const r = runCli(['install-skills', '--scope', 'project', '--target', dir, '--tools', 'claude']);
  assert.equal(r.status, 0, r.stderr);
  const manifest = JSON.parse(read(path.join(dir, '.agents/.ue4-collab-manifest.json')));
  assert.ok(manifest.files['AGENTS.md']);
  assert.ok(manifest.files['.claude/skills/ue4-hotfix-pak/SKILL.md']);
  assert.ok(fs.existsSync(path.join(dir, 'AGENTS.md')));
});

test('doctor --self 通过', () => {
  const r = runCli(['doctor', '--self']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('init --force 先预检再备份配置，多次初始化不会覆盖旧备份', () => {
  const dir = freshProject();
  const config = path.join(dir, 'ue4-collab.config.json');
  const settings = path.join(dir, '.claude/settings.json');
  const backup = config + '.ue4-collab.bak';
  assert.equal(init(dir).status, 0);
  const original = read(config);
  write(settings, JSON.stringify({ hooks: { Stop: 'custom' } }));
  assert.equal(init(dir, ['--force', '--name', 'Other']).status, 1);
  assert.equal(read(config), original);
  assert.ok(!fs.existsSync(backup));
  write(settings, '{}');
  assert.equal(init(dir, ['--force', '--name', 'Other']).status, 0);
  const second = read(config);
  assert.equal(init(dir, ['--force', '--name', 'Third']).status, 0);
  assert.equal(read(backup), original);
  assert.equal(read(config + '.1.ue4-collab.bak'), second);
});

test('保留 AGY 同名事件的自定义命令和 Claude 用户脚本，重复同步不重复追加', () => {
  const dir = freshProject();
  const agy = path.join(dir, '.agents/hooks.json');
  const claude = path.join(dir, '.claude/settings.json');
  const group = 'ue4-deferred-incremental-build-reminder';
  const custom = { type: 'command', command: 'echo .agents/hooks/check-deferred-build.mjs' };
  write(agy, JSON.stringify({ [group]: { Stop: [custom], Other: [custom] } }));
  write(claude, JSON.stringify({ hooks: { Stop: [{ hooks: [custom] }] } }));
  assert.equal(init(dir).status, 0);
  assert.equal(runCli(['sync', '--target', dir]).status, 0);
  const entries = JSON.parse(read(agy))[group];
  assert.deepEqual(entries.Other, [custom]);
  assert.deepEqual(entries.Stop[0], custom);
  assert.equal(entries.Stop.length, 2);
  const stop = JSON.parse(read(claude)).hooks.Stop;
  assert.deepEqual(stop[0].hooks[0], custom);
  assert.equal(stop.length, 2);
});

test('doctor 按事件和匹配器核对注册，同时识别缺失脚本及 Skills 漂移', () => {
  const dir = freshProject();
  assert.equal(init(dir).status, 0);
  const claude = path.join(dir, '.claude/settings.json');
  const settings = JSON.parse(read(claude));
  settings.hooks.PreToolUse[0].matcher = 'Write';
  settings.hooks.Other = settings.hooks.Stop;
  delete settings.hooks.Stop;
  write(claude, JSON.stringify(settings));
  write(path.join(dir, '.agents/hooks.json'), '{}');
  write(path.join(dir, '.claude/skills/ue4-preflight-build/SKILL.md'), '本地版本');
  fs.unlinkSync(path.join(dir, '.agents/hooks/hook-common.mjs'));
  const d = runCli(['doctor', '--target', dir]);
  assert.equal(d.status, 1);
  assert.match(d.stderr, /缺少 .agents\/hooks\/hook-common.mjs/);
  assert.match(d.stdout, /WARN.*settings.json.*未注册.*PreToolUse/);
  assert.match(d.stdout, /WARN.*settings.json.*未注册.*Stop/);
  assert.match(d.stdout, /WARN.*hooks.json.*未注册.*SessionStart/);
  assert.match(d.stdout, /WARN.*存在漂移.*ue4-preflight-build/);
});

test('托管清单损坏或路径越界时拒绝同步和清理', () => {
  const dir = freshProject();
  assert.equal(init(dir).status, 0);
  const manifest = path.join(dir, '.agents/.ue4-collab-manifest.json');
  const data = JSON.parse(read(manifest));
  const agents = path.join(dir, 'AGENTS.md');
  const original = read(agents);
  data.files['.agents/rules/../../AGENTS.md'] = data.files['AGENTS.md'];
  for (const bad of [data, { tool: 'ue4-ai-collab', files: [] }, null]) {
    write(manifest, JSON.stringify(bad));
    const r = runCli(['sync', '--target', dir, '--force']);
    assert.equal(r.status, 1);
    assert.equal(read(agents), original);
    assert.equal(read(manifest), JSON.stringify(bad));
  }
});

test('不能通过目录软链接覆盖项目外的用户文件', () => {
  const dir = freshProject();
  const external = mkTmp('ue4c-external-');
  write(path.join(external, 'pre-commit'), 'team hook');
  fs.symlinkSync(external, path.join(dir, '.githooks'), process.platform === 'win32' ? 'junction' : 'dir');
  const r = init(dir, ['--force']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /符号链接/);
  assert.equal(read(path.join(external, 'pre-commit')), 'team hook');
  assert.ok(!fs.existsSync(path.join(dir, 'ue4-collab.config.json')));
});

test('拒绝非法配置、不支持的 schema 及越界覆盖层，预检不改写磁盘内容', () => {
  const dir = freshProject();
  const config = path.join(dir, 'ue4-collab.config.json');
  for (const bad of [[], null, { schemaVersion: 99 }, { gitGuard: { requireLfs: 'false' } },
    { gitGuard: { overlayDir: '../Elsewhere' } }, { hooks: { ruleBudgetMaxBytes: 'oops' } },
    { defaultBuildPlatform: 'PS5' }, { uhtManifests: ['../outside.uhtmanifest'] },
    { hooks: { deferredBuildBinaries: ['/abs/bin.so'] } }]) {
    write(config, JSON.stringify(bad));
    assert.equal(runCli(['sync', '--target', dir]).status, 1);
    assert.equal(read(config), JSON.stringify(bad));
    assert.ok(!fs.existsSync(path.join(dir, 'AGENTS.md')));
  }
});

test('渲染 JSON 与 POSIX 钩子时项目名和路径保持字面量', () => {
  const dir = freshProject();
  const project = 'Demo "$Team"';
  const r = init(dir, ['--name', project, '--overlay-dir', 'Packaging/My $Overlay']);
  assert.equal(r.status, 0, r.stderr);
  const config = JSON.parse(read(path.join(dir, 'ue4-collab.config.json')));
  assert.equal(config.projectName, project);
  const script = read(path.join(dir, '.githooks/pre-commit'));
  assert.ok(script.includes(String.raw`PROJECT_NAME="Demo \"\$Team\""`));
  assert.ok(script.includes(String.raw`OVERLAY_DIR="Packaging/My \$Overlay"`));
});

test('全局安装只写入所选工具目录，保护本地定制，模拟 HOME 与真实用户隔离', () => {
  const home = mkTmp('ue4c-home-');
  const opts = { env: { HOME: home, USERPROFILE: home } };
  const args = ['install-skills', '--scope', 'global', '--tools', 'claude'];
  const skill = path.join(home, '.claude/skills/ue4-preflight-build/SKILL.md');
  assert.equal(runCli(args, opts).status, 0);
  assert.ok(fs.existsSync(skill));
  assert.ok(!fs.existsSync(path.join(home, '.codex')));
  write(skill, '用户自定义');
  assert.equal(runCli(args, opts).status, 1);
  assert.equal(read(skill), '用户自定义');
  assert.equal(runCli([...args, '--force'], opts).status, 0);
  assert.equal(read(skill + '.ue4-collab.bak'), '用户自定义');
});

test('存在脚本冲突时不自动注册不受管理的 Agent 钩子', () => {
  const dir = freshProject();
  write(path.join(dir, '.agents/hooks/check-deferred-build.mjs'), '// custom');
  write(path.join(dir, '.claude/settings.json'), '{"permissions":{"allow":["Bash(ls)"]}}');
  assert.equal(init(dir).status, 1);
  assert.ok(!fs.existsSync(path.join(dir, '.agents/hooks.json')));
  assert.equal(read(path.join(dir, '.claude/settings.json')), '{"permissions":{"allow":["Bash(ls)"]}}');
  assert.equal(runCli(['sync', '--target', dir, '--force']).status, 0);
  assert.ok(fs.existsSync(path.join(dir, '.agents/hooks.json')));
  assert.ok(JSON.parse(read(path.join(dir, '.claude/settings.json'))).hooks.Stop);
});
