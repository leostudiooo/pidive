# 并发回放交接

本轮完成离线调度实验。所有新增文件位于 `experiments/concurrency/`。Pi harness 由另一会话负责。本轮没有连接 Pi、访问凭据或桌面、调用推理服务、执行真实动作或操作 Git。

## 从仓库根目录复核

```sh
bun --no-env-file test ./experiments/concurrency/
bun --no-env-file build --target bun experiments/concurrency/run.ts > /dev/null
bun --no-env-file experiments/concurrency/run.ts | cmp - experiments/concurrency/results.tsv
bun --no-env-file experiments/concurrency/run.ts --scenario cue --limit 4 --against completed
bun --no-env-file experiments/concurrency/run.ts --scenario conflict --limit 4 --against trigger
bun --no-env-file experiments/concurrency/run.ts --scenario conflict --mode reserve --limit 4 --trial 2 --trace
```

Bun 1.4.4 下已跑通 17 项测试、1,004 次断言及 Bun 构建。全局 `tsc` 受环境文件权限限制未能启动，未独立完成静态类型检查。默认 [结果表](results.tsv) 有 200 组、35,025 次合成回放。完整口径、参数和局限见 [README](README.md)。单次追踪较大，按需生成。

| 入口 | 职责 |
| --- | --- |
| [scenes.ts](scenes.ts) | 场景、试次、按物理帧配对的随机延迟、计分真值 |
| [model.ts](model.ts) | 兼容现有 `Worker` 的逐 token 模拟器，及独立的现场校验函数 |
| [scheduler.ts](scheduler.ts) | 快照、策略投影、最新待发帧、槽位、取消、唯一提交点 |
| [experiment.ts](experiment.ts) | 虚拟时钟驱动、事件审计、分位数与失败分类 |
| [run.ts](run.ts) | TSV、JSON、追踪和配对比较 |
| [scheduler.test.ts](scheduler.test.ts)、[experiment.test.ts](experiment.test.ts) | 兼容性、因果边界、冲突回归、全部组合与结果复核 |

## 给 Pi 调度器的接口要求

沿用 [Worker 类型](../stream/branches.ts)，每次调用对应一个独立分支。当前调度器绑定 [VirtualClock](../replay/clock.ts) 和合成执行器，实际适配时要替换时间源、事件输入与执行器。

```ts
import type { Snapshot, Candidate } from '../stream/branches'

type Worker = (
  snapshot: Snapshot,
  delta: (text: string, newFact?: boolean) => void,
  finish: (candidate?: Candidate) => void,
  signal: AbortSignal,
) => void
```

1. **采集与版本。** 每帧提供严格递增的 `id`、单调采集时间、任务版本、窗口标识、控件版本 `revision` 和画面。只给影响动作的改变升控件版本。现场状态可在两帧之间更新，执行前独立读取。Pi 适配器需要把实验的字符串画面替换为授权输入。
2. **冻结与分叉。** 一次调用只消费一次不可变输入。保留 `Snapshot` 的 `id/frame/branches/commits`。实验的 `Frozen` 增加 `history`、帧元数据、分支状态、带时间的公开增量。向模型序列化完整用户历史、已执行动作和可观察结果，再按策略加入分支原文和最新帧。在途分支不追加新上下文。不要把完整审计快照误传给独立组或完成组。
3. **公开流。** 将可见文本增量依序送入 `delta(text, newFact?)`，按请求保存解析状态。只在完整、带来源与适用范围的观察结束时标记线索。处理跨块分隔符。排除隐藏推理、供应商私有字段和未公开片段。半截工具参数不属于可执行候选。模型流的一次回调可能包含多个 token，接入后按实际到达时间记录。
4. **终态与取消。** 每路提供独立 `AbortSignal` 和超时计时器，正常结束恰好一次 `finish(candidate?)`。无动作时可空完成。错误、超时和取消要单独记录，残片不能提升为已完成输出。停止先递增任务版本、关闭派发、丢弃待发帧并撤销所有提交资格，再通知传输层取消。晚到回调只进入审计，不能二次释放槽位。服务端是否停算需要单独验证。
5. **唯一执行权。** 工作分支只提完整候选，禁止直接调用有副作用的工具。单个仲裁队列复核任务、窗口、控件、目标和业务操作键，先占键再执行。操作键标识同一次用户意图，不能依赖请求编号或候选颜色。真实执行需记录待确认、已确认和失败状态，结果未知时先核验现场再决定是否重试。实验里的立即成功回执只用于模拟。
6. **追踪。** 记录单调时间、同刻处理顺序、请求和帧编号、分叉原因、继承的分支编号、可见增量、完成、取消、候选裁决、提交回执。区分排队、首个可见增量、完整候选与动作提交。测试时可用 `tie` 对齐控制、采集、token、完成、超时顺序。

## 下一轮优先项

1. **先修正更正指令的竞态。** 默认四槽 `conflict` 下，普通触发成功 106/200，预留仅 27/200。复现第 2 号试次，检查 327、363、730、961 ms。建议让候选携带它采用的线索源帧和轮号，提交前查验当时已公开的更新或矛盾证据。证据失效时拒绝旧候选并允许重新提案。不要让仲裁器读取计分答案。保留本轮基线，配对报告误操作、成功率和延迟。
2. **拆分视觉历史贡献。** 在同一输入上增设“保留指令原图、无分支文本”组，再与 `completed` 和 `visible` 比较。单独记录指令帧被覆盖的比例。固定预留还会挤占普通帧，四槽 `move` 中有 124/200 次变慢。
3. **先做离线接口验收。** 用合成公开事件让 Pi 适配器复现 `tie`、`stop` 和 `timeout` 的回调顺序、取消与去重。真实模型的预填充、并发争用、解码、视觉理解和外部副作用均未验证。这批模拟数字不能用于选择线上并发上限。
