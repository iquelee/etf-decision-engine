# V3 core 原位部署身份绑定（2026-11-12）

P8 的根因是把包名/签名目标误当作线上物理函数名。旧入口只接受 `producer + Node24` 的 context，子调用也发往这个名称；申请却更新原来的七个 `producer` 函数。不能通过同时接受两个 context 名称或新建七个函数来绕过问题。

## 明确绑定

`createBootstrap` 默认仍为 `candidate-node24-v1`，历史候选与 Gen-1/Gen-2 的身份契约不变。只有七个 Core 构建入口显式选择 `core-in-place-v1`。固定映射由 bootstrap 导出，不能从事件、环境变量或业务数据配置别名。

| 物理函数名 | 包名及签名目标 |
| --- | --- |
| runDecisionEngine | runDecisionEngineNode24 |
| materializeIndicators | materializeIndicatorsNode24 |
| adminGateway | adminGatewayNode24 |
| fetchDailyData | fetchDailyDataNode24 |
| fetchRealtimeData | fetchRealtimeDataNode24 |
| fetchFundamentalNews | fetchFundamentalNewsNode24 |
| extractFundamental | extractFundamentalNode24 |

运行时先严格核验平台 context 的物理函数名、SDK 无事件参数取得的固定环境及 Node24；通过后才向现有签名协议提供逻辑身份。原生 context 仍原样交给业务代码。该模式不接受 Node24 别名 context，也不放松 Timer 来源与四字段约束。

日线→物化、物化→RDE、后台→RDE 三条已声明子边，在最底层传输处将请求 name 由逻辑目标转换为固定物理名称。完整 signed wire、target、signature、owner/epoch、token、request ID 和业务值保持不变。未知边不映射，失败不回退、不重试；旧 Node16 业务入口若尚未切换，不能作为已验证新 worker 使用。

四条数据派发路径仍为 PULL：同进程执行签名任务，没有新增平台调用或宿主。队列、控制主键及历史收据格式不变。

## 验证与发布边界

`tests/writer-core-in-place.test.js` 覆盖七个物理入口、七个空 Message Timer、三个真实 bootstrap 子边、后台 HTTP 登录去重、错误物理名/签名目标/环境/runtime、传输未知时 HOLD 与无重试，以及 Gen 默认模式隔离。都是本地内存模型，不是云端证据。

新构建的每个 `index.js` 必须显式选择原位 profile，`SOURCE_IDENTITY.json` 必须声明 profile、物理名和签名目标。部署申请必须重新绑定新包，校验器从映射和包内入口独立核对；旧的 Timer 七包和两份历史八包收据不改。

本地修复后仍需重封、只读核验用户已做的初始化，并取得绑定精确源码与包 SHA 的单独云端操作批准。实际平台 context/Timer 来源、Node24 原位升级及自然运行尚未证明。代理不读取密钥，不部署、不调用、不改 Timer/IAM，也不 push。

## 本轮结果

修复源码 `a24470c5a8f688a48fbccc3228592ee4d887e094` 已从干净树重封，收据 `release/runtime24-writer-core-entry-candidates-pull-in-place.json`：七个 Core 包、12,537 文件。逐 ZIP/map 及 Git 源码闭包核验通过；七个实际生成入口和包内 bootstrap 的离线回放覆盖签名调用、全部七个 Timer、三条物理子边与永久去重。回放替换了业务、SDK、数据库及 runtime，不能冒充云端执行。

Stage A 125/125；新增原位测试在 Node24/22 均通过。旧 Timer 七包及两个历史八包收据保持原样。

用户重新登录后，代理在原环境完成只读核验：七个 Core 函数全部 Active、仍为 Nodejs16.13，原 timeout/memory 不变；完整变量键名集合匹配，值未读取。12 条初始化记录逐字段等于生成器输出，rollout OPEN，索引六字段顺序及非唯一/非稀疏属性匹配，集合 ACL 为 ADMINONLY。触发器名称和 cron 均匹配；配置保存后时间戳已变化，不声称触发器元数据完全未变。

线上代码身份也已核对：四个数据函数的当前平台 ZIP 摘要与捕获输入 ZIP 相同；RDE/物化/后台重新下载原始 ZIP，仅计算整包及逐文件哈希，与构建输入 map 全部一致，未解析或输出配置值。新只读快照为 `release/runtime24-writer-core-preflight-20261112.json`，申请按归一化 SHA 绑定它；旧 inventory 不改。

**P8 本地已闭合，当前未上线。** 下一步准备隔离平台资格验证，先确认 runtime 更新方式、真实 context/Timer 来源与事件结构，再形成 O1 金丝雀申请。文档/API 中的 runtime 字段不能代替本环境实际支持的证明；不能直接把旧函数删掉重建，也不能因静态 PASS 就部署。签名密钥的长度、值和父子复制一致性仍未独立读取验证。
