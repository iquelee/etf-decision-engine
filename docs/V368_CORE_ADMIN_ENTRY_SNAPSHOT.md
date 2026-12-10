# V3 core 后台入口：现状快照

2026-11-11。本文件回答"现在是什么"，不记录任何执行动作的时间顺序；变更历史在 [更新记录](V368_UPDATE_STATUS.md)，设计与取舍分别在 [精确对账](V368_CORE_RECONCILIATION_API.md)、[持久终态](V368_CORE_DURABLE_COMPLETION.md)、[HOLD 处置](V368_CORE_HOLD_DISPOSITION.md)。

## 后台路由

`adminGatewayNode24` 上共有四条与 dispatch 相关的精确入口，全部走同一套维护闸门与会话鉴权：

| 路由 | 方法 | 作用 | 副作用 |
| --- | --- | --- | --- |
| `/api/admin/dispatch/status` | GET | 八字段任务状态 | 无（不消耗操作 ID、不依赖维护 OPEN） |
| `/api/admin/dispatch/reconcile` | GET | 十四字段精确对账，含 `disposition` | 无（单快照事务内读取后 rollback） |
| `/api/admin/dispatch/disposition` | POST | 人工结案：写不可变记录并关槽 | 写 1 条处置记录 + 关 1 个执行槽 |
| `/api/admin/dispatch/drain` | POST | 排空：审计 → 放队列 → 激活控制 | 写 1 条排空记录 + 队列控制 + 子控制 |

四条都不经过原后台业务 `local` 路径。前两条是只读，后两条必须经过维护闸门、会话鉴权和稳定操作 ID。

## 不变式

- 任何只读快照都不产生 `can_release`/`can_retry`；三个值恒为 `false`/`false`/`true`，由投影层断言而非透传。
- 派发 job 文档在处置与排空全程**不被改写**；HOLD 是终态，`claim` 对非 `PREPARED` 恒返回 `NO_AUTOMATIC_RETRY`。
- 处置把身份永久关闭（重投返回 `ALREADY_COMPLETE`），但**不声称业务成功**；业务轴仍是 `business_status`，`REPORTED_OK` 只是声明值。
- 处置记录与排空记录都只能 `create`，`decode` 逐字节比对；损坏即降为不可确认，不覆盖重写。
- 操作人由服务端固定为 `admin:console`（共享口令无主体字段）。多管理员必须先给会话加主体，再改记录来源。

## 已证明（离线）

- Stage A 120/120；对账、处置、排空、闭包四类新测试在 Node 24.20.0 与 22.22.2 双跑通过。
- 处置与排空的重放都收敛：不产生第二条记录、不二次关槽、不二次激活。
- 关槽失败、激活失败都留下**可见且可恢复**的中间态，同一请求重试即可继续。
- 闭包护栏（`tests/writer-package-closure.test.js`）经变异验证有效。

## 未证明

- 没有任何部署、云端写或自然运行；只有一次只读漂移核验（[线上漂移](V368_CORE_ONLINE_DRIFT_20261111.md)），未下载代码包、未调用任何函数。网关鉴权转发、CORS、缓存、原生元数据均未实证。
- **已统一重封，但未获资格**：七个 Core 包与宿主现由同一源码 SHA 构建，收据见 `release/runtime24-writer-core-entry-candidates.json`。`85584b9`/`b91e791`/`87aab34` 三份旧收据仍是各自构建的独立记录，不被覆盖也不被冒充。
- 长任务投递仍未解决：15000ms/最多 135000ms 的同步传输承接不了 540/180 秒。缺口不在业务预算，而在"发送后如何得知终态"——当前设计里超过传输预算的执行只能落到 HOLD，由人工处置结案。
- `callFunction` 的异步调用能力已确认**不存在**于封存的 SDK 2.11.0（`async` 参数在源码里被注释）。换通道属于新的一类授权，不是代码问题。

## 本地闭包构建（不构成候选）

在仓外 scratch 目录用现行构建器，从同一干净 SHA 跑了后台三包的真实打包：

- 三个包都构建成功并生成了离线回执（`cloud_mutations: 0`，`status: OFFLINE_ONLY_NOT_DEPLOYED_OR_QUALIFIED`）；
- `adminGatewayNode24` 由 1813 个文件增至 **1822**（新增 9 个模块，其余生成物不变）；
- **构建产出可被 Node 24 真实加载**：`index.js` 正常导出 `main` 与 `getBusinessSdk`，说明导入期 require 全部可解析；
- 声明的 26 个模块与 HEAD **逐字节一致**，无缺失、无漂移；四个生成文件（`index.js`/`writer-sdk.js`/`business.js`/`SOURCE_IDENTITY.json`）齐备。

