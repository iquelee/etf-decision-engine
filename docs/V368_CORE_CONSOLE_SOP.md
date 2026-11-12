# V3 core：控制台初始化 SOP（部署前必做）

本文是**要动手做的清单**，不是设计说明。所有步骤都在部署**之前**完成；任何一步不成功就停，不要"先上了再补"。

**先决事实**：SCF 定时事件的 `Message` 默认是空串，而候选入口要求它等于 `writer-root-timer-v1`。不配附加信息就部署，结果是每个 tick 静默拒绝、不报错不执行。详见[定时器 Message 确认](V368_CORE_TIMER_MESSAGE_20261111.md)。

## 顺序（不要调）

```text
生成清单 → 建集合 → 写 12 条记录 → 建索引 → 配 7 个密钥 → 配 7 个触发器附加信息 → 只读核验 → 才允许部署
```

## Step 0 · 生成清单

在开发机运行（**只读、只打印，不连云端**）：

```bash
node scripts/render-console-bootstrap.js > console-bootstrap.json
```

输出到**仓库外**的临时位置（例如桌面），不要提交。里面是：

- `producer_controls`：7 条生产者控制记录，`_id` 是 `control:<sha256...>`
- `queue_controls`：4 条队列控制记录，`_id` 是 `dispatch-queue:control:<target>`
- `rollout`：`rollout:adminGateway`
- `index`：`dispatch_pull_discovery` 的字段顺序

主键和 `payload_json` 都由代码自己的 `encode` 算出来，**不要手抄、不要改字段顺序**。`tests/writer-console-bootstrap.test.js` 会逐条验证它们能原样回读。

## Step 1 · 建集合

云开发控制台 → 数据库 → 新建集合：

```text
writer_admission_journal_v1
```

只需建一个集合，控制记录、队列控制、派发任务、回执都在里面。**不要**让任何工具自动建表——代码是 fail-closed，缺记录只会拒绝，不会自愈。

## Step 2 · 写 12 条记录

把 Step 0 的 JSON 里每条 `{id, document}` 写进上一步的集合：

| 类别 | 条数 | `_id` 形态 | 关键状态 |
| --- | ---: | --- | --- |
| 生产者控制 | 7 | `control:<64hex>` | `owner: "new"`、`state: "ACTIVE"`、`active: null`、`receipts: []` |
| 队列控制 | 4 | `dispatch-queue:control:<target>` | `state: "OPEN"`、`active: null`、`after: null` |
| 维护开关 | 1 | `rollout:adminGateway` | `state: "OPEN"` |

注意三点：

- `payload_json` 是**字符串**，不是对象；粘贴时别把它展开成 JSON 对象。
- 控制记录信封的 `schema` 是 **2**（V2），队列控制信封是 **1**——两者不同，别统一改。
- 全部是 `create`，不是 `upsert`。若某条已存在，先停下来查是谁写的，不要覆盖。

## Step 3 · 建索引

同集合上建一个**非唯一**复合索引，字段顺序必须逐字一致：

```text
dispatch_pull_discovery
{ kind: 1, environment: 1, scope: 1, state: 1, target: 1, job_id: 1 }
```

顺序来自 `writer-dispatch-queue.discoverKeys`；写错顺序，`scripts/verify-deployment-scope.js` 会报 `INDEX_MISMATCH`。代码不会自动建。

## Step 4 · 配 7 个签名密钥

每个生产者一个 32 字节密钥，写成 64 位十六进制。在操作人**本机**生成，例如：

```bash
for n in RDE MATERIALIZER ADMIN DAILY REALTIME NEWS EXTRACT; do openssl rand -hex 32; done
```

变量名（值一一对应，不要复用同一个值）：

```text
WRITER_RDE_SIGNING_KEY_HEX
WRITER_MATERIALIZER_SIGNING_KEY_HEX
WRITER_ADMIN_SIGNING_KEY_HEX
WRITER_DAILY_SIGNING_KEY_HEX
WRITER_REALTIME_SIGNING_KEY_HEX
WRITER_NEWS_SIGNING_KEY_HEX
WRITER_EXTRACT_SIGNING_KEY_HEX
```

**每个函数实际要的变量**见 `release/runtime24-writer-core-deployment-scope.json` 的 `env_names_after`：父函数要自己 + 子函数两把（例如日线要 `DAILY` 和 `MATERIALIZER`）；`adminGateway` 另外两把（`NEWS`、`EXTRACT`）只影响 `/reconcile`，缺则 503，不影响登录。

三条纪律：

- **不要把密钥贴进对话、仓库、日志或这个 SOP 文件**。由操作人在本机生成并保存一份，供日后重新部署时用。
- 改函数配置是**整张环境变量表替换**，所以原有两个值也要同时重新供：`FRED_API_KEY`（日线）、`DEEPSEEK_API_KEY`（抽取）。这两个值我们只有键名、没有值。
- 不要开 `revealEnvValues` 去读旧值。

## Step 5 · 配 7 个定时器的附加信息

SCF 控制台 → 函数服务 → 地域 `ap-shanghai` → 搜函数名 → 触发管理 → 定时触发器 → **附加信息**（不同版本界面可能叫"备注"或"自定义消息"）：

```text
writer-root-timer-v1
```

七个：`dailyFetch-2200`、`realtime-5min`、`newsFetch-1630`、`intelFetch-30min`、`newsExtract-1640`、`intelExtract-30min`、`dailyPipeline-0800`。

- 名称和 cron **一个字都不要改**（改动会破坏 `writer-timer-identity` 的固定策略）。
- 如果控制台不支持编辑现有触发器，就删除后**用同名同 cron 重建**，并把这次操作放在非交易时段——中间会有一个短暂空窗。
- 现有 MCP 的 `createFunctionTrigger` 只有 `name/type/config`，**没有 message 参数**，所以这一步只能走控制台或带该参数的 API。

## Step 6 · 只读核验（做完才能谈部署）

1. `listFunctions` / `getFunctionDetail`：环境变量**只看键名**（`***`），确认 7 个 `WRITER_*` 与 2 个业务 key 都在。
2. `listFunctionTriggers`：确认 7 个触发器名字、cron 未变，附加信息为 `writer-root-timer-v1`。
3. 数据库：确认集合里有 12 条记录、索引字段顺序正确。
4. 本机跑 `node scripts/verify-deployment-scope.js`，应输出 `PASS` 且无 `SEAL_PREDATES_HEAD`。
5. **再确认一次**：事件结构必须恰好是 `Message / Time / TriggerName / Type` 四个键。文档说 Message 默认为空、触发器记录里没有附加信息，但真实事件样例还没在环境里验证过——这是唯一剩下的未知项。若平台会额外塞字段，候选仍会拒绝，届时需要先查清再动代码。

## 回滚（只针对本 SOP）

删掉 12 条记录、`dispatch_pull_discovery` 索引、本次新增的 `WRITER_*` 变量，把 7 个触发器的附加信息清空；**集合本身和其他函数不动**。密钥值不需要"回滚"——只要重新部署不再带它们，旧函数不会读。

## 明确不做的事

本 SOP **不部署任何代码包、不切换 runtime、不调用任何函数、不改 IAM、不动 Gen-1/Gen-2**。这些都留在部署申请里，等 P1/P2/P3 全部就位、且你单独点头之后才做。
