# V3 core：人工 HOLD 处置与排空流程（冻结）

2026-11-11。本文件记录人工 HOLD 处置与排空的完整链路：冻结的流程契约、两个离线适配器、后台写入口与审计记录。Gen1/Gen2 函数、模型、页面和功能不调整；没有云端写、部署、Timer 或生产调用。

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

`writer-dispatch-queue` 只新增 `release` 一个方法，`writer-admission`、`writer-journal-cloudbase` 一行未改。

测试文件与覆盖：`tests/writer-hold-disposition.test.js`（8 组，流程与拒绝矩阵）、`tests/writer-disposition-store.test.js`（8 组，记录先落/重放收敛/中间态可恢复）、`tests/writer-disposition-http.test.js`（8 组，鉴权/维护/严格体/回执/409/503）、`tests/writer-drain-store.test.js`（6 组，审计→队列→激活/重放/覆盖被证明/激活失败可重试）、`tests/writer-drain-http.test.js`（6 组，八字段体/三条 proof 分别断言/409/404/503）。全部在 Node 24.20.0 与 22.22.2 双跑通过。

## 适配器（离线）

`writer-disposition-store.js` 把计划落到真实存储，仍是离线候选：不接 HTTP、不接 Timer、不做重发。

顺序固定为**先落记录、再关槽**：

1. 按精确 id 读 job（不存在 → `JOB_NOT_FOUND`）与子控制，严格解码已有处置记录（损坏 → `DISPOSITION_RECORD_CORRUPT`）。
2. 计划被拒时不写任何东西；唯一例外是"同一决策已在案"——此时不重写，直接检查槽，收敛返回 `already:true`。
3. 记录在**自己的手动事务**里 `create` 并等到确定的 commit ACK；并发下若已被别人写入，重新读取比对：相同则继续，不同则 `CONFLICTING_DISPOSITION`。
4. 再走封存 `journal.apply(finish)` 关槽。若这一步失败，记录已存在而槽未关闭，返回 `applied:false`——这是**可见且可重放**的中间态，重试同一决策会收敛（不会产生第二条记录、不会二次关槽）。

`applied` 一律由"槽是否仍被该身份占用"观测得出，不由记录或调用方自称。

## 后台写入口

`POST /api/admin/dispatch/disposition`，请求体严格三字段：`job_id`、`decision`（`CLOSED_VERIFIED`/`CLOSED_ABANDONED`）、`evidence_reference`。

- **操作人不由调用方提供**。当前后台只有一个共享口令会话，`admin_token` 不带主体字段，所以记录里的 `operator_reference` 由服务端固定写 `admin:console`；`decided_at` 用服务端时钟。客户端传 `operator_reference` 会被字段白名单直接拒绝（`400`）。
- **`control_revision` 也由服务端绑定**：路由不接收它，适配器把决策绑定到它实际读取并修改的那个控制版本。直接调用适配器时可自带以强制乐观并发。
- 写路径顺序与其他后台写一致：维护闸门 → 会话鉴权 → 严格请求体 → 适配器。**不经过原业务 `local` 路径**，不导入、不调用任何原后台业务。
- 必须带稳定的 `x-writer-operation-id`（沿用既有变更类规则），但它**不落库**：真正的幂等键是 `job_id` 派生的处置记录主键。
- 重试同一请求会重新盖时间戳，所以"同一决策"的判定忽略 `decided_at` 与 `control_revision`（见 `sameAct`）；换了结论就是冲突，不会覆盖。

返回码：`400` 请求体无效、`401` 未登录、`404` 任务不存在、`405` 非 POST、`409` 状态已定（已完成/结论冲突/代次不符）、`503` 结果待核对。`409` 记为 `DENIED`（确定无副作用），`503` 记为 `UNKNOWN`（可能已有记录落地，需刷新核对）。

## 排空：适配器与入口

`writer-drain-store.js` 执行冻结的排空计划，顺序是**审计记录 → 放队列 → 最后激活控制**：

