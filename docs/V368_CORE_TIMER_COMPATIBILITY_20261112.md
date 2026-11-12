# V3 core Timer 空消息兼容（2026-11-12）

当前仅修改本地候选，未部署、未调用云函数、未由代理修改云配置。历史两份八包封存收据保留原样；必须重新封存并更新申请后才能部署。所有既有授权位仍为 false。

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

1. 本地兼容测试、既有 Timer/拉队列测试和完整门禁。
2. 从干净源码 SHA 生成新的 Core 包与独立收据，保留旧收据；更新部署申请和触发器政策，所有授权位保持 false。
3. 只读核验初始化与云配置，制定绑定新源码/包 SHA 的平台验证及 O1 金丝雀申请。未经单独批准不部署、不调用、不修改 Timer/IAM。

部署范围校验器对旧申请的 PASS 仅表示历史包和历史申请一致；`SEAL_PREDATES_HEAD` 出现时不得把它作为当前源码放行证据。
