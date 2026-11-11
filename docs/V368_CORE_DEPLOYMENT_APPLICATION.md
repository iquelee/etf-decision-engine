# V3 core：部署申请（精确范围）

状态：**APPLICATION_ONLY_NOT_AUTHORIZED_NOT_APPLIED**。本文只说明"要批准什么、批准前还缺什么"，不代表已获授权、已执行或已接入生产。授权位全为 `false`，云端写 / 调用 / 网络计数全为 `0`。

- 机器可读清单：`release/runtime24-writer-core-deployment-scope.json`
- 校验器：`scripts/verify-deployment-scope.js`（73 项，逐条从封存收据、包内 `config.json`、构建器常量与两份线上清单重算，不读本文）
- 包来源：`7a3f477829bdcd67b42165b85dc9ac0cca1f34c3`，八个包共 14,231 个文件
- ⚠️ 这份申请对应的是**推模型**的包。拉模型（P-D）的代码已经落地但尚未重封，校验器会打 `SEAL_PREDATES_HEAD`；重封之前不要把本清单当成现状，见[拉模型派发](V368_CORE_PULL_DISPATCH.md)。

## 结论先说：现在不建议执行

原以为是"按顺序逐函数切换"。核对调用链后，事实是**每一个数据函数都是旧后台的直接调用目标**：

- 旧后台 `triggerFetch` 把 5 个任务名映射到 4 个数据函数，而且是 fire-and-forget：**被拒也照样回"已触发"**，失败只写进 `fetch_log` 的 `triggerFetch:<name>`。
- 旧后台另有 3 处直接调用 `runDecisionEngine`。
- 新后台把这 4 个数据函数全部改成**入队**，只有 host 会执行；而 host 因异步通道缺失无法部署。

所以：任一数据函数先换 → 旧后台对应动作被拒，**但界面显示已触发**；先换后台 → 刷新永久 `QUEUED`。没有一个单元能在不引入已知回归的前提下单独上线，而完整闭合又必须等 host。这就是 P7。

## 一、七个函数：改什么

全部从 `Nodejs16.13` 换到 `Nodejs24.11`，`index.main`，内存 256MB，超时不变。

| 单元 | 函数 | 包（文件数） | 包字节 | 超时 | 必须供的密钥 | 保留的触发器 |
| --- | --- | --- | ---: | ---: | --- | --- |
| C | fetchRealtimeData | fetchRealtimeDataNode24（1806） | 3,891,927 | 60s | `WRITER_REALTIME_SIGNING_KEY_HEX` | realtime-5min（每 5 分钟，9–15 点） |
| A | fetchDailyData | fetchDailyDataNode24（1782） | 3,818,226 | 120s | `WRITER_DAILY_…` + `WRITER_MATERIALIZER_…` | dailyFetch-2200（工作日 22:00） |
| A | materializeIndicators | materializeIndicatorsNode24（1806） | 3,868,373 | 120s | `WRITER_MATERIALIZER_…` + `WRITER_RDE_…` | dailyPipeline-0800（工作日 08:00） |
| A | runDecisionEngine | runDecisionEngineNode24（1814） | 3,940,719 | 120s | `WRITER_RDE_…` | 无（由上游调用） |
| B | adminGateway | adminGatewayNode24（1822） | 3,948,429 | 60s | `WRITER_ADMIN_…` + `WRITER_RDE_…`（另两个见下） | 无 |
| D | fetchFundamentalNews | fetchFundamentalNewsNode24（1741） | 3,643,251 | 540s | `WRITER_NEWS_…` | newsFetch-1630、intelFetch-30min |
| D | extractFundamental | extractFundamentalNode24（1741） | 3,644,495 | 180s | `WRITER_EXTRACT_…` | newsExtract-1640、intelExtract-30min |

完整 `zip_sha256`、文件数与逐项环境变量名在 JSON 里，逐条与封存收据比对。

两条容易看漏的：

- `adminGateway` 另需 `WRITER_NEWS_…`、`WRITER_EXTRACT_…`，但**只影响 `GET /api/admin/dispatch/reconcile`**（缺则 503），不影响登录与普通后台写。
- `fetchDailyData` 必须重新供 `FRED_API_KEY`、`extractFundamental` 必须重新供 `DEEPSEEK_API_KEY`。SCF 改配置是**整张环境变量表替换**，而我们只有键名、值一直是 `***`，没有值就等于把它们删了。

## 二、一个新建

`writerDispatchNode24`（1719 文件，3,554,214 字节，120s，`batchSize:2`，`transportTimeoutMs:15000`）。

它当前**不可执行**，三个独立原因写死在清单的 `blocked_by` 里：异步通道缺失、子任务预算超过传输预算、队列控制记录未初始化。不要把它当成"顺手一起建"的函数。

## 三、七个前置（缺一个就不要开始）

