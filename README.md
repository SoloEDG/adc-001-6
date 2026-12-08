# adc-001 Checkpoint Transfer Lab

Local run

```bash
npm ci
npm run dev
```

Container run

```bash
docker compose up --build
```

The workbench runs deterministic checkpoint migration scenarios in the browser. Tensor and optimizer digests are sample data.

## 迁移调度（批次带宽上限）

本仓库在初始工作台之上加入了确定性的迁移调度层，所有时间均为可复算的模型值（字节单位为 GB，带宽单位为 GB/s）：

- **逐批次带宽上限**：`src/scheduler.ts` 的 `buildPlan` 为每个传输批次计算
  `有效带宽 = min(用户上限, 链路容量 7.2 GB/s)`、
  `批次时长 = 批次字节数 / 有效带宽`。调度面板与策略对比面板的每张计划表都可以逐批编辑上限，时长、分段进度与总预计即时重算。
- **完整时间线**：总预计时长 = 冻结训练步(8s) + 排队调度(6s) + Σ 批次传输 + 提交目标拓扑(4s) + 恢复校验(10s + 1.5s/分片)，
  明确覆盖**排队**与**恢复**阶段；页面第 4 张指标卡、ETA 分解条与对比表都展示同一口径。
- **暂停语义**：`stepEngine` 在 `paused / idle / failed / completed` 状态下原样返回状态，虚拟时钟与批次已传输字节都不增长；
  继续后从偏移续传。
- **完成才确认**：批次只有在传输字节达到批次字节数时才置为 `completed + confirmed`，其分片才进入 `confirmedShardIds`；
  失败时未完成批次的部分传输不会被确认。
- **进度条 ↔ 计划表逐项一致**：`verifyLiveConsistency` / `verifyPlanGeometry` 从同一份批次运行态派生分段宽度、填充百分比与表格迷你条，
  面板上显示逐项核对徽标（`N/N 项一致`），不一致会列出原因。

## 两组分片对比（相同总字节，不同策略）

`src/compare.ts` 构造了两个大小不同、总字节均为 **324 GB**（tensor 108 + optimizer 216）的分片组：

- 分片组 A：3 个粗分片（每个 36 GB 权重 + 72 GB 状态 = 108 GB）；
- 分片组 B：6 个细分片（checkpoint-48200 种子数据，42–66 GB/片）。

两组各自提供多种批次策略预设（逐片 / 两两合并 / 三批 / 单批）与逐批带宽输入，
对比面板给出阶段分解、总耗时差值、胜负结论与几何一致性核对。默认策略下 A=77.5s、B=91.0s；
把 B 的上限提到链路速度后差距缩小到恢复粒度带来的 4.5s；把 A 限速到 4 GB/s 后胜负翻转。

## 运行记录（仅追加）

`src/records.ts` 定义不可变 `RunRecord`，每次运行到达终态（完成 / 失败 / 恢复尝试）追加一条，
持久化到 `localStorage`（键 `adc001.runLog.v1`），**新结果不会覆盖历史**。每条记录保留：

- 源拓扑版本与目标拓扑版本（`src/domain.ts` 的 `buildSourceTopology / buildTargetTopology`，含节点数、模式与分配摘要 revision）；
- 输入检查点摘要（`checkpoint-48200`、step 48,200、分片数、字节总量、tensor digest 串与指纹）；
- 已确认分片列表、批次策略快照（每批字节 / 上限 / 有效带宽 / 时长）；
- 失败阶段（`freeze / queue / transfer / commit / recovery` 中文标签）与失败说明；
- 当时的容量校验、状态摘要与恢复结论快照。

内置基线历史 `RUN-0248`（传输阶段失败、仅 B-01 的 S0/S1 确认、4 节点下 worker-02 114/96 GB 超限），
与顶栏 `run-0248` 叙事衔接；之后的运行编号从 `RUN-0249` 顺延。修改节点数 / 分片模式 / 带宽后，
`参数复验` 面板按当前参数重算容量、状态摘要与恢复结论，而历史记录保持当时快照。

## 验证

```bash
npm run typecheck   # tsc --noEmit（严格模式）
npm run build       # vite 生产构建
npm run verify      # 76 项确定性断言：规划数学、暂停零累计、确认规则、
                    # 两组对比数值与策略翻转、记录字段/不可变、参数复验、
                    # 失败后改参恢复、一致性检查器、App SSR 渲染冒烟
npm run smoke:dom   # jsdom 真实 DOM 点击流：运行→记录追加→暂停冻结→继续完成
                    # →注入传输故障→失败记录→从确认边界恢复→历史 5 条不覆盖（32 项断言）
```

`scripts/verify.tsx` 与 `scripts/dom-app.tsx` 仅在验证时由 esbuild 打包到 `node_modules/.cache`，
不参与应用构建。

## 代码结构

```
src/domain.ts            分片/拓扑版本/检查点摘要/容量校验/时间格式化（保留初始导出）
src/scheduler.ts         批次计划、纯函数引擎（时钟/暂停/故障/恢复）、一致性核对
src/compare.ts           3 粗分片 vs 6 细分片的同字节策略对比
src/lab.ts               实验室默认三批策略与 RUN-0248 继承边界
src/records.ts           RunRecord、状态摘要、恢复结论、追加式 localStorage 日志
src/components/          TopologyPanel / SchedulerPanel / BatchPlanTable
                         RestorePanel / VerifyPanel / ComparePanel / RecordsPanel
scripts/                 verify.tsx（逻辑+SSR）、dom-app.tsx + dom-env.cjs（jsdom 交互）
```

Simulation model · tensor and optimizer digests are deterministic sample data.
