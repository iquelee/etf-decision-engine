# V3 Core 隔离因果探针申请与执行控制说明（2026-11-17）

状态：**OFFLINE_APPLICATION_NOT_AUTHORIZED_NOT_APPLIED**。本文件与控制模块仅做离线校验、单次有限账本设计与申请准备；授权位全为 `false`，云端写/调用/网络计数全为 `0`。严禁改写或重置历史停止账本，严禁触碰 Gen-1/Gen-2 或生产函数。

## 一、已封存探针包独立核验结果（`d2132c4c4dce3b3e63aac47ebb9a454132338781`）

目标产物目录：`D:/AI-Projects/Codex/etf-decision-engine/_v3-core-review-20261027/causal-probe-d2132c4-20261113`

- 物理目标函数：`writerCoreCausalProbe20261113`（`Nodejs24.11` / 10 秒 / 256 MB / `index.main`）
- 一次性 Timer：`coreCausalOnce20261113`（原生空 `Message`、四字段事件、环境变量 `CORE_PLATFORM_SCHEDULED_FOR`）
- ZIP：`writerCoreCausalProbe20261113.zip`（`3,531,944` 字节，SHA256 `83e0a00ca42c55bdbb2f5a2f3f3252b87bda852aad2d8c862cdeacfce0e7dfea`，MD5 `cf516d64de7e6bda628a8a65c2abfac3`）
- 文件映射：`candidate.files.json`（`1,712` 个文件，SHA256 `fc58fc1e9ef7e9810f63b2ed6b2493380ffffbd3056418d19dd380cc3cdbc1b1`）
- 依赖与源码核对：
  - `1,703` 个 `node_modules/` 文件与基准 `runDecisionEngine.files.json` 逐字节一致。
  - `runtime.js`、`plan.json`、`causal-probe.js`、`causal-plan.json`、`causal-entry.js` 逐字节等于仓库 `HEAD`（`d2132c4c4dce3b3e63aac47ebb9a454132338781`）。
  - 在全面封锁 `http`/`https`/`net`/`tls`/`dns`/`dgram`/`fetch` 的离线环境中完成 `Node 24` 与 `Node 22` 入口实载核验：`Node 24` 返回 `REJECTED_NON_TIMER` (`timer_request_id: null`) → `NATIVE_TIMER_OBSERVED` (`timer_request_id: <native_id>`) → `REJECTED_NON_TIMER` (`timer_request_id: <native_id>`)；`Node 22` 因运行时非 24 失败关闭返回 `NOT_QUALIFIED`。

## 二、历史停止账本与隔离边界

- 保持原样只读、不重置、不补调：
  - `core-platform-probe-eff3bf6-20261112/EXECUTION_STATE.json`（SHA256 `967955d366e36b69d0b7b8f7e6fe5bae55c7dc1527250f1ed14f68b03096fbf8`）
  - `core-platform-reapplication-95aea86-20261112/EXECUTION_STATE.json`（SHA256 `9901ae10c36c94a12e519aa568a990903bd928819c9608185485f0089b614593`）
- 旧隔离探针 `writerCorePlatformProbe20261112` 与过期 Timer `corePlatformOnce20261112` 保留不动；新函数 `writerCoreCausalProbe20261113` 必须在新鲜只读预检中确认**尚未存在**，且至少存在既有 23 个函数。
- 仅复用既有 `TCB_QcsRole` 与既有 CLS `logset` (`f106faa0-4078-463e-87d5-716620dafffa`) / `topic` (`11f034ac-fcc5-4358-9165-a9c4d7ae7d0d`)，显式禁用 `AutoCreateClsTopic` 和 `AutoDeployClsTopicIndex`，不做任何 IAM/CAM/CLS 新建或权限变更。

## 三、控制、有限次执行器与全量日志因果判定（`probes/v3-core-platform/causal-requests.js`）

