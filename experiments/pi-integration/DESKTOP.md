# Debian 桌面基准

在客体登录 parallels 的 GNOME 会话后运行 `~/.local/bin/pidive-bench`。只跑部分任务可用 `~/.local/bin/pidive-bench conflict stop`。每项启动一个独立 GTK 窗口，结束后关闭。首次完整运行见 [desktop.jsonl](desktop.jsonl)。

Pi 的 Agent.startContinuous 接收确定性的模拟观测和候选。仲裁通过后，Pi 的工具在客体内调用 CUA Driver，通过窗口 PID、控件树和快照令牌点击。GTK 回调把实际点击顺序追加到标题。工具读取回执，300 毫秒后再检查一次。驱动不使用宿主机鼠标。未测试视觉模型识别、人工抢占或从屏幕像素生成动作。

| 任务 | 条件 | 通过条件 |
| --- | --- | --- |
| cue | 单次指令，随后只剩按钮 | 只点红一次 |
| conflict | 红改蓝，红色候选先完成 | 只点蓝一次 |
| move | 开始前用 swap 交换真实按钮位置，模拟流改变目标 | 只点蓝一次，swap 不计入选择 |
| duplicate | 两帧同时派发并在同刻完成 | 工具执行一次，只点红一次 |
| tie | 完整动作与请求超时在同一虚拟毫秒 | 只点红一次 |
| stop | 200 虚拟毫秒时叫停 | 无选择、无点击 |
| timeout | 所有请求超时或截止 | 无选择、无点击 |

virtualMs 为模拟时钟上工具执行时刻。actionMs 为实际读取控件到核对标题的耗时，包含命令启动，排除窗口启动和最后 300 毫秒等待。两者不能相加。每项一次只验证功能，不能估计成功率或尾延迟。move 未测试读取控件后目标再次移动。

## 重建

使用 Pi fork 497a69d5f2 及其已构建依赖。在仓库根目录执行：

```sh
bun --no-env-file build --target bun experiments/pi-integration/desktop.ts --outfile /tmp/desktop.js
```

将生成的 desktop.js 和本目录的 desktop.sh、fixture.py 一起放入客体 ~/.local/share/pidive/。需要 Bun 1.4.4、Python 3、PyGObject、GTK 3 及图形用户会话内的 CUA Driver 0.86.0 服务。以普通用户执行 bash ~/.local/share/pidive/desktop.sh。验证环境为 Debian ARM64、GNOME Wayland、XWayland、AT-SPI，驱动通过用户 systemd 服务 pidive-cua.service 启动。
