# V3 core：控制台初始化 SOP（部署前必做）

本文是**要动手做的清单**，不是设计说明。所有步骤都在部署**之前**完成；任何一步不成功就停，不要"先上了再补"。

**2026-11-12 当前进度**：操作人已初始化，代理已只读核验 12 条记录、索引、ACL、七函数变量键名和原触发器策略。不要重复执行创建/导入步骤。Core 空消息兼容与 P8 原位身份修复已重封，但仍待平台资格验证和单独批准。密钥值未读取。CloudBase 控制台没有已确认可用的 Message 编辑项，不去 SCF default 命名空间找同名函数，也不删除重建 Timer。详见[当前结果](V368_CORE_IN_PLACE_IDENTITY_20261112.md)。

## 顺序（不要调）

```text
生成清单 → 建集合 → 写 12 条记录 → 建索引 → 配 7 个密钥 → 保留现有触发器 → 只读核验 → 新候选重封与平台验证 → 单独申请部署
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

## Step 5 · 保留 7 个现有定时器

只读确认原有名称和 cron，与 `writer-timer-identity.policies` 一致。不要增添猜测的 `message` / `CustomArgument` 字段，不删除、不重建、不保存触发器编辑。

七个：`dailyFetch-2200`、`realtime-5min`、`newsFetch-1630`、`intelFetch-30min`、`newsExtract-1640`、`intelExtract-30min`、`dailyPipeline-0800`。

Core 新入口显式选用 `cloudbase-core-v1`，接受空串或旧标记。默认适配器和 Gen-1/Gen-2 契约不变。真实平台事件仍需独立验证；历史封存包不具备此兼容，不能直接上线。

## Step 6 · 只读核验（做完才能谈部署）

1. `listFunctions` / `getFunctionDetail`：环境变量**只看键名**（`***`），确认 7 个 `WRITER_*` 与 2 个业务 key 都在。
2. `listFunctionTriggers`：确认 7 个触发器名字、cron 未变；不要求修改附加信息。
3. 数据库：确认集合里有 12 条记录、索引字段顺序正确。
4. 本机跑 `node scripts/verify-deployment-scope.js`。静态 PASS 不代表可部署；必须没有 `SEAL_PREDATES_HEAD` 和 `ENTRY_FUNCTION_NAME_MISMATCH`。新原位七包已消除这两个提示，平台资格仍未证明。
5. **再确认一次**：事件结构必须恰好是 `Message / Time / TriggerName / Type` 四个键。文档说 Message 默认为空、触发器记录里没有附加信息，但真实事件样例还没在环境里验证过——此外还有 runtime 原位升级、来源元数据及自然重试稳定性等平台验收项。若平台会额外塞字段，候选仍会拒绝，届时需要先查清再动代码。

## 撤回初始化

不自动清理已导入记录、索引或密钥。先只读检查是否出现真实使用或新回执，再为具体撤回范围单独申请；不要按旧版 SOP 批量删除。Timer 本次未修改，无需“清空附加信息”。

## 明确不做的事

本 SOP **不部署任何代码包、不切换 runtime、不调用任何函数、不改 IAM、不动 Gen-1/Gen-2**。这些都留在部署申请里，等初始化只读核验、新候选重封与平台验证完成、且你单独批准之后才做。