1. **前置核验 (`verifyPreflight` / `verifyStoppedLedgers`)**：核对历史停止账本不可变哈希、函数总数 ≥23、新函数不存在、旧探针存在、本地 ZIP/map 哈希/字节及既有 `writerEntryWorker24` 的 role/CLS 绑定一致。
2. **单次消费持久账本 (`createLedger` / `executeStep`)**：
   - 步骤固定：`code_upload` → `create_function` (`tcb/CreateFunction/2018-06-08`) → `async_config` (`MsgTTL: 600, RetryNum: 0`) → `schedule_config` (`CORE_PLATFORM_SCHEDULED_FOR`) → `sdk_before` → `create_timer` (`coreCausalOnce20261113`，距触发 ≥60 秒) → `sdk_after`。
   - **提交前扣减**：每次云端写/调用前先将本地账本该步骤标为 `CONSUMED_BEFORE_SUBMIT` 并持久化；持久化失败则禁止提交。任何传输超时、嵌套 `SCFErrorCode`/`SCFErrorMsg` 或回读校验失败立即置 `STOPPED_ON_FAILURE`，永不自动重试或补调。仅当 `create_timer` 已尝试时允许最多一次 `emergency_close` (`Enable: 'CLOSE'`)。
3. **固定窗口后置调用 (`prepare` / `assertPostWindow`)**：
   - 使用 `entry-proof-schedule.oneOff(nowMs)` 生成距准备时刻 180 至 <240 秒的单次触发时刻 `scheduled_for`。
   - 后置 SDK 调用固定在 `scheduled_for + 5,000 ms` 至 `scheduled_for + 15,000 ms` 窗口内提交唯一一次（不提前轮询 CLS 日志，不重试）。
4. **过 TTL 全分页采集与因果判定 (`collectAndEvaluate`)**：
   - 必须等待至 `scheduled_for + 600s`（超过 `MsgTTL: 600`）之后，拉取覆盖 `[prepared_at, ttl_observe_after]` 全窗口的完整分页 CLS 日志（要求每页 `success: true`、`queryRequestId` 非空、严格递增 `offset`、非末页 `hasMore: true`、末页 `hasMore: false`）。
   - 先用 `parse-provider-logs.js` 对窗口内**全部返回行**普查 `requestId`（出现任何未知重试请求 ID 即拒绝），核对独立平台来源 `API / TRIGGER_TIMER / API`、成功终态（`END` & `Report` `statusCode: 200 / retCode: 0`）。
   - 提取 3 条 `V3_CORE_CAUSAL_QUAL_V1` 日志并与本地调用回执比对，调用 `causal-evidence.evaluate` 检查实例闭包因果标记（`before: null`、`native: nativeId`、`after: nativeId`、`ambiguous: false`、`runtime_instance` 一致）。冷实例或歧义标记返回 `NOT_QUALIFIED`。

## 四、证明边界与云端审批动作清单

- 即使本次孤立探针取得 `PASS_ISOLATED_CAUSAL_PROVENANCE_QUALIFIED`，**仍保持 `production_entry_qualified: false` 与 `runtime_update_supported: false`**：仅证明该次孤立观测中原生 Timer 写入实例闭包早于同实例后置 API 读取且无平台额外重试，不证明所有未来实例必然复用、并发完全串行或生产长任务/切换已就绪。
- 需用户明确单独批准的云端动作上限：
  - `code_uploads`: 1（仅 `writerCoreCausalProbe20261113.zip`）
  - `new_functions`: 1（仅 `writerCoreCausalProbe20261113`）
  - `configuration_writes`: 2（仅新函数 `MsgTTL: 600 / RetryNum: 0` 与 `CORE_PLATFORM_SCHEDULED_FOR`）
  - `new_timers`: 1（仅 `coreCausalOnce20261113`）
  - `sdk_invocations`: 2（前置 1 + 后置 1）
  - `nominal_timer_occurrences`: 1（`432`/系统错误按平台 TTL600 观测，不设硬上限承诺）
  - `emergency_close_new_timer_only`: 1（仅异常时最多 1 次）
  - `iam_mutations`: 0、`new_cls_resources`: 0、`production_or_old_probe_mutations`: 0、`resource_deletes`: 0

## 五、已封存申请引用

- 控制源码：`594613a8e8a0dcfae3b5b9cdb121726152dc3106`
- 载荷源码：`d2132c4c4dce3b3e63aac47ebb9a454132338781`
- 仓外完整申请：`D:/AI-Projects/Codex/etf-decision-engine/_v3-core-review-20261027/causal-probe-d2132c4-20261113/APPLICATION.json`
- 申请 SHA256：`ac1e051ef8c475f00e4698139236d2fa4b362dafffafa73d65757b9004b6b2e7`
- 仓库定位收据：`release/runtime24-core-causal-probe-application-20261117.json`
- 状态：**OFFLINE_APPLICATION_NOT_AUTHORIZED_NOT_APPLIED**
