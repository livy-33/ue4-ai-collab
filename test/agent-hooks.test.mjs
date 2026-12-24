// Agent 钩子行为测试：以子进程方式运行注入到目标仓库的钩子脚本，模拟 Claude Code / AGY 的 stdin 输入。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { initRepo, mkTmp, runCli, runHook, write } from './helpers.mjs';

const HOST_BIN_DIR = { win32: 'Win64', darwin: 'Mac' }[process.platform] || 'Linux';
const HOST_BIN = {
  Win64: 'UE4Editor-Demo-0042.dll',
  Mac: 'UE4Editor-Demo-0042.dylib',
  Linux: 'libUE4Editor-Demo-0042.so',
}[HOST_BIN_DIR];

/** 创建已注入套件的临时 UE4 仓库，并为钩子状态文件准备隔离的临时目录。 */
function setupProject() {
  const dir = initRepo(mkTmp('ue4c-hook-'));
  write(path.join(dir, 'Demo.uproject'), '{}');
  const r = runCli(['init', '--target', dir, '--no-githooks']);
  assert.equal(r.status, 0, r.stderr);
  const stateTmp = mkTmp('ue4c-state-');
  const env = { TMPDIR: stateTmp, TMP: stateTmp, TEMP: stateTmp };
  const hook = (name) => path.join(dir, '.agents', 'hooks', name);
  return { dir, env, hook };
}

let sessionSeq = 0;
const claudeStop = (cwd, extra = {}) => ({
  hook_event_name: 'Stop',
  session_id: `s-${process.pid}-${++sessionSeq}`,
  stop_hook_active: false,
  cwd,
  ...extra,
});

function setOld(file) {
  const old = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(file, old, old);
}

test('Stop：中文文件名的 C++ 改动会被提醒', () => {
  const { dir, env, hook } = setupProject();
  write(path.join(dir, 'Source/Demo/中文 模块.cpp'), '// x');
  const r = runHook(hook('check-deferred-build.mjs'), claudeStop(dir), { env });
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /Source\/Demo\/中文 模块\.cpp/);
});

test('Stop：会话 cwd 位于子目录时仍能定位仓库根', () => {
  const { dir, env, hook } = setupProject();
  write(path.join(dir, 'Source/Demo/Foo.cpp'), '// x');
  const r = runHook(hook('check-deferred-build.mjs'), claudeStop(path.join(dir, 'Source', 'Demo')), { env });
  assert.equal(JSON.parse(r.stdout).decision, 'block');
});

test('Stop：优先使用 CLAUDE_PROJECT_DIR', () => {
  const { dir, env, hook } = setupProject();
  write(path.join(dir, 'Source/Demo/Foo.cpp'), '// x');
  const elsewhere = mkTmp('ue4c-else-');
  const r = runHook(hook('check-deferred-build.mjs'), claudeStop(elsewhere), {
    env: { ...env, CLAUDE_PROJECT_DIR: dir },
  });
  assert.equal(JSON.parse(r.stdout).decision, 'block');
});

test('Stop：宿主平台编辑器二进制更新于源码时不提醒（含热重载后缀）', () => {
  const { dir, env, hook } = setupProject();
  const src = path.join(dir, 'Source/Demo/Foo.cpp');
  write(src, '// x');
  setOld(src);
  write(path.join(dir, 'Binaries', HOST_BIN_DIR, HOST_BIN), 'bin');
  const r = runHook(hook('check-deferred-build.mjs'), claudeStop(dir), { env });
  assert.equal(r.stdout, '{}');
});

test('Stop：Android .so 更新于源码时不提醒，即使宿主编辑器二进制缺失或陈旧', () => {
  const { dir, env, hook } = setupProject();
  const src = path.join(dir, 'Source/Demo/Foo.cpp');
  write(src, '// x');
  setOld(src);
  const staleHost = path.join(dir, 'Binaries', HOST_BIN_DIR, HOST_BIN);
  write(staleHost, 'old');
  const veryOld = new Date(Date.now() - 7200 * 1000);
  fs.utimesSync(staleHost, veryOld, veryOld);
  write(path.join(dir, 'Binaries', 'Android', 'Demo-arm64-es2.so'), 'so');
  const r = runHook(hook('check-deferred-build.mjs'), claudeStop(dir), { env });
  assert.equal(r.stdout, '{}');
});

test('Stop：defaultBuildPlatform 为 Android 时优先读取 Android uhtmanifest 并提示按需编译宿主编辑器', () => {
  const dir = initRepo(mkTmp('ue4c-hook-android-'));
  write(path.join(dir, 'Demo.uproject'), '{}');
  const rInit = runCli(['init', '--target', dir, '--no-githooks', '--default-platform', 'Android']);
  assert.equal(rInit.status, 0, rInit.stderr);
  const stateTmp = mkTmp('ue4c-state-');
  const env = { TMPDIR: stateTmp, TMP: stateTmp, TEMP: stateTmp };

  write(path.join(dir, 'Source/Demo/Foo.cpp'), '// x');
  write(
    path.join(dir, 'Intermediate/Build/Win64/DemoEditor/Development/DemoEditor.uhtmanifest'),
    JSON.stringify({ RootLocalPath: 'D:\\UE4Win64Old' })
  );
  write(
    path.join(dir, 'Intermediate/Build/Android/Demo/Development/Demo.uhtmanifest'),
    JSON.stringify({ RootLocalPath: 'D:\\UE4AndroidCompat' })
  );

  const r = runHook(path.join(dir, '.agents/hooks/check-deferred-build.mjs'), claudeStop(dir), { env });
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /D:\\UE4AndroidCompat/);
  assert.match(out.reason, /默认构建目标为 Android/);
  assert.match(out.reason, /五项锁定参数/);
});

