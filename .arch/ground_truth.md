<!-- arch-grower：本文件由 .arch/records.json 生成，请勿手改；用 arch verify / open / rescope / legacy 等命令维护 -->
# 已验证现实事实与硬约束 (Ground Truth)

## 作用域 · global

- [GT-01] 技术栈确定为 TypeScript (Node.js ESM) + Ink，运行环境面向 Windows 终端优先兼容 -> 架构约束：所有节点均以 TypeScript 实现；Core 引擎禁止直接操作 stdout/stdin，必须通过强类型 AgentEventStream 与 Ink TUI 解耦并保留 Headless 模式
  - 日期：2026-12-03

## 作用域 · final_output

- [GT-02] Windows 终端真机实测通过：修复了中文 ConPTY 环境下 Unicode borderStyle 折行重影与 PowerShell GBK 乱码，验证了流式输出、动态 Spinner、/model /mode /effort 选择器与 @文件/文件夹补全 -> 架构约束：Windows 中文终端下 Ink UI 禁止使用 Unicode borderStyle 边框，必须使用纯 ASCII 分隔线与 safeWidth=columns-2 防止 CJK 宽字符折行漂移
  - 来源：待办项 OI-01 · 日期：2026-12-03
