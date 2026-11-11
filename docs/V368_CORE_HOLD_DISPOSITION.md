# V3 core：人工 HOLD 处置与排空流程（冻结）

2026-11-11。本步只冻结流程与契约，不接适配器、不接 HTTP、不接前端，也不改任何封存模块。Gen1/Gen2 函数、模型、页面和功能不调整。没有云端写。

## 为什么必须现在冻结

当前状态机没有出口：

- 派发 job 只有 `PREPARED/CLAIMED/COMPLETE/HOLD`，`HOLD` 是终态，`claim` 对非 `PREPARED` 一律 `NO_AUTOMATIC_RETRY`。
- 子控制进入 HOLD 后，若已占用执行槽（`active` 非空），封存的 `activate` 会以 `BUSY` 拒绝，而清槽只有 `finish`（要求精确身份）和 `unknown`（只会再置 HOLD）。
- 队列 held cycle 保留 `active`，`reserve` 只接受 `OPEN`——一旦 HOLD，之后任何周期都无法占用。

也就是说：一次"结果不明"就能让该 scope 永久停在 HOLD，而现有任何一条捷径（改库、重置、重发）都违反"不为不明允许重发"。因此先把**允许的唯一路径**写死。

## 两条独立流程，不合并

处置（dispose）回答"这次不明怎么结案"；排空（drain）回答"这个 scope 什么时候可以恢复接单"。处置不自动触发排空——运维可能故意让 scope 停在 HOLD。

### 处置：先落记录，再关槽

1. **不可变处置记录**，主键由 `environment + job_id` 派生，只允许 `create`，不允许覆盖。
2. 字段白名单（14 项）：`schema/environment/job_id/target/observed_job_state/request_id/token/owner/epoch/control_revision/decision/operator_reference/evidence_reference/decided_at`。业务文本、错误文本、快照内容一概不入。
3. 决策只有两种：`CLOSED_VERIFIED`（人工核实业务已生效）与 `CLOSED_ABANDONED`（人工确认未生效）。两者对控制的效果相同——**都只关闭槽并把身份永久标记为已用**，差别只在审计语义与展示口径。
4. 步骤顺序固定：`persist_disposition` → `close_child_slot`（仅当槽被该身份占用）。先落记录再关槽，避免出现"槽关了但没有解释"的不可审计状态；中途失败可原样重放，因为记录写入是幂等的（同内容 → `ALREADY_DISPOSED`）。
5. 关槽复用封存的 `finish` 转移，不新增转移类型：它把该身份标为 `COMPLETE` 并释放槽。**这不是业务成功证据**，只是"该身份永不重发"。
6. **派发 job 文档永不重写**。它保持 HOLD，因此 `claim` 永远返回 `NO_AUTOMATIC_RETRY`。

### 排空：census 全终态 + 人工证明

1. 控制必须已无占用槽（`active === null`），否则 `SLOT_STILL_OCCUPIED`。
2. 必须提交 scope 内 job 的**全量 census** 并显式声明 `complete:true` + 引用。存储只支持按 `_id` 读取、无法用查询证明完备性，所以完备性是操作人责任，与 drain proof 同级——文件里明写，不假装是平台证明。
3. census 中每个 job 必须属于本 target 且状态为 `COMPLETE` 或 `HOLD`；出现 `PREPARED`/`CLAIMED` 即 `UNTERMINAL_JOB_IN_SCOPE`。
4. 每个 `HOLD` job 必须已有处置记录，否则 `UNDISPOSED_HOLD_JOB`。
5. 激活沿用封存的 `activate` 与三布尔 drain proof（`entries_closed`/`executions_terminal`/`retries_accounted_for`）——由封存转移本身判定，不在本模块复制规则；不通过即 `DRAIN_PROOF_REQUIRED`。
6. `owner` 必须与当前控制一致，且只接受 `new`。跨代切换属独立 cutover 流程，不混在排空里。
7. 队列若为 `HOLD`，产出 `release_queue` 文档（`state:OPEN`、`active:null`、`revision+1`、显式 `after` 游标），产出物可直接通过 `writer-dispatch-queue.validate`；`BUSY` 直接拒绝；`OPEN` 不需要释放步骤。

## 三条强制不变式

| 不变式 | 机制 |
| --- | --- |
| 只读快照不得自动开放 | 决策必须显式声明 `source:'MANUAL_OPERATOR'`，且必须带操作人与证据引用；其余来源一律 `AUTOMATIC_DISPOSITION_FORBIDDEN`；决策字段白名单拒绝任何快照字段混入 |
| "不明"不得重发 | 计划中不存在 `claim/send/invoke/resend/retry` 类步骤（断言级拒绝）；身份关槽后 `admit` 返回 `ALREADY_COMPLETE`；job 停留 HOLD |
| 证据不得被替换 | 处置记录只允许 `create`，`decode` 逐字节比对 envelope，同 job 二次写入不同内容即 `CONFLICTING_DISPOSITION` |

时间窗：`decided_at` 必须可解析、不得超前 5 分钟、不得早于 7 天，防止拿陈旧决策当新授权。

## 验证

`tests/writer-hold-disposition.test.js`（Node 24.20.0 与 22.22.2 均通过）覆盖：记录与顺序、产出步骤被封存 `finish` 接受、**把该步骤真正打到 journal store 上**后槽关闭且同身份重投返回 `ALREADY_COMPLETE`、排空产出可被 `queue.validate` 接受、持有中的队列 `permit` 直接抛错、计划不含任何发送/重写步骤、只读来源与快照字段拒绝、证据/操作人缺失、时间窗、控制版本漂移、错误代次、伪造控制、重复与冲突处置、槽被他身份占用、`PREPARED`/`COMPLETE`/`CLAIMED` 三种不可处置、以及排空的全部前置拒绝分支。

`sealed_module_change:false`——`writer-admission`、`writer-journal-cloudbase`、`writer-dispatch-queue` 一行未改，本模块只产出意图。

## 尚未完成（接入前必须先做的两件）

1. **没有适配器**：处置记录的写入、`release_queue` 的 store 方法、按精确 id 读 census 的读取器都还不存在；本模块只到"计划"为止。
2. **处置记录尚未被对账 API 读取**。这一点是安全项而非体验项：关槽后该身份在对账里显示为 `LEGACY_COMPLETE_NO_SUMMARY`，与"旧版 worker 真的跑完但没写摘要"**无法区分**。接入真实处置前，必须让 `GET /api/admin/dispatch/reconcile` 读取处置记录并投影成独立状态（如 `MANUALLY_CLOSED_VERIFIED` / `MANUALLY_CLOSED_ABANDONED`），且该状态同样不得产生 `can_release`/`can_retry`。

在以上两项完成前，禁止在生产执行任何处置或排空。
