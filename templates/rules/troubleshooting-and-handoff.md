---
trigger: model_decision
description: UE4 跨机器构建/迁移故障排查对照表、模拟器转译层闪退防误判、诚实验证与交接报告边界、统一 Git Commit 完成任务列表模板与发策划/测试群版本变更列表模板
---

# 故障排查、交接验收边界与统一提交/播报模板

## 1. UE4 大型项目跨机排错速查表

| 典型症状 | 根因定位与标准处置 |
| --- | --- |
| 换用/误用另一份同版本引擎后报错且旧缓存消失 | UBT 在发现引擎路径变化时会清空旧 `PCH`/`.obj`；编译前必先校验 `Intermediate/Build/.../*.uhtmanifest` 的 `RootLocalPath` 与补丁状态（不能只看检查脚本退出码为 0） |
| `git commit` 清空工作区后触发几十个 `Module.*.cpp` 合并块重编 | UBT 默认自适应 Unity 会随 `git status` 动态踢出/并回 `.cpp`；在共享 `BuildConfiguration.xml` 中配置 `<bUseAdaptiveUnityBuild>false</bUseAdaptiveUnityBuild>` 关闭自适应洗牌 |
| 重启 AI 宿主或切换终端后增量编译报 `cl.exe D8050` / `C1083` | `Makefile.ubt` 缓存了已失效的宿主临时 `TMP` 路径；调用 UBT 前在同一进程显式将 `TEMP`/`TMP`/`TMPDIR` 固定到仓库内持久化目录（如 `Saved/CompatibilityBuild/shared-tmp`） |
| 编辑器内运行现象与 Git 最新提交不一致 | 核对运行中 `UE4Editor` 进程命令行里的 `.uproject` 绝对路径与日志路径，排除打开了历史副本目录；严禁强杀正在编辑的进程 |
| 资产加载报损坏、或 macOS/Linux 报缺文件 | 先运行 `git lfs pull` 与 `git lfs fsck` 排除未拉取的文本指针；检查 Windows 历史文件大小写冲突与 include/资源路径大小写 |
| `copy` / UHT / `aapt` / `rungradle.bat` 报路径异常 | 将引擎、仓库、SDK、缓存迁至无空格、无中文的短 ASCII 本地路径；Windows `rungradle.bat` 使用 `subst` 盘符时勿强删用户已有盘符映射 |
| 改了引擎 UBT `.cs` 源码但行为无变化 | 修改 `.cs` 不会自动更新 `UnrealBuildTool.exe`，须重新编译 UBT 并验证输出路径与哈希；检查是否误调了 Launcher 原版引擎 |
| `cl.exe` / Clang / 链接 / Gradle 随机被杀 | 多为内存/提交内存耗尽导致 OOM，分别调低 UBT `MaxProcessorCount`（16GB 机建议 2–3）与 Gradle workers/heap；勿误判为源码错误，勿盲目清 `Intermediate` |
| Windows PIE 写文件正常，Android 11+ 真机/模拟器报错 | `targetSdkVersion >= 30` 分区存储拒绝写入公共外部目录 `/storage/emulated/0/UE4Game/...`；运行时持久化统一改用应用专属沙盒路径封装，禁直接用 `ProjectSavedDir()` |
| Android 32 位包在 x86 模拟器（如高版本 Houdini）随机 `SIGSEGV` | 先核对崩溃报告 ABI 与调用栈：若为 `ABI: 'x86'` 且落点在模拟器转译层桥接库（如 `libtcb.so`）而非 `libUE4.so`，先换 ARM 真机或对照模拟器交叉验证，切勿盲改渲染/业务代码碰运气 |
| 构建前后出现意外的 Git 变动文件 | 检查 `.uproject` 的 `PreBuildSteps`（按宿主平台触发）、自动下载插件或版本脚本；先保留用户差异，严禁全仓 `reset`/`clean` |
| 新机器打出的测试包无法覆盖安装旧测试包 | 核对 `apksigner verify --print-certs` 证书指纹是否与团队统一 Debug Keystore 一致；绝不擅自卸载用户设备旧包 |

---

## 2. 诚实验证与交接报告边界

