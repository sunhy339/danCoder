<!-- arch-grower：本文件由 .arch/records.json 生成，请勿手改；用 arch verify / open / rescope / legacy 等命令维护 -->
# 待办项 (Open Items)

## 未关闭

暂无。

## 已解决

- [OI-01] 在 Windows 终端实测 npm run dev 交互式 Ink TUI（验证流式渲染、内联权限审批 Y/A/N、Esc 中断、/compact、/context 与运行中 Steer 排队）
  - 作用域：final_output · 解决：2026-12-03
  - 结论：Windows 终端真机实测通过：修复了中文 ConPTY 环境下 Unicode borderStyle 折行重影与 PowerShell GBK 乱码，验证了流式输出、动态 Spinner、/model /mode /effort 选择器与 @文件/文件夹补全
