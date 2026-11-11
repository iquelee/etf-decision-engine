# V3 core：精确只读对账接后台入口与前端

2026-11-11。本步把已有的 completion inspector 接到后台 HTTP 与两套前端核对流程；只做 Core，Gen1/Gen2 函数、模型、页面和功能不调整。没有云端写、部署、Timer、IAM、建表或生产调用。

## 路由与契约

新增 `GET /api/admin/dispatch/reconcile`，与既有 `GET /api/admin/dispatch/status` 并列，不复用也不扩大其八字段响应。

- 鉴权复用后台现有会话：`x-admin-token` 或 `Authorization: Bearer`，两者同时出现必须一致；token 值与 `exp` 都取自 `param_config/admin_token`。未认证在读取任何 job 之前返回 401。
- 只接受一个查询参数 `job_id`，严格 `dispatch:<64位小写hex>`；多余参数、数组值、非空 body 均 400，非 GET 405。
- 不消耗 `x-writer-operation-id`，不进入准入事务，不调用业务，不读维护记录 `rollout:adminGateway`。维护 CLOSED 时仍可用于核验。
- 读取在单一快照事务内完成并 rollback；不 commit、不写文档、不释放 HOLD、不重发。

响应固定十四字段：`schema/job_id/target/job_state/execution_status/business_status/reported_issue_count/counters/disposition/generation_matches/controls_held/can_release/can_retry/reconciliation_required`。其中 `can_release`、`can_retry` 恒为 `false`，`reconciliation_required` 恒为 `true`，投影层对这三个值做断言而非透传；`token`、签名、`wire`、父/子控制原文、业务载荷与错误文本一律不出现在响应里。

`disposition` 是后补的第十四字段：`null` 或 `{decision, decided_at, applied}`。它关掉本步唯一会误导人的歧义——人工关槽后该身份原本只显示 `LEGACY_COMPLETE_NO_SUMMARY`，与"旧版 worker 真跑完却没写摘要"无法区分。现在：

- 有持久摘要时 `execution_status` 仍是 `DURABLE_COMPLETE`（证据优先），`disposition` 只作旁证；
- 无摘要且处置已生效时，`disposition.applied=true` 明确标记这是人工结案，前端不再显示"旧版完成"；
- 处置记录存在但槽未关闭时 `applied=false`，前端显示"记录已存在但未生效"，仍不可确认；
- 操作人与证据引用只留服务端，响应里只有决定、时间与是否生效。

`execution_status` 区分：`NOT_DISPATCHED`（未派发）、`NOT_OBSERVED`（已占用许可但无回执）、`IN_FLIGHT`、`UNKNOWN`、`LEGACY_COMPLETE_NO_SUMMARY`（旧版双 COMPLETE 无摘要）、`DURABLE_COMPLETE`、`UNVERIFIABLE`。

## 只有两个目标能对账

持久摘要只在新闻/抽取启用，`writer-completion` 本身拒绝其他 scope。因此：

- 新闻/抽取之外的派发目标（日线、实时行情）即使调用 COMPLETE，也对账为 `UNVERIFIABLE`——这是协议限制，不是记录损坏。
- 前端只为这两个目标发起对账请求；日线/实时保持原有"调用完成"语义，不会被要求提供不存在的摘要，也不会因此永久卡在待核对。

## 失败语义

| 情形 | 结果 | 理由 |
| --- | --- | --- |
| 未登录/过期/头冲突 | 401，零 job 读取 | 鉴权先于证据 |
| 参数或方法不对 | 400 / 405 | 不进入快照 |
| 两个签密钥未供应或热轮换 | 503（仅该路由） | 供应问题不应伪装成"证据不可确认" |
| 快照内部不一致、错代摘要、错误签名、rollback 不明 | 200 + `UNVERIFIABLE` | 记录不可确认，不等于缺记录 |
| job 不存在 | 200 + `UNVERIFIABLE` | 不额外造第二条读路径，不做存在性 oracle |

