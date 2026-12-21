// ue4-collab 危险命令判定规则（零依赖、纯函数，供 guard-dangerous-commands.mjs 与单元测试使用）。
//
// 判定结果：
// - deny：AGENTS.md 红线明令禁止、且几乎没有合理用途的操作（git add . / --no-verify / 强杀编辑器）
// - ask ：可能合理但必须由用户本轮明确授权的操作（UBT/UAT 编译与 Cook、git reset --hard、git clean -f）
// - null：不干预
//
// 注意：这是防误操作的护栏，不是安全沙箱。命令经变量拼接、脚本文件间接调用等方式可以绕过，
// 最终兜底仍是 .githooks/pre-commit 与团队评审。

const SEGMENT_SEPARATORS = new Set(['&&', '||', ';', '|', '&', '\n']);
const ESCAPABLE = new Set([' ', '\t', "'", '"', '\\', '$', '`', '&', '|', ';', '<', '>', '(', ')']);
// 用于启动 UBT 等托管程序的运行器：mono UnrealBuildTool.exe / dotnet UnrealBuildTool.dll / cmd 的 call
const RUNNER_PROGRAMS = new Set(['mono', 'dotnet', 'call', 'start', 'start-process', 'invoke-expression', 'iex']);
const WRAPPER_PROGRAMS = new Set(['sudo', 'env', 'command', 'exec', 'time', 'nohup', 'nice']);
const SHELL_PROGRAMS = new Set(['bash', 'sh', 'zsh', 'cmd', 'powershell', 'pwsh']);
const KILL_PROGRAMS = new Set(['taskkill', 'pkill', 'killall', 'stop-process', 'spps', 'kill']);
const EDITOR_PROC_RE = /ue4editor|unrealeditor/i;
const GIT_VERIFY_SUBCOMMANDS = new Set(['commit', 'push', 'merge', 'rebase', 'cherry-pick', 'am', 'revert']);
// git commit 中需要携带取值的短选项字母（-m msg / -F file / -C commit / -c commit / -t template）
const COMMIT_VALUE_SHORT = new Set(['m', 'F', 'C', 'c', 't']);
const COMMIT_VALUE_LONG = new Set([
  '--message', '--file', '--reuse-message', '--reedit-message', '--template', '--author',
  '--date', '--cleanup', '--fixup', '--squash', '--trailer', '--pathspec-from-file',
]);
const GIT_GLOBAL_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']);

/**
 * 简易 shell 词法切分：识别单/双引号与反斜杠转义，并把 && || ; | & 换行 识别为命令分隔符。
 * 返回命令段数组，每段为参数数组。
 */
export function splitCommand(command) {
  const segments = [];
  let current = [];
  let token = '';
  let hasToken = false;
  let quote = null;

  const pushToken = () => {
    if (hasToken) current.push(token);
    token = '';
    hasToken = false;
  };
  const pushSegment = () => {
    pushToken();
    if (current.length > 0) segments.push(current);
    current = [];
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && '"\\$`'.includes(command[i + 1] || 'x')) {
        // 与 bash 一致：双引号内反斜杠只转义 " \ $ `，其余保留字面（Windows 路径安全）
        token += command[++i];
      } else {
        token += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === '\\' && command[i + 1] === '\n') {
      i++; // 行尾续行符
      continue;
    }
    // 仅在转义 shell 特殊字符时把反斜杠当转义符；
    // 其余情况按字面保留，兼容 PowerShell / cmd 的 Windows 路径（C:\UE\Engine\...）
    if (ch === '\\' && i + 1 < command.length && ESCAPABLE.has(command[i + 1])) {
      token += command[++i];
      hasToken = true;
      continue;
    }
    const two = command.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      pushSegment();
      i++;
      continue;
    }
    if (SEGMENT_SEPARATORS.has(ch)) {
      pushSegment();
      continue;
    }
    if (/\s/.test(ch)) {
      pushToken();
      continue;
    }
    token += ch;
    hasToken = true;
  }
  pushSegment();
  return segments;
}

/** 取可执行文件名并去掉路径与常见扩展名，统一小写。 */
function programName(token) {
  const base = token.split(/[\\/]/).pop() || '';
  return base.replace(/\.(exe|bat|cmd|sh|ps1|dll)$/i, '').toLowerCase();
}

/** 去掉前缀环境变量赋值（FOO=1）与 sudo/env 等包装命令。 */
function stripWrappers(argv) {
  let i = 0;
  while (i < argv.length) {
    const tok = argv[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      i++;
      continue;
    }
    if (WRAPPER_PROGRAMS.has(programName(tok))) {
      i++;
      continue;
    }
    break;
  }
  return argv.slice(i);
}

function parseGit(argv) {
  let i = 1;
  while (i < argv.length && argv[i].startsWith('-')) {
    const opt = argv[i];
    if (GIT_GLOBAL_VALUE_OPTS.has(opt)) {
      i += 2;
    } else {
      i += 1;
    }
  }
  return { sub: argv[i] || '', args: argv.slice(i + 1) };
}

function checkGitAdd(args) {
  let pathsOnly = false;
  for (const a of args) {
    // -- 只结束选项解析；后面的 . 等路径仍然会把整个工作区加入索引。
    if (a === '--') {
      pathsOnly = true;
      continue;
    }
    if (a === '.' || a === './' || a === '.\\' || a === ':/' || a === '*') return true;
    if (!pathsOnly && (a === '--all' || (/^-[a-zA-Z]+$/.test(a) && a.includes('A')))) return true;
  }
  return false;
}

