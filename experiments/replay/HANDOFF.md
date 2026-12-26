# pidive 第一轮目标改变回放

第一轮离线回放已完成。只在 `experiments/replay/` 和本文件工作。全部输入、请求和执行结果均为合成数据。未修改 `repos/`，未访问真实桌面、凭据或推理服务，未推送。

## 文件清单

| 文件 | 用途 |
| --- | --- |
| [clock.ts](experiments/replay/clock.ts) | 虚拟时间、同刻事件排序 |
| [simulation.ts](experiments/replay/simulation.ts) | 参数、四段合成输入、模拟模型与执行器 |
| [replay.ts](experiments/replay/replay.ts) | 三种调度、超时、取消和逐事件记录 |
| [metrics.ts](experiments/replay/metrics.ts) | 耗时、回复间隔、超时、积压和误操作复核 |
| [run.ts](experiments/replay/run.ts) | 命令行对比表和 JSON 输出 |
| [replay.test.ts](experiments/replay/replay.test.ts) | Bun 内置测试和默认记录核对 |
| [default.json](experiments/replay/default.json) | 12 组默认配置、指标与 725 条事件 |
| [README.md](experiments/replay/README.md) | 复现命令、结果、统计口径与模拟局限 |
| `HANDOFF.md` | 本轮交接 |

## 阶段一　虚拟时间与模拟组件

- 新增 `experiments/replay/clock.ts` 和 `experiments/replay/simulation.ts`。虚拟时钟按事件推进，模型分别返回首 token 和完整动作，执行器检查任务、窗口、目标版本与重复提交。
- 使用 Bun 1.4.4 运行单请求检查。0 ms 发送，300 ms 首 token，400 ms 完整动作。目标在 200 ms 右移后，旧左侧动作被判为 `stale-target`。

## 阶段二　调度与回放

- 新增 `experiments/replay/replay.ts`、`metrics.ts` 和 `run.ts`。串行和有限并发按先入先出逐帧发送，中断重发只在目标版本变化时取消并清理旧帧。用 `--json` 导出所有事件和指标。
- 已运行四段输入与三种策略的 12 组默认回放。右移后首个正确完整动作的延迟依次为串行 1000 ms、中断重发 400 ms、有限并发 600 ms。叫停后并发请求 2、1 分别于 500、700 ms 返回，两者均丢弃。
- 已试跑自定义参数和无效并发值。

## 阶段三　边界检查

- 新增 `experiments/replay/replay.test.ts`。修正移动时刻随采样取整的问题，分开记录控制事件与采集。目标在 350 ms 移动，400 ms 返回的旧动作被拒绝，450 ms 采到新位置，850 ms 提交，耗时 500 ms。
- 已覆盖背景时钟刷新、连续取消、首 token 与完整动作、乱序晚到、任务和窗口过期、重复提交、超时及叫停同刻的裁决。额外尝试的 `tsc --noEmit` 因系统禁止读取全局 TypeScript 包配置而未能启动，未做独立静态类型检查。
- 把请求超时设为 350 ms 时，右移场景按串行、中断重发、有限并发分别超时 4、4、8 次，均无正确动作。连续变化时中断重发在 16 帧内取消重发 15 次，首 token、完整动作和提交均为零。

## 阶段四　最终验证

- `bun --no-env-file test ./experiments/replay/` 通过 18 项测试，136 次断言，0 失败。`bun --no-env-file build --target bun experiments/replay/run.ts > /dev/null` 通过。
- `bun --no-env-file experiments/replay/run.ts` 输出与 README 的 12 行数据一致。加 `--json` 重跑并解析，结果与 `default.json` 逐项一致。默认各组误操作均为零。背景变化未触发重发，叫停后零派发、零提交。没有正确动作时耗时为 `null`。
- 另用 Bun 脚本对四场景、三策略做了 7776 次组合检查。帧间隔取 50、100、150、400，首 token 取 0、125、300，附加解码取 0、100、500，改变时刻取 75、200、400，超时取 200、1000，时间单位均为 ms。并发上限取 1、2、4。未发现误操作、叫停后派发或本地并发超限。

## 下一步

右移首帧在串行、中断重发、有限并发下分别排队 600、0、200 ms。建议先固定本轮输入和延迟，另加一组只保留最新待发帧的对照，统计跳帧数、首个正确动作耗时与执行时帧龄。保留本轮逐帧基线。真实视觉识别、服务端取消、费用与点击反馈均未验证。
