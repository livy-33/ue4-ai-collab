#!/usr/bin/env node
// Claude Code PreToolUse 钩子：在命令真正执行前拦截违反团队红线的 Shell 命令。
// - deny：git add . / -A、git commit/push --no-verify、强杀 UE4Editor
// - ask ：UBT/UAT 编译与 Cook、git reset --hard、git clean -f（弹出确认，由用户本轮授权）
//
// 关闭方式：启动 Claude Code 前设置环境变量 UE4_COLLAB_GUARD=off。
// 该变量作用于钩子进程（即 Claude Code 自身的环境），agent 在命令行里临时设置无法绕过。
// 任何异常一律放行（fail-open），不阻塞正常开发；最终兜底仍是 .githooks/pre-commit。

import { classifyCommand } from './command-guard-rules.mjs';
import { detectProtocol, readStdinJson } from './hook-common.mjs';

function main() {
  const input = readStdinJson();
  // 目前只适配 Claude Code 的 PreToolUse 协议；其他调用方直接放行
  if (!input || detectProtocol(input) !== 'claude') return;
  if (String(process.env.UE4_COLLAB_GUARD || '').toLowerCase() === 'off') return;

  const command = input.tool_input && input.tool_input.command;
  const verdict = classifyCommand(command);
  if (!verdict) return;

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: verdict.decision,
        permissionDecisionReason: `[ue4-collab] ${verdict.reason}`,
      },
    })
  );
}

try {
  main();
} catch {
  // fail-open：不输出即视为不干预
}
