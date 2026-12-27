# Pi 连续输入联调交接

**第 2 号试次通过。** 730 ms 的红色候选被判为 `superseded`，没有占键、进入主历史或调用工具。961 ms 的蓝色候选取得 `select/1`，本地 Pi 调用一次内存工具，收到匹配的成功回执。从按钮出现到回执共 801 ms。全部时间均为虚拟毫秒。

## 复现

从仓库根目录运行。实测 Bun 1.4.4。要求本地 [Pi Agent 源码](../../repos/pi/packages/agent/src/continuous.ts) 含 `startContinuous`，且该工作区已有 `node_modules` 和 `packages/{ai,schema}/dist`。命令只使用本地依赖，不安装、不联网。缺少 fork 时，跳过这几个独立入口即可。

```sh
bun --no-env-file --no-install experiments/pi-integration/run.ts
bun --no-env-file --no-install experiments/pi-integration/run.ts --trace
bun --no-env-file --no-install experiments/pi-integration/verify.ts
bun --no-env-file --no-install repos/pi/node_modules/typescript/bin/tsc -p experiments/pi-integration/tsconfig.check.json
```

第一条先断言原基线，随后运行复核对照和 Pi，输出与 [result.json](result.json) 相同的摘要。第二条另含逐事件记录，按数组顺序读取同毫秒事件。第三条在断言失败时非零退出。第四条使用 Pi 自带 TypeScript 7.1.1-rc 做严格检查，不写编译产物。[bun-argv.d.ts](bun-argv.d.ts) 仅为间接引用的 `stream/demo.ts` 声明 `Bun.argv`。

[verify.ts](verify.ts) 没有使用自动发现的测试文件名。主项目可独立运行 `bun --no-env-file test ./experiments/`，实测仅发现原有 4 个文件，43 项通过、0 失败。另在内存构建中阻止导入 Pi 和联调目录，4 个原入口均通过。

## 第 2 号试次

[run.ts](run.ts) 使用 `inputFor('conflict', 20261226, 2)`，策略 `reserve`、并发上限 4、单请求超时 800 ms、窗口 1440 ms。基线只调用原 [replay](../concurrency/experiment.ts)，没有给旧策略执行工具的权限。Pi 路径固定使用 [Scheduler](../concurrency/scheduler.ts) 的 `review: true`。

| 时刻 | 事件 | 实测结果 |
| ---: | --- | --- |
| 0、80、160 | 指示红、改蓝、仅剩两个按钮 | 前三帧分别采于 0、102、182 |
| 327 | 分支 1 的红色行完整 | 分支 4 读取第 4 帧，采于 262，首段公开文本在 471 到达 |
| 363 | 分支 2 的蓝色行完整 | 不改写分支 4 的快照 |
| 523 | 分支 5 读取第 7 帧 | 采于 502，继承蓝色，首段公开文本在 696 到达 |
| 730 | 分支 4 提交红色候选 | 基线模拟 `commit`。复核比较来源帧 1 与更新帧 2，拒绝红色 |
| 961 | 分支 5 提交蓝色候选 | 基线判 `duplicate`。复核放行，Pi 选中分支 5，`call-5` 回执确认蓝色 |
| 1160、1189 | 已取消的分支 6、7 送达终态 | 仅记录 `lateWire`，无新增候选或工具调用 |

## 接口和判定

