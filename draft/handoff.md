# 当前交接

**下一步给 [Pi 交互版](../experiments/loop/HANDOFF.md)补逐请求记录，再做配对对照。** 首次试用感觉 stream 的任务完成能力更好，速度差别不明显。当前使用内存会话，退出后没有完整轨迹，Pi 页脚也没有计入所有分支。见[试用记录与测量方案](research/desktop-vision.md)。

后续验证如何保留短暂出现的更正帧。 [提交前复核](research/commit-conflict.md)在四槽 reserve 下将同轮更正误点从 173/200 降到 0。两槽 reserve 仍误点 177/200，这些试次均未派发第 2 帧。先对比取消预留和保留一次画面变化的有界队列，用相同种子比较误点、无动作、积压、P95 和请求数。不能用计分答案决定保留哪帧。

[Pi 模拟流联调](../experiments/pi-integration/HANDOFF.md)已通过，使用本地 repos/pi 的 497a69d5f2。仅验证内存工具，未接真实视觉模型。跨轮恢复前先验证延迟和缺失回执，避免重复执行。

已有[动作回放](../experiments/replay/README.md)、[分支快照](research/branch-stream.md)和[低延迟设计](topics/streaming.md)。

## 怎么判断结果

逐事件记录帧号、采集、请求发出、首 token、完整动作、提交或丢弃的时间与原因。重点比较目标移动到首个正确完整动作的耗时，另报回复间隔、超时、积压和误操作。叫停后不得再提交旧动作，背景时钟变化不应取消有效动作。

若只有回复间隔缩短，仍需定位新观测在哪一步等待。若瓶颈在请求边界，再单独验证[引擎内插帧](topics/streaming.md#新帧到达时怎么办)。固定时长计费不能确认逐帧入模，先把逐帧输入作为实验基线。

实验结果放进 `draft/research/`，结论变化时更新主题和[当月时间线](timeline/2026-12.md)。按[维护方法](README.md#维护方法)刷新索引并检查链接。

[桌面基准](../experiments/pi-integration/DESKTOP.md)已在 Debian 客体内验证 Pi 工具调用与真实 GTK 点击，七项各通过一次。观测与推理仍由模拟流提供。
