// 危险命令判定规则的单元测试：覆盖红线命令、常见变体与易误报场景。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyCommand, splitCommand } from '../templates/hooks/command-guard-rules.mjs';

const decision = (cmd) => classifyCommand(cmd)?.decision ?? null;

test('splitCommand 识别引号与分隔符', () => {
  assert.deepEqual(splitCommand(`git commit -m "a && b" && git push`), [
    ['git', 'commit', '-m', 'a && b'],
    ['git', 'push'],
  ]);
  assert.deepEqual(splitCommand('echo a\\\n b'), [['echo', 'a', 'b']]);
  // Windows 路径中的反斜杠按字面保留
  assert.deepEqual(splitCommand('C:\\UE\\Engine\\Build.bat x'), [['C:\\UE\\Engine\\Build.bat', 'x']]);
  assert.deepEqual(splitCommand('"C:\\Program Files\\UE\\Build.bat"'), [['C:\\Program Files\\UE\\Build.bat']]);
});

test('全量暂存被拒绝', () => {
  for (const cmd of [
    'git add .',
    'git add -- .',
    'git add -- .\\',
    'git stage --all',
    'git add -A',
    'git add --all',
    'git add -Av',
    'git add :/',
    'git -C /repo add .',
    'cd Source && git add .',
    'FOO=1 git add -A',
    `bash -lc "git add ."`,
  ]) {
    assert.equal(decision(cmd), 'deny', cmd);
  }
});

test('按路径精确暂存放行', () => {
  for (const cmd of ['git add Source/Foo.cpp', 'git add -- Content/A.uasset', 'git add -- -A', 'git add -p Source/', 'git status']) {
    assert.equal(decision(cmd), null, cmd);
  }
});

test('--no-verify / -n 绕过钩子被拒绝', () => {
  for (const cmd of [
    'git commit --no-verify -m x',
    'git commit -n -m x',
    'git commit -anm x',
    'git commit -nm"fix foo"',
    'git push --no-verify',
    'git merge --no-verify dev',
  ]) {
    assert.equal(decision(cmd), 'deny', cmd);
  }
});

test('提交说明中的 -n 不误报', () => {
  for (const cmd of [
    'git commit -m "-n flag"',
    'git commit -m "fix: 支持 --no-verify 文档"',
    'git commit -mn',
    'git commit -m"minor change"',
    'git commit -F msg.txt',
    'git push -n origin main --dry-run',
  ]) {
    assert.equal(decision(cmd), null, cmd);
  }
});

test('UBT / UAT / Cook 需要用户确认', () => {
  for (const cmd of [
    '"C:\\UE_4.27\\Engine\\Build\\BatchFiles\\Build.bat" MyGameEditor Win64 Development',
    'C:\\UE_4.27\\Engine\\Build\\BatchFiles\\Build.bat MyGameEditor Win64 Development',
    'Build.bat MyGameEditor Win64 Development',
    'cmd /c call Build.bat MyGameEditor Win64 Development',
    'cmd /c "C:\\Program Files\\UE\\Engine\\Build\\BatchFiles\\Build.bat" MyGameEditor Win64 Development',
    'bash -ex "/UE 4/Engine/Build/BatchFiles/Mac/Build.sh" MyGameEditor Mac Development',
    '/Users/x/UE_4.27/Engine/Build/BatchFiles/Mac/Build.sh MyGameEditor Mac Development',
    'Engine/Build/BatchFiles/RunUAT.sh BuildCookRun -project=x',
    'mono Engine/Binaries/DotNET/UnrealBuildTool.exe MyGameEditor Mac Development',
    'dotnet UnrealBuildTool.dll MyGameEditor',
    'UE4Editor-Cmd.exe MyGame.uproject -run=cookcommandlet',
    'UE4Editor-Cmd MyGame.uproject -run=cook -targetplatform=Android',
  ]) {
    assert.equal(decision(cmd), 'ask', cmd);
  }
});

test('与编译无关的同名字符串不误报', () => {
  for (const cmd of [
    'echo UnrealBuildTool',
    'echo mono UnrealBuildTool',
    'git log --grep=UnrealBuildTool',
    './build.sh',
    'npm run build',
    'cat Engine/Build/BatchFiles/Build.bat',
  ]) {
    assert.equal(decision(cmd), null, cmd);
  }
});

test('强杀编辑器被拒绝', () => {
  for (const cmd of [
    'taskkill /F /IM UE4Editor.exe',
    'pkill -9 UE4Editor',
    'killall UnrealEditor',
    'Get-Process UE4Editor | Stop-Process -Force',
  ]) {
    assert.equal(decision(cmd), 'deny', cmd);
  }
  assert.equal(decision('tasklist | findstr UE4Editor'), null);
});

test('reset --hard 与 clean -f 需要确认', () => {
  assert.equal(decision('git reset --hard HEAD'), 'ask');
  assert.equal(decision('git clean -fdx'), 'ask');
  assert.equal(decision('git clean -n'), null);
  assert.equal(decision('git clean -nfx'), null);
  assert.equal(decision('git reset -- --hard'), null);
  assert.equal(decision('git reset HEAD Source/Foo.cpp'), null);
});

test('多段命令取最严格结果', () => {
  assert.equal(decision('git reset --hard && git add .'), 'deny');
});