每次构建、迁移或重要交付的交接汇报，必须如实分列**已完成项**与**未执行项**，严禁跨阶段继承结论（例如：不能用“Win64 Editor 编译成功”证明“独立游戏包通过”，不能用“历史基包重打包”冒充“干净机器全量 Cook”，不能用“静态语法检查”冒充“真机运行”）：

- **基础环境信息**：仓库路径、分支、`HEAD` Commit、未提交差异范围；宿主 OS/架构；引擎 `Build.version` 与补丁/UBT 状态；编译器/SDK/NDK/JDK/Gradle/Xcode 版本；
- **执行与产物证据**：实际执行命令、退出码、日志路径；最终交付物路径、精确字节数、SHA-256、签名证书指纹（**不含私钥/口令**）；
- **明确未验证范围**：如未全量重新 Cook、未在第二台机器从零复现、未真机安装/冷启动/登录/热更验收等，逐项显式写明。

---

## 3. 统一 Git Commit 提交注释模板（完成任务列表格式）

每次执行 `git commit` 或拟定推送备注时，统一使用以下结构（便于团队从 `git log` 直观核对进度并直接汇总发包变更单）：

```text
<type>(<scope>): <一句话中文总述，建议不超过 50 汉字>

本次完成任务列表：
1. [任务<ID>] <用策划与开发都易懂的一句话说明功能、修复或资源变更>
2. [任务<ID>] <一句话说明改动效果（必要技术锚点放句末括号）>
3. [额外任务] <无任务ID的额外修复、工具/规范优化或顺带改动>

验证状态：<已完成的静态核对/编译/Cook/校验项；未执行的构建/真机验证项显式写明>
```

### 编写约束
1. **常用 `type`**：`feat`（新功能）、`fix`（缺陷修复）、`art`（美术/贴图/蓝图资源）、`data`（策划表/文案同步）、`docs`（文档/AI 规范）、`refactor`（重构）、`chore`（构建/脚本/配置）。
2. **任务 ID 核实与 `[额外任务]` 判定**：
   - 若用户当轮已提供任务 ID，直接使用 `[任务<ID>]`；
   - 若 `ue4-collab.config.json` 中配置了 `delivery.taskDocDir`（外部任务单目录）且本轮未给出 ID，须先检索近期任务清单确认是否存在匹配任务，**确认找不到对应任务后才可标为 `[额外任务]`**；若目录不可访问须显式注明“未核验外部任务单”，严禁编造任务 ID；
   - 若项目未配置外部任务单目录且无明确任务编号，可统一标为 `[额外任务]` 或使用团队约定工单号（如 `[JIRA-123]`）。
3. **多行 UTF-8 安全提交（Windows PowerShell 5.1）**：优先以无 BOM UTF-8 写入临时文件执行 `git commit -F <msgFile>`（提交后删除临时文件），避免命令行中文乱码或引号转义异常；禁止 `--no-verify` 绕过 `.githooks`。

---

## 4. 交付测试包 / 热更 Pak 后的「发策划/测试群版本变更列表」模板

凡完成**交付安装包（APK/IPA）打包上传**或**热更增量 `.pak` 生成**后，回复末尾主动附带一段独立 `text` 代码块，供开发直接复制发群验收（每条浓缩为面向策划/玩家视角的一句话，不堆砌底层类/变量名，与技术验收明细分开呈现）：

```text
【客户端版本更新通知 - dev<YYMMDDHHmm> (<ARM64|ARMv7|iOS>)】
安装包：<分发路径或最终安装包文件名>
热更包：<增量热更 .pak 文件名（无资源变动可写：无新增热更资源）>

本次版本变更列表：
1. [任务<ID>] <用策划易懂的一句话描述该任务改动效果。>
2. [额外任务] <用策划易懂的一句话描述无任务ID的额外改动效果。>
```

> 仅交付热更增量 Pak 时，头部简化为：
>
> ```text
> 【客户端热更资源更新通知 - <YYMMDDNN> (<渠道，如 Android google / iOS apple>)】
> 热更包：<增量热更 .pak 文件名>
>
> 本次热更变更列表：
> 1. [任务<ID>] <一句话描述改动效果。>
> 2. [额外任务] <一句话描述改动效果。>
> ```