test('Stop：hooks.deferredBuildBinaries 配置的自定义产物更新于源码时不提醒', () => {
  const { dir, env, hook } = setupProject();
  const cfgPath = path.join(dir, 'ue4-collab.config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  cfg.platforms = ['Linux'];
  cfg.hooks.deferredBuildBinaries = ['Binaries/Linux/DemoServer'];
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

  const src = path.join(dir, 'Source/Demo/Server.cpp');
  write(src, '// x');
  setOld(src);
  write(path.join(dir, 'Binaries/Linux/DemoServer'), 'elf');
  const r = runHook(hook('check-deferred-build.mjs'), claudeStop(dir), { env });
  assert.equal(r.stdout, '{}');
});

test('Stop：同一秒内编译后修改和再次编辑均提醒，跨会话互不影响', () => {
  const { dir, env, hook } = setupProject();
  const src = path.join(dir, 'Source/Demo/Foo.cpp');
  const bin = path.join(dir, 'Binaries', HOST_BIN_DIR, HOST_BIN);
  write(src, '// x');
  write(bin, 'bin');
  const time = Math.floor(Date.now() / 1000) - 10;
  fs.utimesSync(bin, time, time);
  fs.utimesSync(src, time + 0.2, time + 0.2);
  const stop = (input) => JSON.parse(runHook(hook('check-deferred-build.mjs'), input, { env }).stdout);
  const session = claudeStop(dir);
  assert.equal(stop(session).decision, 'block');
  assert.equal(stop(claudeStop(dir)).decision, 'block');
  assert.deepEqual(stop(session), {});
  fs.utimesSync(src, time + 0.8, time + 0.8);
  assert.equal(stop(session).decision, 'block');
});

test('Stop：同一会话同一批改动只提醒一次；stop_hook_active 直接放行', () => {
  const { dir, env, hook } = setupProject();
  write(path.join(dir, 'Source/Demo/Foo.cpp'), '// x');
  const input = claudeStop(dir);
  assert.equal(JSON.parse(runHook(hook('check-deferred-build.mjs'), input, { env }).stdout).decision, 'block');
  assert.equal(runHook(hook('check-deferred-build.mjs'), input, { env }).stdout, '{}');
  const active = runHook(hook('check-deferred-build.mjs'), claudeStop(dir, { stop_hook_active: true }), { env });
  assert.equal(active.stdout, '{}');
});

test('Stop：输入损坏时即使有改动也按调用方协议放行', () => {
  const { dir, env, hook } = setupProject();
  write(path.join(dir, 'Source/Demo/Foo.cpp'), '// x');
  const script = hook('check-deferred-build.mjs');
  const agy = runHook(script, 'not json', { env });
  assert.deepEqual(JSON.parse(agy.stdout), { decision: 'allow' });
  const claude = runHook(script, 'not json', { env: { ...env, CLAUDE_PROJECT_DIR: dir } });
  assert.deepEqual(JSON.parse(claude.stdout), {});
});

test('Stop：AGY 协议输出 continue / allow', () => {
  const { dir, env, hook } = setupProject();
  write(path.join(dir, 'Source/Demo/Foo.cpp'), '// x');
  const input = { workspacePaths: [dir], conversationId: `agy-${process.pid}`, terminationReason: 'NO_TOOL_CALL' };
  const r = runHook(hook('check-deferred-build.mjs'), input, { env });
  assert.equal(JSON.parse(r.stdout).decision, 'continue');
  const cont = runHook(hook('check-deferred-build.mjs'), { ...input, continuationActive: true }, { env });
  assert.deepEqual(JSON.parse(cont.stdout), { decision: 'allow' });
});

test('PreToolUse：拦截 git add . 并允许普通命令', () => {
  const { dir, env, hook } = setupProject();
  const input = (command) => ({
    hook_event_name: 'PreToolUse',
    session_id: 's',
    cwd: dir,
    tool_name: 'Bash',
    tool_input: { command },
  });
  const denied = JSON.parse(runHook(hook('guard-dangerous-commands.mjs'), input('git add .'), { env }).stdout);
  assert.equal(denied.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');

  const asked = JSON.parse(
    runHook(hook('guard-dangerous-commands.mjs'), input('Engine/Build/BatchFiles/RunUAT.sh BuildCookRun'), { env }).stdout
  );
  assert.equal(asked.hookSpecificOutput.permissionDecision, 'ask');

  const allowed = runHook(hook('guard-dangerous-commands.mjs'), input('git status'), { env });
  assert.equal(allowed.status, 0);
  assert.equal(allowed.stdout, '');

  const off = runHook(hook('guard-dangerous-commands.mjs'), input('git add .'), { env: { ...env, UE4_COLLAB_GUARD: 'off' } });
  assert.equal(off.stdout, '');
});

test('SessionStart：规则超限时注入提醒', () => {
  const { dir, env, hook } = setupProject();
  fs.appendFileSync(path.join(dir, '.agents/rules/build-win64.md'), 'x'.repeat(25000));
  const r = runHook(hook('check-rule-budget.mjs'), { hook_event_name: 'SessionStart', session_id: 's', cwd: dir }, { env });
  const out = JSON.parse(r.stdout);
  assert.match(out.hookSpecificOutput.additionalContext, /build-win64\.md/);
  const agy = runHook(hook('check-rule-budget.mjs'), { workspacePaths: [path.join(dir, '.agents')] }, { env });
  assert.match(JSON.parse(agy.stdout).injectSteps[0].systemMessage.systemMessage, /build-win64\.md/);
});
