# V3 Core 生产恢复准备（2026-11-21）

## 本轮产出及执行边界

新增两个维护候选：`probes/v3-core-recovery/natural-activation-store.js` 和 `quiescence-plan.js`。前者补齐自然根请求审计关闭之后的下游先行恢复，后者计算生产实际重试政策下的观察窗口。本轮仅只读盘点、离线代码与测试，生产写入、函数调用、Timer开关、配置、部署、签名密钥读取及Gen-1/Gen-2变更均为0。

这两个模块都没有SDK客户端、CLI/HTTP入口或生产包接线。它们需要外部宿主显式注入数据库、获批决定和已独立核验的证据；目前不能直接执行生产恢复。不得把本文件或模块测试通过当作部署批准。

## 新只读盘点

日线控制仍为HOLD/epoch1/revision2，占用11月17日自然根请求，回执UNKNOWN。物化为HOLD/epoch1/revision3/active空；RDE为ACTIVE/epoch1/revision2/active空。后台rollout仍OPEN/revision0。正式指针停在11月17日、revision44。

正确使用kind=dispatch普查，当前派发任务0；未完成dispatch_cycle为0。四个目标队列控制均OPEN/active空/after空。这只是本轮只读时点，不是未来恢复时的静默证明。早先用不匹配kind查询得到的空结果不纳入完整性证据。

日线按日期独立核对：

| 日期 | 文档数 | 结构有效日线 | 显式is_final | 510300基准 |
| --- | --- | --- | --- | --- |
| 11-17 | 6 | 6 | 6 | 存在 |
| 11-18 | 5 | 0 | 0 | 缺失 |
| 11-19 | 5 | 0 | 0 | 缺失 |
| 11-20 | 5 | 0 | 0 | 缺失 |

后面三天的主池文档volume=null；抽样source=realtime，与现有fetchRealtimeData暂存当日记录的行为一致。文档存在不能替代正式日线完整。当前行也不能归因证明11月17日全部可选宏观、海外行情等写入成功；旧身份关闭后仍保留business_status=NOT_ASSERTED。没有修改这条实时逻辑、共享基准逻辑或Gen功能。

## 生产观察窗口不能复制隔离配置

七个现有Node24 Core函数原生读回均为MsgTTL21600、默认运行错误重试2、432资源错误重试-1/间隔60秒。初始化上限均65秒；日线/物化/RDE上限120秒、后台/实时60秒、新闻540秒、抽取180秒。

计划器保留三条同步调用边：日线→物化、物化→RDE、后台→RDE。由于尚未独立证明所有排队失败路径只在根节点消费一次TTL，默认对每一跳累计TTL、初始化和执行上限，再加60秒余量：当前最大模型为65,415秒，即18小时10分15秒。假设仅入口排队的较短模型为22,265秒，即6小时11分5秒；它不是当前获准使用的静默期限。

以上是保守候选模型，不是腾讯云对排队/截止行为的证明，也不是已经开始的维护倒计时。真实cutoff必须在全部入口封闭并读回后才产生。可以通过进一步验证平台队列语义缩小模型，但不能静默换成隔离探针的900秒。调整生产TTL也不能被当作清空旧消息。

计划器要求旧/新共14个Core Timer均有CLOSE读回、后台rollout=CLOSED，全部带服务端查询ID。等待后还要在五分钟内重新读回全部入口：Timer修改时间须保持、后台仍CLOSED、全分页日志/任务/队列普查完整。它验证这些输入的结构、时间和相互绑定，不会把调用者给出的true变成平台证据；输出始终platform_quiescence_proven=false、activation_authorized=false。

## 自然恢复适配器

仅接受materializeIndicators和fetchDailyData两个Core scope。它与既有有任务派发恢复接口分开，专门要求独立普查job_count=0、unfinished_cycle_count=0；一旦存在真实任务，拒绝走这条自然恢复路径，不伪造任务或清空队列。

每次activate在同一手动事务内核验：

