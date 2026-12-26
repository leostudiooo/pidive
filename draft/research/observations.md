# 观察与源码入口

## Skydive 使用观察

以下来自一次人工试用，未采集服务端日志。

- 用户保存报名表后，助手很快追问未参加者是否也必须填写参加日期。这个例子适合测试跨画面的理解和主动提醒，无法区分按事件触发与逐帧推理。
- 遮挡目标窗口后助手要求恢复视野。独立光标可在用户同时操作时移动，偶尔疑似丢失事件。仅凭这些现象无法确定是否还使用辅助功能树。
- 空闲时仍按时长消耗额度。固定帧率下，累计帧数随时长增长，按时长预留资源或计费也会产生同样现象。逐帧输入是 pidive 要试验的假设，实际采样率、编码方式和服务端上下文均未知。

## 首次检出的源码

- [Pi 的 agent-loop.ts](https://github.com/earendil-works/pi/blob/8af3093bee/packages/agent/src/agent-loop.ts#L185-L304) 在循环中读取 steering 队列，并等待 streamAssistantResponse 返回。要让新帧改变正在生成的回答，先确认下层推理接口是否支持。
- [OpenDyv 事件定义](https://github.com/OttoOps/opendyv/blob/a196242/crates/opendyv-protocol/src/events.rs)和 [Freefall 会话处理](https://github.com/colonelpanic8/freefall/blob/b563e18/src/session.rs)可查 telemetry.frame。对照时区分客户端采集、发送、服务端接收、模型实际使用这四个时刻。缺少证据的时间点保留未知。

回到[设计笔记](../topics/streaming.md)。