- [clock.ts](clock.ts) 复用 [VirtualClock](../replay/clock.ts) 的排序和时间。每次调用 stepUntil 执行一个任务后，适配器用 setImmediate 等待 Pi 微任务排空。无需按实际时间休眠。同刻顺序仍是控制、采集、文本、完成、超时。
- [stream.ts](stream.ts) 将调度器提供的分支投影通过 Pi 用户消息送入模拟流。用原 [mockWorker](../concurrency/model.ts) 生成文本、动作和各帧延迟，丢弃其线索标记。向 Pi 的 `AssistantMessageEventStream` 发送公开文本、隐藏块、分段工具参数和终态。计分答案仅用于离线断言。
- [bridge.ts](bridge.ts) 逐分支拼接 Pi 的公开增量，使用原 `latestCue`。仅开头完整的同轮 `cue <轮号> <颜色>\n` 首次形成时触发。候选须匹配分支、帧、版本和终态。只接受单个无命名空间的 `toolUse` 调用 `select({round, target})`，轮号为数字字符串，目标为红或蓝。Pi 负责拒绝未闭合参数、失败批次和重复调用 ID。
- 调度器会复制简化动作。适配器在同步 `finish` 期间按分支保存原始对象，核对操作键与目标，仅在 `decision.reason === 'commit'` 时调用 Pi `select(original)`，随后释放映射。Pi 关闭选择时同步关闭调度器，阻止补发。若 Pi 拒绝已占键的候选，本轮报错退出。
- [harness.ts](harness.ts) 使用真实 `Agent.startContinuous`、原生工具执行和消息事件。调度器的 `commit` 仅代表模拟仲裁，`select` 表示 Pi 接受，`execute` 记录尝试，`effects` 记录内存写入。仅当 `message_end` 的 `toolResult` 工具名、调用 ID、回执中的调用 ID、轮号、目标均匹配且 `isError === false`，才标记 `confirmed`。调度器生成的模拟成功历史不会回灌 Pi。

## 验证结果

| 覆盖 | 实测 |
| --- | --- |
| 重复性 | 第 2 号试次 25 次完整追踪一致，每次 137 条事件。三个独立进程输出的追踪摘要校验值一致 |
| 调度一致性 | 第 2 号试次遍历 8 场景 × 5 策略 × 5 并发上限，200 组调度事件逐项一致。比较截至首次放行，无放行时比较到关闭。传输层晚到事件另查 |
| 红改蓝 | 四槽 `reserve` 试次 0 至 199，200 次均恰有一次正确且已确认的效果，拦截 173 个过时候选 |
| 停止与超时 | `stop` 第 2 号在 200 取消 3 路，3 个晚到终态零执行。`timeout` 第 0 号超时 9 路，截止再取消 3 路，零执行。第 1 号超时 5 路后在 900 正确执行一次。`tie` 第 2 号在 720 先完成再处理超时 |
| 乱序与隔离 | 蓝色在 142 公开，旧帧红色在 250 晚到。分支 3、4 同读第 3 帧，仅分支 3 在 282 执行蓝色。跨块换行仅触发一次，缺换行、其他轮、动作草稿和隐藏线索均未授权执行 |
| 异常和重复 | 20 种流或批次异常均未产生动作裁决，另验证错误轮号、无依据目标、现场任务/窗口/版本变化、失败后补选、同键同时完成及重复终态 |
| 回执 | 工具抛错或原生钩子拦截均为 `failed`、零效果。实际写入后缺少确认字段或回执 ID 错配均为 `unconfirmed`，未重试 |
| 清理 | 每轮等待 `run.done` 和 `agent.waitForIdle()`，解除订阅并排空迟到事件。每分支一次 Pi 终态、一次调度完成或取消。最终流、读取器、活跃请求、待执行工具、时钟任务均为 0，Agent 已空闲 |

## 限制与下一步

1. 仅验证合成字符串、规则解码和本地内存工具。未使用真实视觉、桌面、服务端或外部副作用。虚拟延迟和这批样本的正确率不能外推到线上。
2. 当前 `Scheduler` 在仲裁时就占键并记模拟结果。Pi 每轮只选一个批次。本轮没有跨运行去重、回滚或自动重试。后续应将操作键、原生回执和可观察现场共同持久化，对结果未知的调用先核验再决定是否重试。
3. 源指令由当前调度器根据冻结投影重建。已公开完整证据不会因随后超时而撤回。更正未公开时无法预知，真实模型还需验证其引用的来源帧。适配器依赖实际传入的 `Frozen` 和同步裁决回调。
4. 本地流即使取消也会有限地送完已安排的数据。排空断言只验证本地生命周期。后续可先用可控挂起流、延迟回执和跨轮恢复测试，再评估不同传输实现的取消与关闭行为。

客体内真实 GTK 点击与模拟推理结合的七项测试见[桌面基准](DESKTOP.md)。
