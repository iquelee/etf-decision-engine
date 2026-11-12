# V3 core Timer 空消息兼容（2026-11-12）

当前仅修改本地候选，未部署、未调用云函数、未由代理修改云配置。下文保留 Timer 修复时发现 P8 的过程；后续已用显式原位模式修复并重新封包，见[当前结果](V368_CORE_IN_PLACE_IDENTITY_20261112.md)。平台资格仍未证明，所有授权位仍为 false。

## 依据与更正

操作人截图显示 CloudBase Timer 编辑器只有 name/type/config；SCF 上海 default 命名空间只有无关 hearback 函数，未找到 CloudBase 环境对应命名空间。这不能证明不存在其他配置接口，但不足以继续指导用户配置 Message。撤回旧 SOP 中“进入 SCF 编辑附加信息”和“删除重建”的指引。

[CloudBase 官方日志文档](https://docs.cloudbase.net/en/cli-v1/functions/logger)的历史示例给出空 Message 的四字段 Timer 事件；[Timer 文档](https://docs.cloudbase.net/en/cloud-function/timer-trigger)展示 name/type/config 配置。[运行环境文档](https://docs.cloudbase.net/cloud-function/function-configuration/env)说明 TRIGGER_SRC 的 timer 来源。这些是文档依据，不能替代本环境实际 Node24 事件、来源元数据和重试稳定性证据。

## 受限兼容

`writer-timer-identity` 默认 `marked-v1` 契约不变。bootstrap 仅对五个 Core Timer 生产者显式启用 `cloudbase-core-v1`：日线、物化、实时、新闻、抽取（共七个触发器）。profile 限固定生产环境及 new owner，接受 Message 空串或旧标记。RDE/admin 没有新增 Timer；Gen-1 标记和 Gen-2 REPLAY 契约不变。

依然要求可信 SDK 无事件参数的 `getCloudbaseContext()` 来源为 timer、固定环境、正确函数和 Node24、完整四字段、已登记名称、严格 UTC 时间及原 UTC+8 cron。缺失 Message、null、对象、任意字符串、额外业务字段均拒绝。仅允许既有规则剥离空 tcbContext/userInfo；不从输入推导来源。

业务原样接收事件，不把空消息改写成标记。去重 ID 仍由环境、生产者、触发器和规范化时间决定，因此同一 tick 的消息表示变化不能触发二次业务执行。

## 操作人与代理的当前进度

截图显示操作人已导入 12 条记录（12 成功、0 失败），创建指定六字段非唯一索引，并为七个 Core 函数配置签名变量。代理没有读取密钥文件或值。截图不能证明密钥复制一致、长度正确、ACL、全部记录内容或实时云状态；这些仍待只读核验。用户已做配置写，不能再声称生产环境完全未变。

Timer 未确认有任何保存操作，继续保留。不要重新导入、重建集合/索引、删除临时导入文件或修改 Gen-1/Gen-2。

## 下一顺序

新封存源码 `3ea0d892b3dcfc391d837cd2129f08a8468cf66e`，收据 `release/runtime24-writer-core-entry-candidates-pull-timer.json`，只含七个 Core 包、12,537 文件，无新宿主包。逐 ZIP 与 map 一致，声明源码逐项等于 Git blob；七个入口真实 require 成功，未调用 main。原两个八包收据未改。

发现 **P8：现有函数名与候选身份不匹配**。候选要求 `producer + Node24`，申请却更新现有 `producer` 名称；子调用也发往 Node24 名称。离线用真实目标名称作 context，七个入口全部在访问存储之前拒绝。证据在新封存目录 `EXISTING_NAME_CHECK.json`。这不是待云端碰运气的项目，必须先在本地修正部署身份/调用路由并补测、再重封；不得仅放松函数名校验，也不得绕过范围新建七个函数。

1. 已完成 P8 的本地修复与新七包封存，旧收据保留。
2. 已重新登录并只读核验初始化、配置键名、触发器和线上输入身份；密钥值未读取。
3. 准备隔离平台资格验证，再制定绑定新源码/包 SHA 的 O1 金丝雀申请。未经单独批准不部署、不调用、不修改 Timer/IAM。

部署范围校验器的 PASS 仅表示申请事实一致，不能代表具备部署资格。旧 Timer 收据会输出 `ENTRY_FUNCTION_NAME_MISMATCH`；新原位收据必须独立核对物理名、签名目标、包内 profile 及只读快照。不能仅删除 P8 伪造修复。`SEAL_PREDATES_HEAD` 出现时必须重封。