这一步证明的是"闭包能被打进包并加载"，**不是候选**：没有审批、没有部署、没有平台资格，回执与 ZIP 只留在仓外 scratch，不写入任何收据。

注意：四个数据生产者（日线/实时/新闻/抽取）同样携带 `writer-admin-http` 与 `writer-worker-bootstrap`，字节也变了，但本轮只用后台三包的输入做了构建；它们必须各自用原始输入重封。

## 重封结果

七个 Core 包与宿主已从同一干净 SHA 构建，收据 `release/runtime24-writer-core-entry-candidates.json`：

| 组 | 包 | 文件数 |
| --- | --- | ---: |
| admin | runDecisionEngineNode24 | 1814 |
| admin | materializeIndicatorsNode24 | 1806 |
| admin | adminGatewayNode24 | 1822 |
| data | fetchDailyDataNode24 | 1782 |
| data | fetchRealtimeDataNode24 | 1806 |
| data | fetchFundamentalNewsNode24 | 1741 |
| data | extractFundamentalNode24 | 1741 |
| host | writerDispatchNode24 | 1719 |

八个包的 `index.js` 都做过真实加载（导出 `main` 为函数），ZIP 与逐文件 map 一一对应，源内声明的模块与 HEAD 逐字节一致。收据明确写着 `deployment_authorized: false`、`cloud_mutations: 0`、`platform_qualification: NOT_PROVEN`。

维持不变的约束：

- `adminGateway` 的模块闭包是 `modules`（12 个）＋ `dispatchFiles`（14 个，含 `.json`），闭包护栏已钉住；三包共用同一 `writer-worker-bootstrap` 字节，今后任何一次重封仍必须同一 SHA 一起做。
- 新环境键 `WRITER_NEWS_SIGNING_KEY_HEX`、`WRITER_EXTRACT_SIGNING_KEY_HEX` 由 adminGateway 惰性读取；缺失时只有 `/reconcile` 返回 503，登录与普通后台写不受影响。
- 宿主含 `writer-dispatch-queue.release`；宿主包内**没有**签名 key、触发器或环境值。

## 部署申请

要批准什么写在[部署申请](V368_CORE_DEPLOYMENT_APPLICATION.md)，逐项取值在 `release/runtime24-writer-core-deployment-scope.json`，由 `scripts/verify-deployment-scope.js` 用六处独立来源重算。四点必须与本节一起读：

- **签名密钥不是一个，是七个。** 每个生产者都有自己的 `WRITER_*_SIGNING_KEY_HEX`；`adminGateway` 另需新闻、抽取两个密钥，但那两个只影响 `/reconcile`，缺则 503。
- **迁移期没有兼容调用方。** 旧后台直接调四个数据函数且是 fire-and-forget，被拒仍回"已触发"；新后台把四个都改成入队，由各 writer 在下一个 tick 自己取。任何单元单独上线都会带来已登记的回归。
- **包内 `config.json` 的 `triggers` 是空数组。** 按该配置部署会删掉现有定时器；保留调度必须显式重建触发器并把 Message 设为 `writer-root-timer-v1`。
- **附加信息只能在控制台配。** SCF 的 `Message` 默认空串，候选却要求 `writer-root-timer-v1` 且事件恰好四键；MCP 的 `createFunctionTrigger` 没有 message 参数。不配就部署 = 每个 tick 静默拒绝。见[定时器 Message 确认](V368_CORE_TIMER_MESSAGE_20261111.md)。
- **拉模型已重封，宿主已撤销。** 收据 `runtime24-writer-core-entry-candidates-pull.json`（`21aa05db89fe`，八个包 14,256 文件）；`writerDispatchNode24` 不再作为新建项，只保留包做对照。见[拉模型派发](V368_CORE_PULL_DISPATCH.md)。
- **异步通道不是"平台没有"，而是"我们发不出、也收不回"。** 平台支持 `Invoke` + `invokeType=Event`，但封存 SDK 无该参数、管理面也无，且五个生产者没有完成摘要。见[异步通道核验](V368_CORE_ASYNC_CHANNEL_VERIFICATION.md)。
- **拉模型已经把宿主摘出关键路径。** 四个数据生产者在自己的定时器上先排空本目标队列，再决定是否跑当次定时执行；代码已落地、未重封。见[拉模型派发](V368_CORE_PULL_DISPATCH.md)。
