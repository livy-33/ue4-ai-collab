# 既有 UE4 大型项目渐进式接入指南

对于已经开发数月甚至数年的大型 UE4 项目（可能已有定制引擎补丁、历史批处理脚本、多平台打包流程和现有团队习惯），建议分 **4 个阶段** 平滑接入本规范，无需一次性重写历史构建体系。

## 阶段 1：最小防冲突落地（第 1 天，零侵入业务代码）

1. 使用 CLI 向目标仓库注入规范骨架与 Git 门禁：
   ```bash
   node ./bin/ue4-collab.mjs init \
     --target "<你的UE4项目路径>" \
     --name "<项目名称>" \
     --ue "<引擎版本，如 4.27.2 或 4.18.3>" \
     --tools all \
     --with-githooks \
     --with-agent-hooks
   ```
2. 审阅生成的 `ue4-collab.config.json`，根据项目实际情况填写：
   - 主模块名、编辑器目标名（如 `MyGameEditor`）；
   - `uhtmanifest` 路径与主编辑器 DLL 名（供 `check-deferred-build.mjs` 精确对比时间戳）；
   - 如项目存在内置覆盖层（如 `Packaging/CurrentOverlay`），填写受控路径与允许的子目录白名单；若无覆盖层可保持数组为空；
   - 是否存在外部策划任务单目录（如无则留空，提交时由用户提供任务 ID 或使用常规 Conventional Commits）。
3. 团队成员各自运行一次 `.githooks` 安装脚本（Windows 运行 `Install-GitHooks.ps1`，macOS/Linux 运行 `install-githooks.sh`），立刻止血 `Saved/`、Cook 产物、凭据与 Git LFS 指针事故。

## 阶段 2：固化本机与共享环境边界（第 2–3 天）

1. 复制 `.agents/rules/local-environment.template.md` 为 `.agents/rules/local-environment.md`（建议将该文件加入 `.gitignore`，避免提交个人机器路径），记录本机真实引擎路径、VS/Xcode/NDK/JDK/Gradle 版本、外置签名证书指纹与已知本地例外。
2. 盘点现有“隐形坑”并补充到对应 `.agents/rules/*.md` 的项目定制区：
   - 是否有定制引擎补丁？如有，把补丁清单、SHA-256 校验脚本与 UBT 重建命令记录到 `build-win64.md` / `build-android.md` / `build-ios.md`；
   - `.uproject` 是否有 `PreBuildSteps`（特别是会覆盖 `*.Build.cs` 的模板复制脚本）？务必在 `AGENTS.md` 与 `build-*.md` 中显式标明，防止 AI 只改了最终文件被下次构建覆盖；
   - 是否有仅历史参考、不可直接执行的旧 Jenkins/FTP/本地路径脚本？将其归档或标注为“历史参考，禁止直接运行”。

## 阶段 3：启用多会话协作与热更/交付标准（第 1 周）

1. 团队约定多 AI 会话并行开发同一工作区时的协作纪律（详见 `multi-session-collab.md`）：
   - 改 C++ 默认不自动触发 UBT，汇总确认后复用固定 4 项参数统一增量编译；
   - 严禁在存在运行中 `UE4Editor.exe` 时强杀进程或覆盖被锁定的 `.uasset`；
   - 严禁 `git add .`，必须按路径精确暂存。
2. 若项目有移动端热更 Pak / 策划表同步：在 `assets-hotfix-pak.md` 与 `data-table-sync.md` 中填入本项目的 Pak 命名正则、优先级计算逻辑、CDN 渠道目录与校验脚本。

## 阶段 4：持续治理与体检（长期）

- 每次修订规则文档后运行 `ue4-collab doctor --target "<项目路径>"`，确保：
  - `AGENTS.md` < 12 KB、每份 `.agents/rules/*.md` < 20 KB（绝不触碰 24 KB 截断线）；
  - `CLAUDE.md` / Cursor / Copilot 桥接有效且未漂移；
  - `.githooks/*` 保持 LF 换行与可执行权限，且 4 个 LFS 转发钩子齐全。
- 发现新的跨平台/引擎/真机深坑（含“已验证无效的尝试”），第一时间沉淀到对应规则文档，让全团队所有 AI 工具永久避坑。
