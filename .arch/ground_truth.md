<!-- arch-grower：本文件由 .arch/records.json 生成，请勿手改；用 arch verify / open / rescope / legacy 等命令维护 -->
# 已验证现实事实与硬约束 (Ground Truth)

## 作用域 · global

- [GT-01] 技术栈确定为 TypeScript (Node.js ESM) + Ink，运行环境面向 Windows 终端优先兼容 -> 架构约束：所有节点均以 TypeScript 实现；Core 引擎禁止直接操作 stdout/stdin，必须通过强类型 AgentEventStream 与 Ink TUI 解耦并保留 Headless 模式
  - 日期：2026-12-03