| 编号 | 前置 | 证据 | 缺了会怎样 |
| --- | --- | --- | --- |
| P1 | 集合 `writer_admission_journal_v1` 与 7 条控制记录 | `writer-admission.validate` 要求完整字段；`writer-local-root` 只接受 `state=ACTIVE`、`owner=new`、`active=null` | 定时器照常触发，但每次返回 `WRITER_CONTROL_UNAVAILABLE` |
| P2 | 7 个生产者签名密钥 | `writer-worker-bootstrap` 的 plans 每生产者固定一个 `WRITER_*_SIGNING_KEY_HEX` | 在 SDK init 之前就 fail-closed，业务根本不执行 |
| P3 | 触发器 Message 改为 `writer-root-timer-v1` | `writer-timer-identity` 断言 `Type=Timer`、固定 Message、逐字 cron | 定时器触发被拒，等同停摆 |
| P4 | `rollout:adminGateway` 记录为 `OPEN` | `writer-admin-maintenance` 把 `POST /api/admin/login` 与所有 `POST /api/admin/*` 当作变更 | **登录直接 503** |
| P5 | 重新供两个密钥值 | 配置更新整表替换，捕获值全程脱敏 | 抓取与抽取在运行时缺 key |
| P6 | 能发得出、也收得回的异步投递 | 平台有异步调用（`Invoke` + `invokeType=Event`），但封存 SDK 发不出、管理面也没有该参数；且五个生产者没有完成摘要，父无法收口。见[异步通道核验](V368_CORE_ASYNC_CHANNEL_VERIFICATION.md) | host 只能在 15s 内等回包；即便异步发出，父仍只能落 HOLD |
| P7 | 迁移期间旧后台的调用路径 | 旧后台 4 个数据函数 + `runDecisionEngine` 全是直接调用，且触发是 fire-and-forget | 见"结论"：回归会伪装成成功 |

P3 有一个未证明项：**线上触发器的 Message 从未被记录过**。如果它本来就是 `writer-root-timer-v1`，就不需要改；如果不是，改 Message 本身也是一次配置写。执行前必须先只读读一次。

## 四、单元与各自的代价

| 单元 | 函数 | 单独上线的代价 |
| --- | --- | --- |
| C | fetchRealtimeData | 后台"实时刷新"被拒；5 分钟定时器照常更新 |
| A | fetchDailyData / materializeIndicators / runDecisionEngine | 后台日线刷新被拒；后台的风控、参数变更等直接调 RDE 的动作一并被拒 |
| B | adminGateway | 所有刷新变成 `QUEUED`，没有 host 就永远不动；缺 P4 时登录 503 |
| D | fetchFundamentalNews / extractFundamental | 后台新闻、抽取刷新被拒；两者自身定时器照常运行 |
| host | writerDispatchNode24 | 无 host 时队列只进不出 |

## 五、验收口径（最容易做错的地方）

- **禁止用手工调用当证明。** 定时器路径要求 `TRIGGER_SRC=timer` 且事件与固定策略逐字一致；控制台点一下必然被拒，拒了不代表部署失败，通过也不代表成功。
- **首验只能等自然时点**：C 是 9–15 点每 5 分钟；A 是 22:00 与 08:00；D 是 16:30 / 16:40 与每半小时的 :00/:05。
- **CodeSize 必须等于包字节数。** 六个已捕获的 16.13 函数，线上 `CodeSize` 与封存 zip 字节**六个全等**，所以这是一条可核对的硬指标；不等就停下查，不要继续。
- **任何"不明"都落 HOLD，不自动放行。** 失败信号：`WRITER_CONTROL_UNAVAILABLE`、`WRITER_IDENTITY_UNAVAILABLE`、`ENTRY_AUTHENTICATION_FAILED`、`WRITER_EXECUTION_UNKNOWN`。
- 新函数的包内 `config.json` 是 `triggers: []`。**若用会应用该配置的方式部署，现有定时器会被删掉**——这不是"顺便清理"，是把调度切断。

## 六、回滚

代码与运行时必须**一起**回退到 16.13，不能只换代码；触发器 Message 与 cron 一并恢复；只删除本次新增的 `WRITER_*` 变量；**不删除任何 journal 记录**——停在 HOLD 的控制记录只能走已冻结的人工处置流程。旧 zip 至少保留到一次自然时点通过。

## 七、没证明的（写清楚，别当成已知）

- 平台是否接受在这七个名字上做 `Nodejs24.11` 的更新（`apiGatewayNode24` 只是旁证）。
- 线上触发器的实际 Message。
- 新后台路由的网关鉴权转发、CORS 与缓存策略。
- 120 秒的子任务能否装进 15 秒传输预算——现在只有"装不进"的下界证据。
- 定时器在传输超时后的原生重试语义。
- 旧后台把"子调用被拒"当硬失败还是软失败（`triggerFetch` 是软失败，RDE 那三处未确认）。
- `AsyncRunEnable=FALSE` 到底是"拒绝异步调用"，还是只关闭 12 小时长跑模式——两份官方文档没有对齐，已登记冲突。
- 客户端传输超时之后，子函数是否继续跑完。

## 八、三个选项

| 选项 | 做法 | 结果 |
| --- | --- | --- |
| **O1（建议）** | 先定 P-A～P-D 中的一条（见[异步通道核验](V368_CORE_ASYNC_CHANNEL_VERIFICATION.md)），再一次性闭合 A+B+host | 不部署，但完整状态仍可达 |
| O2 | 只上 C 作金丝雀 | 一个已登记的回归，其余不动；但离完整状态没有更近 |
| O3 | 重新封包，给旧后台留一个兼容入口 | 需要新包集合与新收据，不在本申请范围内 |

## 九、批准时需要写下的字段

批准这份申请，等于批准以下**全部且仅以下**内容：

1. 源码 `7a3f477829bdcd67b42165b85dc9ac0cca1f34c3` 封存的 7 个包，按单元顺序替换同名函数；
2. 每个函数的 `runtime`、`timeout`、`memory`、环境变量名单、触发器 Message 与 cron，取值仅限本清单；
3. 集合 `writer_admission_journal_v1` 与 7 条控制记录的初始化；
4. 新建 `writerDispatchNode24`（仅在 P6 解决后）。

不包含：Gen-1/Gen-2 的任何代码、配置或触发器；`apiGateway` 与六个 `writer*24` 探针；IAM；其他函数；任何前端改动。
