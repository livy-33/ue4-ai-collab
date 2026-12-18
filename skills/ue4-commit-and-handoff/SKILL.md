---
name: ue4-commit-and-handoff
description: >-
  UE4 团队规范提交、版本变更单与诚实交接报告工作流。用户要求 git commit、推送分支、整理发策划/测试群变更列表，
  或输出跨机器/阶段性交付验收报告时使用。
---

# UE4 提交审计、版本变更列表与诚实交接

本技能确保团队中每位成员与每款 AI 工具产出的 Git 提交记录、测试群变更单和跨机交接报告结构统一、无脏文件污染且诚实标注验证边界。

## 执行步骤

### 1. 提交前卫生自检（严禁 `git add .`）
1. 运行 `git status --short`、`git diff --stat` 与 `git lfs status`。
2. 核对是否混入非本次任务的既有未提交修改；仅按明确路径执行 `git add -- <files...>`。
3. 核查暂存区（`git diff --cached --name-only`）确认：
   - 不含 `Saved/`、`Intermediate/`、根级 `Binaries/`、`*.pak`/`*.apk`/`*.ipa`/`*.psd`/`*.keystore`/`.env`；
   - 不含未授权目录的 `*.uexp`/`*.ubulk`；
   - 若项目启用了覆盖层目录，`.uasset`/`.uexp` 成对暂存且对应 `Content/` 源资产同步；
   - 所有受 LFS 跟踪的二进制资产已命中 `filter: lfs` 且非未拉取文本指针；
   - 修改了 `AGENTS.md` 或 `.agents/rules/*.md` 时，文件体积均 `<= 24,000` 字节。
4. 核对 `.githooks` 已启用（`git config --local --get core.hooksPath` 应为 `.githooks`）；常规提交严禁附加 `--no-verify`。

### 2. 核实任务编号并生成标准 Commit Message
1. 读取 `.agents/rules/troubleshooting-and-handoff.md` 第 3 节与 `ue4-collab.config.json`。
2. 若本轮未直接提供任务 ID 且项目配置了 `delivery.taskDocDir`，先检索近期任务清单确认真实编号；找不到才标为 `[额外任务]`，目录不可访问须显式声明，**严禁编造任务 ID**。
3. 按模板组织提交说明：
   - 首行：`<type>(<scope>): <一句话中文总述>`
   - 正文：`本次完成任务列表：` + 逐条 `序号. [任务<ID>|额外任务] <一句话说明>`
   - 尾注：`验证状态：<已完成项；未执行项>`
4. 在 Windows PowerShell 中，将提交说明写入无 BOM UTF-8 临时文件后执行 `git commit -F <tmpMsg>` 并删除临时文件，防止多行中文乱码。

### 3. 交付播报与诚实交接报告
1. 若本次交付包含安装包（APK/IPA）或热更增量 `.pak`，在回复末尾主动附带独立 `text` 代码块格式的「发策划/测试群版本变更列表」。
2. 涉及跨机交接或阶段性交付时，完整列出：仓库路径与 Commit、引擎/工具链版本、产物 SHA-256、签名证书指纹（不含私钥/口令）、已完成验收项与未执行项。
