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

- 没有任何部署、云端读写或自然运行；网关鉴权转发、CORS、缓存、原生元数据均未实证。
- 候选包**尚未重封**：现有 `85584b9` 后台三包与宿主不含上述任一新路由。
- 长任务投递仍未解决：15000ms/最多 135000ms 的同步传输承接不了 540/180 秒。缺口不在业务预算，而在"发送后如何得知终态"——当前设计里超过传输预算的执行只能落到 HOLD，由人工处置结案。
- `callFunction` 的异步调用能力、回调/事件投递是否可用，尚未在平台侧确认。这是第三项的前置问题，不是代码问题。

## 本地闭包构建（不构成候选）

在仓外 scratch 目录用现行构建器，从同一干净 SHA 跑了后台三包的真实打包：

- 三个包都构建成功并生成了离线回执（`cloud_mutations: 0`，`status: OFFLINE_ONLY_NOT_DEPLOYED_OR_QUALIFIED`）；
- `adminGatewayNode24` 由 1813 个文件增至 **1822**（新增 9 个模块，其余生成物不变）；
- **构建产出可被 Node 24 真实加载**：`index.js` 正常导出 `main` 与 `getBusinessSdk`，说明导入期 require 全部可解析；
- 声明的 26 个模块与 HEAD **逐字节一致**，无缺失、无漂移；四个生成文件（`index.js`/`writer-sdk.js`/`business.js`/`SOURCE_IDENTITY.json`）齐备。

这一步证明的是"闭包能被打进包并加载"，**不是候选**：没有审批、没有部署、没有平台资格，回执与 ZIP 只留在仓外 scratch，不写入任何收据。

注意：四个数据生产者（日线/实时/新闻/抽取）同样携带 `writer-admin-http` 与 `writer-worker-bootstrap`，字节也变了，但本轮只用后台三包的输入做了构建；它们必须各自用原始输入重封。

## 重封时必须一起处理的

- `adminGateway` 的模块闭包现在是 `modules`（12 个）＋ `dispatchFiles`（14 个，含 `.json`），闭包护栏已钉住；三包共用同一 `writer-worker-bootstrap` 字节，必须从同一干净 40 位 SHA 一并重封。
- 新环境键：`WRITER_NEWS_SIGNING_KEY_HEX`、`WRITER_EXTRACT_SIGNING_KEY_HEX` 由 adminGateway 惰性读取；缺失时只有 `/reconcile` 返回 503，登录与普通后台写不受影响。
- `writer-dispatch-queue` 新增 `release`，宿主包字节已变；宿主候选同样需要重封。
