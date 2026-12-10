# V3 core：线上漂移只读核验（2026-11-11）

本文件记录一次**只读**线上核验。没有部署、调用、配置变更或任何写操作；函数环境变量值全程脱敏（只拿到键名与长度）。

## 方法与边界

- 通过已登录的 CloudBase 连接器绑定环境 `tradingview-etf-d0fa42yy57cbc11b`（账号级凭据，地域 ap-shanghai），随后只调用 `listFunctions` / `getFunctionDetail` / `listFunctionTriggers`。
- `Auth` 动作只做了本地会话的 `set_env`，不修改任何云资源。
- 本文所有"未变"结论都基于**修改时间 + 代码包大小**，不是逐字节比对；逐字节比需要下载代码包，属另一次动作。

## 现状：22 个函数

| 函数 | Runtime | 最后修改 |
| --- | --- | --- |
| gen1EvidenceWriter | Python3.10 | 2026-11-05 16:25 |
| gen1CosProbe | Python3.10 | 2026-11-05 10:44 |
| gen1ReadProxy | Python3.10 | 2026-11-05 10:26 |
| gen1RolelessProbe | Python3.10 | 2026-11-05 09:37 |
| gen1CapturePilot | Python3.10 | 2026-11-05 10:26 |
| writerEntryWorker24 | Nodejs24.11 | 2026-11-02 14:27 |
| writerEntryFacade24 | Nodejs24.11 | 2026-11-02 14:26 |
| writerJournalRuntime24 | Nodejs24.11 | 2026-10-30 07:35 |
| writerAdmissionRuntime24 | Nodejs24.11 | 2026-10-29 19:17 |
| apiGatewayNode24 | Nodejs24.11 | 2026-10-29 09:21 |
| apiGatewayRuntime24 | Nodejs24.11 | 2026-10-27 18:11 |
| check-work | Nodejs20.19 | 2026-10-21 14:49 |
| runGen2ShadowEod | Nodejs16.13 | 2026-10-28 10:42 |
| runGen1ShadowEod | Nodejs16.13 | 2026-11-03 11:02 |
| extractFundamental | Nodejs16.13 | 2026-09-09 10:22 |
| fetchFundamentalNews | Nodejs16.13 | 2026-09-08 11:34 |
| adminGateway | Nodejs16.13 | 2026-10-08 11:40 |
| apiGateway | Nodejs16.13 | 2026-10-27 13:40 |
| runDecisionEngine | Nodejs16.13 | 2026-10-28 09:44 |
| materializeIndicators | Nodejs16.13 | 2026-10-08 16:50 |
| fetchRealtimeData | Nodejs16.13 | 2026-10-08 16:49 |
| fetchDailyData | Nodejs16.13 | 2026-09-10 14:27 |

## 结论

**1. 七个 Core writer 一个都还没迁到 Node24。** `fetchDailyData` / `fetchRealtimeData` / `fetchFundamentalNews` / `extractFundamental` / `runDecisionEngine` / `materializeIndicators` / `adminGateway` 全部仍是 `Nodejs16.13`，与 2026-11-03 的观察一致，本阶段没有漂移。`apiGateway` 同样还是 16.13。

**2. `apiGatewayNode24` 确实存在**（Nodejs24.11，2026-10-29），与交接所说"reader 已迁移"一致。

**3. 六个 `writer*24` 是此前阶段的探针/运行时，不是七个 Core。** 它们的名字（`writerEntryFacade24`、`writerJournalRuntime24`、`writerAdmissionRuntime24` 等）容易和候选包混淆，但它们不是要替换的那七个。

**4. 11-04/11-05 新增了五个 Python3.10 的 `gen1*` 函数**，超出 2026-11-03 的 17 函数基线，且不在我们持有的任何清单或 ARTIFACT_INDEX 里。它们与 V3 core 无关，但会改变"全环境基线"的口径——任何按函数总数或按环境的对比都必须先把这五个排除。

**5. `AsyncRunEnable` 在所有 22 个函数上都是 `FALSE`。** 这给长任务补上了第二道锁：平台侧确实有"异步执行"这个开关（字段存在），但每个函数上都是关闭的；而封存 SDK 2.11.0 的 `callFunction` 里 `async` 参数被注释掉，根本传不过去。两道锁互相独立，缺一不可。

**6. `fetchDailyData` 线上只有一个 timer**：`dailyFetch-2200`，cron `0 0 22 * * 1-5 *`（2026-09-17 后未改）。而该函数头部注释与 `cloudbaserc.example.json` 都写着"定时 15:30/22:00"两个时点。**15:30 的触发在线上不存在**——要么被删过，要么从未创建。这属于运行事实与文档口径的冲突，登记在此，不自行判定哪个是准的。

**7. `adminGateway` 配置**：60 秒超时、256MB、`index.main`、环境变量只有 `DECISION_ENV`。**没有任何签名密钥**，与候选收据里 `signing_keys: ABSENT` 一致。（对账路由需要 `WRITER_NEWS/EXTRACT_SIGNING_KEY_HEX`，属于待供应的新变量。）

**8. `fetchDailyData` 配置**：120 秒、256MB、`DECISION_ENV` + `FRED_API_KEY`。其 `CodeSize` 为 **3,936,596**，与封存输入 `fetchDailyData.zip` 的字节数**完全相同**，且修改时间（09-10）早于捕获日期（11-03）——两者合起来说明该函数自捕获以来没有被重新部署过。

## 对封存候选的含义

- 候选包期望 `Nodejs24.11`、特定 timeout/memory，而线上是 16.13。**切换是运行时与配置变更**，不是"上传代码包"那么简单；必须作为单独的精确申请，逐函数写明 runtime/timeout/memory/环境变量/触发器。
- 现有候选**不能整体直接切换**：七个 writer 之间靠同步 `callFunction` 串联，任何一个先切到 24 都会与仍为 16 的上下游产生协议/运行时错配。
- `AsyncRunEnable` 若要打开，是函数级配置写，属于另一类审批。

## 没有做的事

没有部署、没有调用任何函数、没有改配置/触发器/IAM/环境变量、没有下载代码包、没有创建或删除任何资源。环境变量值未被读取（全部为 `***`）。
