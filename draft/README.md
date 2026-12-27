# pidive 设计笔记

接手工作先看[当前交接](handoff.md)。主题页保存当前判断和反例，调研记录保留证据边界。从[分支模拟实验](research/branch-stream.md)到[纯视觉桌面试用](research/desktop-vision.md)，分别记录可复现的结果和待验证的判断。

## 按主题查

<!-- topics:start -->

| 分组 | 主题 | 何时读 |
| --- | --- | --- |
| 架构 | [连续视觉输入与低延迟动作](topics/streaming.md) | 选择新帧进入推理的时机、处理晚到动作或比较首 token 延迟时读 |

<!-- topics:end -->

## 按时间查

- [2026 年 12 月](timeline/2026-12.md) · 持续输入、推理中断和并发请求

## 维护方法

在 `topics/` 原地更新取舍。新增主题沿用现有页的 YAML 头，`group` 用于分组，`summary` 写明何时读，`applies_to` 列出仓库相对路径，可指向本地 fork 的子目录。重要变化在当月时间线写明原因并链接主题，新月份手动加到本页。调研材料放在 `research/`。交接页只留影响下一步的事项。

在仓库根目录运行以下命令，无需安装项目依赖。

- `bun run draft affected repos/pi/packages/agent/src/agent-loop.ts` 按路径查主题。
- `bun run draft index` 更新上面的主题表。
- `bun run draft check` 检查元数据、索引和本仓库笔记中的相对文件链接。
