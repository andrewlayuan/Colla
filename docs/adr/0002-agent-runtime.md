# ADR-0002：Agent 运行时选型（DeepSeek Harness / CrewAI / Hermes 等）

- 状态：proposed（三期落地前复核）
- 日期：2026-11-27

## 问题

三期要做岗位 Bot（分诊 / 执行 / 验证），需要一个能跑「多步工具调用 + 沙箱 + 会话」的运行时。
候选被提到：DeepSeek Harness（dsh）、Hermes agent、CrewAI 一类。选择 dsh 是否更好？

## 先分清两类东西

这决定了比较是否成立：

1. **Agent Harness（智能体运行壳）**：Agent 循环 + 工具执行 + 沙箱 + 会话持久化 + 权限/审批 + 模型网关。
   典型：Claude Code、Codex CLI、OpenHands、DeepSeek Harness。
2. **Agent 编排框架（framework）**：给你角色/任务/图的抽象，工具执行、沙箱、权限、审计要自己补。
   典型：CrewAI、LangGraph、AutoGen、OpenAI Agents SDK、Mastra、Pydantic AI。

我们的真实需求 80% 落在第 1 类：沙箱里跑命令、改代码、提交 PR，还要有审批与审计。
CrewAI 解决的是「多个角色怎么协作」，不解决「谁敢让它 `rm -rf`」「谁批准了这次写操作」。

## 本地可核实的事实（2026-11-27）

在 `/opt/deepseek-harness` 与 npm registry 上直接核对：

- `@deepseek-ai/dsh` dist-tags：`latest 0.2.2-rc.5`、`alpha 0.2.3-alpha.2`
- 许可证 MIT；`engines.node ^22.19 || >=24`；monorepo 形态，插件化（Cordis）
- 仓库自带 `packages/{sandbox,mcp,subagent,session,credentials,guard,hooks,code-runtime,e2b,acp,workflow,jobs,lsp}` —— 沙箱、MCP、子 Agent、会话、凭据隔离都有现成模块
- README 明确写着 **developer preview，"THERE WILL BE COMPATIBILITY-BREAKING CHANGES"**

CrewAI / LangGraph / OpenHands 等的最新版本与接口，本轮未联网核对，结论基于既往认知，落地前必须复核。

**关于 "Hermes agent"**：这个名字有歧义（Nous Research 的 Hermes 是模型家族；另有若干同名 agent 项目）。
在没有确定具体仓库与版本前，不把它写进架构——否则等于把一个未知数放到执行链路上。

## 决策

1. **一期 / 二期不引入任何 Agent 运行时。** 先把上下文（Wiki、仓库地图、ADR）和权限、审计做对。
   Agent 只以只读 MCP 客户端出现，收益已经拿到。
2. **三期引入薄适配层**：平台侧定义 `AgentRuntime` 契约（输入：任务 + 上下文快照 + 权限档位 + 超时；
   输出：事件流 + 产物 + 退出条件），dsh 作为默认实现，跑在**进程外 Docker 沙箱**里，
   只通过平台 API 回写结果（不直接持有 Gitee 高权限 Token）。
3. **三角色编排由平台自己做**（Router → 隔离 Worker），不把编排权交给框架的多 Agent 抽象。
   CrewAI / LangGraph 可以作为单个 Worker 的内部实现，替换成本被适配层挡住。
4. **锁定精确版本 + 契约测试**：同一套 `AgentRuntime` 测试用例要能在 dsh、mock、以及未来的备选实现上跑通。
   dsh 是 alpha，升级必须先过契约测试。

## 为什么 dsh 排第一（但仍需验证）

| 维度              | dsh                                   | CrewAI / LangGraph | 说明                             |
| ----------------- | ------------------------------------- | ------------------ | -------------------------------- |
| 语言与栈          | TS，pnpm monorepo                     | Python             | 与本仓同语言，复用类型与测试设施 |
| 沙箱 / 工具执行   | 自带 `sandbox`、`code-runtime`、`e2b` | 需自建             | 这是最贵、最容易出安全事故的一块 |
| 会话 / 上下文压缩 | 自带 `session`、`compaction`          | 需自建             | 长任务必需                       |
| MCP               | 一等公民                              | 需插件             | 我们已经有 MCP Server            |
| 许可证            | MIT                                   | MIT（多数）        | 都可接受                         |
| 成熟度            | developer preview，接口会变           | 迭代较久、生态大   | **最大风险项**                   |
| 中文/本地模型     | 国产模型适配好                        | 中性               | 若用 DeepSeek/GLM 更顺           |

## 风险与缓解

- **接口漂移**：精确锁版本 + 适配层 + 契约测试；升级作为独立 PR。
- **运行时信任边界**：沙箱默认断网、只挂载任务目录、以非 root 运行；`sandbox` 的默认策略要逐条复核（不沿用默认值）。
- **供应商锁定**：平台不 import dsh 的类型到业务层；只依赖 `AgentRuntime` 接口。
- **数据外流**：统一模型网关，按空间配置「允许发给模型的字段」；受限页面默认不进入上下文。
- **许可证传染**：dsh 是 MIT，作为独立进程调用也不构成派生作品；CrewAI 同为 MIT，但需检查其依赖（部分工具包 Apache-2.0）。

## 待办（三期启动时）

- [ ] 复核 dsh 最新 release 与其 `sandbox` / `credentials` / `guard` 的默认安全策略
- [ ] 确认 "Hermes agent" 具体指向，若为活跃项目则纳入 PoC 对比
- [ ] 用同一份任务（修一个真实 bug + 跑测试）横评 dsh / OpenHands / CrewAI
- [ ] 定义 `AgentRuntime` 契约与契约测试骨架
