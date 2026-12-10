# V3.6.8 工程候选更新记录

> 2026-11-12 最新状态：补充申请获精确批准后，原生 tcb/CreateFunction 单次创建 Node24 隔离探针成功，复用原 ZIP、未再次上传。北京时间 15:42:02 原生 Timer 已自然运行，Node v24.11.1、空 Message、恰好四键及 timer 来源已实测；前后两次 API 伪造均拒绝，但后置调用落到冷实例，完整热实例来源隔离资格 **NOT_QUALIFIED**。按约停止，无补调/重试/清理；三个请求均 END/Report 成功终态。原有 22 个函数的 ID/namespace/runtime/status/修改时间不变，新增仅隔离函数及一次性 Timer；生产 Core 仍 Node16，P9 仍阻塞生产迁移，Gen-1/Gen-2 未调整。详见 [执行结果](V368_CORE_PLATFORM_CREATE_REAPPLICATION_20261112.md#已批准执行结果)。


2026-11-10 当前范围：owner明确本次只升级V3 core，Gen1/Gen2代码和功能不调整。此前九writer/六包/Claude交接中的两个shadow目标退出当前升级，历史证据保留；已停止新启动的Gen2 SDK离线回放，当前打包入口只允许Core。详见[V3 core范围](V368_V3_CORE_SCOPE.md)。用户未转交Claude，仍由Codex继续；下文为此前历史状态。

11-10 Core进展：已从b91e791完整源码离线生成四个Core候选并独立核验ZIP边界；实时行情候选的真实入口/SDK/common/db/datasource六组业务对照全部返回、23写与集合一致，另两组准入/完成commit丢ACK均HOLD且重投零业务。证据仍为实际SDK内存wire，未改线上；见[Core实时SDK回放](V368_CORE_REALTIME_SDK_REPLAY.md)。Gen1/Gen2排除，其他Core闭包/持久派发/平台和自然验收仍待完成。

11-10 日线进展：九组实际SDK业务对照每侧900写、完整返回和集合一致，另子调用响应丢失令父/子HOLD且重投零业务。下游返回是明确的协议fixture，尚未执行物化/RDE；不能计为整链闭包。已记录日线HOLIDAYS环境配置与实时包common的差异，未改业务。见[Core日线SDK回放](V368_CORE_DAILY_SDK_REPLAY.md)。

11-10 整链进展：按749e05c重建物化/RDE/后台Core候选；实际SDK日线→物化→RDE接通，七组对照每侧2284写，含整链684写、已有指针条件提升、历史不足及非交易日。另真实RDE已完成但响应丢失，父/子HOLD且重投零业务。此次下游是实际业务入口，取代前一轮仅子响应fixture的证明范围；仍为离线模型、没有云写或自然资格。后台本轮仅重建未实际SDK回放，详见[Core整链SDK回放](V368_CORE_ENGINE_SDK_REPLAY.md)。

11-10 后台进展：实际SDK后台→RDE六组对照每侧167写一致，四组拒绝零业务/准入写；triggerFetch/intel-refresh两条实际观察仍是UNKNOWN/HOLD、零下游派发。新增四Core目标的持久派发事务计划与负向测试，要求父双COMPLETE、父/子/维护三fence和job原子提交、确定ACK后单次发送；尚无持久适配器/调度器/运行时接线。见[后台SDK与派发计划](V368_CORE_ADMIN_SDK_DISPATCH.md)。Gen1/Gen2和线上保持。

11-11 派发进展：存储适配器和单次执行器已实现，30组模型/实际SDK内存wire场景通过，涵盖原子认领、ACK丢失零误发送、并发、崩溃重启不重发、UNKNOWN/HOLD及epoch保护。固定journal新增dispatch文档类型，未建任何资源；尚未接后台拦截、Timer/队列扫描、排空或前端语义，不能称为线上持久派发完成。见[适配器与执行器](V368_CORE_DISPATCH_STORE_EXECUTOR.md)。Gen1/Gen2代码和功能不调整。

11-11 接单进展：后台候选已接持久prepare，先等待ACK及原Promise回调链，再完成父journal，返回QUEUED任务元数据而不内联调用抓取/抽取。39e032a干净源码重建包独立核验通过，实际SDK六接单、两ACK故障、六普通业务对照及四拒绝通过；普通对照每侧167写保持。尚未接队列执行宿主、扫描、前端核对和排空，也未部署。见[后台接单接线](V368_CORE_ADMIN_ENQUEUE.md)。

11-11 宿主/前端进展：候选执行宿主已接持久周期占用、永久重投回执、有界keyset发现及认领队列fence；10组模型/实际SDK内存wire通过。两套前端保留QUEUED并跨刷新阻止重提，明确接单与执行完成的区别，非Core路径保持。尚无实际云函数/Timer/任务状态查询API，未打包部署宿主，新闻/抽取与长任务资格仍待闭合；见[宿主与前端核对](V368_CORE_DISPATCH_HOST_CLIENT.md)。

11-11 状态查询/封包进展：已增加带会话鉴权的精确只读job查询，前端只有当本页新查询确认所有任务调用COMPLETE才开放人工业务核对，COMPLETE仍不代表业务成功。源码85584b95671eefdd20e5441f9f86752507e8a08d封存的后台三包及独立宿主包已逐字节核验，宿主实际封存index的10组SDK内存wire与后台六接单查询通过。完整112/112、前端23组和构建通过；未部署、未自然验收，Gen1/Gen2不调整。见[精确状态与宿主封包](V368_CORE_DISPATCH_STATUS_PACKAGE.md)。上段“无状态API/未打包宿主”为此前阶段状态，现由本条取代；平台、长任务及排空资格仍未闭合。

11-11 新闻/抽取进展：已对既有b91e791两包运行实际入口/SDK/解析/聚合对照，新闻9组每侧320写、抽取8组每侧265写，完整返回/写入/终表一致；另4组确认丢失由封存调用方HOLD且重投零业务。共享新闻输出表已交给实际抽取入口，硬指标及圈外证据保护保持。原540/180秒预算、Gen1/Gen2及云端均未改，长任务转发和宿主到真实child仍未证明。见[新闻与抽取SDK业务对照](V368_CORE_FUNDAMENTAL_SDK_REPLAY.md)。

11-11 持久完成进展：源码87aab3487b81d7f8ebc60423c3435a0e5b0a0855的新闻/抽取新包已把脱敏终态与control/双回执原子提交，并提供精确快照只读对账器；迟到完成仍保留HOLD。20组协议模型/实际SDK、17组新包业务对照、4组丢ACK、独立ZIP核验及完整113/113通过，新闻320/抽取265业务写保持。原540/180秒预算未改，无Gen1/Gen2和云端改动；对账HTTP/前端、人工处置、长时投递及平台资格仍待完成。见[持久终态与只读对账](V368_CORE_DURABLE_COMPLETION.md)。

11-11 对账入口进展：后台新增带现有会话鉴权的精确只读`GET /api/admin/dispatch/reconcile`，与八字段状态查询并列；不消耗操作ID、不依赖维护OPEN、不进业务，固定字段投影恒`can_release=false`/`can_retry=false`，token/签名/wire/业务文本不外传。持久摘要只在新闻/抽取，另两个目标对账为UNVERIFIABLE并按调用级语义处理；前端区分dispatch HOLD但worker已持久完成、业务报告失败、旧版无摘要和代次变化，只有确认持久完成才开放人工核对。完整114/114、新测试Node22/24、前端23组与构建、冻结23项通过；源码`98a268a7c376ee4182b06486bd0394056f2a9076`。现有`85584b9`后台三包及宿主不含该路由，三包共用同一bootstrap字节，须从同一干净SHA一并重封。未部署、未云端读取，平台鉴权/CORS/缓存与自然运行仍未证明。见[精确对账接入口](V368_CORE_RECONCILIATION_API.md)。

11-11 HOLD处置进展：冻结人工HOLD处置与排空流程（`writer-hold-disposition.js`，纯计划、不写不调）。处置=不可变记录（14字段白名单、主键按job派生）+复用封存`finish`关槽，派发job文档不重写、身份永久关闭；排空需scope全量census全终态、每个HOLD均有处置记录、封存`activate`三布尔proof通过、owner不变，队列HOLD→OPEN需显式游标。三条不变式落到断言：只读快照不得自动开放（须显式`MANUAL_OPERATOR`）、不明不得重发（计划中无发送类步骤）、证据不可替换。8组场景在Node22/24通过，`sealed_module_change:false`。未接适配器/HTTP/前端；接入前必须先让对账API读取处置记录，否则关槽身份会被误读为"旧版完成无摘要"。见[HOLD处置与排空](V368_CORE_HOLD_DISPOSITION.md)。

11-11 处置可见性进展：对账inspect在同一快照事务内读取处置记录并严格解码，损坏/被替换记录降为UNVERIFIABLE；投影新增第十四字段`disposition`（`null`或`{decision,decided_at,applied}`），`applied`由槽是否已按该身份关闭观测得出。人工关槽不再显示为"旧版完成无摘要"；已生效处置同时解除前端闸门（控制仍可停在HOLD，不产生`can_release`/`can_retry`）。记录层拆出`writer-disposition-record.js`（仅记录，不含队列/准入），后台包闭包只增加这一个模块。19组对账场景含真实写入记录后的端到端读回。适配器与后台写路由仍未实现，禁止生产处置/排空。

11-11 处置适配器进展：`writer-disposition-store.js` 把处置计划落到真实存储（仍离线、无HTTP/Timer）。顺序固定先落记录（独立手动事务+确定ACK）再走封存`finish`关槽；同决策重放零新增写入并收敛`already:true`，不同决策为冲突，关槽失败留下"记录在、槽未关"的可见中间态且重试收敛。`applied`一律由槽是否仍被该身份占用观测。8组场景Node22/24通过。后台写路由与排空适配器仍未实现；路由需先定操作人身份来源（admin_token不带主体字段）。

11-11 处置写入口/排空进展：新增`POST /api/admin/dispatch/disposition`（维护闸门→会话→严格三字段体→适配器，不经过原业务local路径）；操作人固定`admin:console`（共享口令无主体字段，多管理员须先给会话加主体），`decided_at`与`control_revision`均由服务端绑定，客户端传`operator_reference`直接400。同一决策重放忽略时间戳与版本仍收敛，换结论即409。新增`writer-drain-store.js`：**先放队列、最后激活**（激活不可回退，反序失败会永不收敛）；`writer-dispatch-queue`只加`release`一个方法，held cycle回执保持HOLD。排空暂无HTTP入口——census无法自证完备，不硬造接口。118/118、Node22/24、Stage E与冻结23项通过。

11-11 排空入口进展：新增`POST /api/admin/dispatch/drain`（八字段体，三条proof分别断言，一个点击不放大成三个证明）；适配器改为**自己按精确id读census与每个HOLD的处置记录**，`UNDISPOSED_HOLD_JOB`由证明而非声称。新增不可变排空审计记录`drain:<sha256(env+target+next_epoch)>`，**在任何状态变化前**落盘，重放不产生第二条。顺序为审计→放队列→最后激活；损坏记录即`DRAIN_RECORD_CORRUPT`且503，不覆盖。119/119、Node22/24、Stage E与冻结23项通过。前端处置/排空表单与census采集流程仍未做。

11-11 闭包护栏：新增`tests/writer-package-closure.test.js`，用静态源码图钉住重封约束——两表真实存在且不重叠、任意`require('./x')`必须被某个包携带、**导入期**顶层require必须自封闭、`writer-admin-http`不得在导入期加载dispatch模块、admin-only模块不得被生产者导入期引用。已做变异验证（注入一行顶层require即报错，还原后恢复）。120/120通过。捕获的node_modules与平台资格仍不在本检查范围。

11-11 现状快照：四条后台入口（status/reconcile/disposition/drain）与全部不变式、已证明/未证明、重封前提汇总到[后台入口现状快照](V368_CORE_ADMIN_ENTRY_SNAPSHOT.md)，后续接手先读该页再读本记录。

11-11 长任务结论：本地捕获的`@cloudbase/node-sdk@2.11.0`中`lib/functions/index.js:33`的`// async: async,`是被注释掉的，`types`的`ICallFunctionOptions`只有`{name,data}`，全库无`InvocationType`/事件模式——**该SDK只能同步等结果**。因此超过传输预算的执行必然落HOLD，这不是配置问题。第二项的处置+排空是该情形下唯一合法的收尾；引入异步通道需新的密钥供应与网络授权，且必须满足六条契约。见[长任务投递结论](V368_CORE_LONG_TASK_DELIVERY.md)。同时用现行构建器在仓外跑了后台三包真实打包：三包成功、adminGateway 1813→1822文件、产出可被Node24加载、26个声明模块与HEAD逐字节一致（不构成候选）。120/120通过。

11-11 统一重封：七个Core包与宿主**首次从同一干净SHA**构建完成，收据`release/runtime24-writer-core-entry-candidates.json`（八个包：RDE 1814、物化1806、后台1822、日线1782、实时1806、新闻1741、抽取1741、宿主1719）。八个`index.js`均做真实加载并通过；ZIP与逐文件map一一对应；包内声明模块与HEAD逐字节一致。收据明写`deployment_authorized:false`、`cloud_mutations:0`、`platform_qualification:NOT_PROVEN`；旧`85584b9`/`b91e791`/`87aab34`收据保留为各自构建的记录，不被覆盖。未部署、未云端调用。

11-11 线上漂移只读核验：连接器只读拉取，环境变量值全程脱敏。**七个Core writer与apiGateway仍全部Nodejs16.13**，与11-03观察一致、本阶段无漂移；`apiGatewayNode24`确实已存在（24.11）；六个`writer*24`是此前探针而非七个Core；**11-04/05新增五个Python3.10 `gen1*`函数**，超出11-03的17函数基线且不在任何清单内；**22个函数`AsyncRunEnable`全为FALSE**（长任务的第二道锁，与SDK无async参数互相独立）；`fetchDailyData`线上只有`0 0 22 * * 1-5`一个timer，与代码注释/示例写的15:30+22:00不符；`adminGateway`为60秒/256MB/仅DECISION_ENV、无签名密钥，其`CodeSize`与封存输入ZIP字节数完全一致。无部署、无调用、无配置变更、未下载代码包。见[线上漂移](V368_CORE_ONLINE_DRIFT_20261111.md)。

11-11 部署申请：把"要批准什么"写成可校验的清单`release/runtime24-writer-core-deployment-scope.json`——七个函数的包摘要/字节/文件数/超时/密钥名/保留触发器，外加一个新建`writerDispatchNode24`，授权位全`false`、云端计数全`0`；`scripts/verify-deployment-scope.js`用封存收据、包内`config.json`、构建器plans/children、`writer-timer-identity`策略、两份线上清单与dispatch routes六处独立来源重算73项。核出一个此前没写过的耦合：**旧后台`triggerFetch`把5个任务名直接打到4个数据函数且是fire-and-forget，被拒仍回"已触发"，失败只落`fetch_log`**；新后台又把这4个改成入队、只有host能执行，而host被异步通道挡住。结论是**没有一个单元能在不引入已知回归的前提下单独上线**：先换数据函数→旧后台动作被拒但界面显示已触发；先换后台→刷新永久QUEUED。另登记两条硬前置：包内`config.json`是`triggers: []`（按配置部署会删掉现有定时器）、`writer-admin-maintenance`把登录当变更（缺`rollout:adminGateway`即503）。给三个选项，建议O1先解决异步通道。见[部署申请](V368_CORE_DEPLOYMENT_APPLICATION.md)。

11-11 异步通道核验：只用官方文档、封存SDK源码、既有只读元数据与仓库代码。平台侧确有异步调用（`Invoke`+`invokeType=Event`，调用类型在调用时决定、与函数配置无关；事件函数超时上限900秒，异步队列保留6小时），但**我们发不出**——封存`node-sdk@2.11.0`无该参数，MCP与`manager-node`的`invokeFunction`也没有；走SCF API要CAM凭据，当前身份已被拒。**也收不回**——`recordCompletion`只覆盖新闻/抽取，其余五个生产者没有完成摘要，父无法settle。另更正一条旧表述：先前把`AsyncRunEnable=FALSE`写成"第二道锁、缺一不可"属过度解读，该开关描述的是12小时长跑、且只在创建时有效，它与"能否发起异步调用"的关系两份文档没有对齐，已登记冲突。给四条路径（升级SDK/配CAM凭据/补完成摘要/改拉模型），其中拉模型完全绕开异步调用。见[异步通道核验](V368_CORE_ASYNC_CHANNEL_VERIFICATION.md)。

11-11 拉模型落地：按 P-D 把"宿主推"改成"writer 在自己的定时器上取自己的队列"——`reserve`→`discover`(按目标)→`claim`(签wire)→进程内执行→`settle`→`finish`，本tick执行过任务就跳过当次定时执行。改动三处：队列控制记录按目标区分（`dispatch-queue:control:<target>`）、派发信封加可查询`target`、`bootstrap`定时路径先排空；新增`writer-dispatch-pull.js`。`plan`/`admission`/`completion`/后台/前端未动，**宿主在模型下不再需要**。三个判断：执行过就跳过定时执行（否则一tick跑两遍）、队列不可用不阻断定时执行（派发是附加能力）、认领后预约必须跟着队列栅栏走（踩过：用旧reservation收尾必然STALE）。12例模型测试含目标隔离、旧共享队列兼容、缺`target`信封判损坏、真实`createBootstrap`先排空后回退，Node24/22双跑；`writer-native-timer`等五套回归通过。**尚未重封**，`verify-deployment-scope`会打`SEAL_PREDATES_HEAD`；`target`还需单独建索引。见[拉模型派发](V368_CORE_PULL_DISPATCH.md)。

11-11 拉模型重封：从`21aa05db89fe`重封八包，收据`release/runtime24-writer-core-entry-candidates-pull.json`（RDE 1814/3,941,167、物化1806/3,868,822、后台1823/3,951,082、日线1788/3,830,878、实时1812/3,904,575、新闻1747/3,655,906、抽取1747/3,657,144、宿主1719/3,554,754，共14,256文件）；八个`index.js`真实加载，`cloud_mutations:0`，旧`7a3f477`推模型收据原样保留。部署申请整篇改写为拉模型：**宿主从新建项撤销**（包留作对照）、P6异步通道列入"不需要"、前置变成六条（新增4条按目标的队列控制记录）、新增硬前置**索引`dispatch_pull_discovery`**`{kind,environment,scope,state,target,job_id}`（字段由`discoverKeys`导出、校验器逐字比对、代码不自动建）、单元变四个（C/A/B/D）、选项改为"先C后A+B"。`verify-deployment-scope` 65项/32例全过且不再有`SEAL_PREDATES_HEAD`。

11-11 定时器Message只读确认：`listFunctionTriggers`显示实时/日线各只有一个timer、无15:30，与既有口径冲突一致；SCF文档明确**`Message`是可选附加信息、默认为空**，而候选`writer-timer-identity`要求`Message==='writer-root-timer-v1'`且事件恰好四键。结论：**现在部署任何单元都是每个tick静默拒绝（不报错不执行）**，金丝雀不能上。出路只有控制台配"附加信息"——**MCP的`createFunctionTrigger`只有name/type/config，没有message参数，这件事我做不了**。已把P3升级为"控制台必配"并写进申请顶部警示。见[定时器Message确认](V368_CORE_TIMER_MESSAGE_20261111.md)。未部署、未调用、未改配置。

11-12 控制台SOP：新增`scripts/render-console-bootstrap.js`（离线只读，用模块自己的`encode`算出7条生产者控制+4条队列控制+rollout+索引，主键与payload逐字可回读，`tests/writer-console-bootstrap.test.js` 16例验证）与`docs/V368_CORE_CONSOLE_SOP.md`（顺序：建集合→写12条记录→建索引→配7密钥→配7触发器附加信息→只读核验→才允许部署）。SOP明确：密钥由操作人本机生成、不进对话/仓库/日志；改配置是整表替换，`FRED_API_KEY`/`DEEPSEEK_API_KEY`必须同时重供；触发器只能删后同名同cron重建时须放非交易时段；事件恰好四键仍是唯一未验证项。不部署、不调用、不改配置。

以下为2026-11-03及此前历史记录。保留主分支：`codex/v3-core-convergence`。

11-03 当前线上补充：完整配置复核发现Gen1于11:02:41已有本聊天以外的代码变化，仍为Node16/SDK2.11；已下载1632文件，记录物理指纹和部分F3源码对应，四个common差异及无嵌入源码身份的限制单独保留，见[实际基线观察](V368_GEN1_RUNTIME_BASELINE_OBSERVATION.md)。本轮未写云资源，新隔离申请采用重新读取的当前17函数基线，不能把D-026旧快照称为当前代码。旧5/282/6条fixture逐文档保持。

11-03 后续核验：默认静态域名路由的只读 `VerifyHTTPServiceRoute` 被系统域名限制拒绝；平台接口要求另一类 `PlatformId`，未尝试。原生隔离验证的最终执行申请暂不提交，既有封存不构成批准。另已修复生产候选的子调用归属检查：物化/后台遇到子引擎 old/ACTIVE 时，在签名和网络调用前拒绝，保留父 UNKNOWN/HOLD；详见[子引擎资格](V368_WRITER_OWNER_QUALIFICATION.md)。旧三个writer包须重新构建，不能直接启用。

后续静态源码核对明确了已有域名新增路径的候选请求：官方控制台1.31.2普通SCF路径表单直接创建单条路径，不走新域名归属校验。更新后的请求不包含域名全局字段，仍须批准后实际验证；详见[路径流程依据](V368_NATIVE_IDENTITY_PROOF.md)。子调用修复9733d4b已合入候选分支，本地完整103/103及CI六组通过；生产未部署。独立IAB本地fixture已打开NOT_RUN，没有提交浏览器POST。

11-03 隔离验证准备：源码 `2556a6109b3f529e83ee9615cdb38d1c85bc214f` 已封存新的原生来源/重试及请求头fixture，1716文件、1703原依赖保持，本地103/103、Actions225六组通过。原账号连接已恢复，只读核验17函数/35集合/4路由，拟新增资源无冲突；既有17函数完整配置、旧282条journal及六条失败现场原始EJSON与D-026一致。一次性执行材料和独立证据核验已补齐，仍待精确范围单独批准；没有创建或调用云函数，原生及CORS资格仍NOT_RUN。见[范围和封存](V368_NATIVE_IDENTITY_PROOF.md)。

11-03 最新进展：源码 `84c766a33f7a62005e5220eaf8dd1a90ac0ec328` 已接通新旧前端的持久操作 ID、同源锁、重试及核对提示，并给后台写响应加绑定操作的确认元数据。模拟后台完成后丢响应，两客户端重试仍只写55次；桌面/手机合成浏览器流程通过。本地102/102、前端23/23、构建及Actions223六组通过；RDE/物化/后台三包实际入口回放保持54/539/55写和全部业务数据。见[提交协议及封存](V368_WRITER_ADMIN_CLIENT.md)。没有生产部署或自然验收，旧批准不自动延伸。

11-02 最新进展：生产写链迁移和 Node24 自然验收仍未完成，最后云端批次为 D-026。离线代码 `5924859c670ee9ab095ae4c72219a716c889b9ba` 已形成 RDE、物化、后台三个实际派生包，包含签名准入、物化 Timer 本地入口及后台人工 HTTP 候选；依赖/common 各自保留。原生 Node24 包回放保持 RDE 54 写、两种物化各 539 写、三个后台操作各 55 写及全部返回/数据，重复零新增；本地完整 101/101，Actions221 六组通过。见[实际包及后台边界](V368_WRITER_ADMIN_HTTP.md)。

当前仍缺真实请求头/CORS及Timer来源/重试资格、异步持久派发、其余六个写函数实际包接线、生产密钥/控制记录供应和九节点切换排空；11-03只读复核确认九个生产写函数仍为Node16。本轮仅只读查询，不追加部署台账。以下保留前期发布事实及过程记录。

当前已发布 **V3.6.8**：`apiGateway` 的 K 线窗口补丁源码为 `49e7c765c586bb81dc707849992fa7386b9a663c`（D-016）；`runDecisionEngine` 日期补丁源码为 `7627356b9cc0441d52368a96e60105254b19f2aa`（D-018）；前端源码为 `ddc8f32ba38bf67bbabd6636fbde82022a0b2d30`（D-015）。10-27 22:01 自然 run 已发布 **V3.6.8 / V3.6.1 策略族** 的正式结果，pointer revision 15、交易日 10-27；该正式结果 source 为 D-014 的 `ffd2b4f…`，source/context 指纹及 5+1 记录核验通过。部署事实不表示资格升格、冻结或 ML 生效。

10-28 08:00 的自然 run 因发布清单/组合日期使用当天、决策使用上一已完成交易日而被 mixed_date_detected 拒绝，正式 pointer 保持不变。[日期错位修复](V368_PUBLISH_TRADE_DATE_FIX.md)已完成本地代码与 85/85 Node 回归，已按批准范围仅更新主引擎，独立下载 1,799 文件精确匹配、配置保持不变；10-28 22:01 和 10-29 08:00 两次自然运行均正式发布，revision 16 / 17；五条决策、清单和组合交易日一致，API/history 回读通过。本补丁自然验收 PASS；正式 API 已完成 D-019 创建及 D-020 切流，见 [迁移方案](V368_RUNTIME24_API_MIGRATION.md)。

基础设施 D-017 已新建并验收独立 `apiGatewayRuntime24`：wrapper 源码 `17144395c02571f6666e27010c4e9cec9a65cdc3`，复用上述 D-016 API，实际 Node **v24.11.1**。1,798 文件精确匹配，七类固定只读用例通过；生产入口和原函数未切换。后续 D-019 / D-020 已完成完整入口创建和切流，详见 [探针结果](V368_RUNTIME24_PROBE.md)。

**当前生产入口（D-020）**：2026-10-29 12:49:50，原域 `/apiGateway` 已切至 `apiGatewayNode24` / Nodejs24.11，API实现源码仍为D-016的49e7c765…；14类原域GET和浏览器看板/历史/K线/Legacy验收通过。旧函数保留、未用回退，生产写链仍保持原运行时。写链依赖、timer、四份独立包及防重复执行设计已梳理，见 [写链迁移设计](V368_RUNTIME24_WRITER_MIGRATION.md)。离线准入/排空及完整RDE入口回放现已通过：Node22/24、1799文件独立包，54次写入及完整payload与未加准入基线一致。本机Stage A 88/88，新增边界另行重测通过；原型未接入生产。下一项为云端准入适配器与隔离验证候选准备，尚未形成写链部署候选。

## 按顺序完成的代码工作

### 1. 收敛源码与部署入口

- 集成提交 `0257e14` 同时保留生产后端树 `20487fe` 与前端 `f30d918`；原分支保留。
- `release/production-baseline.json` 记录线上观察时刻、策略/发布版本、逐函数批次及两个必需祖先。
- `scripts/release-preflight.js` 为统一入口，默认只生成本地计划；必须指定前端或函数列表，不再自动 pull master、隐式全量部署或改写凭证/代理环境。
- 实际上传要求干净提交、祖先关系、完整测试、候选 manifest、reader gate 和本候选 legacy divergence 检查通过。准备期间 HEAD 或文件指纹变化即停止。
- 后端依赖从明确选择的 ZIP 重新恢复；计划包含 ZIP 指纹，准备前后复核。旧依赖目录在确认属于本仓输出目录后重建，防止缓存与指定快照不一致。
- `RELEASE_SOURCE.json` 随每个构建包生成，记录实际构建提交、脏工作树状态和公共源码指纹。脏构建不能被 API 或新 run 宣称为一个干净 source commit。

### 2. 补齐历史读取

- 新增 `production-history.js`：一次 pin 当前 pointer revision，只消费不高于该 revision 的 production/promoted/COMPLETE 历史；每交易日选择最高 revision。
- 切换日 `2026-09-30` 已通过线上首笔 promoted history 验证。切换日前读 legacy，之后按 run_id 读取候选；每行携带来源，增强响应包含分段与覆盖信息。
- 缺 manifest、缺票、重复 code、跨 run、错误日期、缺 portfolio、索引不可用均显式报告。当天新 run 数据无效时不回退到旧同日 run。
- 用 canonical 交易日历识别遗漏交易日，节假日不虚报缺口；输出 `published_through`，不声称覆盖晚于最近正式发布的日期。
- 每票旧数组响应保留；新前端显式请求 `include_provenance=1` 并展示缺口/截断提示。
- 复盘改用同一读链。实际持仓仍来自原有持仓证据，不把 run 的目标仓位当实际成交；历史覆盖不完整时不输出完整汇总统计。
- 只读审计的 7 条 buy 记录中，未发现切换日后缺失 `add_mode` 的记录。本批 **不修改 cooldown 算法或历史成交**，保留其 legacy 回退依赖登记。

### 3. 版本与溯源

- 策略版本、生产 run 发布版本、API 包版本分别表达。网关先部署 V3.6.8 时，读取到的 V3.6.7 run 仍报告 V3.6.7。
- 旧 `input_hash='engine:'+run_id` 保留兼容，并明确标为 run identity；新增 `input_context_sha256` 表达 run context 元数据指纹。它不是完整行情内容 hash。
- 新 run manifest/history 可记录构建提交与 context hash；旧 run 的未知提交/指纹显示 null，禁止猜填。
- 增加 `reader-source-audit.js`：显式指定下载源码、外部记录的源码指纹和观察时间，分别检查当前读链与历史读链；错误/陈旧快照不得静默通过。
- 对 10-27 下载的 API 源码复核：**当前五个 reader 已迁移，历史读链仍为旧实现**。这纠正了 10-26 bundle 中基于旧主目录扫描的 PENDING 解释。
- **正式 V6 采集入口、授权锁与历史 bundle 未修改。** 新工具是补充核验 sidecar，不能冒充正式 evidence；若接入正式入口，须依契约做工具版本与入口重锁验证。

## 候选与历史冻结件

新身份清单：`ml/manifests/V368_CANDIDATE_MANIFEST.json`，状态 **CANDIDATE**，独立声明当前合格文件。

第二轮远端检查（Actions #183）测试矩阵及 reader/候选门禁已通过，但旧 `v364-legacy-ack-gate --selftest` 的还原前提是仅有原 61 项差异，无法把当前 66 项树当成该旧前提。旧脚本及 61 项清单不改；CI 改调新候选 wrapper 的 `--selftest`：先核验真实候选和恰好 5 项扩展，再分别验证空白名单、未知 hash/新增文件、全部七类永久禁止错误、候选字节篡改必须拒绝，恢复后必须通过。它不声称旧原始自测在新树上通过。

旧 `V365_CANDIDATE_MANIFEST.json`、V361/V364 锁、Gen-1 模型/阈值/管线锁保持原样。原 V364 verifier 与 61 项承认清单也保持原样。

V3.6.8 增加的五项 legacy 残差由 `release/verify-legacy-divergence.js` 单独逐项处理：`scripts/test-all.js`、`scripts/release-preflight.js`、`scripts/tools/reader-source-audit.js`、`production-history.js`、`release-identity.js`。每项要求命中精确错误类别/路径，并与新 candidate 的文件 hash 一致；永久禁止的七类结构错误、未知新增文件和字节篡改仍失败。这是显式新候选差异检查，不是把 V364 不变量重写为通过。

测试基础设施修复包括：历史 C-021 证明改为核验其封存 archive/日志，而非拿历史快照比较不断演进的工作树；前端历史 fixture 使用固定测试时钟；Python 解释器需真实可执行，并统一 UTF-8 与测试线程数。没有修改历史 evidence 以消除失败。

## 验证与证明范围

远端首次验证（PR #68 / Actions #182）发现五项测试依赖本机环境，当时尚未部署。修复后的 CI 显式使用 `node scripts/test-all.js --portable`：首批 79 个 Node 文件运行，后续 K 线回归新增一文件后为 80 个；两个依赖受治理私有历史的 RPG 回放文件标记 `NOT_RUN`，prospective 的机制负向检查照常运行，15 个历史证据段单列 `NOT_RUN`。这不是完整历史回放资格。默认 `npm test` 和 `release-preflight --apply` 不接受 portable 模式，完整模式首批 81 文件、当前 82 文件及全部历史证据；runner 会覆盖继承的测试环境变量，防止发布意外使用 portable 模式。

授权/分类测试的子进程采用测试专用、内存中的确定性合成 OHLCV，实际执行原 replay 和决策代码；不复制私有行情或成交至 GitHub，不修改生产 replay harness。仓外依赖过滤测试使用自己的临时 probe 脚本验证，不再要求宿主注入 shim。本机修复后 81/81，独立干净 checkout（无 deliverables）portable 79/79。历史文件缺失时完整模式必须失败，不能以 portable 绿色代替发布门禁。修复改变提交及构建身份，原 `3eae94a` 授权不会自动转移到新提交。

- Node 22 的 **81/81 个 Node 测试文件**通过，包含新增部署/历史/身份/sidecar/残差反向测试。
- Python 全量 `unittest discover ml/gen2/tests` 已通过。首次默认多线程运行过慢，被停止；单线程重跑完成，不把中断运行计为通过。
- 跨语言 360 行 parity、Gen-1 冻结/管线检查、11 个函数构建 common parity、Gen-2 构建冻结件及 Gen-1 32 项生产门禁均有独立日志。
- 前端 23 个 suite 与 Vite 构建已执行。
- 对线上只读导出的 14 个正式 run 离线执行新历史 resolver：**70 条决策、14 个 portfolio、0 缺口**。
- 对实际构建的 apiGateway handler 作离线集成调用：10-01 至 10-27 的 513310 历史返回 **13 条**，旧数组契约仍可用；API 包 V3.6.8 没有把生产 run 的 V3.6.7 身份覆盖。
- 后端部署后独立下载 1,796 / 1,799 个文件，均与批准包 EXACT_MATCH；只读历史接口返回预期 13 条，旧数组契约兼容，生产 pointer revision 14 保持不变。Actions #184 的 Node16/22 × Python3.11/3.12 四组 CI 已通过。本机完整 Node 测试 81/81，远端 portable 不替代私有历史证据。
- 未人工调用生产决策。自然运行验收和实际回滚演练尚未执行；未将上传验证当成新 run 已完成。

## 前端独立批次（2026-10-27，已发布）

- 线上三个入口最近修改于 2026-10-01；根入口已使用 Rewrite。候选必须显式 `VITE_ENABLE_REWRITE_ENTRY=1` 构建，避免默认设置把根入口切回 Legacy；`legacy.html` / `rewrite.html` 保留。
- 已捕获三个入口、递归资源闭包和候选会覆盖的已有文件，共 67 文件；逐个匹配提供方大小及 MD5，并封装回滚 ZIP。范围是当前站点依赖与覆盖目标，不声称备份了全部 2,025 个历史孤立资源。
- 前端 23/23 suite 和显式 Rewrite 根入口构建通过，Actions #185 四组 CI 通过。owner 批准后于 13:11:38（上海）更新三个入口，CLI `--entry legacy.html,rewrite.html,index.html --verify` 成功。生产域名独立下载 67 个候选文件，原始 SHA256 全量 EXACT_MATCH；旧 2,025 key 保留，新增 36 项；托管配置、范围外对象及五个已观察后端函数和生产状态未变。
- 浏览器生产域名首页正常读取数据，版本分轴正确；513310 显示 47 条历史，覆盖至 2026-10-26；Legacy 入口正常。CloudBase 测试域名有平台自带访问提示，确认后访问；未更改域名/安全配置。完整报告及生产截图：仓外 `frontend-ddc8f32/DEPLOYMENT_REPORT.md`。回滚快照仍位于 `frontend-ffd2b4f/`，未使用。
- 只读查询尚无 `source_commit=ffd2b4f…` 的新 manifest/history；主引擎无自身 timer，当前由 `materializeIndicators` 的工作日 08:00 管线调用。保留自然运行待验收，不人工造数。
- 前端验收时发现 `getKline` 升序 LIMIT 取最早窗口，图表截至 2024-08-27，但数据库最新日为 2026-10-27。已由后续 D-016 的 API 单函数补丁修复；未在前端拼接/伪造行情，也未据旧图表窗口推导策略输入陈旧。

本机复核制品位于代码仓之外 `_v3-core-review-20261027/`。其中下载包、配置和真实持仓数据不作为可分享源码或 Git 提交。

## 后续顺序

### K 线窗口补丁（2026-10-27，已发布并验收）

- 已复现：原 `getKline` 日/周线升序 LIMIT 取得最早窗口。仅修改 `apiGateway.getKline`：数据库按日期降序选最新日线 320 根 / 周线 260 根，再逆序输出，保持图表的升序日期和原响应字段。
- 日线原有 `close != null` 过滤保留，仍在已选 raw window 内过滤，不从更早行情补齐。空/短历史、代码隔离和读取失败语义保持不变；未触碰策略、主引擎、行情写入或前端。
- 新增实际 HTTP handler 回归：超过上限、恰好上限、短/空历史、其他标的隔离、payload、null close 与错误响应。原代码在 321 根日线 case 确认失败，修复后通过；本机完整 Node **82/82** 通过。
- 本候选重新生成 V368 manifest；V361/V364、旧 V365 manifest、策略冻结件不改。目标发布范围仅 `apiGateway`，沿用 V3.6.8 工程版本，以新源码提交和包指纹区分；不会把 API 补丁版本写入旧生产 run。
- 重新下载当时 V3.6.8 API 完整文件树作为依赖/回滚基线；Actions #187 四组 CI 和实际构建包真实行情离线验收通过后，owner 绑定 `49e7c765c586bb81dc707849992fa7386b9a663c` 批准，仅部署 apiGateway。ModTime=2026-10-27 13:40:33，CodeSize=4455196；上传后独立下载 1,796 文件，原始 SHA256 EXACT_MATCH，0 差异。
- 线上日线 320 根，2025-07-02~2026-10-27；周线 210 根，止于 2026-10-26，均与最新数据库窗口一致且升序。浏览器 K 线显示“数据新鲜”；历史 13 条、旧数组响应、版本分轴、正式 pointer 回归通过。
- API 配置/触发器、其他四个已观察函数、前端全部托管对象、生产 pointer/runtime 记录未变。未人工调用主引擎、未使用回滚。报告：仓外 `kline-window/DEPLOYMENT_REPORT.md`；台账 D-016。

1. **优先修复盘前发布日期错位**：D-014 / D-015 / D-016 已上线，首笔 V3.6.8 自然结果已通过；10-28 盘前发现日期错位，补丁已由 D-018 发布，包/配置核验及夜间、盘前两次自然验收均通过；下一步准备正式 API 迁移。不能为验收人工调用生产决策函数。
2. **第 4 项基础设施批次已推进本地验证**：CI 增加 Node 24，本机完整 Node 24 测试 83/83；修复日历生成器的 CRLF 指纹和只读检查口径，冻结 artifact 不变。日历仍覆盖至 2026-12-31，2027 年官方通知未取得，越界继续阻断。CloudBase 文档支持 Nodejs24.11，但现有函数 Runtime 不支持原地修改；下一步先做独立只读 API 探针，再分批切换入口和写链。详见 [基础设施核验与迁移路线](V368_INFRASTRUCTURE_READINESS.md)，本机加载不等于云端 SDK 兼容证明。
3. **第 5 项策略研究仍受证据条件约束**：本批不调整策略阈值、Grace、Fast Path 或 Gen-1 权限。先补真实执行/冷静期分支覆盖，再做暴露不足的 OOS/WF 单因素实验；旧 RPG-F2-B 的 PARTIAL 状态和 30 独立事件要求不因本次工程修复自动关闭。

## 正式 API 运行时迁移进度（2026-10-29）

D-019 已创建独立 `apiGatewayNode24`（完整 index.main / Nodejs24.11），独立下载 1,797 文件精确匹配、14 类固定 GET 和三个事件形式通过，共18次成功鉴权调用。原生 SCF Invoke 通道 CAM 拒绝，已用同一环境 API Key 的 CloudBase 鉴权通道完成验证，无权限改动。现有正式 API、完整生产路由及 ETF 前端资源保持原状；下一步针对静态托管域 `/apiGateway` 仅替换上游名称准备独立切流授权与原域验收。详见 [完整入口迁移结果](V368_RUNTIME24_API_MIGRATION.md)。

单路由批次已完成本地纯校验/正反向载荷、真实完整路由内存回放、新旧 API 新鲜独立下载及原生产域 14 类 GET 基线准备。本机完整 Node24 Stage A **86/86**（新增路由边界回归），冻结件和候选清单未变；云端路由尚未写入，需绑定新源码、目标包和正向/回退指纹另行授权。见 [单路由切流方案](V368_RUNTIME24_API_CUTOVER.md)。

准入适配器后续准备：已实现仅供隔离集合验证的CloudBase条件CAS适配器及固定五主键探针，Node22/24内存测试和真实SDK序列化/内存传输回放通过（88个数据库请求）。新鲜只读检查目标函数与集合均不存在。上一批Actions #200在legacy脚本管控面失败，已用七个明确路径/SHA256声明及负向测试修复，未改旧锁与禁止错误；工具校验器变更使V368候选content重生为9969ae74…，需新CI确认。生产写链仍未接线。详见 [隔离验证候选](V368_RUNTIME24_ADMISSION_PROBE.md)。

D-021结果（17:57）：隔离探针/空集合已建，1711文件精确对拍；一次固定调用被入口拒绝，原因是CloudBase注入tcbContext/userInfo空对象。SDK数据库验证未运行、集合0条，原13函数及路由/ETF前端/pointer/runtime不变，未重试。入口修复已在本地，尚未更新云端；当前不计云端写资格通过。

D-022当前结果（19:18）：入口修复已按批准范围仅更新隔离探针，一次固定SDK云端写/CAS验证PASS，实际Node v24.11.1、SDK2.11.0，独立回查五个固定主键状态全部一致。原13函数、路由、ETF前端、正式pointer/runtime不变；无资源创建/删除。隔离资格通过，生产写链尚未迁移；下一步准备长期回执与生产准入接线离线候选。详见 [隔离验证结果](V368_RUNTIME24_ADMISSION_PROBE.md)。

长期回执与生产准入接线已新增离线 V2 契约候选：永久回执账本与执行槽原子提交，300 条历史去重、跨 epoch、20 路竞争、提交确认故障及完整 RDE 54 次写入对拍通过。仅内存事务参考验证，无生产接线或云端部署；下一步核对锁定 SDK 的跨记录事务/唯一性能力。见 [候选边界与后续顺序](V368_WRITER_JOURNAL_CANDIDATE.md)。

后续进展：已核对生产锁定 SDK 的手动事务实现并完成隔离命名空间适配器，Node22/24 真实 SDK 序列化/内存传输回放通过；固定探针最终 279 文档双索引一致。完整本地测试 91/91。准备下一批独立函数/集合与最多29次固定调用的源码/包绑定申请，尚未操作云端；生产 Node24 写链迁移与自然验收仍待后续批次。

D-023实际结果（23:39）：新隔离函数/集合已按精确范围创建，1713文件独立对拍；29次真实调用全部通过，Node v24.11.1/SDK2.11.0/database1.4.1，8个独立实例标记/1个准入，136条durable回执与最终279主键双索引全部通过。其他14函数及路由/托管/pointer/runtime不变。7个竞争拒因均STALE_REVISION，数据库共同快照写冲突未覆盖；下一步准备同一探针的一次固定冲突/回滚补测申请，不调用生产写链。详见 [实际结果与证据限制](V368_WRITER_JOURNAL_CANDIDATE.md)。

D-024实际结果（2026-10-30 07:36）：一次固定共同快照补测PASS，真实DATABASE_TRANSACTION_CONFLICT及control+双回执显式回滚通过；前后1713文件精确匹配、运行配置保持。独立282主键核对通过，旧279内容不变，回滚索引不存在；其他14函数、15/34资源名称清单、路由/托管/pointer/runtime不变。生产写链尚未迁移；下一步是调用源稳定身份、门面时间/返回契约及生产共同准入接线候选，不能用同交易日pipeline ID直接去重夜间和盘前两次合法运行。详见 [D-024结果与下一项工作](V368_WRITER_JOURNAL_CANDIDATE.md)。

11-02入口接线进展：身份/签名/单次转发及worker准入已有离线实现，完整RDE返回和54写不变，超时后HOLD及迟到关闭、20路竞争通过；Node22/24锁定SDK内存传输和完整92/92测试通过。新鲜配置确认主要生产写函数仍为Node16，并观察到三个timer生产者的6小时保留/普通错误2次重试/432重试-1。上游真实身份适配、密钥和实际包、平台嵌套时限、生产namespace及队列排空仍未完成；没有云写或生产调用，不计迁移/自然验收通过。见 [入口接线候选](V368_WRITER_ENTRY_CANDIDATE.md)。

真实身份/时限下一候选已完成固定代码：只拟新增两个隔离Node24函数、7主键集合和一个一次性timer，115秒worker与一次有意平台重试，异常停止而不重跑。93项本地测试含该模型；尚无真实Timer/长转发资格，封包与精确新批准后才可执行。见 [有界验证范围](V368_WRITER_ENTRY_CLOUD_PROOF.md)。本轮不新增部署台账。

D-025实际结果（11-02 14:27之后）：精确批准后已建两个隔离Node24函数和空集合，两包各1714文件独立匹配。首次新facade异步配置请求被拒，错误InvalidParameterValue.AsyncTriggerConfig，随即停止；没有创建timer或执行prepare/audit/worker，集合0条。两函数仍默认6小时保留/default2/432-1重试，不能按原计划继续。原15函数、旧282条记录及路由/托管/pointer/runtime全部不变。真实Timer重试身份、115秒转发均NOT_RUN，生产写链迁移未完成。已补台账D-025；下一步修复官方RetryNum写入契约及data.AsyncTriggerConfig回读，再准备既有资源的独立配置/验证批次。见[实际结果](V368_WRITER_ENTRY_CLOUD_PROOF.md)。

D-026实际结果（11-02 15:07后闭合）：新的配置/资源重试政策获精确批准，两既有函数TTL600/default1和0/432-1均真实更新并回读通过，无代码更新。唯一14:56 timer发生时间匹配；facade67332ms后UNKNOWN，worker117909ms后COMPLETE、业务等待115006ms。按规则停止并仅CLOSE新timer一次，无audit/重跑/预期抛错重试；观察超过15:06 TTL只见3次执行。最终6主键、双COMPLETE、control revision4/HOLD/空槽，迟到未重开；旧282、原15函数/路由/ETF67/pointer/runtime不变，8个kindle托管路径并发变化独立列档。资格NOT_QUALIFIED，原生重试稳定身份NOT_RUN。下一步转入既定全调用方切换准备，不缩短120秒业务或把当前SDK长门面当已通过。台账D-026与[实际证据](V368_WRITER_ENTRY_CLOUD_PROOF.md)已记录；生产写链仍Node16，自然验收未完成。

全调用方候选已有直接调用adapter：单次选择旧/新worker、签名准入、保留SDK原包装及业务返回，失联HOLD、不fallback。完整RDE54写及真实SDK内存序列化通过；完整物化/后台与RDE共享数据库回放保持539写/55写及全部数据，三份独立下载各自common和原字节保持。负向实证指出后台在下游拒绝前已写风险，维护门禁必须在父入口第一笔写之前，不能只换下游调用。目标仍包含9个生产写函数及各自业务时限，尚未接线/部署；详见[直接调用候选与完整调用面](V368_WRITER_DIRECT_SWITCH_CANDIDATE.md)。

后台早期维护门禁已有离线实现：CLOSED/未知rollout拒绝潜在写请求后才加载原main，16种请求在完整后台入口前业务写0，含原入口可能写入的GET登录；只读原认证与OPEN业务保持。独立后台包Node22/24及本地完整97/97通过。负向回放同时证实已通过OPEN检查的在途请求仍可在关闭后写，故该门禁不构成fencing或排空，生产rollout存储/准入协调/包接线仍待实现。无云端操作，不追加部署台账。

逐请求协调层新增离线接线：MAC/运行身份验证后建立AsyncLocalStorage，上下文隔离温热app/重叠请求，子ID从已认证父ID和固定action派生，SDK原init不修改；维护拒绝在准入前，不消耗业务请求ID。父子同scope拒绝，完整物化→RDE共享539写/全部数据保持。发现fire-and-forget或子失败时父UNKNOWN/HOLD/占槽，不随迟到子完成自动释放，故异步后台触发仍需持久化任务接线才能发布。真实SDK init/序列化Node22/24内存回放和完整98/98通过；前一维护门禁源码Actions215六组成功。实际bootstrap、原生/HTTP身份、生产存储/密钥和九节点切换/排空仍未完成，本轮无云端变更。
