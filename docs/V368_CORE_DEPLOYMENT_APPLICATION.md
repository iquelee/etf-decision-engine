# V3 core：部署申请（拉模型，精确范围）

> 2026-11-12 当前状态：P8 已用显式 Core 原位身份/子调用绑定修复，从 a24470c5a8f688a48fbccc3228592ee4d887e094 重封七包（12,537 文件）。Stage A 125/125；实际封包入口回放通过；原环境 12 条记录、索引、ADMINONLY ACL、七函数配置键名和原 Timer 策略只读核验通过，线上代码输入身份一致。七个 Core 仍为 Node16，新候选未部署，密钥值未读取。当前申请绑定新原位收据及只读快照，授权全 false；下一步准备隔离平台资格验证，再谈 O1。下文旧申请细节作为历史保留，不能据此执行。见 [当前结果](V368_CORE_IN_PLACE_IDENTITY_20261112.md)。


状态：**APPLICATION_ONLY_NOT_AUTHORIZED_NOT_APPLIED**。本文说明"要批准什么、批准前还缺什么"，不代表已获授权、已执行或已接入生产。授权位全为 `false`，云端写 / 调用 / 网络计数全为 `0`。

- 机器可读清单：`release/runtime24-writer-core-deployment-scope.json`
- 校验器：`scripts/verify-deployment-scope.js`（逐条从封存收据、包内 `config.json`、构建器常量与两份线上清单重算，不读本文）
- 封存收据：`release/runtime24-writer-core-entry-candidates-pull.json`
- 包来源：`21aa05db89fef1e95c49c823f76b3f6c69de6e8d`，八个包共 14,256 个文件

## 与上一版的区别

上一版是**推模型**：后台把任务写进队列，由新建的 `writerDispatchNode24` 宿主取出来推给各 writer。那一版卡在一个死结上——旧后台直接调用、被拒仍回"已触发"；新后台全部入队、只有宿主能执行；而宿主需要异步投递，封存 SDK 发不出去。

这一版改成**拉模型**：每个数据 writer 在自己的定时器上先取自己的队列。**宿主不再需要**，异步通道也不再是前置条件。代价只有一个：手动刷新从"立刻执行"变成"最迟下一个 tick"。

## 结论先说：先补 P3，再谈上线

只读确认已经做完了：**SCF 定时事件的 `Message` 默认是空串**，而候选入口强制要求它等于 `writer-root-timer-v1`，且事件必须恰好只有 `Message / Time / TriggerName / Type` 四个键。现有触发器都没配附加信息，所以**现在部署任何单元，结果都是每个 tick 静默拒绝，不报错、不执行**。详见[定时器 Message 确认](V368_CORE_TIMER_MESSAGE_20261111.md)。

附加信息只能在控制台配——现有 MCP 的 `createFunctionTrigger` 没有 message 参数。这件事必须先做，连同集合、控制记录、索引和密钥一起，按[控制台初始化 SOP](V368_CORE_CONSOLE_SOP.md) 的顺序执行。

## 一、七个函数：改什么

全部从 `Nodejs16.13` 换到 `Nodejs24.11`，`index.main`，内存 256MB，超时不变。

| 单元 | 函数 | 包（文件数） | 包字节 | 超时 | 必须供的密钥 | 保留的触发器 |
| --- | --- | --- | ---: | ---: | --- | --- |
| C | fetchRealtimeData | fetchRealtimeDataNode24（1812） | 3,904,575 | 60s | `WRITER_REALTIME_…` | realtime-5min（每 5 分钟，9–15 点） |
| A | fetchDailyData | fetchDailyDataNode24（1788） | 3,830,878 | 120s | `WRITER_DAILY_…` + `WRITER_MATERIALIZER_…` | dailyFetch-2200（工作日 22:00） |
| A | materializeIndicators | materializeIndicatorsNode24（1806） | 3,868,822 | 120s | `WRITER_MATERIALIZER_…` + `WRITER_RDE_…` | dailyPipeline-0800（工作日 08:00） |
| A | runDecisionEngine | runDecisionEngineNode24（1814） | 3,941,167 | 120s | `WRITER_RDE_…` | 无（由上游调用） |
| B | adminGateway | adminGatewayNode24（1823） | 3,951,082 | 60s | `WRITER_ADMIN_…` + `WRITER_RDE_…`（另两个见下） | 无 |
| D | fetchFundamentalNews | fetchFundamentalNewsNode24（1747） | 3,655,906 | 540s | `WRITER_NEWS_…` | newsFetch-1630、intelFetch-30min |
| D | extractFundamental | extractFundamentalNode24（1747） | 3,657,144 | 180s | `WRITER_EXTRACT_…` | newsExtract-1640、intelExtract-30min |