1. 目标为new/HOLD/active空/receipts空，revision、epoch和完整控制摘要与决定一致。
2. 后台rollout为CLOSED且版本一致；决定、静默和空任务普查均在五分钟内，并且规定观察截止已过去。
3. 11月17日精确自然根的不可变人工审计存在，原request/token双索引均已永久关闭，日线仍保持审计后HOLD版本。
4. 下游控制为ACTIVE/空闲且摘要一致。日线还必须读到同一申请的物化激活审计，审计after_control与当前物化完全一致。
5. 日线队列还必须OPEN/active空/after空且版本一致。

所有读取先于写入，随后一次事务：先create不可变natural_activation审计，更新仍CLOSED的rollout版本作为并发栅栏；日线还栅栏更新队列版本，最后按封存activate协议更新目标控制、epoch和revision各加一。物化事务3文档，日线事务4文档。后台不会因此开放，队列内容、历史回执和业务表不写。

新的激活审计只引用原人工关闭审计及摘要，不复制原私密token。business_status继续NOT_ASSERTED。旧根请求即使目标已恢复，也仍被永久去重。

commit异常返回COMMIT_OUTCOME_UNKNOWN，不重提、不回读充当ACK、不再rollback或做补偿；rollback不明也只停止。需要后续单独只读inspect。已有激活审计不自动重放或换决定覆盖。

## 验证

恢复适配器38场景覆盖单事务写序、下游先恢复、同申请依赖、后台/队列并发栅栏、旧UNKNOWN审计和双回执保留、旧根不重放、非法/过期决定、身份/版本漂移、队列BUSY/残留游标、逐写失败回滚、commit前后ACK丢失、rollback不重试以及调用后参数变更隔离。

Node22/24均使用独立捕获、1799文件校验绑定的SDK包，实际database1.4.1/EJSON内存传输38场景通过，网络调用0。静默计划器22个拒绝场景在两版本通过。全量Stage A141/141、密钥扫描、不可变锁23/23及Gen-1特征锁11/11通过。测试不证明服务端隔离或当前平台队列已清空。

## 尚未完成的生产申请条件

本节记录11月21日草案时点。11月22日新增单次宿主、后台维护门及证据校验的实现和后续申请流程，见 [恢复宿主说明](V3_CORE_RECOVERY_HOST_20261122.md)；旧草案与旧资格结果不覆盖或追认。

1. 接入只执行批准步骤一次的宿主入口及持久INTENT账本，绑定完整源码、三个已封存调用者ZIP、API请求体和数据库决定；禁止读取生产签名密钥文件。
2. 实现并核验后台rollout开关的CAS/审计适配器，串好七个新Timer关闭与恢复、旧Timer只读保持CLOSE，以及三包上传/代码更新和读回。
3. 根据实际执行窗口产生入口封闭、全分页静默证据及五分钟内决定，明确保守跨夜模型或另行证明的较短模型。
4. 绑定旧根人工关闭、物化先恢复、日线后恢复、后台最后开放与业务验收；行情缺口和NOT_ASSERTED状态明确保留，禁止自动补跑旧UNKNOWN。

以上尚未全部完成，所以本轮只生成不可执行的恢复草案，不发出生产批准请求。已有隔离探针批准也不授权这些生产动作。

## 封存定位

维护核心源码：`9094ca918d1c45d060fa3afcc564c6ff76f4c412`。定位收据为 `release/v3-core-recovery-preparation-20261121.json`；生产草案为 `release/v3-core-production-recovery-draft-20261121.json`，明确标记DRAFT_NOT_EXECUTABLE_NOT_AUTHORIZED。仓外目录为 `_v3-core-review-20261027/recovery-preparation-20261121/`，包含脱敏只读盘点、假设cutoff的模型、两份真实SDK回放和全量门禁日志。草案同时保留隔离验证原检查器NOT_QUALIFIED与独立离线复核通过，未将二者混淆。