密钥惰性读取并封存：首次对账时读取并在进程内固定，之后逐位比对，变化即 503 要求重启。构造 inspector 不读密钥，因此后台登录与普通写在没有这两个密钥时不受影响。

## 前端

两套入口共用同一核对提示。闸门规则：

1. 所有 job 的调用状态都必须 `COMPLETE`；
2. 对启用摘要的目标，必须 `DURABLE_COMPLETE`、`job_state=COMPLETE`、`generation_matches=true`、`controls_held=false`；
3. 只有同时满足才开放"我已核对业务结果"勾选与结束确认。

展示上区分：dispatch 为 HOLD 但 worker 已持久完成（`job_state=HOLD` + `DURABLE_COMPLETE`，需人工处置）、业务报告失败或报告 N 项问题、旧版完成无摘要、代次已变化、控制仍处 HOLD。`REPORTED_OK` 只作为业务声明值显示，不是全量成功证明；只读证据不产生 `can_release`/`can_retry`，结束核对也不解除服务端暂停。

并发保护沿用既有代次：对账返回后重新比对记录 id 与接单回执，旧异步结果不能解锁新记录；对账请求失败时保留状态信息并保持待核对。

## 验证

`tests/writer-dispatch-reconcile.test.js` 覆盖：投影白名单与三个不变量（含私有字段不穿透）、`UNVERIFIABLE` 归一化、字段错配矩阵、真实 inspector 经真实 HTTP root 的 `DURABLE_COMPLETE`（含脱敏：provider 错误、新闻正文、token 均不出现）、只读（无 insert/modify/commit，最多一次 rollback）、401 先于任何快照读、405/400、缺失 reader 与抛错均 503、bootstrap 内 PREPARED 全链路、密钥缺失时该路由 503 而普通读仍可用、前端严格校验与 `can_release:true` 等负例、`summarizeReview` 的混合批次与 HOLD/旧版/缺报告分支、消息不含"业务成功"。

`reconcile.route` 与 `writer-admin-http` 中的字面路由、bootstrap 的两个目标与封存协议接受的 scope，均有互相钉住的断言，避免两处副本漂移。

结果：完整 Stage A 114/114（新增 1 个文件）；新测试在 Node 24.20.0 与 Node 22.22.2 均通过；前端 23 组套件与 Vite 构建通过；冻结 23 项、敏感扫描、候选 legacy 扩展与负向自测均通过。以上全部为离线模型与内存 fixture。

## 未证明与封包影响

- 没有部署、没有云端读取、没有自然运行。网关侧鉴权转发、CORS、缓存策略（客户端 `no-store` 不能替代网关配置）和原生元数据仍需平台实证。
- 本步不重建候选包。`release/prepare-writer-workers.js` 的 `dispatchFiles` 已加入对账与处置相关模块，但**现有 85584b9 后台三包不含这些路由**：三包共用同一 `writer-worker-bootstrap` 字节，必须从同一个干净 40 位 SHA 一并重封，不能只换 adminGateway 一个包。

### 闭包护栏

`tests/writer-package-closure.test.js` 用静态源码图钉住上面这条约束，避免重封时才发现漏文件：

1. `modules` 与 `dispatchFiles` 列出的文件必须真实存在、两表不重叠；
2. 任何 `require('./x')` 必须由某个包真的携带；
3. **导入期闭包**：模块顶层（缩进 0）的 `require` 必须落在同一套包里——四个数据生产者只拿 `modules`，所以这套必须自封闭；
4. `writer-admin-http` **不得**在导入期加载任何 dispatch 模块（否则全部六个生产者的闭包都会被拉穿）；
5. 只属于 adminGateway 的模块不得被生产者模块在导入期引用。

护栏本身做过变异验证：往 `writer-entry.js` 顶部注入一行 `require('./writer-dispatch-queue')` 会立刻报 `eager require outside the shared module set`，还原后恢复通过——不是空转。

- 人工 HOLD 处置与排空、长任务投递（15000ms/最多 135000ms 同步传输仍不能承接 540/180 秒）、资源初始化与密钥供应均未开始。