- 审计记录先落（独立手动事务 + 确定 ACK），并且**在任何状态变化之前**。重放同一排空时记录已在，`previous_epoch`/`census_size` 一致即跳过，不产生第二条。
- 激活仍是不可回退的那一步，排在最后：先激活再放队列一旦放队列失败，控制已是 `ACTIVE` 而排空要求 `HOLD`，重试永远不收敛。
- `writer-dispatch-queue.release({revision, cursor})` 只接受 `HOLD` 且版本匹配，写回 `OPEN`/`active:null`/显式游标；held cycle 的回执**保持 `HOLD`**（那一轮确实是未知）。

**census 与处置覆盖由服务端自己读，不由调用方声明。** 请求只给 `job_ids`（1–64 个精确 id），适配器逐个按 id 读 job、再按 id 读每个 `HOLD` job 的处置记录。因此 `UNDISPOSED_HOLD_JOB` 是**被证明的**，而不是操作人声称的；唯一的操作人断言只剩"这份列表是完备的"（`census_reference`）与 `activate` 的三个布尔 proof。

`POST /api/admin/dispatch/drain`，请求体严格八字段：`target`、`job_ids`、`census_reference`、`evidence_reference`、`cursor`（`null` 或精确 job id）、以及 `entries_closed`/`executions_terminal`/`retries_accounted_for` 三个**分别**断言的真值。一个点击不会被放大成三个证明——任一项不是 `true` 就是 `400`。

不可变审计记录 `drain:<sha256(environment+target+next_epoch)>`：记录 `previous_epoch`/`next_epoch`/`control_revision`/`census_size`/两个引用/操作人/时间，体积上限 2KB。它同样只允许 `create`，`decode` 逐字节比对；损坏即 `DRAIN_RECORD_CORRUPT` 并 503，不会被覆盖重写。

重放语义与处置一致：`control` 已是 `ACTIVE` 且存在 `next_epoch == control.epoch` 的记录 → 返回 `already:true`，不再写、不再激活。

## 尚未完成

- **前端处置/排空表单**：现在只有对账侧的只读展示；提交处置、确定 census 仍需直接调用接口。
- **census 的运维采集方式**：接口接受精确 id 列表，但"怎么得到这份列表"仍是人工流程；没有任何索引能替代它。
- 截止目前没有任何云端资源被写入；处置与排空都还没有在生产执行过。

## 对账侧已接（原安全前置已清除）

原先的红线是：关槽后该身份在对账里显示 `LEGACY_COMPLETE_NO_SUMMARY`，与"旧版 worker 真跑完但没写摘要"无法区分，所以在接入真实处置前必须先让对账读到处置记录。

现已完成。inspector 在同一快照事务内按 `disposition:<sha256>` 主键读取记录并严格解码——损坏或被替换的记录直接降为 `UNVERIFIABLE`，不会被静默忽略；对账投影新增第十四字段 `disposition`（`null` 或 `{decision, decided_at, applied}`），其中 `applied` 由槽是否已按该身份关闭观测得出，不由记录自称。

- 有持久摘要时 `execution_status` 仍为 `DURABLE_COMPLETE`，证据优先；
- 无摘要且已生效时，前端显示"已人工核实结案 / 已人工确认未生效结案"，不再显示旧版完成；
- 记录存在但槽未关闭时 `applied=false`，显示"记录已存在但未生效"，仍不可确认；
- 已生效的处置同时解除前端闸门——否则控制停在 HOLD，本地记录永远无法结束核对。此时仍不产生 `can_release`/`can_retry`，也不解除服务端暂停。

## 适配器验证

`tests/writer-disposition-store.test.js`（Node 24.20.0 与 22.22.2 均通过）覆盖：记录先落盘再关槽（逐字节解码回读）、派发 job 文档不被改写、控制仍停 HOLD、同决策重放**零新增写入**且返回 `already:true`、不同决策为冲突不覆盖、陈旧控制版本零写入、从未占用槽的执行无需关槽、**关槽失败后记录仍在且重试收敛**、`JOB_NOT_FOUND`/只读来源/时间窗/损坏记录/已完成 job 全部拒绝且不写。
