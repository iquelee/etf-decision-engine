# V3 Core 生产恢复宿主与精确申请

本文描述本地执行候选。生产恢复尚未授权、未开始；11月21日的恢复草案保留为历史证据。仅涉及 V3 Core，Gen-1/Gen-2 的代码、函数、配置、模型和功能保持原状。

## 当前问题与拟恢复结果

11月17日22:00自然日线的身份仍为 UNKNOWN，日线控制为 new/HOLD/epoch1/revision2；物化为 new/HOLD/epoch1/revision3；RDE 为 new/ACTIVE/epoch1/revision2。正式指针仍是11月17日、revision44。后台 rollout 为 OPEN/revision0，现有日线队列 OPEN/空闲/revision8，dispatch 与未完成 dispatch_cycle 普查均为0。这些是11月22日08:49北京时的只读结果，不是静默证明。

已有载荷 `01649a6e1f5fb1c86ccb819e69529e31ca3fc855` 修复三条同步边的剩余调用预算。只更新 materializeIndicatorsNode24、fetchDailyDataNode24、adminGatewayNode24 三个调用方；RDE、实时、新闻、抽取及所有旧函数保持原代码。现有平台运行时、超时、内存、环境变量、异步政策、路由和 cron 均不修改。

拟恢复目标是新自然日线批次重新完成“日线→物化→RDE→正式指针”。旧 UNKNOWN 只作不可变人工关闭，business_status 保持 NOT_ASSERTED，不重放、不伪造原业务成功，不清理历史审计。

## 已补齐的本地执行边界

- `host-executor.js` 只在真实非回显 TTY 上接收一次能力消息。拒绝管道后才读取执行状态；凭据、上传 URL/headers 和私密 journal 快照只在进程内存中存在，不进入请求文件、结果或命令行。
- 生产数据库客户端只加载独立捕获、1799文件校验绑定的 node-sdk2.11.0/database1.4.1，显式指定环境、临时登录凭据、retries=0、keepalive=false。不安装依赖，不读取或散列生产业务签名密钥文件，不使用隐式账号回退。
- 完整控制源码 SHA、干净 HEAD、递归本地依赖图和每个物理文件 SHA 同时绑定。只容许 Git checkout 的 CRLF/LF差异；物理文件仍须逐字节匹配申请内哈希。SDK文件集合与内容另独立核验。
- 每步先以独占创建方式写永久 INTENT 并 fsync，再持久化状态，最后提交。重复进程、并发进程、崩溃后的旧账本或已有 INTENT 均不能重提。状态临时文件也独占创建并 fsync 后才 rename。
- commit ACK 丢失、rollback 不明、断线、过期证据、上传/配置读回不符均停止。保留脱敏失败原因；不把后续只读查询当作原 ACK，不自动重试、换通道、删除、清理或补偿。
- `--fingerprint` 是无 SDK、无网络、无文件写入的形状核验模式。只有精确旧根 UNKNOWN/双索引/slot 绑定一致，才输出公开身份摘要和预期关闭后控制；它不会创建可执行决定或授权。

## 32个固定步骤与最大变更量

| 阶段 | 步骤 | 外部变更上限 |
| --- | --- | --- |
| 预检与封闭 | 只读预检；后台 rollout CLOSE；7个新 Core Timer 各 CLOSE 一次 | 1个事务（审计+rollout两文档）及7次 Timer 更新 |
| 静默 | 固定入口快照；等待后全分页原生日志与数据库普查 | 只读；不调用业务 |
| 三包更新 | 依次物化、日线、后台：各取一次上传授权、上传一次、原生更新代码一次并独立读回 | 3个上传对象、3次 UpdateFunctionCode |
| 旧根处置与激活 | 历史业务复核；CLOSE_WITHOUT_REPLAY；物化先激活、日线后激活 | 3个事务，分别4/3/4个文档写 |
| 恢复入口 | 原7个新 Timer 各 OPEN 一次，后台最后 OPEN | 7次 Timer 更新，1个事务（审计+rollout两文档） |
| 新自然批次验收 | 双回执、6条定稿日线、新正式指针和相同 run_id 的 COMPLETE v3.6.8 manifest | 只读 |

合计32步：7个只读/能力申请步骤，最多25次变更提交（5个数据库事务、14次 Timer 更新、3次上传、3次代码更新），事务内累计最多15个文档写。不新建云函数、Timer、数据库集合、索引、IAM或CLS资源；仅三个专用上传对象属于新增存储对象。业务调用数为0，自然 Timer 运行不计为人工调用。

代码更新固定 tcb/UpdateFunctionCode/2018-06-08，InstallDependency=FALSE、Publish=FALSE；Timer 更新固定 scf/UpdateTrigger/2018-04-16，只传 Enable、既有名称、原 namespace、timer 类型和 $LATEST，不传 cron 或附加消息。创建时取得的 COS key 只能用于对应三包中那个目标，不能换包或追加目标。各次原生 ACK 查询ID与独立读回ID均落盘。

后台维护门 CLOSE/OPEN 都创建不可变 recovery_rollout 审计并更新同一 rollout 文档。OPEN 必须找到同申请 CLOSE、物化激活、日线激活的连续版本栅栏，精确旧根处置审计及终态双索引；当前两个控制还必须 ACTIVE/new/epoch2/空闲，并匹配本轮读回摘要。未完成这条链不能开后台。