完整 `zip_sha256` 在 JSON 与收据里，逐条比对。

两条容易看漏的：

- `adminGateway` 另需 `WRITER_NEWS_…`、`WRITER_EXTRACT_…`，但**只影响 `GET /api/admin/dispatch/reconcile`**（缺则 503），不影响登录与普通后台写。
- `fetchDailyData` 必须重新供 `FRED_API_KEY`、`extractFundamental` 必须重新供 `DEEPSEEK_API_KEY`。改配置是**整张环境变量表替换**，而我们只有键名、值一直是 `***`，没有值就等于把它们删了。

## 二、不新建函数

`writerDispatchNode24` **从申请里撤销**：拉模型不需要它。包仍在收据里（1719 文件），保留为历史与对照，不部署。

## 三、六条前置（缺一个就不要开始）

| 编号 | 前置 | 证据 | 缺了会怎样 |
| --- | --- | --- | --- |
| P1 | 集合 `writer_admission_journal_v1`、7 条生产者控制记录、**4 条按目标的队列控制记录** | `writer-admission.validate` 要求完整字段；`writer-local-root` 只接受 `ACTIVE`/`owner=new`/无在途；缺队列控制时每次 tick 回 `QUEUE_UNAVAILABLE` | 定时器照常触发但业务不执行，或派发永远取不到任务 |
| P2 | 7 个生产者签名密钥 | 每个生产者固定一个 `WRITER_*_SIGNING_KEY_HEX` | 在 SDK init 之前 fail-closed |
| P3 | **在控制台给 7 个定时器配"附加信息" `writer-root-timer-v1`**（MCP 无此参数） | SCF 文档：Message 默认为空；候选断言 `Message === 'writer-root-timer-v1'`，且事件必须恰好四个键 | 每个 tick 静默拒绝，**不报错也不执行** |
| P4 | `rollout:adminGateway` 为 `OPEN` | 登录与所有 `POST /api/admin/*` 都算变更 | **登录直接 503** |
| P5 | 重新供两个密钥值 | 配置更新整表替换，捕获值全程脱敏 | 抓取与抽取在运行时缺 key |
| P7 | 迁移期间旧后台的调用路径 | 旧后台 4 个数据函数 + `runDecisionEngine` 全是直接调用，且触发是 fire-and-forget | 回归会伪装成成功 |

**P6（异步通道）已列入"不需要"**：拉模型不发任何东西，定时器就是异步边。封存 SDK 不需要 async 参数，也不需要 CAM 凭据。

P3 已经只读核实：触发器记录里只有 cron、没有附加信息；SCF 文档说 Message 默认空。所以这不是"可能要改"，是**必须配**。

## 四、一条索引（新的硬前置）

拉模型的发现查询是"五个等值字段 + 一个 keyset 游标"：

```text
kind, environment, scope, state, target  →  等值
job_id                                   →  范围与排序
```

集合 `writer_admission_journal_v1` 上必须建一个复合索引：

```text
{ kind: 1, environment: 1, scope: 1, state: 1, target: 1, job_id: 1 }
```

名字 `dispatch_pull_discovery`、非唯一、**由控制台或 CLI 建，代码不会自动建**。字段顺序由 `writer-dispatch-queue.discoverKeys` 导出、校验器逐字比对，写错顺序会被拦下。不建索引的后果是每个 tick 全表扫一次——实时函数 5 分钟一次。

## 五、单元与各自的代价

