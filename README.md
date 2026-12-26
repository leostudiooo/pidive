# pidive

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](LICENSE)

**本项目涉及大语言模型（LLM）研究。** pidive 探索如何让桌面 Agent 根据连续画面及时调整动作，研究方向包括并发推理、分支上下文继承和异步动作执行。

本仓库的原创代码、研究笔记和实验记录采用 [MIT + No Capture License 1.1](LICENSE)（MITNC-1.1）。使用、再分发及文本与数据挖掘须遵守许可条款。下列独立仓库沿用各自的许可证。

## 本地工作区

三个独立 Git 仓库位于 `repos/`，由主仓库忽略。各仓库的 `origin` 指向个人 fork，`upstream` 指向原项目。

| 目录 | Fork | 上游 |
| --- | --- | --- |
| `repos/pi` | [leostudiooo/pi](https://github.com/leostudiooo/pi) | [earendil-works/pi](https://github.com/earendil-works/pi) |
| `repos/opendyv` | [leostudiooo/opendyv](https://github.com/leostudiooo/opendyv) | [OttoOps/opendyv](https://github.com/OttoOps/opendyv) |
| `repos/freefall` | [leostudiooo/freefall](https://github.com/leostudiooo/freefall) | [colonelpanic8/freefall](https://github.com/colonelpanic8/freefall) |

## 设计笔记

从[连续视觉输入与低延迟动作](draft/topics/streaming.md)了解实验思路。[设计索引](draft/README.md)按主题和时间整理讨论，[当前交接](draft/handoff.md)记录下一步。
