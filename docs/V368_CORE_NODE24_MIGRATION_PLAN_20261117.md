# V3 Core `*Node24` 新函数迁移、排空与协调切换方案（2026-11-17）

状态：**OFFLINE_APPLICATION_NOT_AUTHORIZED_NOT_APPLIED**。本方案仅限 V3 Core 七个写入函数，**绝对禁止调整 Gen-1/Gen-2 代码、配置或触发器**。授权位全为 `false`，云端写/调用计数全为 `0`。在因果探针独立申请或生产迁移独立申请获用户明确批准前，不执行任何云端变更。

## 一、为何采用 `*Node24` 新函数并排切换路线

CloudBase 官方更新接口文档明确声明 Runtime 仅创建时可设、创建后不支持修改；`scripts/verify-deployment-scope.js` 对原位升级申请继续保持 `deployment_ready: false / BLOCKED_RUNTIME_IMMUTABLE`。因此生产升级必须通过创建七个 `*Node24` 新函数并协调切换路由与触发器实现。

全部七个候选包已从修复拉取队列按目标排空后的干净源码 `deddc99997ce175667de4fb64bed6685997dd262` 以 `deployment: 'candidate-node24-v1'` 重新封存（旧 `7c25944` 早于队列按目标排空修复，严禁部署）：

| 生产者（旧 Node16.13） | 新物理函数 & 签名目标（Node24.11） | 文件数 | 包字节 | ZIP SHA256 | 超时/内存 | 保留的触发器（`cloudbase-core-v1`，空 `Message`） |
| --- | --- | ---: | ---: | --- | ---: | --- |
| `runDecisionEngine` | `runDecisionEngineNode24` | 1814 | 3,942,188 | `e4f7f5fc8af83e80e87cd6a0079308d46257b9e61ed618b78444bd49bc2a897c` | 120s / 256MB | 无 |
| `materializeIndicators` | `materializeIndicatorsNode24` | 1806 | 3,869,841 | `e4fe85521e92b614fa317870b7a0ec38ec4a95fbbfa991833c865e9c9635a63a` | 120s / 256MB | `dailyPipeline-0800` |
| `adminGateway` | `adminGatewayNode24` | 1823 | 3,952,252 | `9cc960af86db357fd2cb7cdd37b81feb95b43618224af60f2a5c04137388a956` | 60s / 256MB | 无（路由 `/adminGateway`） |
| `fetchDailyData` | `fetchDailyDataNode24` | 1788 | 3,831,914 | `1edaccb660325a81fe48a7af6e010b46ccd111ce879db5fb7763de0423b1f02e` | 120s / 256MB | `dailyFetch-2200` |
| `fetchRealtimeData` | `fetchRealtimeDataNode24` | 1812 | 3,905,611 | `fbfad1146948af0c113a5b499ee4faaf924d51f9a5262735f6679d158c6af6c4` | 60s / 256MB | `realtime-5min` |
| `fetchFundamentalNews` | `fetchFundamentalNewsNode24` | 1747 | 3,656,938 | `5acf91ea14530c81b54c5bb87677f53c1ff498ad8a11544c3c98cf55c94b1cb0` | 540s / 256MB | `newsFetch-1630`、`intelFetch-30min` |
| `extractFundamental` | `extractFundamentalNode24` | 1747 | 3,658,179 | `72dcb965a90d483bd2899c0e1857984aafa3b549fe11be5c299e120b962c8510` | 180s / 256MB | `newsExtract-1640`、`intelExtract-30min` |

离线核验模块 `probes/v3-core-platform/node24-migration-plan.js` 已实盘核对上述 7 个 ZIP、`.files.json`、`SOURCE_IDENTITY.json`、`config.json`（均 `triggers: []`）及 `index.js`（均绑定 `deployment: 'candidate-node24-v1'`）。

## 二、切换前硬前置（必须由新鲜只读预检确认）

1. **数据库与索引**：集合 `writer_admission_journal_v1` 已建好 12 条初始控制记录（7 条 `control:<sha256>`、`owner: "new"`、`state: "ACTIVE"`；4 条 `dispatch-queue:control:<target>`、`state: "OPEN"`；1 条 `rollout:adminGateway`、`state: "OPEN"`）及复合非唯一索引 `dispatch_pull_discovery` (`kind, environment, scope, state, target, job_id`)，且 11-12 之后未发生漂移。
2. **环境变量供应（不读密钥值、不进日志/仓库）**：
   - 七把签名密钥由操作人本机提供并按 `deriveEnvNames` 核验键名映射（父函数包含自身 + 下游子函数；`adminGatewayNode24` 含条件对账键 `WRITER_NEWS_SIGNING_KEY_HEX`、`WRITER_EXTRACT_SIGNING_KEY_HEX`）。
   - 既有业务环境变量名在创建新函数时同步重供：`DECISION_ENV`（7 函数按原配置）、`FRED_API_KEY`（`fetchDailyDataNode24`）、`DEEPSEEK_API_KEY`（`extractFundamentalNode24`）。
3. **平台前提**：切换执行前须先完成 `writerCoreCausalProbe20261113` 平台隔离因果与来源验证，并针对 5 个定时函数确认非空/四键事件与实测一致；旧后台直调路径在 `/adminGateway` 切换到 `adminGatewayNode24` 前作为同一相互依赖单元处理（切完路由前禁止启用新 Timer 产生双跑）。

## 三、六阶段协调切换顺序（`verifyCutoverPhaseTransition` 强制门控）