| 单元 | 函数 | 单独上线的代价 |
| --- | --- | --- |
| C | fetchRealtimeData | 后台"实时刷新"被拒；5 分钟定时器照常更新 |
| A | fetchDailyData / materializeIndicators / runDecisionEngine | 后台日线刷新被拒；后台的风控、参数变更等直接调 RDE 的动作一并被拒 |
| B | adminGateway | 刷新变成"排队，下个 tick 执行"；缺 P4 时登录 503 |
| D | fetchFundamentalNews / extractFundamental | 后台新闻、抽取刷新被拒；两者自身定时器照常运行 |

## 六、验收口径

- **禁止用手工调用当证明。** 定时器路径要求 `TRIGGER_SRC=timer` 且事件与固定策略逐字一致；控制台点一下必然被拒。
- **首验只能等自然时点**：C 是 9–15 点每 5 分钟；A 是 22:00 与 08:00；D 是 16:30 / 16:40 与每半小时的 :00/:05。
- **先排空、后定时**：一个 tick 若执行了队列任务，就跳过当次定时执行。日志里两者只有一份。
- **队列不可用不阻断定时**：看到 `QUEUE_UNAVAILABLE` 说明队列没初始化或读不到，业务仍会跑；任务仍是 `PREPARED`，下个 tick 再取。
- **CodeSize 必须等于包字节数**。六个已捕获的 16.13 函数，线上 `CodeSize` 与封存 zip 字节**六个全等**。
- **任何"不明"都落 HOLD，不自动放行。** 失败信号：`WRITER_CONTROL_UNAVAILABLE`、`WRITER_IDENTITY_UNAVAILABLE`、`ENTRY_AUTHENTICATION_FAILED`、`WRITER_EXECUTION_UNKNOWN`。
- 包内 `config.json` 是 `triggers: []`。**按该配置部署会删掉现有定时器**；保留调度必须显式重建触发器。

## 七、回滚

代码与运行时必须**一起**回退到 16.13；触发器 Message 与 cron 一并恢复；只删除本次新增的 `WRITER_*` 变量和 4 条 `dispatch-queue:control:<target>` 记录；**不删除任何 journal 记录或派发任务**——停在 HOLD 的控制只能走已冻结的人工处置流程。旧 zip 至少保留到一次自然时点通过。

## 八、没证明的

- 平台是否接受在这七个名字上做 `Nodejs24.11` 的更新。
- 线上触发器事件的真实字段集（文档说 Message 默认空，触发器记录里没有附加信息；事件是否恰好四键仍未在真实环境验证）。
- 新后台路由的网关鉴权转发、CORS 与缓存策略。
- 拉模型路径的真实 SDK 传输与真实数据库事务（本批全是内存模型）。
- 同一目标两个实例同时 tick 的竞争（keyset 游标 + 控制记录栅栏应当挡住，未实测）。
- 旧后台把"子调用被拒"当硬失败还是软失败。

## 九、三个选项

| 选项 | 做法 | 结果 |
| --- | --- | --- |
| **O1（建议）** | 先上 C 金丝雀，再在一个窗口里闭合 A+B | 第一步只有一个已登记回归（实时按钮），A+B 同窗避免旧后台直调 RDE 的窗口期 |
| O2 | A+B+D 一起上 | 窗口更少，爆炸半径更大 |
| O3 | 等旧后台有兼容调用方 | 回归消失，但工作停住 |

## 十、批准时需要写下的字段

批准这份申请，等于批准以下**全部且仅以下**内容：

1. 源码 `21aa05db89fef1e95c49c823f76b3f6c69de6e8d` 封存的 7 个包，按单元顺序替换同名函数；
2. 每个函数的 `runtime`、`timeout`、`memory`、环境变量名单、触发器 Message 与 cron，取值仅限本清单；
3. 集合 `writer_admission_journal_v1`、7 条生产者控制记录、4 条队列控制记录，以及 `dispatch_pull_discovery` 索引；
4. `rollout:adminGateway` 记录为 `OPEN`。

不包含：新建任何函数；Gen-1/Gen-2 的任何代码、配置或触发器；`apiGateway` 与六个 `writer*24` 探针；IAM；异步通道；其他函数；任何前端改动。
