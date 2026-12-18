@AGENTS.md

# Claude Code 补充入口（薄桥接，禁止复制正文）

- 上方 `@AGENTS.md` 为本项目的**唯一真源**规则，请严格遵循其中的全部 UE4 防冲突红线与按需路由表。
- 按任务类型主动读取 `.agents/rules/*.md` 对应详细规范；执行多步骤标准流程时使用 `.claude/skills/`（与 `.agents/skills/` 同步）中的对应技能。
- 若本仓库启用了 `.claude/settings.json` 中的 `Stop` 钩子，请配合「先改码、待确认再统一增量编译」工作流，勿在未获确认时自动调用 `UnrealBuildTool`。