function commitHasNoVerify(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') break;
    if (a === '--no-verify') return true;
    if (a.startsWith('--')) {
      if (COMMIT_VALUE_LONG.has(a)) i++;
      continue;
    }
    if (/^-[a-zA-Z]/.test(a)) {
      // 逐个字母扫描短选项簇：遇到取值选项即停止（簇内剩余部分或下一个参数是取值）
      const letters = a.slice(1);
      for (let k = 0; k < letters.length; k++) {
        const l = letters[k];
        if (l === 'n') return true;
        if (COMMIT_VALUE_SHORT.has(l)) {
          if (k === letters.length - 1) i++;
          break;
        }
      }
    }
  }
  return false;
}

function classifyGit(argv) {
  const { sub, args } = parseGit(argv);
  if ((sub === 'add' || sub === 'stage') && checkGitAdd(args)) {
    return {
      decision: 'deny',
      reason: '团队红线：禁止 `git add .` / `git add -A` 全量暂存，请按路径精确暂存本次任务涉及的文件（见 AGENTS.md 3.3）。',
    };
  }
  if (GIT_VERIFY_SUBCOMMANDS.has(sub)) {
    const noVerify = sub === 'commit' ? commitHasNoVerify(args) : args.includes('--no-verify');
    if (noVerify) {
      return {
        decision: 'deny',
        reason: '团队红线：常规提交禁止 `--no-verify` / `-n` 绕过 .githooks 机械门禁，请修复 pre-commit 报告的问题后再提交。',
      };
    }
  }
  const options = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
  if (sub === 'reset' && options.includes('--hard')) {
    return {
      decision: 'ask',
      reason: '`git reset --hard` 会丢弃工作区中他人/其他会话的未提交改动（AGENTS.md 3.3），需用户确认。',
    };
  }
  if (sub === 'clean' && options.some((a) => a === '--force' || /^-[a-zA-Z]*f/.test(a)) &&
      !options.some((a) => a === '--dry-run' || /^-[a-zA-Z]*n/.test(a))) {
    return {
      decision: 'ask',
      reason: '`git clean -f` 会删除未跟踪文件（可能包含他人未提交资产），需用户确认。',
    };
  }
  return null;
}

function classifyBuild(argv) {
  // 仅沿命令开头的运行器链查找可执行文件，避免 echo mono UnrealBuildTool 等误报。
  let i = 0;
  while (i < argv.length && RUNNER_PROGRAMS.has(programName(argv[i]))) i++;
  if (i < argv.length && SHELL_PROGRAMS.has(programName(argv[i]))) {
    i++;
    while (i < argv.length && argv[i].startsWith('-')) i++;
  }
  if (i === argv.length) return null;
  const prog = programName(argv[i]);
  const isBuildTool = ['unrealbuildtool', 'automationtool', 'runuat', 'runubt'].includes(prog) ||
    // 允许直接运行普通项目的 ./build.sh，但识别 UE 引擎目录下的 Build.sh 和裸 Build.bat。
    (prog === 'build' && (/(^|[\\/])batchfiles[\\/]/i.test(argv[i]) || /(^|[\\/])build\.bat$/i.test(argv[i])));
  const isCook =
    /^(ue4editor|unrealeditor)(-cmd)?$/.test(prog) && argv.some((a) => /^-run=cook/i.test(a));
  if (isBuildTool || isCook) {
    return {
      decision: 'ask',
      reason:
        '团队红线：禁止未经用户本轮明确授权自动启动 UBT/UAT 编译或 Cook（防多会话抢锁与参数漂移清空 PCH，见 AGENTS.md 3.1）。确认用户已授权后再批准。',
    };
  }
  return null;
}

function classifySegment(argv, depth) {
  argv = stripWrappers(argv);
  if (argv.length === 0) return null;
  const prog = programName(argv[0]);

  // bash -c "..." / cmd /c ... / powershell -Command ...：递归检查内层命令
  if (SHELL_PROGRAMS.has(prog) && depth < 3) {
    const flagIdx = argv.findIndex((a, idx) => idx > 0 && /^(-[a-z]*c|\/c|-command)$/i.test(a));
    if (flagIdx > 0 && flagIdx + 1 < argv.length) {
      const nested = argv.slice(flagIdx + 1);
      // cmd /c "C:\Program Files\...\Build.bat" 的首个参数已经去掉引号，重新分词会拆散路径。
      return classifyCommand(nested.join(' '), depth + 1) || (prog === 'cmd' ? classifyBuild(nested) : null);
    }
  }
  if (prog === 'git') return classifyGit(argv);
  return classifyBuild(argv);
}

function severity(r) {
  return r ? (r.decision === 'deny' ? 2 : 1) : 0;
}

/**
 * 对整条命令给出判定；多段命令取最严格的结果。
 */
export function classifyCommand(command, depth = 0) {
  if (typeof command !== 'string' || command.trim() === '') return null;
  const segments = splitCommand(command);
  let result = null;

  // 强杀编辑器：Get-Process UE4Editor | Stop-Process 这类管道写法需要在整条命令层面判断
  if (EDITOR_PROC_RE.test(command)) {
    const killsSomething = segments.some((seg) => {
      const argv = stripWrappers(seg);
      return argv.length > 0 && KILL_PROGRAMS.has(programName(argv[0]));
    });
    if (killsSomething) {
      result = {
        decision: 'deny',
        reason: '团队红线：严禁强杀正在运行的 UE4Editor（可能丢失他人未保存资产，见 AGENTS.md 3.2），请提醒用户自行保存并关闭编辑器。',
      };
    }
  }

  for (const seg of segments) {
    const r = classifySegment(seg, depth);
    if (severity(r) > severity(result)) result = r;
  }
  return result;
}
