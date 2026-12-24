---
trigger: model_decision
description: 本机开发路径快照、工具链核验基线、本地部署例外与新机器迁移初始化清单模板（复制为 local-environment.md 按单机维护，严禁跨机盲抄路径）
---

# 本机开发环境快照与迁移基线模板

> **使用方式**：将本文件复制为 `.agents/rules/local-environment.md`（建议将 `local-environment.md` 加入 `.gitignore`，或在团队中按机器标识分文件保存），如实记录**当前单机**已核验的路径、版本和签名指纹。路径与进程状态均为有日期的快照，**不得把甲机路径直接当作乙机默认配置**。

## 1. 任务路线选择

| 场景 | 执行顺序 | 证据边界 |
| --- | --- | --- |
| 本机日常开发 | 核对工作区路径与 `git status` → 确认 `.githooks` 已启用 → 校验现用引擎/UBT/工具链 → 按变更范围增量构建 | 已打补丁引擎不重复打补丁；未改 UBT 源码时不重复重建 UBT |
| 复现历史基包重打包 | 固定基包 SHA-256、源码 commit、缓存与签名输入再执行 | 不可表述为“干净机器全量 Cook/构建成功” |
| 新机器 / 迁移验收 | 准备独立可写引擎 → 应用补丁并核验哈希 → 重建 UBT → 编宿主编辑器 → 固定依赖 → Build/Cook/Stage/Package → 真机验收 | 不复用旧 `Intermediate` 或历史基包来证明全新构建成功 |

## 2. 本机路径与工具链核对表（最后核验日期：`YYYY-MM-DD`）

| 项目 | 本机真实值（请替换为当前机器实测值） |
| --- | --- |
| 项目仓库绝对路径 | `<e.g. E:/Projects/{{PROJECT_NAME}}>` |
| 专用兼容引擎根目录 | `<e.g. D:/UE4Compat>`（核对 `Engine/Build/Build.version`） |
| Win64 编译器工具链 | `<e.g. C:/Program Files (x86)/Microsoft Visual Studio/2017/BuildTools>` |
| Windows SDK | `<e.g. 10.0.19041.0>` |
| Android SDK / NDK | `<SDK_DIR>` / `<NDK_DIR>`（记录 Target SDK、Build-Tools 与 NDK 版本） |
| JDK / Gradle / AGP | `<JDK_DIR>` / `<GRADLE_DIR>` / `<AGP_VER>` |
| AI 协作脚本解释器（可选） | `<如 Windows 使用 PowerShell 7，记录 pwsh.exe 路径；复现时显式带 -NoLogo -NoProfile，不擅自改写仓库既有 .cmd 启动器>` |
| 固定 UBT 配置目录 | `Saved/CompatibilityBuild/shared-ue-user`（建议在 `BuildConfiguration.xml` 配置 `<bUseAdaptiveUnityBuild>false</bUseAdaptiveUnityBuild>`） |
| 固定持久化临时目录（`TEMP`/`TMP`/`TMPDIR`） | `Saved/CompatibilityBuild/shared-tmp`（防 AI 宿主清理临时目录导致 `Makefile.ubt` 报 `D8050`/`C1083`） |
| 本机默认环境变量陷阱 | `<如有旧 JAVA_HOME / GRADLE_HOME 冲突请记录在此>` |

## 3. 本机已核验的引擎补丁与本地例外

- 标准补丁检查脚本：`<如有兼容补丁脚本路径，如 Tools/Compatibility/Apply-EngineCompatibility.ps1>`
- 现用 `UnrealBuildTool.exe` SHA-256：`<记录重建后的哈希与日期>`
- 本地部署例外（如有，如离线 Gradle Wrapper ZIP URI）：
  - 必须逐文件列出例外原因、ZIP/文件 SHA-256，**禁止通过关闭哈希校验或放开白名单让检查变绿**。

## 4. 团队统一测试签名材料（严禁入 Git 仓库）

| 项目 | 核验值（仅记录路径与公钥指纹，严禁记录口令/私钥内容） |
| --- | --- |
| 仓库外 Keystore / 签名身份路径 | `<e.g. D:/Secrets/{{PROJECT_NAME}}-team-debug.keystore>` |
| Keystore 别名 / 类型 | `<e.g. androiddebugkey / PKCS12>` |
| 证书 SHA-256 指纹 | `<团队统一测试证书 SHA-256>` |
| 防误用本机默认密钥提醒 | `<列出本机 ~/.android/debug.keystore 等非团队密钥指纹，防止误签导致无法覆盖安装>` |

## 5. 新机器迁移标准自检顺序

1. 克隆目标提交并执行 `git lfs pull` / `git lfs fsck`，确认二进制资产非 LFS 文本指针；
2. 安装仓库 `.githooks`（Windows 运行 `Install-GitHooks.ps1`，macOS/Linux 运行 `install-githooks.sh`）；
3. 准备可写专用引擎副本，应用必需引擎补丁并核验文件哈希、重建 UBT；
4. 先编通并直接启动宿主编辑器，核对日志实际项目路径与模块加载；
5. 再按目标平台规则执行移动/主机端 Build、Cook、Stage、Package 与签名验证；
6. 交接时如实记录未执行阶段（不从其他机器或旧提交继承成功结论）。
