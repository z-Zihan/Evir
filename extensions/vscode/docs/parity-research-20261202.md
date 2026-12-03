# Evir VS Code 扩展 — 功能对齐调研（2026-12-02）

目标：搞清楚 ①桌面版 Evir 有、扩展没有的功能；②同类产品（Cline / Continue / VS Code 内置 Agent）在 VS Code 里给了哪些设置；③哪些该做、怎么排。

## 一、桌面版 vs 扩展：功能差距表

| 桌面版功能                                                            | 核心代码位置                                         | 宿主依赖            | 扩展现状（0.8.2）                   | 本版（0.9.0）                                                     | 以后                                    |
| --------------------------------------------------------------------- | ---------------------------------------------------- | ------------------- | ----------------------------------- | ----------------------------------------------------------------- | --------------------------------------- |
| 模式 Ask / Agent / **Plan** / Goal                                    | `agent-loop.ts`、`MODE_TOOL_RISK_LIMITS` plan=L1     | 无                  | 只有 Ask / Agent                    | ✅ **Plan 模式**（只读工具 + 计划型提示）                         | Goal 模式（需 run 状态机）              |
| 细粒度权限（profile ask/workspace/full + 风险门）                     | `security/permission-profiles.ts`、`command-risk.ts` | 无                  | 三档粗粒度                          | ✅ **自动批准矩阵**（改文件 / 安全命令 / 全部命令）               | —                                       |
| Rules / 自定义指令（Personalization: user/persona/soul/instructions） | `core/personalization`                               | 无（结构化存储）    | 无                                  | ✅ **Rules**（`.evir/rules.md` + `evir.rules`）                   | Persona / 灵魂文档编辑 UI               |
| Skills（35 个内置 + 路由）                                            | `core/skills/*`、`skills/builtin/`                   | `import.meta.glob`  | 无                                  | ✅ **Skills**（内置 + 项目 + 用户目录，触发词路由，开关）         | —                                       |
| MCP 服务器（stdio / streamable-http）                                 | `core/mcp/*`                                         | stdio 走 Tauri 命令 | 无                                  | ✅ **MCP**（Node stdio transport + HTTP，设置页管理，工具进审批） | —                                       |
| 记忆（Memory：记录 + 检索注入）                                       | `core/memory/*`                                      | 无                  | 无                                  | ❌                                                                | 候选（纯 TS，需要存储 + 注入点）        |
| 用量统计（Usage：token 记录/汇总）                                    | `core/usage/*`                                       | 无                  | 无                                  | ❌                                                                | 候选（adapter 已 yield usage 事件）     |
| 快捷键（Shortcuts）                                                   | `core/shortcuts/*`                                   | 无                  | 只有 VS Code 命令（用户可自己绑键） | ❌                                                                | 低优先：VS Code 原生 keybindings 已覆盖 |
| 知识库（Knowledge：索引/检索）                                        | `core/knowledge/*`                                   | 1 个文件依赖 Tauri  | 无                                  | ❌                                                                | 低优先：VS Code 有内置 @workspace       |
| 浏览器 / Canvas / Computer-use 工具                                   | `tools/builtin/browser                               | canvas              | computer`                           | 全 Tauri                                                          | 无                                      | ❌  | 不做（宿主能力，VS Code 里没有对应物） |
| 后台任务（background tasks）                                          | `tools/builtin/background-task-tools`                | Tauri               | 无                                  | ❌                                                                | 低优先                                  |
| 多项目 / 工作区切换                                                   | `features/projects`                                  | 桌面概念            | 无                                  | ❌                                                                | 不做（VS Code 工作区本身就是）          |
| 对话分支 / 导出 / 导入 / 压缩                                         | `features/chat/branch-conversation` 等               | 无                  | 无                                  | ❌                                                                | 候选（导出 Markdown 很实用）            |
| 诊断包 / 日志页                                                       | `DiagnosticsSettings.tsx`                            | 部分                | 反馈里带诊断                        | ❌                                                                | 候选                                    |

**结论**：桌面版功能里，**能在 VS Code 里成立的**，0.9.0 补齐了 5 块（Plan、自动批准、Rules、Skills、MCP）。剩下「记忆」「用量」「对话导出」是纯 TS，下一步可做；「浏览器 / Canvas / 项目管理」是桌面宿主能力，VS Code 没有对应物，不做。

## 二、同类产品在 VS Code 里给什么

### Cline（[Auto Approve 文档](https://docs.cline.bot/features/auto-approve)）

按**动作类别**逐项自动批准，这是行业默认做法：

- 读项目文件 / 读全部文件（工作区外）
- 改项目文件 / 改全部文件
- 执行安全命令 / 执行全部命令（命令按风险分类器标 safe / requires-approval）
- 浏览器、MCP
- YOLO 模式 = 全开
- 推荐默认：读开、其余关；开了改就要配 Checkpoints（回滚）

→ 扩展 0.9.0 的自动批准矩阵对齐这个模型（改文件 / 安全命令 / 全部命令），读永远不问；回滚靠快照（已有「撤销上次修改」）。

### Continue（[config.yaml 参考](https://docs.continue.dev/reference)）

一个 YAML 把所有可配项集中：

- `models`：roles（chat/edit/apply/summarize/autocomplete）、capabilities、temperature / maxTokens / contextLength、requestOptions（timeout / proxy / headers / extraBody）
- `rules`：拼进 system 的规则，可引用远程包或本地文件
- `prompts`：`/` 斜杠命令
- `context`：`@` 引用的 context provider（file / code / diff / terminal / docs）
- `docs`：文档站索引
- `mcpServers`：command/args/env/cwd/url
- `data`：遥测

→ 扩展对齐：Rules ✅、MCP ✅；**缺**：每个 profile 的 requestOptions（超时 / 自定义 headers / 代理）、`/` 斜杠命令、`@` 上下文提供者（扩展已有 📎 附件和编辑器选区，但没有 `@diff` `@terminal`）。

### VS Code 内置 Agent（[设置参考](https://code.visualstudio.com/docs/agents/reference/ai-settings)）

`chat.tools.global.autoApprove`：default / autoApprove / autopilot 三档，外加逐工具批准。→ 和扩展原来的三档一样粗；0.9.0 的矩阵更细。

## 三、建议顺序（按「用户能感知的价值 ÷ 工作量」）

1. ✅ **本版 0.9.0**：Plan 模式、自动批准矩阵、Rules、Skills、MCP、设置页五个分区
2. **下一版**：
   - 每个 profile 的 requestOptions（超时 / 额外 headers / 代理）— Continue 有，企业内网用户需要
   - `/` 斜杠命令（新建、历史、模型、模式、设置）— 键盘流必备
   - 对话导出 Markdown
   - 用量统计（token / 估算费用）— adapter 已 yield usage
3. **再往后**：记忆（Memory）注入、对话分支、诊断页

## 四、本版验证

- `scripts/qa-parity.mjs`（真 GLM + 真 VS Code）：Plan 只读 / 自动批准 / Rules / Skills 路由 / MCP stdio 全链路
- `scripts/selftest-real.mjs` 29 项回归（en / zh / light）
- `scripts/visual-qa.mjs` ×3、`qa-shared-tools.mjs`
