# V3 Core 隔离长子调用验证申请（2026-11-21）

本批仅准备新隔离探针，未经精确源码与 ZIP 批准不进行云端写入。生产三个调用者预算修复、日线历史 UNKNOWN 处置及 Gen-1/Gen-2 均不在本批执行范围。

## 固定实验

新建 `writerCoreBudgetProbe20261121`（父，Nodejs24.11/120秒/256MB）和 `writerCoreBudgetWorker20261121`（子，Nodejs24.11/30秒/256MB），复用同一 ZIP 与既有角色/日志资源。原生创建使用 `tcb/CreateFunction`，禁止在线安装依赖、自动创建 CLS 及隐式 IAM 授权。包内通用 config.json 是父的 120 秒模板，子以原生请求明确指定 30 秒，回读不一致立即停止。

父仅由一次性 `coreBudgetOnce20261121` 自然触发。先实际等待 55000ms，再用修复源码 `01649a6e1f5fb1c86ccb819e69529e31ca3fc855` 的同一 direct caller 向新子函数调用一次；子实际等待 19000ms 后返回。父的 120 秒预算减去 10 秒收尾预留与已耗时间，此时传给 SDK 的超时应约 55 秒。SDK 初始化仍给默认 15 秒，因此这个实验能检查逐调用参数是否真正覆盖了旧限制。

无数据库、存储业务或业务入口。准入状态仅是进程内 fixture，不具有持久去重资格；测试签名材料是包内公开 fixture，与生产密钥无关。只输出来源、provider请求ID、阶段和计时；不手工记录 wire/签名/完整环境变量。两次名义调用来自 Timer 和父 SDK，不主动用控制台/API 补调。

两新函数分别只设置一次 TTL600/运行错误重试0，系统/资源错误432仍可能重试到TTL；**名义两次不是平台调用硬上限**。额外调用使本次资格失败，但不会因此更换身份或重排实验。

## 执行顺序与停止

完整只读预检确认两个名字空闲、旧 `writerEntryWorker24` 的执行角色与 CLS 绑定未变 → 一次上传URL查询及一次 PUT 新 fnzip-upload 对象 → 父创建一次 → 子创建一次 → 两次独立异步策略配置及回读 → 只准备一次公共时刻 → 分别设置一次公共时刻 → 创建一次父 Timer。

时刻由既有 oneOff 算法安排在准备后180至不足240秒，创建Timer时至少还剩60秒。`one-shot.js` 在首次设置公共时刻时锁住准备摘要，禁止漏掉窗口后重新准备。每次外部写前必须落 INTENT，参数与获批申请/ZIP绑定；失败或响应不明标 STOPPED，不重提、不换接口、不改代码、不删除或清理。唯一应急动作是对本次新尝试的 Timer 最多一次 CLOSE，之后仍要观察已排队/运行请求。

两函数初始化时限回读均不得大于120秒。计划在触发时刻后900秒（TTL600 + 初始化上界120 + 执行上界120 + 观察余量60）进行最终全分页日志普查；每个函数的 opaque context 链单独核对，必须各自 hasMore=false。日志系统的观测余量不是投递延迟的数学保证，缺失/迟到/不明证据均不判 PASS。

## 验收与未证明

必须只有两个provider请求ID，来源分别为 TRIGGER_TIMER/TCB_API；其真实 START/END/Report 均齐全且200/0，子执行位于父执行区间中。自定义记录必须恰好父 START/DISPATCH/COMPLETE 与子 WAIT_START/COMPLETE，SDK来源为已经观测过的 timer/tcb，发送预算逐字等于 `floor(110000 - 已耗时间)`，子等待至少18.9秒、父至少73.9秒且未超过120秒。

本地测试包含来源伪造、元数据污染、预算耗尽、漏页/多请求/错误来源/非终态负例，以及账本 INTENT/结果落盘失败、重复步骤、原生创建嵌套错误和应急停用。真实 SDK 序列化器的约74秒本机计时回放单独执行，Stage A 默认使用合成时钟。

即使云端实验通过，也只证明这组隔离资源上的长同步传输与预算参数；不证明生产数据库准入/持久去重、完整业务链、原始线上超时唯一原因、历史业务完整覆盖或生产恢复。后续仍需单独的三个调用者更新与历史处置申请。

## API 与来源

创建参数已按 [CloudBase CreateFunction](https://cloud.tencent.com/document/api/876/137951) 核对；异步配置按 [SCF UpdateFunctionEventInvokeConfig](https://cloud.tencent.com/document/api/583/53639) 核对。CloudBase 接口索引本机只读留存于审计目录，源地址为 https://docs.cloudbase.net/ai/cloudbase-ai-toolkit/api-reference.md 。运行时使用捕获的 SDK 2.11.0/database 1.4.1，不安装新依赖。

最终源码、ZIP、申请正文及本地实测定位由 `release/v3-core-long-child-application-20261121.json` 封存；生成该收据以前，本申请处于准备状态。授权要求来自 `release/runtime24-v3-core-scope.json`，要求对完整源码 SHA 单独批准。

## 已封存，待批准

- 源码：`50fcd0f88d120bdf044b7994cf6c87a1596833ab`。
- ZIP：`6ae6099096a6d35760b31a88c6044dbf8d0a820a45200340f79dde4bbc43f5cb`，3,543,769 字节，1715 文件；1703 个依赖文件与捕获包一致。
- 完整申请 SHA256：`2e354d8b1f07eaf942c80cf272562899ffefc669c46b8dddd4c4423e94517b73`。
- 完整申请：仓外审计目录 `budget-probe-50fcd0f-20261121/APPLICATION.json`。
- 本机真实 SDK 内存传输计时：父 74021.3936ms、子 19014.1113ms、逐调用超时 54994ms，零联网/云调用；这不是原生平台资格。
- Stage A 136/136、Node22 模型回归、Stage E、冻结 23/23 与 feature pipeline 11/11 通过；云端只读预检31函数，新父/子名称均空闲，既有角色/CLS 绑定符合。

申请和 ZIP 均保持未授权状态，不因该文档或后续批准而改写。批准另落记录并引用上述摘要；不同时授权生产恢复。

后续执行记录：用户已批准本申请，但本机非TTY投递桥在上传 INTENT 后、传入上传地址之前结束。没有 PUT、函数创建或 Timer，已按停止规则封存，不能续跑/重置原账本。新桥已纳入仓库，并准备独立新控制源码的补充申请，见 [补充申请](V3_CORE_LONG_CHILD_REAPPLICATION_20261121.md) 与 `release/v3-core-long-child-stopped-20261121.json`。