1. **`PHASE_1_PREFLIGHT`（只读预检）**：新鲜核对 7 个 `*Node24` 名称均空闲、旧 7 个 `Nodejs16.13` 函数与 7 个 Timer 状态、`/adminGateway` 与 `/apiGateway` 路由、集合记录与 `dispatch_pull_discovery` 索引、7 个 `deddc99` 包哈希。
2. **`PHASE_2_DARK_CREATE_AND_CONFIG_NODE24`（暗部署新函数，零 Timer）**：通过原生 `tcb/CreateFunction` 创建全部 7 个 `*Node24` 函数（`Runtime: Nodejs24.11`、256MB、复用既有 `TCB_QcsRole` 与 CLS logset/topic、**`triggers: []`**），配置异步策略（`MsgTTL: 600, RetryNum: 0`）及环境变量名，逐个回读 `Active` 状态、超时与 `CodeSize`/`CodeSha256`。此阶段无新定时触发、无流量切换。
3. **`PHASE_3_CLOSE_LEGACY_AND_PROVE_QUIESCENCE`（停旧与旧链静态证明）**：
   - **在非交易/无调度边界窗口**关闭全部 7 个旧函数触发器（`Enable: 'CLOSE'`），同时临时禁用 `/adminGateway` 路由（或待下一步瞬时切换前停用旧后台入口）。
   - 使用 `verifyLegacyQuiescence` 对全部 7 个旧函数执行**全分页 CLS 日志核查**：窗口必须覆盖 `[legacyClosedAtMs - max_timeout_ms, quiescenceObservedAtMs]`，`hasMore: false`，每条请求都有 `START` + `END` + `Report`，`legacyClosedAtMs` 之后零新启动，若出现非 `200/0` 或 `432` 失败必须等到 `startMs + MsgTTL` 过期后方可通过。
   - 若有任何派发目标停在 `HOLD`，必须使用 `buildVerifiedDrainCensus` 进行全分页（`orderBy: job_id`、`hasMore: false`、1–64 条且全部 `COMPLETE`/`HOLD`、所有 `HOLD` 均已落不可变处置记录）生成 `census_reference` 与 `evidence_reference`，再经 `writer-drain-store.js` 执行审计→释放按目标队列→激活控制。禁止凭人工勾选 `complete:true` 或空列表跳过。
4. **`PHASE_4_SWITCH_ADMIN_GATEWAY_ROUTE`（切换后台网关路由）**：通过 `ModifyHTTPServiceRoute` 仅将静态域 `/adminGateway` 的 `UpstreamResourceName` 从 `adminGateway` 切至 `adminGatewayNode24`（保留其余路由字段，不动 `/apiGateway`）；并恢复 `/adminGateway` 为启用状态。此后所有前端后台写操作直接落新准入与持久化派发队列，消除旧后台向新子函数发未签名直调或误报成功的窗口。
5. **`PHASE_5_CREATE_NODE24_TIMERS`（启用 7 个 `*Node24` 定时器）**：仅当 `PHASE_3`（7 个旧 Timer 关闭 + 旧链静默验证 `PASS_LEGACY_QUIESCENCE_VERIFIED` + 排空普查完成）与 `PHASE_4`（`/adminGateway` 已指向 `adminGatewayNode24`）全部门控通过后，按固定 `policies` 为 5 个 `*Node24` 生产者创建 7 个原生定时触发器（`cloudbase-core-v1`）。**旧新同时执行业务未防住前严禁进入本阶段。**
6. **`PHASE_6_NATURAL_ACCEPTANCE`（自然时点验收）**：禁止以控制台/手工调用作为证明；等待各 `*Node24` 函数在各自自然 cron 时点触发，核对 `writer_admission_journal_v1` 回执、业务表写入、端到端链式调用（`fetchDailyDataNode24` → `materializeIndicatorsNode24` → `runDecisionEngineNode24`、`adminGatewayNode24` 队列入队与按目标拉取排空、`fetchFundamentalNewsNode24`/`extractFundamentalNode24` 原子完成摘要）。

## 四、四阶段受控回退策略（`verifyRollbackTransition` 强制门控）

全程**严禁删除 7 个旧 `Nodejs16.13` 函数**、**严禁删除任何 `writer_admission_journal_v1` 控制/回执/派发/处置/排空记录**。顺序固定：

1. **`ROLLBACK_1_CLOSE_NODE24_TIMERS`**：关闭全部 7 个 `*Node24` 定时器（`Enable: 'CLOSE'`）。
2. **`ROLLBACK_2_RESTORE_ADMIN_GATEWAY_ROUTE`**：将 `/adminGateway` 的 `UpstreamResourceName` 切回 `adminGateway`（需确认 7 个 `*Node24` 定时器已先关闭）。
3. **`ROLLBACK_3_PROVE_NODE24_QUIESCENCE`**：全分页核查 7 个 `*Node24` 函数 CLS 日志至全部在途调用及已排队重试达终态/过 TTL，确认 `*Node24` 在途为 0。
4. **`ROLLBACK_4_RESTORE_LEGACY_TIMERS`**：仅当 `*Node24` 静默验证通过且在途为 0 后，重新启用 7 个旧 `Nodejs16.13` 定时器，严防回退期间旧新双跑。`*Node24` 函数与相关 journal 记录保留供离线审计与后续清理单独申请。

## 五、已封存申请引用

- 控制源码：`594613a8e8a0dcfae3b5b9cdb121726152dc3106`
- 载荷源码：`deddc99997ce175667de4fb64bed6685997dd262`
- 仓外完整申请：`D:/AI-Projects/Codex/etf-decision-engine/_v3-core-review-20261027/new-name-migration-deddc99-20261117/APPLICATION.json`
- 申请 SHA256：`27801f49d0a3331e817c3ab359b672ed5cb20075c15429c5d4d0e38ff9716c75`
- 仓库定位收据：`release/runtime24-core-new-name-migration-application-20261117.json`
- 状态：**OFFLINE_APPLICATION_NOT_AUTHORIZED_NOT_APPLIED**
