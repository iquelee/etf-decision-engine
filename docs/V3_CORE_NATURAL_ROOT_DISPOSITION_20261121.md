# V3 Core 自然根请求处置候选（2026-11-21）

## 结果与边界

已实现 `probes/v3-core-recovery/natural-root-disposition.js`，解决现有 dispatch 处置工具无法接收 scheduled 根身份的问题。本轮只做本地实现与验证，**没有连接生产数据库执行此工具，没有关闭槽位、激活控制、部署、调用函数或修改 Timer**。

该文件没有 SDK 客户端、凭据读取、命令行执行器或 HTTP 路由；它必须由另一个经过独立批准的维护执行器显式注入数据库。没有加入任何生产包的模块清单。上一轮封存的三个 Core 调用者预算修复包保持原样，载荷源码仍为 `01649a6e1f5fb1c86ccb819e69529e31ca3fc855`。

## 仅支持一个根生产者

固定环境 `tradingview-etf-d0fa42yy57cbc11b`、集合 `writer_admission_journal_v1`、scope `production/fetchDailyData`，固定 `dailyFetch-2200`，仅接受工作日北京时间 22:00 的自然身份。`request_id` 由现有 `scheduledRequest` 从环境、生产者、触发器和时间重新计算，不能由操作人任意指定另一个 ID。

11-17 现场身份可以重算为：

```json
{
  "target": "fetchDailyData",
  "trigger_name": "dailyFetch-2200",
  "scheduled_for": "2026-11-17T14:00:00Z",
  "request_id": "scheduled:6bec99c98c428472b09209da46605fb52cff4629357dbce9acd040b58d552ae7"
}
```

Gen-1/Gen-2、后台手动身份、dispatch job、物化子身份和其他 Timer 都不接受。物化当前 HOLD/active 空，必须在后续恢复流程里另行验证并激活；不得把它伪装成该根请求交给本工具。

## 两个操作

`createStore({database}).inspect(root)` 在单一事务快照内读取控制、request、token 和人工审计四类精确文档，随后 rollback。它没有 insert/update/commit，输出身份摘要、版本与状态，`can_close/can_release/can_retry` 始终为 false。身份摘要绑定真实 token/owner/epoch，但不输出 token、签名、完整快照或业务载荷。

`close(decision, now)` 只接受 `MANUAL_OPERATOR` / `CLOSE_WITHOUT_REPLAY`。操作人必须提供精确身份摘要、控制 revision、epoch、操作人与证据引用、申请 SHA256、证据 SHA256、决定时间及三项静默证明要求。决定与静默观测必须在五分钟有效窗口内，数据库读取之后再次检查，过期即不写。

这些 SHA 与引用只绑定本次决定，**代码不读取或验证引用文件的内容，也不能把三个 true 变成平台静默证明**。实际使用前，必须独立验证入口封闭、旧执行终态、平台重试/队列均已结清，并封存对应证据；维护执行器还必须把参数绑定到获批申请。

## 一次原子事务完成四份文档

所有读取先于所有写入。控制必须 HOLD 且占用相同根身份，request/token 双索引必须完全相等且均为 UNKNOWN，owner 必须 new，epoch/revision 必须与决定逐字一致。任何 RUNNING、已终态、缺回执、错代、错 token、污染审计或并发漂移都拒绝。

通过后，在同一手动事务中按以下顺序操作：

1. create 不可变 `root-disposition:<sha256>`，保存原控制、原 request 和原 token 的完整 UNKNOWN 快照，以及决定和证据摘要。
2. 复用现有 sealed `finish` 转移，更新原控制：active 清空，revision 加一，owner/epoch 保持，**state 仍为 HOLD**。
3. 更新原 request/token 为永久关闭的 COMPLETE 双回执，保留原身份。
4. 只提交一次。

新审计和原有三文档一起提交或一起回滚，不会出现“旧 UNKNOWN 已丢失但人工审计未落盘”的中间状态。无需新集合或索引，业务表、dispatch job、队列、其他 scope 均不写。

原回执 COMPLETE 在此仅表示**身份永久关闭、防止重放**。`inspect` 结合不可变人工审计始终显示 `MANUALLY_CLOSED`、`business_status: NOT_ASSERTED`，不把人工结案当成原业务成功；即使未来经另一个获批步骤激活控制，这个历史标记也保留。未经完整核对的缺失业务不能靠此工具补齐。

## 不明结果与后续操作

写入阶段失败且 rollback 确认，审计和三个原文档均不生效。rollback 本身不明则停止，不能再自动 rollback 一次。

commit 一经提交，无论异常发生在服务端落盘前还是之后，都返回 `COMMIT_OUTCOME_UNKNOWN`。没有自动回读充当确认、重提 commit、补偿、重新关槽、业务调用或激活。只有另一次明确安排的只读 `inspect` 才能判断审计与终态是否同时存在。

完全相同的操作人决定若已落盘，仅 rollback 读取并返回 already；变更证据、决定或原始绑定信息则拒绝覆盖。没有自动调用这一分支的循环。超过决定有效期，使用只读核验，不通过修改时间戳重新执行旧决定。

## 验证

`tests/core-natural-root-disposition.test.js` 包含 49 个离线场景：精确根身份、脱敏投影、四文档单事务、UNKNOWN 原快照保留、同身份/新 tick 均不重跑、重放不二次写、过期/非法/Gen 输入零数据库操作、读取耗尽证据窗口、调用后参数变更隔离、RUNNING/旧 COMPLETE 拒绝、双索引/控制/审计污染、逐写入失败和零匹配全回滚、commit 前后 ACK 丢失、rollback 不重试、并发处置与 revision 漂移、后续独立激活仍显示人工关闭。

- Node24 完整 Stage A：135/135。
- Node24 真实捕获 database 1.4.1 + EJSON 内存传输：49 场景通过、零网络。
- Node22 同一套 49 场景通过。
- 冻结校验 23/23、Gen-1 feature pipeline 11/11 通过。

以上不证明服务端快照隔离、平台静默、当前线上身份或旧日线的完整业务覆盖。定位收据为 `release/v3-core-natural-root-disposition-20261121.json`。

## 下一工作包

先完成父调用预算的隔离长延迟验证，再制作生产恢复执行器与精确申请：新鲜只读预检 → 关闭获批范围入口 → 在途/重试终态普查 → 更新三个调用者 → 只读核对历史业务 → 审计关旧根槽（仍 HOLD）→ 物化先恢复、日线最后恢复 → 新自然批次与次日盘前验收。每个写动作只做批准的那一次，发生异常或漂移停止。此文档和候选代码本身不授权这些步骤。