## 静默证据与限制

当前7个 Node24 Core 函数的 MsgTTL 均为21600秒、default重试2、432重试-1/间隔60秒。逐跳累计TTL、初始化和执行上限加余量的模型为65415秒（18小时10分15秒）。入口全部封闭并读回后才生成唯一 CLOSURE.json/cutoff；当前没有生成该文件或启动倒计时。

等待后须重新查询7个旧、7个新 Timer 为 CLOSE，修改时间相对固定快照不变，后台仍 CLOSED；新运行时/异步政策与封存值相同。原生日志针对14个既有函数逐一限定 namespace、函数身份与完整时间窗，查询 app OR system，禁止按成功状态、已知 request_id 或单一来源过滤。要求所有分页和上下文连续、每个观察到的 attempt 唯一 START/END/Report，失败终态也保留。缺页、重复生命周期、未知身份、非终态或窗口缺口均拒绝。业务事件与响应全部脱敏，系统生命周期行使用明确标识的归一化文本，来源空值不推断。

空任务查询必须是 kind=dispatch 和 kind=dispatch_cycle/status!=COMPLETE；旧错误 kind 的空结果不能用于放行。证据观察时点及入口复查均在五分钟内，日志覆盖终点绑定该观察时点，不能因采集耗时而被错误地绑到稍后的决定时刻。

后台复查版本在静默/关闭旧根/激活物化前必须精确等于关闭后的版本；激活日线前仅允许增加本申请物化激活所写的一次栅栏，数据库事务还会独立核对同申请审计。中间OPEN再CLOSE所增加的版本不能被“当前仍CLOSED”掩盖。

这些检查验证输入来源引用、完整性、终态及保守模型，不独立证明平台所有队列语义；CLS不展示尚未启动的排队消息。输出持续标记 platform_quiescence_proven=false。SCF ListAsyncEvents 文档限定异步执行功能，本项目当前 AsyncRunEnable=FALSE，不能用无适用性证明的空列表代替队列清空证明。实际恢复需操作人审阅保守TTL假设与完整普查；不能把程序输出的 true 当成腾讯云保证。

## 申请与执行

仓库规则 `release/runtime24-v3-core-scope.json` 明确要求 `SEPARATE_EXACT_SOURCE_SHA_APPROVAL_STILL_REQUIRED`。已有隔离探针批准和本轮只读授权不包含上述生产动作。

完成门禁并提交后，用当前精确源码 SHA、脱敏只读输入和三个既有封存 ZIP 生成仓外 `production-recovery-20261122/APPLICATION.json`、REQUEST_TEMPLATES.json、SEAL_INPUT.json、全 PENDING 的 EXECUTION_STATE.json。生成器只作本地封存，不生成 AUTHORIZATION.json、不建立 CLOSURE.json、不执行云端动作。完整申请 SHA 以 APPLICATION.json 文件字节计算，最终源码及哈希以仓外 SEAL_RECEIPT.json 为准。

获得对该源码、申请 SHA 和完整范围的新明确批准后，才可创建引用同申请的 AUTHORIZATION.json。宿主固定命令形式：

```text
node probes/v3-core-recovery/host-executor.js --out <精确执行目录> --step <下一固定步骤> [--evidence <脱敏证据JSON>]
```

五个数据库决定只允许固定维护适配器执行。上传能力与临时凭据不得放进 evidence 文件；由同一原始 TTY 一次输入。原生API操作必须逐字使用该步骤永久 REQUEST.json，不从返回文字推导其他动作。任何变更异常停止后，后续只读核验与新申请另作处理，不重置账本。

全部入口封闭后，使用 `--lock-closure <脱敏入口快照JSON>` 独占固定 cutoff，输出最早可复核时刻。不得重建/覆盖以缩短等待。静默输入、历史证据、更新状态、实际代码和控制身份任一不符都停止；不为凑齐步骤填入预期结果。

## 本地资格与后续验收

维护门25场景，宿主27场景，证据71场景。维护门还经Node22/24实际database1.4.1/EJSON内存传输双跑；宿主另以实际node-sdk2.11.0验证显式RAM凭据与无重试配置，均为网络0。真实ConPTY非回显通道已验证；模拟覆盖并发独占、持久化故障、EOF/Ctrl-C/Ctrl-D、过期凭据、commit后丢ACK和重复启动。完整Stage A/C/E及范围检查结果另封存，测试不证明服务端隔离或业务恢复。

自然日线链与正式指针通过后，仍要独立验收实时/新闻/抽取、后台鉴权与派发消费，以及夜间/次日盘前观察；宿主最后一步不声明整个系统已经就绪。功能说明书第17节与本文件保持同一边界。

官方接口依据：[更新触发器](https://cloud.tencent.com/document/product/583/96828)、[更新云函数代码](https://cloud.tencent.com/document/api/876/137952)、[获取异步重试配置](https://cloud.tencent.com/document/api/583/53640)、[异步事件功能适用范围](https://intl.cloud.tencent.com/pt/document/product/583/45897)。
