# V3 core：拉模型派发（P-D）

> 2026-11-12 状态：下文为历史封存/申请事实。Core Timer 空消息兼容已修改源码，旧包不能代表当前源码，必须重新封存后才能进入部署申请。旧版“去 SCF 配 Message / 删除重建 Timer”指引撤回；保留现有触发器。见 [当前说明](V368_CORE_TIMER_COMPATIBILITY_20261112.md)。


2026-11-11。把"宿主推给 writer"改成"writer 在自己的定时器上取自己的队列"。这一步**绕开异步投递**：定时器本身就是异步的，不需要平台再提供一条异步通道。

## 为什么选这条

异步通道的三层结论是：通道存在、我们发不出去、也收不回来（见[异步通道核验](V368_CORE_ASYNC_CHANNEL_VERIFICATION.md)）。P-D 不碰这三层里的任何一层：

- 不需要新 SDK，也不需要 CAM 凭据；
- 不需要 `invokeType=Event`；
- 不需要给五个生产者补完成摘要——任务在**同一个进程内**执行，结果当场就能收口。

代价只有一个：**手动刷新不再是"立刻执行"，而是"最迟下一个 tick"**（实时 5 分钟；日线到次日 08:00 / 22:00）。这是本方案唯一放弃的语义。

## 机制

一个定时器 tick 变成两段：

1. **先排空**：`reserve(本次定时身份)` → `discover` 本目标的 `PREPARED` → 逐条 `claim`（用子密钥签出 wire）→ 进程内执行 → `settle` → `finish`。
2. **再决定**：本 tick 真的执行过任务，就**跳过**当次定时执行；一条都没执行，才走原来的定时路径。

job 的 wire 是 `claim` 签出来的，所以进程内执行仍然经过同一套 `writer-entry` 鉴权——**拉模型改变的是"谁来调"，不是"验什么"**。

## 改了哪三处

| 位置 | 改动 |
| --- | --- |
| `writer-dispatch-queue.js` | 控制记录按目标区分（`dispatch-queue:control:<target>`）；`discover` 加 `target` 过滤；`decode` 接受显式主键 |
| `writer-dispatch-cloudbase.js` | 信封新增可查询的 `target` 字段；`createStore` 可绑定目标，认领时栅栏的是**该目标**的队列控制 |
| `writer-worker-bootstrap.js` | 四个数据生产者在定时路径上先排空；新增 `writer-dispatch-pull.js` 承载排空循环 |

`plan`、`admission`、`completion`、后台入口、前端都没动。宿主 `writerDispatchNode24` 在这个模型下**不再需要**。

## 三个设计判断

**1. 执行过任务就跳过当次定时执行。** 否则一次 tick 会把同一件事跑两遍。队列里的任务本来就是操作人点"刷新"产生的，带 `force` 语义，它跑了就等于这一轮跑过了。

**2. 队列不可用不阻断定时执行。** `reserve` 失败（未初始化、读不到）只返回 `QUEUE_UNAVAILABLE`，定时路径照常跑。派发是**附加能力**，不是调度的前置条件；任务也不会丢，仍是 `PREPARED`，下个 tick 再取。

**3. 认领之后预约必须跟着走。** `claim` 会栅栏队列控制（revision+1），如果还用认领前的 reservation 去 `finish`，必然 `STALE`。实现时踩到过，现在每次认领成功都取 `claimed.reservation`。

## 验证

`tests/writer-dispatch-pull.test.js`，12 例，Node 24 与 22 双跑：

- 认领→执行→收口后：job `COMPLETE`、子控制 `active=null`、回执被清理、队列 `OPEN` 且游标前移；
- 同一周期重放 → `CYCLE_ALREADY_SEEN`；新周期无任务 → 正常 `OPEN`；
- 别的目标的任务**看不见**（目标隔离），旧共享队列**仍然看得见**（宿主兼容）；
- 缺 `target` 的旧信封被判为损坏，不静默兼容；
- 执行返回 denial → job `HOLD`、周期 `HOLD`、业务零执行；
- 队列未初始化 → `QUEUE_UNAVAILABLE` 且不创建控制记录；
- **接线**：真实 `createBootstrap` 走定时事件，第一次执行队列任务并返回 `writer-pull-v1`，第二次队列空则回退到定时路径。

`writer-native-timer`、`writer-dispatch-host`、`writer-dispatch-store`、`writer-drain-store`、`writer-package-closure` 全部回归通过。

## 未证明

- 真实 SDK 传输与真实数据库事务（本批全是内存模型）；
- 平台定时器来源 `TRIGGER_SRC=timer` 的真实取值；
- 同一目标两个实例同时在 tick 上竞争（keyset 游标 + 控制记录栅栏应当挡住，但没有实测）；
- 生产集合上的 `where` 查询是否命中索引——`target` 是新字段，索引要单独建；
- 长任务在单实例内的时长仍受函数超时约束（新闻 540 秒本来就在 900 秒内）。

## 与封存的关系

**已从 `21aa05db89fe` 重封**，收据 `release/runtime24-writer-core-entry-candidates-pull.json`：八个包、14,256 个文件，八个 `index.js` 全部真实加载，`cloud_mutations: 0`。旧的 `runtime24-writer-core-entry-candidates.json`（`7a3f477` 推模型）原样保留，不被覆盖。

数据四包的闭包各增加 6 个文件（`writer-dispatch-plan`、`writer-dispatch-cloudbase`、`writer-dispatch-queue`、`writer-dispatch-pull`、`runtime24-v3-core-scope.js/json`），后台包增加 1 个（`writer-dispatch-pull`）。

索引 `dispatch_pull_discovery` 已写进部署申请，字段与 `discoverKeys` 逐字比对；**代码不会自动建索引**，必须由控制台或 CLI 建。
