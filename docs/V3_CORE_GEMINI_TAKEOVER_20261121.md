# 从 Gemini 接手审计（2026-11-21）

## 结论
迁移已经执行，业务验收尚未闭环，且当前正式结果滞后。禁止继续沿用11-13“尚未部署”的判断，也不能把11-17 Phase6 PASS理解为全功能自然验收通过。

## Gemini完成内容
实际仓库 `_writer-child-owner-20261103`，接手HEAD `2548300`，分支 `codex/writer-nine-bootstrap`，接手时干净。相对交接点d2132c4新增7提交：594613a（探针执行/采集与迁移验证器）、ce11343（申请封存）、754e6fa（隔离执行和预检）、e7dae8e（识别真实TCB_API来源）、c3eeaba（七函数暗部署收据）、df0cb27（停旧/路由/新Timer切换收据）、2548300（部分自然验收收据）。未发现该区间Gen-1/Gen-2业务目录改动；全区间变更集中在probes、tests、release和两份文档。

隔离因果探针最初调用权限失败后停止；另申请改用CloudBase SDK调用，三次请求同实例，后置读到原生Timer请求ID。采集来源是TCB_API，Gemini对旧API假设做离线修正；该隔离结果不代表生产链路业务资格。

11-17已新建7个Node24 Core写函数，关闭旧7Timer、切换/adminGateway、启用7个新Timer；Phase6收据仅列实时3次、新闻1次、抽取1次，生成于当日15:37左右，尚早于22:00日线首跑。它不能覆盖日线/物化/RDE与后台写入/派发整链。

## 本次独立只读复核
31函数中7个新Core均Nodejs24.11/Active；后台路由adminGatewayNode24，读API为apiGatewayNode24；新7Timer存在且cron符合封存日程。旧函数仍保留；本次工具列表不提供原始Enable，未据此独立确认其关闭状态。

正式指针production revision44，交易日11-17，updated_at 11-17T14:01:12.340Z；按created_at倒序读取history，最新亦为11-17正式发布，runtime_status同日。11-20日线22:00及物化08:00均返回WRITER_ADMISSION_CLOSED，RDE同日07:00–23:00查询0日志。日线control=HOLD/active非空，request回执UNKNOWN；物化control=HOLD/active空。实时、新闻、抽取、后台、RDE控制ACTIVE不证明结果新鲜或所有业务正常。

11-17夜间：日线请求a4046996-3a17-4ba6-974d-193dc27ab7a2在22:01:05.781返回WRITER_EXECUTION_UNKNOWN/hold_confirmed=true；物化935dd2ea-d36d-428b-967e-66ba95fb9de2在22:01:13.302返回COMPLETE，内含RDE成功；RDE c5f9cf50-f7e0-4f11-8e9e-aa4a6f346a50在22:01:12.952返回COMPLETE/PROMOTED。物化业务耗时17680ms；bootstrap子调用传输预算15000ms。与父先超时、子迟到完成一致，是优先调查方向，尚非对全部失败原因的终局证明。未将日志中的协议token或签名复制到报告。

当前HOLD保护避免了未经核验的重放，但使后续自然批次无法执行。平台200/ret0只能证明处理正常返回，不证明业务执行成功。不能直接改HOLD为ACTIVE、人工补跑旧UNKNOWN或删除回执。

## 后续四阶段
1. **归因与证据闭合**：核对部署包/真实子调用传输限制、UNKNOWN身份、父子回执和已写表；确认没有遗漏业务与重复执行，冻结修复/恢复方案。
2. **修复验证与受控恢复**：补真实长延迟、丢ACK和迟到完成回放；设计不会依赖盲目延长超时的持久完成/对账或其他合法通道，形成具体申请。获批准后再部署和处置历史HOLD，保留原证据。
3. **全功能自然和后台验收**：日线→物化→RDE的新交易日发布、盘前兜底、实时/新闻/抽取、后台写入及QUEUED消费/终态闭环。不能仅用平台执行报告验收。
4. **稳定观察与收尾**：跨夜间/次日盘前自然批次，核对旧新双跑、队列遗留、回退可执行性、版本与文档。完成条件是业务新鲜与结果可追溯，不是函数Active。

四阶段为目前工作分组，不是固定四次操作，也非完成日期保证。本次用户要求接手审计与说明书，本轮没有生产修复、部署、调用或数据库写。沿用仅V3 Core范围，Gen-1/Gen-2不调整。历史精确批准不能自动延伸为新恢复动作授权。

## 本轮验证与产物
本地 core-causal-requests、core-node24-migration-plan、core-causal-evidence 测试通过，覆盖离线工具模型；不能据此宣称生产健康。线上只读审计摘要为release/v3-core-takeover-audit-20261121.json。详细功能说明为deliverables/V3_CORE_功能说明书_20261121.md。旧README和V368_UPDATE_STATUS部分内容滞后，应以日期较新的执行收据与本次现场审计为准。

## 接手后的推进

11-21 已新增原封存包的日线丢返回/子任务迟到发布回放，复现父 UNKNOWN/HOLD、物化 COMPLETE/HOLD、RDE COMPLETE/ACTIVE 及新旧 tick 均不重发。随后在 `01649a6e1f5fb1c86ccb819e69529e31ca3fc855` 实现三个 Core 同步调用者的剩余预算修复：保留父 120/120/60 秒时限，预留 10 秒收尾，发送前再次扣除已耗时间；无时间则不发送，真正不明仍 HOLD。

完整 Stage A 134/134、Node22 八套相关回归、Stage E、冻结 23/23 与 feature pipeline 11/11 通过。七个 Core 包已封存并真实加载；引擎与后台实际 SDK 回放通过；新调用者搭配线上旧 RDE 包的混合版本回放亦通过。收据为 `release/v3-core-child-budget-candidates-20261121.json`，详细限制和恢复顺序见 `docs/V3_CORE_CHILD_BUDGET_RECOVERY_20261121.md`。

这标志着“复现 + 本地修复候选 + 封包回放”完成，不表示生产恢复。待补平台长延迟资格和自然根 UNKNOWN 的不可变人工处置工具，再形成绑定精确源码、三个调用者包与恢复顺序的新申请。既有 dispatch 处置接口不接受这个 scheduled 根身份，不能捏造 job 或空普查绕过。
