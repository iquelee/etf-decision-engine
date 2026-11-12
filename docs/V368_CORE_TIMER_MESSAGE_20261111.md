# V3 core：定时器 Message 只读确认（2026-11-11）

> 2026-11-12 状态：下文为历史封存/申请事实。Core Timer 空消息兼容已修改源码，旧包不能代表当前源码，必须重新封存后才能进入部署申请。旧版“去 SCF 配 Message / 删除重建 Timer”指引撤回；保留现有触发器。见 [当前说明](V368_CORE_TIMER_COMPATIBILITY_20261112.md)。


边界：只读。只调用了 `listFunctionTriggers`（fetchRealtimeData、fetchDailyData）与官方文档；没有部署、调用或改配置。

## 发现一：触发器清单

| 函数 | 触发器 | cron | 附加信息 |
| --- | --- | --- | --- |
| fetchRealtimeData | realtime-5min | `0 */5 9-15 * * 1-5 *` | 无 |
| fetchDailyData | dailyFetch-2200 | `0 0 22 * * 1-5 *` | 无 |

两个函数都只有一个 timer，**没有 15:30**，与之前登记的口径冲突一致。

`fetchRealtimeData` 线上 `CodeSize = 4,387,988`，与封存输入 zip 字节完全相同——这与六个已捕获函数的规律一致。

## 发现二（决定能不能上线）：Message 默认是空的

SCF 文档写得很清楚：

> 定时触发器的事件结构是 `{"Type":"Timer","TriggerName":"...","Time":"...","Message":"user define msg body"}`，**可以指定要传递的 message，默认为空**。

而候选入口 `writer-timer-identity` 断言的是：

```js
assert(e.Type === 'Timer' && e.Message === 'writer-root-timer-v1' && ...)
```

也就是说：**现有触发器没有配附加信息 → 事件的 `Message` 是空串 → 候选会拒绝每一次定时触发。**

还有第二个、同样致命的条件：

```js
assert.deepStrictEqual(Object.keys(e).sort(), ['Message', 'Time', 'TriggerName', 'Type']);
```

事件必须**恰好只有这四个键**，多一个也拒。这保证了没有"额外注入字段"的空间，但也意味着事件结构必须先在真实环境确认。

## 结论：金丝雀现在不能上

上了之后，每个 tick 都会走 `denied()`（`ENTRY_AUTHENTICATION_FAILED`），**不会报错，只是什么都不做**。实时行情会停，而界面上看起来"函数部署成功了"。这是最难发现的一类故障。

## 两条出路

**A. 给触发器配"附加信息"（推荐）**

SCF 控制台 → 函数 → 触发管理 → 定时触发器 → 附加信息，填 `writer-root-timer-v1`。七个触发器都要改（日线 1、实时 1、新闻 2、抽取 2、物化 1）。

不改代码、不削弱身份语义，成本只是控制台操作。注意：这本身是一次配置写，属于申请里的 P3。

**当前 MCP 做不到**：`createFunctionTrigger` 只接受 `name / type / config`（config 是 cron），**没有 message 参数**。所以这条路必须走控制台或带该参数的 API，不能由我通过现有工具面代劳。

**B. 改代码放松 Message 断言**

把 Message 从"必须等于固定串"改成"允许空"，只在平台 `TRIGGER_SRC=timer` 时接受。需要重封，而且会削弱一层身份语义——虽然真正的主证据是平台给的 `TRIGGER_SRC`，Message 只是第二道。

不建议为了一个上线窗口去改协议层。

## 对申请的影响

P3 从"改 Message"升级为"**必须在控制台配附加信息，且这件事我做不了**"。在 P3 完成之前，C/A/B/D 任何单元都不应部署——否则就是静默停摆。

P1（集合与控制记录）、P2（七个签名密钥）同样仍未初始化，也必须在 P3 之后按顺序做。
