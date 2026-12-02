# 生产部署台账（append-only）

> **本文件是 append-only。** 线上基线一律以「追加一行」的方式记录，
> **不改动历史行**；如需更正，另起一行并标注 `supersedes` / `errata` 关系。
>
> 与 `docs/主链冻结契约.md` 的关系：契约里的 2026-09-05 记录是**当时的事实**，
> 本台账**不覆盖、不重写**它；只在其后追加，并用 `errata` 指针说明哪些字段已经过期。
>
> 建立日期：2026-09-22（V3.6.4 Safety Hardening 资格化）
> 环境：`tradingview-etf-d0fa42yy57cbc11b`（腾讯云开发 CloudBase，上海，个人版，NoSQL 后端）

---

## 0. 字段口径（重要，避免误比）

| 字段 | 含义 | 取法 |
|---|---|---|
| `deploy/mod_time` | 线上函数最后修改时间 | CloudBase `queryFunctions.getFunctionDetail` 的 `ModTime` |
| `source_repo_sha` | 该次部署对应的仓库提交（**推定**，非线上自证） | 该时间点之前最后一个 commit |
| `package_sha256` | 线上函数代码包 SHA256 | `getFunctionDownloadUrl` 的 `CodeSha256`；与本地下载 zip 重算逐位比对 |
| `index_sha256_raw` | `runDecisionEngine/index.js` 原始字节 SHA256（含 CRLF） | 下载包解压后 `sha256sum` |
| `index_sha256_lf` | 同上，但 **LF-normalized**（本仓锁文件的 `hash_basis`） | `content.replace(/\r\n/g,'\n')` 后 sha256 |
| `source_parity` | 线上包 vs 仓库源码的逐文件对账结论 | 解压线上包（排除 `node_modules` / `config.json` / 2 个 Gen-1 封印 JSON）后逐文件 SHA256 比对 |

⚠️ **`package_sha256` 与 `index_sha256` 是两种不同的东西**，不可互相比较：
前者含 `node_modules` / `config.json` 等，同一份源码重新打包也会得到不同的 zip 字节。

---

## 1. 部署 / 核验记录

### D-001 · 2026-09-05 · 首次记录部署（V3.6.1 切流后）

| 项 | 值 |
|---|---|
| `deploy/mod_time` | 2026-09-05 14:01（**来源：契约文档记载**，非本次实测） |
| `source_repo_sha` | N/A —— **早于本仓提交历史**（本仓首个 commit 为 2026-09-08 10:59:17 `8fc3ba66da6cb99b9da22b8933d59d582ddb8982`） |
| `package_sha256` | `7876610f…82e6315d`（**仅存于 `docs/主链冻结契约.md` §1，本次无法复算**：该包已被后续部署覆盖） |
| `index_sha256_raw` | 未留存 |
| `source_parity` | 未核验 |
| evidence | `docs/主链冻结契约.md` §1 表格 |
| 状态 | **既成历史记录，不作为当前基线** |

### D-002 · 2026-09-17 · GE-03 重部署

| 项 | 值 |
|---|---|
| `deploy/mod_time` | **2026-09-17 14:24:41**（2026-09-22 只读实测 `ModTime`） |
| `source_repo_sha`（推定） | `eefbedf28f547667c8557f055e6c4fc0891f8132`（2026-09-17 13:48:22，`Merge pull request #47 from iquelee/ge03-shadow-guarded-rerun`） |
| `package_sha256` | 未在当日留存；**2026-09-22 实测 = `a694b7d3d6bad410ca5f0c25304ba13fcdf9801c79f86d7f99b1bb0bc3003608`** |
| `index_sha256_raw` | `da4910cae28476e6…`（2026-09-22 实测，与线上下载包内字节一致） |
| `index_sha256_lf` | `36be942f97d94fde…`（仓库侧同口径复算，`git show eefbedf:cloudfunctions/runDecisionEngine/index.js`） |
| `source_parity` | **MATCH 66 / 66**（2026-09-22 复核） |
| evidence | `_v361-r1-baseline-20260922/BASELINE_EVIDENCE.md`、`_v361-r1-baseline-20260922/parity.json`、`_v361-r1-baseline-20260922/runDecisionEngine.online.zip` |

### D-003 · 2026-09-22 · 只读核验（V3.6.4 资格化前置）

| 项 | 值 |
|---|---|
| `deploy/mod_time` | **2026-09-17 14:24:41（未变）** ⇒ 自 D-002 之后**未再部署** |
| 函数元数据（实测） | `Runtime=Nodejs16.13` · `FunctionVersion=$LATEST` · `CodeSize=3984731` · `Status=Active/Available` · `Timeout=120` |
| `package_sha256` | `a694b7d3d6bad410ca5f0c25304ba13fcdf9801c79f86d7f99b1bb0bc3003608`（API `CodeSha256` 与本地下载 zip 重算**逐位一致**） |
| `index_sha256_raw` | `da4910cae28476e6…` |
| `source_parity` | **MATCH 66 / 66**（ONLY_ONLINE 0 / ONLY_REPO 0 / CONTENT_DIFF 0） |
| 当前仓库基线 | `origin/master = 650db58639f32232ac72a99920060dd92e743621` |
| evidence | 同 D-002 |

### D-004 · 2026-09-22 · V3.6.4 runDecisionEngine Production Promotion

> 授权范围：**仅** `runDecisionEngine`，一次。**不含** `materializeIndicators`、不含任何其他云函数。
> `PRODUCTION PROMOTION AUTHORIZATION = GRANTED — RUNDECISIONENGINE ONLY`

| 项 | 值 |
|---|---|
| `deploy/mod_time`（NEW） | **2026-09-22 16:29:48**（2026-09-22 只读实测 `ModTime`） |
| `deploy/mod_time`（PREVIOUS） | `2026-09-17 14:24:41`（= D-002 / D-003 基线） |
| 函数 | `runDecisionEngine`（`FunctionId = lam-eiye285p`） |
| Runtime / Handler | `Nodejs16.13` / `index.main`（**部署前后未变**） |
| `CodeSize` PREV → NEW | `3984731` → `4013498`（+28 767；= 8 个新增 + 6 个修改的 common 源文件） |
| `previous_package_sha256` | `a694b7d3d6bad410ca5f0c25304ba13fcdf9801c79f86d7f99b1bb0bc3003608` |
| `new_package_sha256` | `aa576c20599528a66737f154b31b8cca87f25c1cf50068093bc243ed7084caea`（API `CodeSha256` 与本地下载 zip 重算**逐位一致**） |
| `previous_index_sha256_raw` | `da4910cae28476e6c1605b4043b29ee6afda558f43685c8d0f73da353fc26024` |
| `new_index_sha256`（LF） | `072b40089c7bc260a888bda913e68b1afb546b49a3d19ef88d4eec7fe9ae477b` |
| `frozen_source_commit` | **`aa634e264270f26207c59c19ef3e1c31dde01e64`**（tag `v3.6.4-frozen^{}`；用 `git archive` 取干净归档后构建，**非审计分支、非工作区**） |
| `master_containing_commit` | `519c3559c9840fa954e3357d665635fd1f97648c` |
| `source_parity` | **MATCH 77 / 77**（ONLY_LIVE 0 / ONLY_CAND 0 / CONTENT_DIFF 0；线上源码 == frozen V3.6.4 预期部署源码） |
| 部署前预检 | `UNEXPECTED_PACKAGE_DIFF = 0`（新增 8 = 期望集、修改 6 = 期望集、删除 0、`node_modules` 1703 文件逐位一致） |
| `param_config` changed | **NO** |
| `materializeIndicators` changed | **NO**（`ModTime` 仍 `2026-09-08 11:35:24`、`CodeSize` 仍 `4073486`、`CodeSha256` 仍 `9642cae255536f5ed1ac040d2891c6152ffba7c7f02fc3a859703ab2d7d44302`、COS 对象 UUID 未变） |
| 其余 9 个云函数 | **未触碰**（本轮零调用） |
| `rollback artifact` | `_v364-deploy/rollback/runDecisionEngine.PREVIOUS.a694b7d3.zip`（3 984 731 bytes，本地重算 SHA == PREVIOUS_PACKAGE_SHA） |
| evidence | `_v364-deploy/preflight_diff.json`、`_v364-deploy/postcheck_parity.json`、`_v364-deploy/postcheck/runDecisionEngine.NEW.aa576c20.zip`、`_v364-deploy/rollback/` |
| 部署后状态 | ⚠️ **首笔自然生产运行尚未发生** ⇒ 当时只能记为 `FROZEN / MERGED / DEPLOYED`，**不得**记为 `/ PRODUCTION`（见 D-004 备注） |
| 备注 | 未为验证幂等性人为触发任何生产运行。后续另起一行（D-005 或勘误）登记首笔自然运行验收结果，**不得改写本行**。 |

---

### D-005 · 2026-09-23 · V3.6.4 首笔自然生产运行验收

> 本行**只读**记录；**未修改任何历史行**（D-001~D-004 逐字未动）。
> 触发路径（实测）：`dailyPipeline-0800`(timer, `0 0 8 * * 1-5 *`) → `materializeIndicators` → 链式 `runDecisionEngine`。
> ⚠️ **勘误前置**：部署后**首笔**自然运行实际发生在 **2026-09-22 22:01:32**（`fetchDailyData` 22:00 链），
>   **早于** D-004 事后记录的「下一笔预计 2026-09-23 08:00」预测 ⇒ 该预测不完整，见 E-004。

| 字段 | 值 |
|---|---|
| `acceptance_date` | 2026-09-23（只读验收时刻 09:12 +08:00） |
| `run_1`（**首笔自然运行**） | **2026-09-22 22:01:32** · `request_id = fdda3368-f622-454e-8474-3925c4db3e93` · `END` 22:01:41.186 · `duration 9099ms` |
| `run_2`（第二笔 · 同日重放） | **2026-09-23 08:00:29** · `request_id = 804f7202-971b-46de-a3df-bdf5112af24e` · `END` 08:00:38.573 · `duration 8593ms` |
| `run_1 source` | `request_source = TCB_API`（由 `fetchDailyData` 链式调用进入） |
| `run_2 source` | `request_source = TCB_API`；上游 `materializeIndicators` `request_id = 1fcaa62f-…` 于 `08:00:09` `request_source = TRIGGER_TIMER` |
| `calc_date`（输入快照） | **2026-09-22**（两笔运行相同；`shadow_log.snap_date = 2026-09-22`） |
| `decision_date` | run_1 = `2026-09-22`；run_2 = `2026-09-23` |
| `execution_status` | run_1 `status_code 200 / ret_code 0 / ok:true`；run_2 同 —— **无 runtime exception** |
| `five_etf_completeness` | **5 / 5 `ok:true`**（两笔运行均如此）· 无 partial failure |
| `final_target` / `final_action` | 518880 WAIT 25 · 159570 WAIT 7.5 · 515880 WAIT 5 · 159582 HOLD 5 · 513310 STRATEGIC_REDUCE 7.5 —— **两笔运行逐字段完全相同** |
| `trend_stage` | 518880 S0 · 159570 S0 · 515880 S1 · 159582 S7 · 513310 S0（与 `portfolio_position.trend_stage_state.displayStage` **逐票一致**） |
| `binding_constraint` | 5 / 5 = `none` |
| `runDecisionEngine.CodeSha256` | `aa576c20599528a66737f154b31b8cca87f25c1cf50068093bc243ed7084caea`（= D-004；本地下载重算**逐位一致**，COS 对象 UUID 仍 `619d53c8-…` ⇒ **未被重部署**） |
| `runDecisionEngine.ModTime` | **2026-09-22 16:29:48（未变）** |
| `index_sha256_raw` | `072b40089c7bc260a888bda913e68b1afb546b49a3d19ef88d4eec7fe9ae477b` |
| `index_sha256_lf` | `77f7d50042cee0a9a7e5f84c7769dd95de92f8091b7547307b6f325f8fe01529` |
| `source_parity`（复算） | **MATCH 77 / 77**（`ONLY_LIVE 0 / ONLY_CAND 0 / CONTENT_DIFF 0`） |
| `idempotence state persistence` | **PASS** —— 5 票 `trend_stage_state` 均含 `last_evaluated_trade_date = 2026-09-22`、`day_start_state`、`trade_date_anchored = true`、`idempotence_reason = same_trade_date_replay` |
| `idempotence 实证` | run_1 与 run_2 **输入快照同为 `calc_date 2026-09-22`** 且**输出逐字段一致**，但 `days_in_stage` 只推进 **1** 天（例：513310 `day_start_state.days_in_stage 7` → `8`）⇒ **修复在生产上被自然验证**（修复前该场景会重复计数） |
| `diagnostics health` | **PASS** —— `portfolio_snapshot` 新诊断全部落库：`decision_market_regime=defensive`、`market_regime_divergent=false`、`market_regime_sources=deriveMarketEnvironmentForPortfolio` + `deriveMarketRegime`、`index_state_count=3`、`w5_majority_gate_reachable=false`、`portfolio_detected_etf_count=5`、`portfolio_mode_expected=true` / `portfolio_mode_effective=false` / `portfolio_mode_suspected_mismatch=true` |
| `diagnostics 未反向影响决策` | 确认：`final_target` / `final_action` 两笔一致；诊断字段均不参与任何决策判据（纯只读） |
| `schema / write error` | **无**（CLS 全窗口检索 `ERROR / Error / error / exception` 命中的唯一一条为上游链式超时，见 OBS-001；无 schema 或写库报错） |
| `materializeIndicators` unchanged | **YES** —— `ModTime` 仍 `2026-09-08 11:35:24`、`CodeSize` 仍 `4073486` |
| `other cloud functions` | 10 个函数中**仅 `runDecisionEngine` 的 `ModTime` 为 `2026-09-22 16:29:48`**，其余 9 个全部停在 09-08 / 09-09 / 09-10 ⇒ 无 `deploy all` 类误操作 |
| `param_config` changed | **NO**（本次验收全程只读，未写入） |
| `rollback triggered` | **NO** |
| `rollback artifact（就绪）` | `_v364-deploy/rollback/runDecisionEngine.PREVIOUS.a694b7d3.zip` |
| `verdict（15 项验收）` | **ALL PASS** |

#### OBS-001（观察项，**未解释**，非阻断）—— 上游链式调用报 `ESOCKETTIMEDOUT`

| 项 | 内容 |
|---|---|
| 现象 | 2026-09-23 08:00 那笔中，**上游** `materializeIndicators` 返回体含 `chained: {error: "ESOCKETTIMEDOUT"}`（`request_id 1fcaa62f-…`；其自身业务 `ok:true`、5 票 `data_complete:true`） |
| 下游实际结果 | `runDecisionEngine` **确实被执行且成功**（08:00:29 → 08:00:38，5 票全 ok，数据按预期落库）⇒ **对决策结果零影响** |
| 出现范围（CLS 实测） | 本次出现于 `2026-09-23 08:00`；`2026-09-22 21:00~23:59`（含 22:01 首笔）**无**；`2026-09-21 21:00~2026-09-22 09:00`（部署前）**无**；`2026-09-19` 全天**无** |
| 归属 | **上游函数** `materializeIndicators`（部署件 `2026-09-08`，本次授权明令不得改动），非本次晋升对象 |
| 根因 | **未确定**（属 SDK 链式等待/超时上报行为；本轮不修改任何函数） |
| 判定 | **非阻断**：不满足任何一条 rollback 条件（无 runtime error / 无 schema-write error / trend state 正常持久化 / 无异常 target-action / source parity `CONTENT_DIFF=0` / 其他函数未被修改） |
| 建议 | 后续自然运行继续观察；若**再次出现**则单独立项（属 `materializeIndicators` 整改，与 V3.6.4 晋升解耦） |

#### 状态

| 项 | 值 |
|---|---|
| `state_after` | **`V3.6.4 = FROZEN / MERGED / DEPLOYED`** —— ⚠️ **`/ PRODUCTION` 后缀暂缓**，等用户对 OBS-001 的裁定 |
| 暂缓理由（登记，不选边） | 15 项生产验收**全部 PASS**，但 OBS-001 是**部署后新出现且根因未定**的现象。按本项目既有纪律「存在无法确定的关键事实时不得强行 PASS」，本行**不擅自**加注 `/ PRODUCTION`。 |
| 用户可选三种裁定 | ① 认定 OBS-001 属上游可观测性问题、对晋升无实质影响 ⇒ 补一行 `supersedes: D-005` 加注 `/ PRODUCTION`；② 要求先定位 OBS-001 根因（单独立项，不修改 `materializeIndicators` 生产件）⇒ 维持当前状态；③ 认定构成风险 ⇒ `ROLLBACK_REQUIRED`，用上表 rollback artifact 回滚 |
| `FINDING-1` | **OPEN**（未补 `ma60_slope` / `high_point_falling` / `lower_high`；未改 SlowBreak 阈值） |
| `FINDING-2` | **OPEN**（未补 `breakout_nd`；未覆盖线上 `materializeIndicators` 漂移件） |
| `materializeIndicators deployment drift` | **OPEN** |

#### 附：本次验收暴露的两个既有事实（登记，不处置）

1. **历史计数器可能含「同日重复计数」残留**：修复前（V3.6.1），同一 `calc_date` 会在「当日 22:00 链」与「次日 08:00 定时链」被**各计一次**（两链输入快照相同）。V3.6.4 起**不再重复计数**，但**不追溯修正历史 `days_in_stage`**（5 票现值已承继该残留）。
2. **`production_engine` 回报字串仍为 `v3.6.1`**：该字串来自冻结源码内变量（`resolveShadowEngineVersion` 路径），**V3.6.4 未修改任何版本字串** ⇒ 属预期、非漂移；若要在载荷中体现 V3.6.4，须走版本字串变更（未授权）。

---

### D-006 · 2026-09-23 · V3.6.4 状态定稿为 `/ PRODUCTION`（`supersedes: D-005` 的 `state_after` 字段）

> **本行为 docs-only**：**未部署、未改任何云函数、未改 `param_config`、未动冻结件**。
> 依 `## 3. 追加规范` 第 2 条（只读核验亦追加一行）登记。
> **`supersedes` 的范围严格限定为 D-005 的 `state_after` 一个字段**；
> D-001~D-005 的其余字段、以及 E-001~E-004 **逐字未动**。

#### 1. 状态升级

| 字段 | 值 |
|---|---|
| `record_date` | 2026-09-23 |
| `record_type` | 只读核验 + 状态定稿（**无部署**） |
| `deploy/mod_time` | **未变** —— `runDecisionEngine` 仍 `2026-09-22 16:29:48`；`materializeIndicators` 仍 `2026-09-08 11:35:24` |
| `supersedes` | **D-005 的 `state_after` 字段**（原值：`V3.6.4 = FROZEN / MERGED / DEPLOYED`，`/ PRODUCTION` 后缀暂缓） |
| `supersedes_scope` | **仅该字段**。D-005 的 15 项验收结论（ALL PASS）、`run_1`/`run_2` 事实、OBS-001 记录、两条「附」说明 **全部继续有效**，未被覆盖 |
| `state_after` | **`V3.6.4 = FROZEN / MERGED / DEPLOYED / PRODUCTION`** |
| `upgrade_basis` | ① D-005 的 15 项生产验收 **ALL PASS**；② 用户在 D-005 给出的三种裁定中选 **①**（认定 OBS-001 属上游可观测性问题、对本次晋升无实质影响）⇒ 补一行 `supersedes: D-005` 加注 `/ PRODUCTION`，即本行；③ `ROLLBACK_REQUIRED = NO` |

#### 2. D-005 入主链事实

| 字段 | 值 |
|---|---|
| D-005 分支 / 原 commit | `docs/v364-d005-natural-run-acceptance` · `a6e220f` |
| 同步 base 后 HEAD | `43ee063294f52f99fe21c659ffe34736ddf67649`（`update-branch` 产生的**双亲 merge commit**：`a6e220f` + `bb720ff3`，**是 merge 不是 rebase**，D-005 内容未被改写） |
| 合并 | **PR #55**，sha-pinned merge（body 带 `sha` 防 TOCTOU）· `merged_at 2026-09-23T09:53:09Z` |
| merge commit | `3d668211206bb253b90498b6c5104e042d0cdb29` |
| merge 净变更 | 仅 `docs/production-deployment-ledger.md` **`+68/-0`**（append-only 未被破坏） |
| master CI（该 merge 触发） | run **#154** `test` = **SUCCESS** · run **#133** = **SUCCESS**（新增 HEAD `3d668211`） |
| 落笔时点 `origin/master` | `3d668211206bb253b90498b6c5104e042d0cdb29`（**时点值**，非不变量） |
| `v3.6.4-frozen^{}` | 仍 `aa634e2`（**未移动**） |

#### 3. OBS-001 的最终定性

| 项 | 内容 |
|---|---|
| 定性 | **`NON_BLOCKING / OPEN`** —— 分类 `CHAINED_CALL_TIMEOUT / OBSERVABILITY`，`ROOT_CAUSE_NOT_PROVEN`，`NO_CURRENT_DECISION_IMPACT` |
| ⚠️ 措辞纪律 | ⛔ **不得描述为「已解决」**；⛔ **不得改 `materializeIndicators`**；⛔ 不得调 timeout / retry / `callFunction` 参数 |
| 处置 | 根因定位**另行立项**（属 `materializeIndicators` 观测性整改，与本次状态定稿**解耦**） |
| 复查要求 | 后续自然运行继续观察；**若再次出现**，在独立立项中处理，本行不因此变动 |
| `ROLLBACK_REQUIRED` | **NO** |

#### 4. 仍为 OPEN 的既有项（本行不处置）

| 项 | 状态 |
|---|---|
| `FINDING-1` | **OPEN** —— 未补 `ma60_slope` / `high_point_falling` / `lower_high`；未改 SlowBreak 阈值 |
| `FINDING-2` | **OPEN** —— 未补 `breakout_nd`；未覆盖线上 `materializeIndicators` 漂移件 |
| `materializeIndicators deployment drift` | **OPEN** —— 生产 `indicator_snapshot` 字段契约仍为 **31** |
| 冻结 manifest `gates.D.run_url` 与 `run_id` 不自洽 | **OPEN**（见 D-004 区块与本台账 §2；修改须重出 freeze commit + 重跑 CI） |

#### 5. 本次记录未做的事（边界声明）

未部署 · 未改任何云函数 · 未改 `param_config` · 未改任何冻结件或 tag · 未移动 `v3.6.4-frozen^{}`
· 未补 FINDING-1/2 字段 · 未处置 OBS-001 · 未回滚 · 未追溯修正历史 `days_in_stage`。

---

### D-007 · 2026-09-29 · C-021 只读核验 —— 线上仍为 V3.6.4（零漂移）+ 部署候选冻结登记

> **本行为只读核验 + 设计登记（docs-only）**：**未部署、未改任何云函数、未改 `param_config`、
> 未动冻结件、未移动 tag、未执行 production run、未初始化 pointer**。
> 依 `## 3. 追加规范` 第 2 条（只读核验亦追加一行）登记。
> **`supersedes`：无** —— D-001~D-006 全部字段**逐字未动**。

#### 1. 只读核验（§2 Production Deployment Baseline Audit）

| 字段 | 值 |
|---|---|
| `record_date` | 2026-09-29 |
| `record_type` | 只读核验 + 部署候选冻结设计登记（**无部署**） |
| `deploy/mod_time` | **未变** —— `runDecisionEngine` 仍 `2026-09-22 16:29:48` |
| `runDecisionEngine.FunctionId` | `lam-eiye285p` |
| `runDecisionEngine.Runtime` | `Nodejs16.13` |
| `runDecisionEngine.Handler` | `index.main` |
| `runDecisionEngine.ModTime` | **2026-09-22 16:29:48（未变，= D-005 / D-006）** |
| `runDecisionEngine.CodeSize` | **4013498（未变，= D-005 / D-006）** |
| `index_sha256_raw` | `072b40089c7bc260a888bda913e68b1afb546b49a3d19ef88d4eec7fe9ae477b`（**本地下载复算，逐位一致**） |
| `index_sha256_lf` | `77f7d50042cee0a9a7e5f84c7769dd95de92f8091b7547307b6f325f8fe01529`（同） |
| `source_parity`（复算） | **EXACT_MATCH 74 / 76**（`CONTENT_DIFF 0`；`ONLY_ONLINE 2` = `GEN1_GUARDED_EFFECTIVE_{FREEZE,EVIDENCE}.json`，build 注入属预期） |
| `CodeSha256`（CLI 字段） | **N/A —— `tcb fn detail` 不返回该字段** ⇒ 以 `index.js` 双 SHA + 逐文件 parity 替代，⛔ 不得因字段缺失判漂移 |
| `CURRENT_PRODUCTION_DEPLOYMENT_IDENTITY` | **V3.6.4**（冻结 `aa634e264270f26207c59c19ef3e1c31dde01e64`） |
| `PRODUCTION_DEPLOYMENT_DRIFT` | **NO**（三重独立一致：`ModTime`/`CodeSize` + `index.js` 双 SHA + 逐文件 parity `diff=0`） |
| `DEPLOYMENT_IDENTITY_VERIFIED` | **false** —— ⛔ 线上 = V3.6.4，**并非**本轮 V3.6.5 candidate ⇒ 部署身份**尚未**成立（正是 C-021 缺口） |
| `rollback artifact（独立验证）` | **PASS** —— 线上包下载 → 本地复算 `index.js` 双 SHA == D-006 记录值（独立双源一致）；⛔ 非仅存下载链接 |
| `production writes` | **NO**（全程只读） |
| `deploy triggered` | **NO** |
| `production run triggered` | **NO** |
| `pointer initialized` | **NO** |
| `switch date` | **null（未设置）** |

#### 2. 部署候选冻结登记（§3 / §4 · 设计层，尚未部署）

| 字段 | 值 |
|---|---|
| `candidate base_head_sha` | `c6bd006fd76ffc5358cddd07347df8ed23d9e61d` |
| `candidate_manifest_sha` | `8c53f93fa66bbc2768f23843530f3997e2c9d38030e58b65c2bc0d7497c501c1`（两次重算逐位一致 ⇒ deterministic） |
| `candidate_content_sha` = `dependency_closure_sha` | `e80ea8c20785f3c8c4da70e8316d84321cfe944cb7ba25f85df2dba04ff79016` |
| `V365_DEPLOYMENT_REQUIRED_FILES` | **91**（function own 2 + canonical common 87 + extra frozen 2） |
| `V365_DEPLOYMENT_EXCLUDED_FILES` | **69**（docs 24 / scripts 26 / tests 15 / 其它 4） |
| `changed_in_closure` | **7**（⛔ 非 76 全量部署） |
| `materializeIndicators_touched` | **false** |
| `expected runtime / handler` | `Nodejs16.13` / `index.main` |
| `build_method` | `scripts/build-cloudfunctions.js` |
| `build_tool_versions` | `node v22.22.2` · `tcb_cli CloudBase CLI 3.8.1` |
| `mutable_working_tree_deploy_forbidden` | **true**（⛔ 禁止直接从 mutable working tree 部署） |
| `gate_d_status` | **PENDING_OWNER_DEPLOYMENT_APPROVAL**（`may_deploy = false`；`owner_deployment_authorization = NOT_GRANTED`） |

#### 3. 本次记录未做的事（边界声明）

**未部署** · 未改任何云函数 · 未改 `param_config` · 未改任何冻结件或 tag · 未移动 `v3.6.4-frozen^{}`
· 未执行 production run · 未初始化 pointer · 未写任何业务数据 · 未设置 switch date · 未 commit / push / PR / merge / tag。

> 证据件：`deliverables/v365-production-history/c021/{deployment-identity-audit,deployment-scope,deployment-candidate-manifest,rollback-artifact}.json`
> 设计详情：`docs/V365_DEPLOYMENT_IDENTITY_AND_CANDIDATE_FREEZE.md`

---

### D-008 · 2026-09-30 · C-021.1 只读核验 —— 部署 bundle 已物化（**未部署**）

> **本行为只读核验 + 本地 bundle 物化登记（local-only）**：**未部署、未改任何云函数、未改 `param_config`、
> 未动冻结件、未移动 tag、未执行 production run、未初始化 pointer**。
> 依 `## 3. 追加规范` 第 2 条（只读核验亦追加一行）登记。
> **`supersedes`：无** —— D-001~D-007 全部字段**逐字未动**。

#### 1. 只读核验（线上身份复核 —— 与 D-007 逐位一致）

| 字段 | 值 |
|---|---|
| `record_date` | 2026-09-30 |
| `record_type` | 只读核验 + **本地** deployment bundle 物化登记（**无部署**） |
| `deploy/mod_time` | **未变** —— `runDecisionEngine` 仍 `2026-09-22 16:29:48` |
| `runDecisionEngine.FunctionId` | `lam-eiye285p`（未变） |
| `runDecisionEngine.Runtime / Handler` | `Nodejs16.13` / `index.main`（未变） |
| `runDecisionEngine.ModTime / CodeSize` | **2026-09-22 16:29:48 / 4013498（未变，= D-005 / D-006 / D-007）** |
| `index_sha256_raw / lf` | `072b4008…477b` / `77f7d500…1529`（本地下载复算，**逐位一致**） |
| `source_parity`（复算） | **EXACT_MATCH 74 / 76**（`CONTENT_DIFF 0`） |
| `CURRENT_PRODUCTION_DEPLOYMENT_IDENTITY` | **V3.6.4**（冻结 `aa634e264270f26207c59c19ef3e1c31dde01e64`） |
| `PRODUCTION_DEPLOYMENT_DRIFT` | **NO** |
| `DEPLOYMENT_IDENTITY_VERIFIED` | **false** —— ⛔ 线上仍为 V3.6.4，**并非**本轮 V3.6.5 candidate |
| `production writes` | **NO**（全程只读；本地 bundle 仅写入 `deliverables/`） |
| `deploy triggered` | **NO** |
| `production run triggered` | **NO** |
| `pointer initialized` | **NO** |
| `switch date` | **null（未设置）** |

#### 2. 本地 deployment bundle 物化登记（§1~§5 · 尚未部署）

| 字段 | 值 |
|---|---|
| `DEPLOYMENT_ARTIFACT_MATERIALIZED` | **true** |
| `DEPLOYMENT_BUNDLE_SHA` | **`e996e88ae8084a38e186471b561867267fc4280c3ea5758ccb0eff75092455a4`** |
| `bundle_content_manifest_sha` | `0e544793534552c693807f6e1985cdebdb7c235f5244c28296a29512bf00e5d4` |
| `bundle_path / size / format` | `deliverables/v365-production-history/c021/bundle/runDecisionEngine.V365.e996e88ae808.tar` / `1161728` / `ustar-deterministic`（mtime=0 · uid=0 · gid=0 · mode=0644） |
| `required_file_count` | **91**（= D-007 登记值） |
| `BUNDLE_SOURCE_PARITY` | **EXACT_MATCH**（`MISSING_REQUIRED_FILE 0` · `UNEXPECTED_FILE 0` · `CONTENT_DIFF 0` · `ONLINE_IRRELEVANT_ARTIFACT_DIFF 0`） |
| `§1 source drift` | **0 / 91**（逐文件 `sha256(current) == manifest.expected`；⛔ 不一致 ⇒ `STOP = CANDIDATE_SOURCE_DRIFT`） |
| `§4 UNEXPECTED_PACKAGE_DIFF` | **0**（`added 15` · `modified 4` · `deleted 0` · `unchanged 72`） |
| `§4 计数对账` | `19 = 7 working-tree + 12 committed-since-aa634e2`；C-021 §3 的 `7` ⊂ 本 delta `19`（**包含**关系） |
| `§4 红线三项` | `materializeIndicators_changed = false` · `param_config_semantic_change = false` · `protected_CALC_unexpected_change = false` |
| `DEPLOYMENT_ROLLBACK_BINDING` | **BOUND** |
| `previous_package_sha`（回滚目标） | `aa576c20599528a66737f154b31b8cca87f25c1cf50068093bc243ed7084caea`（线上 V3.6.4 · 台账 D-006） |
| `rollback_bundle_sha256`（V3.6.4 源码级） | `4c7949f5dcf3da99b1cbbc20e159fee8a86f8279c2b5f89c9a57982563d0295e`（76 文件 · 独立复核 `EXACT_MATCH` · `index.js` 双 SHA 匹配 D-006） |
| `gate_d_status` | **PENDING_OWNER_DEPLOYMENT_APPROVAL**（D-01~D-09 PASS · **D-10 `owner_deployment_authorization` = NOT_GRANTED**；`may_deploy = false`） |
| `authorization_binding`（未来授权必需） | `base_head_sha` + `candidate_manifest_sha` + **`deployment_bundle_sha`** + `production_env` + `function_name`（⛔ 仅绑 HEAD SHA 一律 REJECTED） |

#### 3. 本次记录未做的事（边界声明）

**未部署** · 未改任何云函数 · 未改 `param_config` · 未改任何冻结件或 tag · 未移动 `v3.6.4-frozen^{}`
· 未执行 production run · 未初始化 pointer · 未写任何业务数据 · 未设置 switch date · 未 commit / push / PR / merge / tag。

> 证据件：`deliverables/v365-production-history/c021/{deployment-artifact,pre-deploy-package-diff,deployment-rollback-binding}.json` · `c021/bundle/` · `c021/rollback/`
> 设计详情：`docs/V365_DEPLOYMENT_IDENTITY_AND_CANDIDATE_FREEZE.md`（附 §A.1~§A.11）

## 2. 勘误指针（不改历史行）

| # | 对象 | 已过期的字段 | 现状 | 处理 |
|---|---|---|---|---|
| E-001 | `docs/主链冻结契约.md` §1 `runDecisionEngine` 行 | `SHA256 = 7876610f…82e6315d`、`部署时间 = 2026-09-05 14:01` | 线上实为 `a694b7d3…` / `2026-09-17 14:24:41`（见 D-002/D-003） | **不修改契约文档**（历史事实）；以本台账 D-002/D-003 为当前基线 |
| E-002 | 同上 · 其余 9 个函数的 SHA 列 | 均为 2026-09-05 时点值 | **本次仅核验了 `runDecisionEngine`**；其余 9 个函数的线上包 SHA **未重新对账** | 待单独立项（逐函数下载重算） |
| E-003 | 本台账 `D-004` 行 `new_index_sha256（LF）` | 该值 `072b4008…` 实为 **raw（含 CRLF）**，标注的「（LF）」**有误** | 正确值：`raw = 072b40089c7bc260a888bda913e68b1afb546b49a3d19ef88d4eec7fe9ae477b`；**`lf = 77f7d50042cee0a9a7e5f84c7769dd95de92f8091b7547307b6f325f8fe01529`**（见 D-005） | **不修改 D-004 行**；以 D-005 的 `index_sha256_raw` / `index_sha256_lf` 为准 |
| E-004 | 本台账 `D-004` 行 `post_freeze_state` 括注 | 「下一笔自然生产运行**预计**为 2026-09-23 08:00」**预测不完整**：漏了 `fetchDailyData` 22:00 → `materializeIndicators` → `runDecisionEngine` 这条链 | 实测部署后首笔自然运行为 **2026-09-22 22:01:32**（见 D-005 `run_1`） | **不修改 D-004 行**；以 D-005 为准 |
| E-005 | `ml/manifests/V364_IMMUTABLE_LOCK.json` 的 `gates.D` 区块 | 该区块**内部混用了两次 CI run**：`evidence` 文案 + `run_url`（`…/runs/35693440911`）指向 run **#144 / head `52ee424e`**；而 `run_number`(145) / `run_id`(`35693711637`) / `head_sha`(`c37ec91b`) 指向 run **#145 / head `c37ec91`**（与 top-level `qualification_ci_*` 一致） | 两次 run 在 GitHub 上**均为 success**（同分支 `feat/v361-safety-hardening-r1`，06:07 与 06:11 各推一次）⇒ 资格化**结论正确性不受影响**，属**字段级不自洽**（`gates.D.status = PASS` 本身成立） | **不修改冻结件、不移动 tag**；判定**以机器字段为准**（`run_number` / `run_id` / `head_sha` = #145 / `c37ec91b`，与 top-level 一致），`evidence` 文案与 `run_url` 属陈旧残留。彻底消除须**重出 freeze commit + 重跑 CI**（且会移动 tag）⇒ **另行立项，不随本行处理** |

---

## 3. 后续追加规范

1. 任何一次**线上部署**（无论谁执行）都必须在 `## 1.` 末尾**追加**一行 `D-xxx`，字段照抄上表。
2. 任何一次**只读核验**（未部署）也追加一行，`deploy/mod_time` 填「未变」。
3. 只允许追加；更正用新行 + `supersedes: D-xxx`。
4. `source_repo_sha` 若无法确证，必须显式写「推定」，不得默认属实。
5. 不得在此文件写入密钥、envId 之外的真实凭据、或任何个人资金数据。

---

### D-009 · 2026-09-30 · **V3.6.5 CONTROLLED DEPLOYMENT 已执行**（owner 授权 §3 · 单次 · runDecisionEngine only）

> **本行为真实生产部署**（owner 于 C-021.2 §3 明确授权，五元组逐位绑定）。
> `supersedes`：无 —— D-001~D-008 全部字段**逐字未动**（append-only）。

#### 1. 授权与绑定

| 字段 | 值 |
|---|---|
| `authorization` | **`CONTROLLED DEPLOYMENT AUTHORIZATION = GRANTED`**（owner §3；⛔ 不含 FIRST CONTROLLED RUN） |
| `base_head_sha` | `c6bd006fd76ffc5358cddd07347df8ed23d9e61d` |
| `candidate_manifest_sha` | `8c53f93fa66bbc2768f23843530f3997e2c9d38030e58b65c2bc0d7497c501c1` |
| `deployment_bundle_sha`（授权值） | `e996e88ae8084a38e186471b561867267fc4280c3ea5758ccb0eff75092455a4` |
| `production_env` | `tradingview-etf-d0fa42yy57cbc11b` |
| `function_name` | `runDecisionEngine`（**仅此一个**；⛔ 未部署 materializeIndicators 或任何其他函数） |
| `AUTHORIZATION_SCOPE_RATIFIED_BY_OWNER` | `true` · `changed_files_count = 85` |
| `APPROVAL_MANIFEST_SHA256` | `a972cb914b6df4aee5d03da5a718c0e3ebf0ee43afbfe0caa428baed68323594` |
| `CHANGED_FILES_LIST_SHA256` | `c124f178a635b0aeaaf58251efea5987576ce90bf1212a934f1ce4c4b58cb50e` |
| `CHANGED_REGIONS_LIST_SHA256` | `59cceefaccb008a8ded07912833bfb3f1e366d0481f590c9834919a05470e899` |

#### 2. 部署输入（⛔ 非 mutable working tree）

| 字段 | 值 |
|---|---|
| `deploy_input_method` | **解包已冻结 bundle**（⛔ 非 `build-cloudfunctions.js` / 非 mutable worktree） |
| `bundle_sha_recomputed`（部署前从磁盘复算） | `e996e88ae8084a38e186471b561867267fc4280c3ea5758ccb0eff75092455a4`（**逐位 == 授权值**） |
| `STAGED_SOURCE_PARITY` | **`EXACT_MATCH`**（91 文件 · MISSING 0 · EXTRA 0 · CONTENT_DIFF 0） |
| `staging_removed_stale` | `common/MANIFEST.json`（陈旧残留，⛔ 不在 bundle 内 ⇒ 已移除，避免多带文件） |
| `preserved_ignore_policy` | `node_modules/**` · `config.json`（由快照恢复，不在 bundle 闭包内） |

#### 3. 部署执行

| 字段 | 值 |
|---|---|
| `deployment_started_at` | `2026-09-30T05:37:19Z`（= 2026-09-30 13:37:19 +08） |
| `deployment_finished_at` | `2026-09-30T05:38:13Z`（= 2026-09-30 13:38:13 +08） |
| `deploy_command` | `tcb fn deploy runDecisionEngine --dir dist-functions/runDecisionEngine --force -e <env>` |
| `deploy_mode` | `COS 上传` |
| `deploy_result` | **`✔ [runDecisionEngine] Cloud function deployed successfully!`**（exit 0） |
| `deployment_count` | **1**（单次；⛔ 未重试） |

#### 4. 部署后线上身份（§8 POST_DEPLOY_IDENTITY_GATE · 只读）

| 字段 | 部署前（V3.6.4） | **部署后（V3.6.5）** |
|---|---|---|
| `FunctionId` | `lam-eiye285p` | `lam-eiye285p`（未变） |
| `Runtime` | `Nodejs16.13` | **`Nodejs16.13`** ✅ exact match |
| `Handler` | `index.main` | **`index.main`** ✅ exact match |
| `ModTime` | `2026-09-22 16:29:48` | **`2026-09-30 13:38:07`** |
| `CodeSize` | `4013498` | **`4465434`** |
| `Status` | `Active` | `Active` |
| `Timeout` | `120` | `120` |
| `CodeSha256`（CLI 字段） | `N/A` | `N/A`（`tfn detail` 不返回；以逐文件 parity + `index.js` 双 SHA 替代） |

#### 5. 部署后源码 parity（LF-normalized · vs **授权 bundle**）

```text
线上源码文件                 = 91（部署前 76）
bundle 文件                  = 91
MISSING_REQUIRED_FILE        = 0
UNEXPECTED_FILE              = 0
CONTENT_DIFF                 = 0
ONLINE_SOURCE_PARITY         = EXACT_MATCH
UNEXPECTED_PACKAGE_DIFF      = 0

index.js raw sha  online = eb1868cb0f386bee4b89452833a1f9167a8c17723a0381c8f659aef1d55c5178
                  bundle = eb1868cb0f386bee4b89452833a1f9167a8c17723a0381c8f659aef1d55c5178  ✅
index.js LF  sha  online = 7e339fb2a9eeb87d857d8a30205df5e1d4c67c65049f6a28c871066c7281d84c
                  bundle = 7e339fb2a9eeb87d857d8a30205df5e1d4c67c65049f6a28c871066c7281d84c  ✅
```

> ⚠️ 上表 LF 行以证据件 `post-deploy-identity-gate.json` 为准（逐位一致）。
> 修正记录（2026-09-30 · 同一轮内）：本行 `bundle` 侧曾误录为 `…d4c67e65049f…`（漏一个 `c`），
> 已按证据件更正为 `…d4c67c65049f…`。**部署事实与判定不受影响**（online/bundle 双侧实为逐位一致）。

#### 6. 部署后判定（§9）

```text
DEPLOYMENT_IDENTITY_VERIFIED            = true
CURRENT_PRODUCTION_DEPLOYMENT_IDENTITY  = V3.6.5
READY_FOR_V365_FIRST_CONTROLLED_RUN     = PENDING_OWNER_RUN_APPROVAL
OWNER_RUN_AUTHORIZATION                 = false
PRODUCTION_ACTIVATION_AUTHORIZATION     = NOT_GRANTED
```

#### 7. 回滚参考（未使用）

| 字段 | 值 |
|---|---|
| `rollback_target` | V3.6.4 production package `aa576c20599528a66737f154b31b8cca87f25c1cf50068093bc243ed7084caea`（已独立验证） |
| `rollback_used` | **NO**（部署后身份核验全部 PASS） |

#### 8. 本次记录**未**做的事（边界声明）

⛔ 未执行 production run · ⛔ 未初始化 `active_run_pointer` · ⛔ 未写 `run_manifest` / `run_history` ·
⛔ 未设置 `V365_ENFORCE_SWITCH_DATE` · ⛔ 未建立 `PROSPECTIVE_EPOCH` · ⛔ 未改 `param_config` ·
⛔ 未改生产 schema · ⛔ 未创建/删除生产 collection · ⛔ 未 backfill · ⛔ 未改 CALC 文件 ·
⛔ 未改 immutable lock · ⛔ 未部署任何其他 Cloud Function · ⛔ 未 commit / push / PR / merge / tag。

> 证据件：`deliverables/v365-production-history/c021/{pre-deploy-gate,staged-deploy-input,post-deploy-identity-gate,authorization-ratification}.json`
> 部署日志：`_v365-deploy/deploy-output.log` · 时点：`_v365-deploy/deploy-{started,finished}-at.txt`
## 4. 补登区（backfill · 2026-10-05 · Owner `R1` 裁定）

> **本节性质**：**治理记录修复**，⛔ **不是**新的 deployment authorization，⛔ **不**改变任何历史行的判定。
>
> **为什么需要补登**：本台账末条长期为 `D-009`（2026-09-30 · `runDecisionEngine` V3.6.5）。
> 但 **2026-10-04 实际发生了两次生产部署**（`runGen1ShadowEod` / `adminGateway`），
> 二者**当时均已有 Owner 授权、均已在当日工作日志留痕、且线上实测可复现**，唯独**未登记进本台账**
> ⇒ 台账**滞后 2 次部署**。此滞后于 2026-10-05 只读复核线上身份时暴露（`ModTime` 与台账不符）。
>
> **补登依据（三条，全部为既存证据，本轮未新增任何生产动作）**：
> 1. `.workbuddy/memory/2026-10-04.md` **§38**（`C3-R2 DEPLOY AUTHORIZED` → 19:05 部署成功）与 **§42**（`C2 DEPLOY AUTHORIZED` → 20:19 部署成功）；
> 2. 2026-10-05 22:0x `tcb fn detail --json` **只读实测**（`ModTime` / `CodeSize` / `CodeInfo` 双 sha）；
> 3. `_g1-current-online-baseline-20261005/`（本批 R2 产出的**当前线上**基线快照）。
>
> **补登纪律**：`D-001`…`D-009` **逐字节未动**（本区仅在文件末尾追加；后端校验 = 历史 36 184 B 的 sha256 `45ceb0d7…3527` 保持不变）。
> `source_repo_sha` 一律标 **推定**，不得默认属实。

### D-010 · 2026-10-04 · **C3-R2 CONTROLLED DEPLOYMENT 已执行**（owner 授权 · 单次 · `runGen1ShadowEod` only）

> **本行为真实生产部署**（owner 于 2026-10-04 下发 `C3-R2 DEPLOY AUTHORIZED`）。**补登**：见 §4 抬头。
> `supersedes`：无。

#### 1. 授权与绑定

| 字段 | 值 |
|---|---|
| `authorization` | **`C3-R2 DEPLOY AUTHORIZED`**（owner，2026-10-04）· 授权范围 = **仅** `runGen1ShadowEod` production deployment + 部署后只读回读 |
| `authorization_evidence` | `.workbuddy/memory/2026-10-04.md` **§38**（19:05 条目） |
| `production_env` | `tradingview-etf-d0fa42yy57cbc11b` |
| `function_name` | `runGen1ShadowEod`（**仅此一个**；⛔ 未部署 `adminGateway`、⛔ 未 EOD、⛔ 未进 C-2 / recovery） |
| `deploy_input_method` | 解包 **`_g1-c2-impl-20261004/dist-functions/runGen1ShadowEod`**（⛔ 非 mutable working tree） |

#### 2. 部署执行

| 字段 | 值 |
|---|---|
| `deploy_command` | `tcb fn deploy runGen1ShadowEod --dir <…\_g1-c2-impl-20261004\dist-functions\runGen1ShadowEod> --config-file <…\cloudbaserc.json> --force -y -e tradingview-etf-d0fa42yy57cbc11b --install-dependency false` |
| `tcb_version` | `3.8.5`（`c3b67f4e…d76af5`）· cwd = 仓库根 |
| `deploy_mode` | `COS 上传` |
| `deploy_result` | **`[runGen1ShadowEod] Cloud function deployed successfully!`**（exit 0） |
| `deployment_count` | **1**（单次；⛔ 未重试） |
| `deployment_started/finished` | 2026-10-04 19:05（+08） |

#### 3. 部署前 → 部署后（线上元数据）

| 字段 | 部署前（2026-09-10 vintage） | **部署后（2026-10-04）** | 取法 |
|---|---|---|---|
| `FunctionId` | `lam-9mab98b1` | `lam-9mab98b1`（未变） | 2026-10-05 只读实测 |
| `Runtime` | `Nodejs16.13` | `Nodejs16.13`（未变） | 同上 |
| `Handler` | `index.main` | `index.main`（未变） | 同上 |
| `Timeout` / `MemorySize` | `300` / `512` | `300` / `512`（未变） | 同上 |
| `ModTime` | `2026-09-10 16:07:20` | **`2026-10-04 19:05:36`** | §38 + 2026-10-05 实测（一致） |
| `CodeSize` | `3737350` | **`4079238`**（+341 888） | 同上 |
| `Status` | `Active` | `Active` | 2026-10-05 实测 |

#### 4. 代码身份（`index.js`）

| 口径 | 值 |
|---|---|
| `index.js` RAW sha256 | `d74fe27392c9dd80a4a5f693d0306945b15f065e644556088c292dfc2c8871d0`（14756 B） |
| `index.js` **LF** sha256 | `485244e4f79931b5f07c5216d83e6ce36f5ebb9112194d63a0f910e90eec33d7` |
| 包内 CODE RAW（部署后回读） | `95275e02…85905`（部署前 `711ccd4f…ddf7`） |
| 包内 CODE LF（部署后回读） | `b903d157…75080` |
| `node_modules` 聚合 / `config.json` | `5efb85ae…a7eb` / `90deec0a…aae31` |
| 部署后回读判定 | **与冻结 artifact 逐位一致**（`1625` 文件 / `1547` nm / `77` code，五项全 MATCH） |
| `CodeSha256`（包级） | **`NOT EXPOSED BY CLI 3.8.5`**（`fn detail` 不返回；⇒ 以「CODE RAW + `index.js` 双 sha + `CodeSize`」为等价身份链） |

#### 5. 配置 / 触发器 / 副作用

| 字段 | 值 |
|---|---|
| `Trigger` | **未变**：1× timer `gen1-eod-weekdays-2220`（cron `0 20 22 * * 1-5 *`，`ModTime` 仍 `2026-09-17 13:38:04`） |
| `Config` | **仅 1 项**：`InstallDependency` `TRUE → FALSE`（授权既定） |
| `Environment` | 未变（`Variables = null`） |
| `Runtime` | 未变（`Nodejs16.13` 前后一致） |
| 其他 9 函数 | `ModTime` **全不变**（`adminGateway` 仍 `2026-09-08 11:32:23`） |

#### 6. 本行为生产带来的语义变化（C3-R2）

- 变更面 = `common/utils/gen1-data-health.js`（**唯一** require 消费者 = `runGen1ShadowEod`）。
- 效果（2026-10-04 19:23 只读确证，见 §39）：`515880` 于同一交易日 `2026-09-30` **原地 upsert**，
  `DATA_DEGRADED` / `STATISTICAL_MISSING` / `missing_features=["sideway_range"]` → **`DATA_OK` / `reason_code=null` / `missing_features=[]`**；
  全 5 只标的均 `DATA_OK`。
- 写入面 = 仅 `ml_shadow_signal`（原地 upsert，无新增行）+ `gen1_health_state`（1 条 update，`_id` 不变）；
  **未写** `decision_result` / `portfolio_snapshot` / `runtime_status` / `param_config` / `trade_log` / `etf_daily`。
- `current_health` / `runtime_data_health` `DEGRADED → OK`；但 **`latched_health` 保持 `DEGRADED`**（`wasDown ∧ nowUp ∧ manualReviewConfirmed≠true ⇒ recovery_rejected`，fail-closed 设计）
  ⇒ **`canary_allowed = false`**，提升须走 `/api/admin/gen1/health/review`（**本轮未授权、未调用**）。

#### 7. 回滚参考（未使用）

| 字段 | 值 |
|---|---|
| `rollback_target` | 部署前线上包（`2026-09-10` vintage，`CodeSize 3737350`，CODE RAW `711ccd4f…ddf7`）· 载荷源见 `%TEMP%/c3r2r7/pre_code/` |
| `rollback_used` | **NO**（部署后逐位回读全部 MATCH） |

> 证据件：`%TEMP%/c3r2r7/C3R2_DEPLOY_EXECUTION_20261004.md`（10097 B，断言 PASS）· `%TEMP%/c3r2r7/{pre_detail,post_detail}.json` · `{pre_code,post_code}/`
> ⚠️ 上述为 **Temp** 路径，**不持久** ⇒ 持久化属独立工作项（见 R3）。

---

### D-011 · 2026-10-04 · **C-2 CONTROLLED DEPLOYMENT 已执行**（owner 授权 · 单次 · `adminGateway` only）

> **本行为真实生产部署**（owner 于 2026-10-04 下发 `C2 DEPLOY AUTHORIZED`，基于已 PASS 的 `C2_FINAL_DEPLOY_PRE_CHECK`）。
> 授权范围 = **仅** `adminGateway` production deployment + 部署后只读验收；⛔ 不含 Recovery / Decision Chain。**补登**：见 §4 抬头。
> `supersedes`：无。

#### 1. 授权与绑定

| 字段 | 值 |
|---|---|
| `authorization` | **`C2 DEPLOY AUTHORIZED`**（owner，2026-10-04；⛔ 不得解释为 Recovery 或 Decision Chain 的授权） |
| `authorization_evidence` | `.workbuddy/memory/2026-10-04.md` **§42**（20:1x 条目）；前置预检 §41（12 项全 PASS） |
| `production_env` | `tradingview-etf-d0fa42yy57cbc11b` |
| `function_name` | `adminGateway`（**仅此一个**；⛔ 未 `--all`、⛔ 未 `--runtime`） |
| `deploy_input_method` | 解包 **`_g1-c2-impl-20261004/dist-functions/adminGateway`**（⛔ 非 mutable working tree） |
| `payload_restore_source` | 生产 zip `89e4c6d9…9fd5`（= 部署前 `CodeSha256`；`CodeSize 4263152`）⇒ 恢复 `node_modules/**`(1703 文件) + `config.json` |

#### 2. 部署执行

| 字段 | 值 |
|---|---|
| `deploy_command` | `tcb fn deploy adminGateway --dir <…\_g1-c2-impl-20261004\dist-functions\adminGateway> --config-file <…\cloudbaserc.json> --force -y -e tradingview-etf-d0fa42yy57cbc11b --install-dependency false` |
| `tcb_version` / cwd | `3.8.5` / 仓库根 |
| `deploy_mode` | `COS 上传` |
| `deploy_result` | **`✔ [adminGateway] Cloud function deployed successfully!`**（exit 0） |
| `deployment_count` | **1**（单次；⛔ 未执行第二次） |
| `deployment_started/finished` | `2026-10-04T12:19:23Z → 12:19:43Z`（= 20:19:23 → 20:19:43 +08；耗时 20 s） |

#### 3. 部署前 → 部署后（线上元数据）

| 字段 | 部署前（2026-09-08 vintage） | **部署后（2026-10-04）** |
|---|---|---|
| `FunctionId` | `lam-09ya1rgt` | `lam-09ya1rgt`（未变） |
| `Runtime` / `Handler` | `Nodejs16.13` / `index.main` | 同（未变） |
| `Timeout` / `MemorySize` | `60` / `256` | 同（未变） |
| `ModTime` | `2026-09-08 11:32:23` | **`2026-10-04 20:19:37`** |
| `CodeSize` | `4263152` | **`4366244`** |
| `CodeSha256`（包级） | `89e4c6d9…9fd5` | **`3d1e234a1c579da55162d0b495a3c127f3c4b8b42cab346090685d0d0aa59873`** |
| `Status` | `Active` | `Active` |

> ★ `CodeSha256` 的唯一可得通道 = `queryFunctions(action=getFunctionDownloadUrl).codeSha256`；
> `tcb fn detail` 与 MCP `getFunctionDetail` **均不返回**该字段。

#### 4. 代码身份与全域对拍

| 口径 | 值 |
|---|---|
| `index.js` RAW sha256 | `fb729d9d6f6a439547704128aeaa67d9f8208ee883b44eee8c4c813401d17dd4`（55845 B · 1205 CRLF · 0 lone-LF） |
| `index.js` **LF** sha256 | `3a7696e9ec1534be819107bcbc8d2eceedb0de150c8ecdf77107b86dff643f1c` |
| 部署后下载 `$LATEST` 包 | `size 4366244 == CodeSize` · `sha256 3d1e234a…9873 == CodeSha256` ⇒ 下载完整 |
| 全部 **1777 文件**复算 | `ALL_RAW 5690d11a…1829` · `ALL_LF 23fe024c…594b` · `CODE_RAW` · `CODE_LF` · `NM_AGG` · `INDEX_JS.raw` · `INDEX_JS.lf` · `CONFIG_JSON.raw` ⇒ **ARTIFACT == DEPLOYED（全域）**；`index.js` 另作 `cmp` = IDENTICAL |
| `CODE RAW` / `CODE LF`（artifact） | `9354fdab…bf040` / `83039485…ba2df` |
| `node_modules` 条目 / 聚合 | `1703` / `e6928b94…d5a39d`（`ARTIFACT_NM_AGG == PRODZIP_NM_AGG` ⇒ `NM_PARITY = PASS`） |
| `config.json` | `f6189fd9…3b20`（282 B · `timeout 60` · `envVariables={DECISION_ENV:"prod"}` · `triggers` 1× `http` `/adminGateway`） |

> ★ 口径提醒：`CodeInfo` **只能覆盖 `index.js`**，**覆盖不到 `node_modules`**；
> 要证明「整包」一致，唯一办法 = **下载 `$LATEST` 包 + 跑同一个 fingerprint 函数**（本行即如此做的）。

#### 5. 语义变化（C-2）

- **新增生产路由**：`POST /api/admin/gen1/health/review`（受控人工恢复）⇒ 线上 `index.js` 命中 **4** 处
  （`POST_ONLY` Set / 405 闸门 / 分派 `reviewGen1Health(body)` / impl）；部署前 **ABSENT**；**仅 POST**。
  ⛔ **未调用**（本轮未做 Recovery）。
- `GET /api/admin/gen1/health` 未变（两侧同存）。
- 环境变量 `DECISION_ENV=prod` **仍存在**（`config.json` 为**惰性载荷**：`cloudbaserc.json` 无 `envVariables` ⇒ CLI 不下发 `Environment`）。
- `Triggers` `[] ↔ []` **未变**（触发器只来自 `cloudbaserc.json`，该文件无 `triggers` 键）。
  ⚠️ **既存偏差（非本轮引入）**：`config.json` 声明 1× http trigger `/adminGateway` 而线上 `Triggers` 恒空。**保留原样**，属独立项。
- `Auto install dependencies` 部署前后一致 = `FALSE`。

#### 6. 其他 9 函数 = UNCHANGED

同时刻取 10 函数列表逐行 `diff`：**恰 1 行变化**（`adminGateway` 的 `ModTime`）。
`runDecisionEngine`(09-30 13:38:07) · `runGen1ShadowEod`(10-04 19:05:36) · `runGen2ShadowEod`(09-08 11:30:54) ·
`extractFundamental`(09-09 10:22:40) · `fetchFundamentalNews`(09-08 11:34:24) · `apiGateway`(09-08 11:32:53) ·
`materializeIndicators`(09-08 11:35:24) · `fetchRealtimeData`(09-08 11:34:52) · `fetchDailyData`(09-10 14:27:12) **全部未变**。
（线上共 **10** 个函数；**无** `runIntegratedShadowEod`。）

#### 7. 回滚参考（未使用）

| 字段 | 值 |
|---|---|
| `rollback_target` | 部署前线上包 `sha256 = 89e4c6d9…9fd5`（`CodeSize 4263152`）· 载荷源 `_v365-audit-20260930/online/adminGateway.zip`（`_cb-connect-20260921/readpath-20261002/adminGateway.zip` 第二份完全相同） |
| `rollback_used` | **NO**（部署后身份 / route / runtime / config / triggers 全部 PASS） |

#### 8. 本次记录**未**做的事（边界声明）

⛔ 未调用 `/api/admin/gen1/health/review` · ⛔ 未 Recovery · ⛔ 未 manual review · ⛔ 未 EOD ·
⛔ 未 decision-chain Canary / Effective · ⛔ 未改 latch / Authority / selector / `FROZEN_PARAM_KEYS` / V364 lock ·
⛔ 未 merge / tag / rebase / cherry-pick · 除单次 `adminGateway` 部署外**无任何额外 production write**。

> 证据件：`%TEMP%/c2deployrun/C2_PRODUCTION_DEPLOYMENT_20261004.md`（9569 B / 208 行，断言 PASS）·
> `%TEMP%/c2deployrun/{pre,post}_fn_list.txt` · `{pre,post}_detail_adminGateway.{txt,json}` · `deployed_adminGateway.zip` · `deployed/` · `sanity_fp.json` · `deployed_fp.json`
> 前置预检：`%TEMP%/c2restore/C2_FINAL_DEPLOY_PRE_CHECK_20261004.md`（14925 B / 261 行，12 项全 PASS）
> ⚠️ 上述均为 **Temp** 路径 ⇒ 持久化属独立工作项（见 R3）。

---

### D-012 · 2026-10-06 · **D-D CONTROLLED DEPLOYMENT 已执行**（owner 授权 · 单次 · `runDecisionEngine` + `adminGateway`）

> **本行为真实生产部署**（owner 于 2026-10-06 下发 `D-D = AUTHORIZED`）。
> 授权范围 = **`DEPLOY_SET = {runDecisionEngine, adminGateway}`**；`runGen1ShadowEod` = **NO DEPLOY**（线上已 `ALREADY_DEPLOYED_MATCHES_RC`）。
> `supersedes`：无。**性质**：**补登**（部署事实发生于 2026-10-06，本行为事后追加登记；本补登**不产生**任何新授权）。

#### 1. 授权与绑定

| 字段 | 值 |
|---|---|
| `authorization` | **`D-D = AUTHORIZED`**（owner，2026-10-06；⛔ 不得解释为任何后续 Gate 的授权） |
| `authorization_evidence` | `_g1-dd-deploy-20261006/DD_EXECUTION_RECORD.md`（执行证据件，落于载体树 / RC 树外） |
| `production_env` | `tradingview-etf-d0fa42yy57cbc11b` |
| `function_name` | `runDecisionEngine` + `adminGateway`（**仅此两个**；⛔ 未 `--all`、⛔ 未 `--runtime`；`runGen1ShadowEod` 明确排除） |
| `deploy_input_method` | RC 树外干净工作区 `_g1-dd-deploy-20261006/ws`（`inputs_verified = 131/131` tracked 文件 LF 归一后 ≡ RC HEAD blob；`node scripts/build-cloudfunctions.js` sanctioned） |
| `payload_restore_source` | `node_modules/**`(各 1703 文件) + `config.json` 从**当前线上包**恢复（rde: `_v365-audit-20260930/online/runDecisionEngine.zip`；ag: `_g1-rollback-artifacts-20261005/.../adminGateway.C2_0390a32.3d1e234a.zip`） |

#### 2. 部署执行

| 字段 | 值 |
|---|---|
| `deploy_command` | `tcb fn deploy <fn> --dir <…_g1-dd-deploy-20261006/ws/dist-functions/<fn>> --config-file <…ws/cloudbaserc.json> --force -y -e tradingview-etf-d0fa42yy57cbc11b --install-dependency false` |
| `tcb_version` / cwd | `3.8.5` / 仓库根 |
| `deploy_mode` | `COS 上传` |
| `deploy_result` | **`✔ … Cloud function deployed successfully!`**（两函数各 exit 0 · count=1） |
| `deployment_count` | **2**（`runDecisionEngine` 1 次 + `adminGateway` 1 次；⛔ 无第二次） |
| `deployment_started/finished` | rde `2026-10-06T01:01:02+08 → 01:03:23+08`；ag `2026-10-06T01:05:18+08 → 01:05:39+08` |

#### 3. 部署前 → 部署后（线上元数据）

| 字段 | `runDecisionEngine` | `adminGateway` |
|---|---|---|
| `FunctionId` | `lam-eiye285p`（未变） | `lam-09ya1rgt`（未变） |
| `Runtime` / `Handler` | `Nodejs16.13` / `index.main`（未变） | 同（未变） |
| `Timeout` / `MemorySize` | `120` / `256`（未变） | `60` / `256`（未变） |
| `ModTime`（前 → 后） | `2026-09-30 13:38:07` → **`2026-10-06 01:01:17`** | `2026-10-04 20:19:37` → **`2026-10-06 01:05:34`** |
| `CodeSize`（前 → 后） | `4465434` → **`4468203`** | `4366244` → **`4451179`** |
| `Status` | `Active` / `Available` | `Active` / `Available` |

#### 4. 代码身份与全域对拍

| 口径 | `runDecisionEngine` | `adminGateway` |
|---|---|---|
| `index.js` RAW sha256 | `9cebff3b…`（103258 B · 1781 CRLF · 0 lone-LF） | `692893fa…`（66218 B · 1372 CRLF · 0 lone-LF） |
| `index.js` **LF** sha256 | **`32168b2c1213157cfa756295725c6226c6f7fd11df5a3b87ec898c2e7043e95f`** | **`121e6f0de67913de168b1fbb3a12a9eba41629da1068322d9ac48b949c53999a`** |
| 部署包指纹 `ALL_RAW` | `fd68ca0f0aed7dc4…` | `b095394a85da390a…` |
| 包文件数（code / nm） | `1796`（93 / 1703） | `1793`（90 / 1703） |
| `source_parity`（部署制品 vs 线上 `$LATEST`） | **`EXACT_MATCH 1796/1796`**（ONLY_ARTIFACT 0 / ONLY_ONLINE 0 / REAL_DIFF 0） | **`EXACT_MATCH 1793/1793`**（同上全 0） |
| `source_repo_sha`（推定 = RC HEAD @ D-D） | `dd610cb5dd0a782459d3789b94de3e1a3170c539` | 同 |

#### 5. 语义变化（D-D 代码变化面）

- `runDecisionEngine`：`index.js` + `common/utils/gen1-guarded-seal.js`(`d51b406b`) + `common/utils/gen1-data-health.js`(`3f2ff5e4`) + **新增** `GEN1_MODEL_SHA.json`。
- `adminGateway`：`index.js` + `common/schema.js` + `common/utils/datasource.js` + `common/utils/gen1-guarded-seal.js` + `common/utils/v361-run-context.js` + **新增 16 个 common 文件**（`ONLY_RC = 16`）。
- `runGen1ShadowEod`：**零变化**。

#### 6. 其他 8 函数 = UNCHANGED

同时刻 10 函数列表逐行 `diff`：**恰 2 行变化** = `DEPLOY_SET`。
`runGen1ShadowEod`(10-04 19:05:36 · 线上 LF `485244e4…`) 仍 `ALREADY_DEPLOYED_MATCHES_RC` 未变。

#### 7. 回滚参考（未使用）

| 字段 | 值 |
|---|---|
| `rollback_target` | rde 部署前线上包 LF `7e339fb2…d84c`（V3.6.5 · 载荷 `runDecisionEngine.V365.e996e88ae808.tar`）；ag 部署前线上包 LF `3a7696e9…3f1c`（C-2 · 载荷 `adminGateway.C2_0390a32.3d1e234a.zip`） |
| `rollback_used` | **NO**（部署后身份 / 整包对拍 / runtime / config / triggers 全部 PASS） |

#### 8. 本次记录**未**做的事（边界声明）

⛔ 未开 production write / auto execution / broker wiring / guarded-effective ·
⛔ 未改 Authority · ⛔ 未改 `FROZEN_PARAM_KEYS` · ⛔ 未改 production configuration ·
⛔ 未执行任何 trading / broker 动作 · ⛔ 未修复/绕过 health gate（`gen1_health_status = DEGRADED` 保持原样） ·
⛔ 未 commit / push / tag / merge · 除 `DEPLOY_SET` 两函数部署外**无任何额外 production write**。

> **γ 口径（Owner 2026-10-07 裁定 = γ）**：`authority state` 与 `Gen-1 effective state`
> **不是本台账的一等字段** ⇒ 本行**不新增** `authority_state` / `gen1_effective_state` 字段；
> 二者继续作为 **deployment boundary / production reconciliation 的独立证据**
> （D-D 已载：`gen1_authority = CANARY` · 全 effective 旗标 `false` · `updated_at = 2026-10-01T00:00:22.690Z`
> 部署前后一致 ⇒ 无 Authority 写入）。`configuration state` 同样不扩展 schema，按既有字段（`config.json` / `Triggers` / `Environment`）填写。

> 证据件：`_g1-dd-deploy-20261006/DD_EXECUTION_RECORD.md` · `deploy_package_fingerprint.json` ·
> `postdeploy_parity_{runDecisionEngine,adminGateway}.json` · `logs/dd1_deploy_runDecisionEngine.log` · `logs/dd2_deploy_adminGateway.log`

---

### D-013 · 2026-10-08 · **DG-8 CONTROLLED DEPLOYMENT 已执行**（owner 授权 · 单次 · `runDecisionEngine` + `adminGateway`）

> **本行为真实生产部署**（owner 于 2026-10-08 下发 `DG-8 DEPLOYMENT = AUTHORIZED`）。
> 授权范围 = **`DEPLOYMENT_SCOPE = {runDecisionEngine, adminGateway}`**；`runGen1ShadowEod` = **NO DEPLOY**（线上仍 `485244e4…`）。
> `supersedes`：无。**性质**：**当期登记**（部署事实发生于 2026-10-08，同日登记）。

#### 1. 授权与绑定

| 字段 | 值 |
|---|---|
| `authorization` | **`DG-8 DEPLOYMENT = AUTHORIZED`**（owner，2026-10-08；⛔ 不得解释为任何后续 Gate 的授权） |
| `authorization_evidence` | `_g1-da-v367-dg8-final-deployment-preflight-readonly-20261008/DG8_FINAL_DEPLOYMENT_PREFLIGHT_REPORT.md`（预检 PASS）· `_g1-da-v367-dg8-deployment-20261008/DG8_DEPLOYMENT_REPORT.md`（执行 + C1–C7） |
| `production_env` | `tradingview-etf-d0fa42yy57cbc11b` |
| `function_name` | `runDecisionEngine` + `adminGateway`（**仅此两个**；⛔ 未 `--all`、⛔ 未 `--runtime`） |
| `deploy_input_method` | 载体树外 clean export `git archive 5aa1ad10`（927 文件）→ `node scripts/build-cloudfunctions.js`（sanctioned，11 包 parity PASS） |
| `payload_restore_source` | `node_modules/**`（各 1703 文件）+ `config.json` 从**当前线上包**恢复（`tcb fn code download` 只读 `$LATEST`） |

#### 2. 部署执行

| 字段 | 值 |
|---|---|
| `deploy_command` | `tcb fn deploy <fn> --dir <…_g1-da-v367-dg8-clean-build-20261008/source/dist-functions/<fn>> --config-file <…cloudbaserc.json> --force -y -e tradingview-etf-d0fa42yy57cbc11b --install-dependency false` |
| `tcb_version` / cwd | `3.8.5` / 仓库根（凭证按 cwd 分档；与 D-010 / D-011 / D-D 同口径） |
| `deploy_mode` | `COS 上传` |
| `deploy_result` | **`✔ … Cloud function deployed successfully!`**（两函数各 exit 0） |
| `deployment_count` | **2**（`runDecisionEngine` 1 次 + `adminGateway` 1 次；⛔ 无第二次） |
| `deployment_started/finished` | rde `2026-10-08T11:39:25+08 → 11:39:50+08`；ag `2026-10-08T11:40:29+08 → 11:40:52+08` |

#### 3. 部署前 → 部署后（线上元数据）

| 字段 | `runDecisionEngine` | `adminGateway` |
|---|---|---|
| `ModTime`（前 → 后） | `2026-10-06 01:01:17` → **`2026-10-08 11:39:46`** | `2026-10-06 01:05:34` → **`2026-10-08 11:40:48`** |
| `CodeSize`（前 → 后） | `4468203` → **`4470485`** | `4451179` → **`4453461`** |
| `Status` | `Active` | `Active` |

#### 4. 代码身份与全域对拍

| 口径 | `runDecisionEngine` | `adminGateway` |
|---|---|---|
| `index.js` RAW sha256 | `9cebff3b…`（103258 B）**未变** | `692893fa…`（66218 B）**未变** |
| `index.js` **LF** sha256 | `32168b2c1213157cfa756295725c6226c6f7fd11df5a3b87ec898c2e7043e95f` **未变** | `121e6f0de67913de168b1fbb3a12a9eba41629da1068322d9ac48b949c53999a` **未变** |
| 包文件数（code / nm） | `1796`（93 / 1703） | `1793`（90 / 1703） |
| `source_parity`（`fn code download` 全量 vs 构建包） | **`EXACT_MATCH 1796/1796`** | **`EXACT_MATCH 1793/1793`** |
| 部署包 `sha256`（zip） | `dc63c095…99fffd` | `b94f586a…11c509` |
| `source_repo_sha` | `5aa1ad100443f45ec2b690ff6bba73b85a19e04b`（**已确证**：`git ls-remote origin refs/heads/gen1-da-rc-impl-20261006` = 该 sha） | 同 |

> ★ **本轮为「common-only」变更**：两函数 `index.js` 与部署前**逐字节未变**（改动全在 `common/`）⇒ `CodeInfo` / `index sha` **不变属预期**；
> 部署事实由 `ModTime` / `CodeSize` 变化 **及** `fn code download` 全量对拍（§4 `EXACT_MATCH`）双重证明（⛔ 不可只比 index sha）。

#### 5. 语义变化（DG-8 代码变化面）

- 两包与**部署前线上包**逐文件对拍：**唯一差异 = 3 个 shared common 文件** = `common/utils/cn-trading-calendar.js` · `common/utils/datasource.js` · `common/utils/v365-contracts.js`（`ENGINE_VERSION` `v3.6.5` → **`v3.6.7`**）。
- ⚠️ 该 3 件属 **O-2 CALC / DA-Health 修复轴**的 change surface，**本轮不作为部署目标**；其中 `cn-trading-calendar.js` 经 rde 运行时 require 链（`index.js:116 → common/utils/v365-run-integrity.js:28 → cn-trading-calendar.js`）作为 **dependency** 进入目标包。
- `materializeIndicators` / `fetchRealtimeData` = **change surface 内，但 NOT DEPLOYED**。

#### 6. 其他 8 函数 = UNCHANGED

同时刻 10 函数列表逐行 `diff`：**恰 2 行变化** = `DEPLOYMENT_SCOPE`。
`runGen1ShadowEod`（`2026-10-04 19:05:36` · 线上 LF `485244e4…33d7`）未变。

#### 7. 回滚参考（未使用）

| 字段 | 值 |
|---|---|
| `rollback_target` | rde `25b8327b05be9523180b323755e40e71e2e97bbe355b99a1360491fc6c8fe690`（tar · ustar · 92 files）；ag `00ca008c828b5adaf0c5f96af9cba0469cafd8433997b89d09ca5228971c7f4a`（zip · 2128 entries） |
| `rollback_binding` | rde `8a08de7c…2c23` / ag `b347a237…1c4d`（`_g1-rollback-remediation-20261007/`） |
| `rollback_binding_target_state` | **PRE_DEPLOY 线上身份**（rde LF `32168b2c…43e95f` / ag LF `121e6f0d…c53999a`）—— ⚠️ **不含**本轮 DG-8 变更；绑定**不随部署前移** |
| `rollback_used` | **NO** |

#### 8. 本次记录**未**做的事（边界声明）

⛔ 未开 production write / auto execution / broker wiring / guarded-effective ·
⛔ 未改 Authority · ⛔ 未改 `active_run_pointer` · ⛔ 未改 `FROZEN_PARAM_KEYS` · ⛔ 未改 production configuration ·
⛔ 未执行任何 trading / broker 动作 · ⛔ 未 commit / push / tag / merge / refreeze ·
除 `DEPLOYMENT_SCOPE` 两函数部署外**无任何额外 production write**。

> **γ 口径（Owner 2026-10-07 裁定 = γ）**：`authority state` / `Gen-1 effective state` **不是本台账一等字段** ⇒ 本行**不新增**对应字段；
> 二者作为 **deployment boundary 证据**记录如下（部署前后**逐字一致** ⇒ 无 Authority 写入）：
> `gen1_authority = CANARY` · 全 effective 旗标 `false` · `independent_events = 0` · `updated_at = 2026-10-01T00:00:22.690Z`；
> `active_run_pointer`：`engine:2026-09-30:b1790776862980` / `revision 1` / `updated_at = 2026-09-30T14:01:11.797Z`（**未变**）。

> 证据件：`_g1-da-v367-dg8-deployment-20261008/{DG8_DEPLOYMENT_REPORT.md, evidence/DG8_DEPLOYMENT_EVIDENCE.json, evidence/postdeploy_verify.json}` ·
> 日志：`logs/dg8a1_deploy_runDecisionEngine.log` · `logs/dg8a2_deploy_adminGateway.log`

---

## 5. 补登后状态（as-of 2026-10-05）

| 项 | 值 |
|---|---|
| 台账末条 | **D-011** |
| 已登记部署总数 | **11**（D-001…D-011）；其中**真实生产部署** = D-001 / D-002 / D-004 / D-009 / **D-010** / **D-011** |
| **当前线上**三函数身份 | 以 `_g1-current-online-baseline-20261005/`（R2 产出）为**唯一**参照 |
| 本补登的性质 | **治理记录修复**；`DEPLOYMENT_AUTHORIZED = NO`（本次补登**不产生**任何新授权） |

---

### D-014 · 2026-10-27 · V3.6.8 后端部署（仅 apiGateway / runDecisionEngine）

| 字段 | 值 |
|---|---|
| `authorization` | owner 对新 40 位 SHA 发布请求回复“继续”；原 `3eae94a…` 因远端 CI 失败未部署，授权未自动转移；修复 CI 并准备新包后另行确认 |
| `source_repo_sha` | `ffd2b4ff626c124629af4c4073cc42066952d3b4`（干净提交，包内 `RELEASE_SOURCE.json` 自述，与上传后逐文件对拍交叉验证） |
| `production_env` / `scope` | `tradingview-etf-d0fa42yy57cbc11b` / **apiGateway、runDecisionEngine** |
| `deploy_command` | `tcb fn deploy <fn> --dir dist-functions/<fn> --config-file cloudbaserc.json --force --install-dependency false -e tradingview-etf-d0fa42yy57cbc11b`，逐函数执行一次 |
| `ci` | PR #68 / Actions #184，Node16/22 × Python3.11/3.12 四组通过；CI portable 与本机完整历史验收分别披露，不混称 |
| `apiGateway ModTime / CodeSize` | `2026-10-12 12:54:17 / 4446521` → **`2026-10-27 11:51:44 / 4455096`** |
| `runDecisionEngine ModTime / CodeSize` | `2026-10-08 11:39:46 / 4470485` → **`2026-10-27 11:53:18 / 4475744`** |
| `source_parity` | 上传后独立 `fn code download`：apiGateway **EXACT_MATCH 1796/1796**；runDecisionEngine **EXACT_MATCH 1799/1799**；包括依赖和配置的完整文件树，0 差异 |
| `apiGateway candidate_zip_sha256` | `7ee0703c12f596c3eebd2e5fb304a6376f80a92ae7cf2df13abccce05f067362` |
| `runDecisionEngine candidate_zip_sha256` | `db33a2ef8f2ec39263707df53ff3df8653587965348f021d5651adf042a74cac` |
| `apiGateway rollback_zip_sha256` | `d2b7929065cd470b302fe89a8e7e5757c6634444eb370d1f3a930f742f2a8d37` |
| `runDecisionEngine rollback_zip_sha256` | `093ca32f3afb5afcf724ce6015f47f42fb2ee080480496ad17728284a3e3ec3b` |
| 配置 | 两函数 Nodejs16.13 / index.main / 256MB；timeout 30s / 120s；环境变量、触发器及上述配置前后逐项相同 |
| 只读 API 验收 | 513310 的 2026-10-01~2026-10-27 历史 13 条，`history.status=OK`；旧数组响应同样 13 条；dashboard pointer revision 14、无 latest fallback |
| 版本分轴 | API 包 V3.6.8 + 本次 SHA；已有正式结果发布 V3.6.7 / 策略族 V3.6.1。未将网关包版本填入旧 run |
| 后续状态 | 主引擎新自然 run 的 manifest/history release、source_commit 和 context hash **PENDING_NEXT_NATURAL_RUN**；未人工调用生产决策 |
| `rollback_used` | **NO**；ZIP 是部署前导出的完整目录重封装，未声称与原云端压缩字节相同或已做回滚演练 |
| evidence | 仓外 `_v3-core-review-20261027/release-ffd2b4f/{DEPLOYMENT_REPORT.md,DEPLOYMENT_REPORT.json,execution/}`；候选 ZIP、逐文件指纹及回滚 ZIP 不公开入库 |

部署前后生产 pointer、runtime/authority 记录逐字一致，作为边界证据保存。观察的 `adminGateway`、`materializeIndicators`、`runGen1ShadowEod` 的代码元数据未变；本行不把三函数观察扩称全环境核验。未部署前端，未合并 master，未做生产资格或 ML 权限升格。

本记录为后续台账提交；它不改变以上已部署源码 SHA。前端独立批次仍须绑定其候选和回滚身份。

---

### D-015 · 2026-10-27 · V3.6.8 前端独立发布

| 字段 | 值 |
|---|---|
| `authorization` | owner 对独立前端请求及完整 SHA 明确回复“批准”；与 D-014 两函数授权分开 |
| `source_repo_sha` | `ddc8f32ba38bf67bbabd6636fbde82022a0b2d30`（部署前工作区干净；相对 D-014 源码仅补充两份文档，前端源码无新增改动） |
| `production_env` / `scope` | `tradingview-etf-d0fa42yy57cbc11b` / 静态托管根目录前端 **67 文件**；无云函数部署 |
| `build` | Node22 / Vite production / `VITE_ENABLE_REWRITE_ENTRY=1`；保持 Rewrite 根入口和 legacy / rewrite 独立入口 |
| `deploy_command` | `tcb hosting deploy web/dist --entry legacy.html,rewrite.html,index.html --verify -e tradingview-etf-d0fa42yy57cbc11b`；先资源后入口；无 prune、无删除、无路由配置更改 |
| `deploy/mod_time` | 三入口 `2026-10-27T05:11:38Z`（上海 **13:11:38**）；CLI exit 0，完成于 `05:11:40.607256Z` |
| `candidate_zip_sha256` | `39680b3fcd8f74369c2ae0de35cb0b768df7ab3fcf428433d290afe79143a27f` |
| `frontend_source_inventory_sha256` | `6c13cf2887e374fbb6350f78af77096f0ae356ee691128027cbd571f9fde7d73`（284 项输入） |
| `source_parity` | 发布后从生产域名独立下载全部 67 文件，逐个原始 SHA256 与批准清单 **EXACT_MATCH 67/67**，0 差异 |
| 托管资源边界 | 原 **2,025 key 全保留**，新增 36 项，总 2,061；候选范围外对象元数据、网站文档/域名配置未变 |
| 浏览器验收 | 生产首页实际取数正常；策略族 V3.6.1 / 已有正式结果发布 V3.6.7 分开显示；513310 历史 47 条，覆盖至 2026-10-26；Legacy 入口正常。平台测试域名访问提示确认后访问，未改变安全配置 |
| `ci` / 前端检查 | Actions #185 四组 Node16/22 × Python3.11/3.12 成功（portable 范围另行披露）；前端 23/23 suite、显式 Rewrite 根入口构建通过 |
| 回滚 ZIP SHA256 | `d391567c11494cff146b08b38cf9bc87aa764461be8d2194798e919dad35c4c2` |
| 回滚覆盖 | 三个发布前入口、递归资源闭包、候选覆盖的已有 key，共 67 文件；捕获时逐个匹配提供方大小及 MD5。不是全部历史孤立资源；新内容指纹资源保留不妨碍恢复旧入口 |
| `rollback_used` | **NO**；无实际回滚演练 |
| evidence | 仓外 `_v3-core-review-20261027/frontend-ddc8f32/{DEPLOYMENT_REPORT.md,DEPLOYMENT_REPORT.json,production-history.png,execution/}`；快照位于相邻 `frontend-ffd2b4f/` |

观察的五个后端函数代码/配置元数据及生产 pointer、runtime/authority 记录部署前后相同。后端部署源码仍为 D-014 的 `ffd2b4f…`，没有因本次前端或台账更新变化。主引擎新 run 的版本元数据继续等待自然运行；未人工触发决策，未更改策略或 ML 权限。

已知后续问题：现存 K 线接口按升序截取最早 N 根，数据库行情并非因此缺失；513310 最新库内交易日 2026-10-27，而展示窗口止于 2024-08-27。本前端批次如实保留过期标记，未声称已修复；另列下一 API 修复批次。

---

### D-016 · 2026-10-27 · K 线最新窗口修复（仅 apiGateway）

| 字段 | 值 |
|---|---|
| `authorization` | owner 对 API 单函数批次及 40 位 SHA 明确回复“批准”；不沿用此前前端授权 |
| `source_repo_sha` | `49e7c765c586bb81dc707849992fa7386b9a663c`，部署前干净提交；沿用 V3.6.8 工程版本，以源码和包指纹区分补丁 |
| `production_env` / `scope` | `tradingview-etf-d0fa42yy57cbc11b` / **apiGateway 一函数** |
| 改动 | `getKline` 按日期降序取最新日线 320 / 周线 260，再逆序返回；保留原 payload、日线 null-close 过滤与错误语义 |
| `deploy_command` | `tcb fn deploy apiGateway --dir dist-functions/apiGateway --config-file cloudbaserc.json --force --install-dependency false -e tradingview-etf-d0fa42yy57cbc11b`，执行一次、exit 0 |
| `ModTime / CodeSize` | `2026-10-27 11:51:44 / 4455096` → **`2026-10-27 13:40:33 / 4455196`** |
| `candidate_zip_sha256` | `0ea5509e8c0021a5159cbfc1acaa4d7df196145c2afe577ba3fbac7b2312b2ae` |
| `source_parity` | 上传后独立下载 **EXACT_MATCH 1796/1796**，每个文件按原始 SHA256 对拍，0 差异；相对部署前仅 `index.js` / `RELEASE_SOURCE.json` 不同 |
| 配置 | Nodejs16.13 / index.main / 30s / 256MB；环境变量、触发器及配置逐项不变 |
| 验证 | 原代码 321 根日线 case 确认失败；修复后本机完整 Node **82/82**，Actions #187 Node16/22 × Python3.11/3.12 四组成功；实际构建包真实行情离线回放通过 |
| 线上日/周线 | 日线 **320 根，2025-07-02~2026-10-27**；周线 **210 根，2023-05-12~2026-10-26**，与最新数据库日期窗口一致、升序；浏览器截至日期为 2026-10-27，标记数据新鲜 |
| 其他只读回归 | 历史 2026-10-01~27 的 13 条、history.status=OK、旧数组兼容；API source 为本补丁，既有正式结果 v3.6.7 / 策略族 v3.6.1；pointer 未变、无 latest fallback |
| 回滚 ZIP SHA256 | `cbe2d5e0ecdbfbb82e4e80beab632363bb942a73ba110e1ed7e1cb8001980389`；本轮重新下载 D-014 线上完整目录后封装，逐项匹配先前已验收的 1,796 文件 |
| `rollback_used` | **NO**；未声称云端原始 ZIP 压缩字节同一或实际回滚演练 |
| evidence | 仓外 `_v3-core-review-20261027/kline-window/{DEPLOYMENT_REPORT.md,DEPLOYMENT_REPORT.json,production-kline.png,execution/}` |

本行解决 D-015 记录的 K 线窗口问题，不改写该行当时事实。其他四个已观察函数的代码/配置元数据、全部前端托管对象及生产 pointer/runtime/authority 记录前后相同。未部署主引擎或前端、未做行情写入、未改策略或 ML 权限、未人工调用生产决策。

主引擎部署源码仍为 D-014 的 `ffd2b4f…`，其新 run 的 release/source/context 元数据继续等待自然运行验收；API 包的新提交不替代生产 run 身份。本条及后续文档提交不改变已部署的 API 源码 SHA。

---

### D-017 · 2026-10-27 · 独立 Node 24 API 探针（无生产切流）

| 字段 | 值 |
|---|---|
| `authorization` | owner 在绑定完整 SHA、包指纹和仅新建/固定只读调用的请求后回复“继续”；按该明确范围执行，不沿用旧批次授权 |
| `wrapper_source_repo_sha` | `17144395c02571f6666e27010c4e9cec9a65cdc3`，部署前干净提交 |
| `base_api_source_repo_sha` | `49e7c765c586bb81dc707849992fa7386b9a663c`；原 API 的 RELEASE_SOURCE.json 保留该身份，新增 RUNTIME_PROBE_SOURCE.json 单独记录 wrapper |
| `production_env` / `scope` | `tradingview-etf-d0fa42yy57cbc11b` / 仅新建 **apiGatewayRuntime24**，Event 类型；不是生产流量入口 |
| `deploy_command` | `tcb fn deploy apiGatewayRuntime24 --dir <approved-candidate> --config-file <private-config> --runtime Nodejs24.11 --install-dependency false -e tradingview-etf-d0fa42yy57cbc11b --json`；无 force/all/path/httpFn，执行一次、exit 0 |
| `AddTime / ModTime / CodeSize` | **2026-10-27 18:11:43 / 2026-10-27 18:11:43 / 4456487**（北京时间）；创建前目标不存在 |
| 配置 | Nodejs24.11 / runtime-probe.main / 30s / 256MB / Event / 依赖安装 FALSE；环境和既有角色与私有批准配置相符，零触发器 |
| `candidate_zip_sha256` | `ce61dfb72521015cf08ca6ca77f686a0fc665865ab293bea6e18b27c68bd6d20` |
| `source_parity` | 创建后独立下载 **EXACT_MATCH 1798/1798**，原始 SHA256 零差异。相对刚重新下载核验的 D-016 API：仅增加 runtime-probe.js、RUNTIME_PROBE_SOURCE.json，替换嵌入 config.json 以清空 triggers/环境值；API/common/SDK 字节不变 |
| 实际云端运行时 | **v24.11.1**；SDK **2.11.0** 完成本批真实鉴权与多集合读取，未升级依赖 |
| 固定只读验收 | 七类用例，8 次调用（含首尾 constants），观察到 2 实例；看板权威与五个 production card、版本身份与正式 API 相同；notFound=404 |
| K 线 / 历史 | 日线 320 根截至 2026-10-27；周线 210 根截至 2026-10-26；payload 与稳定正式 API 前后响应一致，日期与最新库内窗口一致、升序；增强历史 13 条 / OK，旧数组 13 条，均相同 |
| `ci` / 本机 | 部署源码 Actions #190 Node16/22/24 × Python3.11/3.12 六组成功（portable 历史边界保留）；本机完整 Node 84/84、封包 Node22/24 离线回放通过 |
| 生产边界 | 原 11 函数列表代码/配置字段未变；五个重点函数 Runtime/Handler/内存/超时/环境/触发器/角色及代码元数据不变；托管对象和已列出的 HTTP 服务不变；pointer revision 14、runtime 状态不变。无生产决策调用、路由切换、timer 变更或资源删除 |
| 回退 / 清理 | 没有生产路由指向探针；未执行回滚或删除。失败时停止调用并留存诊断；清理为独立明确操作，不删除/重建原生产函数 |
| evidence | 仓外 `_v3-core-review-20261027/runtime24-probe/{DEPLOYMENT_REPORT.json,DEPLOYMENT_REPORT.md,read-verification.json,creation-verification.json,probe-download/}` |

本条仅证明隔离 API 读取在目标运行时通过，不能把固定 case 探针直接接入前端，也不代表全部函数/SDK 写入能力、策略或 ML 权限已获新资格。主引擎新 source 的 manifest/history 仍各 0 条，保留自然运行待验收。正式 API 候选、现有 /apiGateway 事件映射与入口回退须另批准备；本条文档提交不改变已部署 wrapper 或原 API 的源码身份。

---

### D-018 · 2026-10-28 · 盘前发布交易日对齐（仅 runDecisionEngine）

owner 对完整源码 `7627356b9cc0441d52368a96e60105254b19f2aa`、候选包和单函数范围回复“批准”后，执行一次 runDecisionEngine 更新，exit 0。ModTime `2026-10-28 09:44:24`（北京时间），CodeSize `4475917`。

上传后独立下载 **EXACT_MATCH 1799/1799**，原始 SHA256 零差异；相对旧包仅 index.js / RELEASE_SOURCE.json 改变。保留 Nodejs16.13 / index.main / 120s / 256MB，以及环境变量、触发器、角色；其余五个已观察函数的配置和代码元数据未变。托管对象、已列出的 HTTP 服务未变。

候选 ZIP SHA256：`7f88b3fc0c20f76facb3a44e79ff54d9cebf35891340c2c7fef8902a54035358`；回滚 ZIP SHA256：`46300f09ddab2496cc48e6a89975d40a89d86af794fc30e5bc04b1f9d2420441`，未使用回滚、未进行实际回滚演练。本机完整 Node 85/85、源码 Actions #193 六组 CI 通过，portable 的私有历史 NOT_RUN 边界保留。

部署前后 pointer 相同，runtime 记录相同。未人工调用生产决策、未回写历史记录；新源码自然运行验收 **PENDING**。后续核验交易日一致、validation_passed/promoted、history 与 pointer/前台读链一致，不能把包核验当作业务验收。

证据：仓外 `_v3-core-review-20261027/morning-date-fix/{DEPLOYMENT_REPORT.md,DEPLOYMENT_REPORT.json,execution/}`。上传源码身份不随后续文档提交变化；PR 保持 draft、未合并。

## D-018 自然运行验收补记（2026-10-29）

只读复查确认：新补丁源码 `7627356b9cc0441d52368a96e60105254b19f2aa` 已自然运行并正式发布两次：10-28 22:01:08（北京时间）revision 16，10-29 08:00:31 revision 17。两次 manifest 均 COMPLETE / validation_passed=true / reason=ok，history 均 promoted=true、read_after_write_consistent=true，交易日为 2026-10-28。

今早正式 pointer 为 revision 17；五条 decision_date / calc_date、manifest.expected_trade_date 和组合 snapshot_date 全为 2026-10-28，5+1 记录绑定同一 run。原生产域 API 读取同一权威及 source/context，latest_fallback_used=false；513310 当日增强历史为 OK、无缺口，返回同一 run。工程版本 V3.6.8 / 策略族 V3.6.1 分轴不变。

本次夜间及盘前日期修复自然验收 **PASS**；不代表长期持续运行、实际回滚演练或运行时迁移资格全部完成。没有人工调用生产决策、修补历史失败行或强推 pointer。原始证据在仓外 `_v3-core-review-20261027/status-20261029/{live-status.json,active-candidates.json,http-readback.json}`。

---

### D-019 · 2026-10-29 · 独立完整入口 Node 24 API（未切流）

owner 对迁移源码 `c82e5b5c691f5aaf87ab7d3e0a85ff1812c2b423`、包指纹及仅创建/固定只读范围回复“批准”。仅创建 `apiGatewayNode24` 一次、exit 0；AddTime/ModTime **2026-10-29 09:21:49**（北京时间），CodeSize **4455567**。Event / Nodejs24.11 / index.main / 30s / 256MB，零 timer、依赖安装 FALSE，环境和既有角色与批准私有配置一致。

候选 ZIP SHA256 **`86b5e7428bc3aeeebafba8d8ecf801c9ce966709aae075edfba55964fa372485`**。独立下载 **EXACT_MATCH 1797/1797**，原始 SHA256 零差异；相对新鲜核验的 D-016 API 仅 RUNTIME_MIGRATION_SOURCE.json / config.json 不同，API/common/SDK 2.11.0/RELEASE_SOURCE 字节未变，API 实现身份仍为 `49e7c765c586bb81dc707849992fa7386b9a663c`。独立回滚基线 ZIP SHA256 `50b181558d721c49f60f5bb00046d91ed03fce2479e48ed5f0f668850405722e`，未使用回滚、未作实际回滚演练。

14 类固定 GET 全部通过：constants、dashboard、ETF list/detail、日/周 K 线、增强/旧数组 history、portfolio、review、fundamentals、intel、macro、notFound。完整响应与原生产 HTTP API 前后稳定基线一致；仅排除源码中明确逐请求生成的 `ml_shadow.generated_at`（校验 ISO 格式及时间新鲜度），排除路径另存报告，不忽略其他业务字段。看板五个 production card、权威/source/context 保持一致，历史为 OK。三个声明的事件形式一致。共 **18 次成功鉴权调用**（17 次验收含首尾 constants，加一次诊断 constants）。

日线 **320 根，截至 2026-10-29**；周线 **212 根，截至 2026-10-28**。完整 payload、升序及最新数据库窗口匹配；增强历史 1 条 / OK，published_through=2026-10-28，旧数组兼容；notFound 保留 API code404。日线最新日期与正式决策交易日是不同轴，不用盘中 K 线日期改写正式发布身份。

原生 SCF Invoke 通道返回 CAM 鉴权失败（包括同一 API Key 新会话），发生在业务执行前；额外带 Stamp 的诊断被接口拒绝为 UnknownParameter。改用同一环境 API Key 的 CloudBase `functions.invokeFunction` 鉴权通道成功，凭据只在内存/子进程 stdin 中传递，不改 IAM/角色/安全规则/登录存储或云端依赖。上述原生通道失败不算成功调用，不据此归因 Node 24 或 SDK 业务不兼容。此处平台配置为 Nodejs24.11；未修改正式响应来额外暴露 process.version，也不把 D-017 的进程版本采样冒充本函数实测。

原 **12 个函数**列表代码/配置字段未变；六个重点函数的运行时/入口/超时/内存/环境/触发器/角色及代码元数据未变。完整两个域名的路由前后不变，ETF 前端 67 个入口/依赖对象元数据未变。共享托管清单观察到 `kindle/` 目录的并发变化，逐项保留在边界报告；本批没有托管上传，不能宣称全域所有对象不变，也不把这些变化归因于本批。pointer 是否变化=False，runtime 是否变化=False；自然变化不作人工冻结。

工程校验沿用绑定源码的本机 Node24 Stage A 85/85、实际封包 Node22/24 离线回放及 Actions #195 六组成功；CI portable83、两份私有历史回放及15段收据 NOT_RUN 的证明边界保留。额外本机 Python stage 中断不计通过。

**生产 `/apiGateway` 仍指向旧 `apiGateway`，未切流、未新增公共路由。** 本条证明独立完整入口及实际 SDK 鉴权读取；新函数公共 HTTP 映射尚未验证，须待另批路由授权并在原域验收。未更新现有函数、触碰 timer/策略/ML 权限或调用生产决策；未删除资源。

证据：仓外 `_v3-core-review-20261027/runtime24-api/execution/`（授权、独立下载、固定调用、HTTP 对照、原生通道诊断、完整路由和托管边界）。后续文档提交不改变已部署迁移或 API 实现源码身份；PR 保持 draft、未合并。

---

### D-020 · 2026-10-29 · 生产 API 单路由切至 Node 24

owner 已批准干净执行源码 `2342a5612e6f8d8aacb400be07ecb6b8edeac4d7`、目标包和正向/故障回退范围，并在参数修正期间回复“继续”。北京时间 **12:49:50**，仅将静态托管原域 `/apiGateway` 的 SCF 上游从 `apiGateway` 改为 `apiGatewayNode24`，成功请求 exit 0、RequestId `9d72a0da-bb38-4edb-9182-36f56f13195c`。完整两个域名路由比较通过，只有该 UpstreamResourceName 改变；鉴权、安全域、路径透传、重写和限流字段均保持不变。

09:52:44 首次请求误将审阅用语义载荷直接作为原生参数，接口返回 `InvalidParameter: Domain must be object-type`，复读确认未写入。检查已安装官方 CLI 的 routes edit 实现后，将原生参数封装为 `{EnvId, Domain: {Domain, Routes}}`；语义与批准范围不变，随后执行上述成功请求。共一次被拒请求、一次有效路由写入，不把首次失败计为成功或回退。仓内新增 nativePayload 正向/逆向封装及 Node22/24 回归通过，属于事后工具修正，不改已部署函数源码身份。

迁移源码仍为 `c82e5b5c691f5aaf87ab7d3e0a85ff1812c2b423`，API 实现仍为 `49e7c765c586bb81dc707849992fa7386b9a663c`；目标为 Event / Nodejs24.11 / index.main / 30s / 256MB、零 timer。目标 ZIP SHA256 `86b5e7428bc3aeeebafba8d8ecf801c9ce966709aae075edfba55964fa372485`；执行前独立下载旧/新入口 1796/1797 文件与既有清单精确匹配。语义正向/逆向载荷 SHA256 分别为 `336abfd4db2bea86a6bf5e6d3115a06f2e827ec70c51744bb69c548138727748` / `a16fab772cb1c101c39e5b5c2e373f8037a3705d3044e4aad3ebcd74d677d58a`；原生正向载荷文件 SHA256 `ea049161c1b1b5092ac950a21e4c354dbb5e0104ffbcc78e66190120050b0a6c`。授权请求、完整路由与私有配置快照另存仓外。

原域原 URL 的 **14 类 GET 全部 PASS**，共15次公共 GET；旧 API 前后夹读及新 API 身份校验共29次成功鉴权调用。完整稳定 payload、状态、Content-Type/CORS、路径和 query 契约保持一致；仅排除逐请求的 `data.ml_shadow.generated_at`，并验证 ISO 格式和180秒新鲜度。notFound 保持 HTTP200 / API code404。五个正式 card 及 authority/source/context 一致；日线320根截至10-29、周线212根截至10-28，与数据库最新窗口及升序一致；限定10-28的增强历史1条 / OK / 无缺口，旧数组兼容。正式 pointer revision17、交易日10-28；V3.6.8 / V3.6.1 策略族身份不变。

切流后真实浏览器重新加载原域看板，标的513310的历史、320根K线及 Legacy 五票入口通过，截图封存。全部13函数列表代码/配置元数据、七个重点函数完整受控配置及 ETF 前端67对象元数据未变；pointer/runtime 未变。共享托管另有27个 kindle 路径并发变化，已逐项记录，不声称全域托管不变。本批没有函数部署、托管上传、生产决策调用、timer/权限/策略/ML 变更或资源删除。

执行源码本机 Node24 Stage A **86/86**、Actions [#197](https://github.com/iquelee/etf-decision-engine/actions/runs/40802113199) 六组成功；portable84、两份私有历史回放及15段收据 NOT_RUN 的边界保留。候选31文件及冻结23文件指纹未变。旧 API 保留用于限定路由回退；**未使用回退，未进行实际回退演练**。该验收证明只读 API 迁移，不授予生产写链迁移资格。

证据：仓外 `_v3-core-review-20261027/runtime24-cutover/` 的 DEPLOYMENT_REPORT.md 及 execution 下的授权、两次命令、原生载荷、完整路由、public-verification.json、boundary-verification.json、browser-verification.json 和 production-kline.png。准备计划保留 PREPARED_NOT_APPLIED 历史状态，实际生产事实以本条和执行报告为准；后续文档提交不改变本批批准源码或已部署身份。PR保持 draft、未合并。

---

### D-021 · 2026-10-29 · 隔离准入探针创建；固定验证被入口拒绝

owner 在已封存的源码/ZIP/资源/一次调用授权申请之后回复“继续”，据此执行该明确范围。源码为 `8898c0651f0f622bf227b9ebdb357846cfa52121`；候选ZIP SHA256 `01220e79694ccdba67ca59bc904f78c1295533cac2993b3f2c2c41ee3c94ba81`，私有部署配置 SHA256 `eac3bfe2bbfb90b9bf533ca54a6e3f86d3accdcf430fad12d1a7079dfa73ed2b`。

北京时间17:54:25仅创建空集合 `runtime24_admission_probe_20261029`，CreateTable exit0，回读0条；17:55:40仅创建 `writerAdmissionRuntime24`，部署exit0，CodeSize4055916。Event / Nodejs24.11 / index.main /30s/256MB、零timer、零自定义环境变量，沿用封存既有角色。创建后独立下载 **EXACT_MATCH1711/1711**，1703份依赖文件原字节保持SDK2.11.0，无RDE/common生产代码。

17:57:14返回唯一一次固定鉴权调用结果：**FUNCTIONS_EXECUTE_FAIL**。函数确已进入main，但CloudBase鉴权调用通道给事件额外注入空 `tcbContext:{}` / `userInfo:{}`，原严格deepStrictEqual事件校验在SDK初始化之前拒绝。它不是CAM拒绝，也不是数据库CAS失败；当前云端SDK数据库写入/条件更新验证 **NOT_RUN**，没有取得PASS或实际process.version回传。运行时仅依据Nodejs24.11配置，不借用旧探针进程采样。

没有重试。独立只读回查验证集合仍为 **0条**；五个fixture均未写入。失败后保留函数和空集合，无删除、fixture重置、权限调整或生产回退。后续只在本地准备兼容两项空平台元数据的修复；新源码、更新该隔离函数及再一次调用须另行绑定申请，不把原一次调用授权当作无限重跑。

边界核验PASS：原13函数列表代码/配置字段及全部13函数受控完整配置未变；完整两个域名路由不变，ETF前端67对象元数据不变；pointer/runtime未变。函数清单13→14只新增该探针，集合清单32→33只新增该验证集合。共享托管8个kindle路径并发变化另行列档，本批无托管上传，不声称全域不可变。没有生产决策/物化/抓取/后台写函数调用、timer/策略/ML变更或资源清理。

源码本机Node24 Stage A89/89，实际候选入口及真实SDK序列化在Node22/24内存回放通过；Actions [#201](https://github.com/iquelee/etf-decision-engine/actions/runs/40825093867) 六组成功。portable87、两份私有历史回放及15段收据NOT_RUN边界保留。该本地验证遗漏了真实调用通道事件封装；不能用CI成功替代本批失败的云端验证。

证据：仓外 `_v3-core-review-20261027/runtime24-admission-probe-v2/execution/` 下授权、创建结果、独立下载、invocation-result.json、fixture-after-rejected-call.json、invocation-failure-verification.json、boundary-verification.json 和 DEPLOYMENT_REPORT.json。准备请求保留历史状态；本条状态为 **资源创建完成 / 固定验证失败 / SDK云写资格未取得**。PR保持draft、未合并，后续文档或修复提交不改变本条已部署源码身份。

---

### D-022 · 2026-10-29 · 隔离准入入口修复与一次SDK写/CAS验证

owner 对新源码 `5b3da41b2aa13a1031cf452f8eb3eae202e202aa`、ZIP/私有配置及仅更新隔离探针/一次固定调用的封存申请回复“批准”。ZIP SHA256 `f7769f65e361a4a7a5cb27348e94add145fa41272d8e08d9129cbd85ffb16032`，私有配置 SHA256 `223cd527523ccd3c9a461bc4ad7252106d1ed15c2bfdfea9bac29d1509724cd8`。

更新前重新独立下载旧探针 **EXACT_MATCH1711/1711**，确认仍为D-021源码及原配置，集合0条，14函数和完整路由无漂移。只更新现有 `writerAdmissionRuntime24` 一次，exit0；ModTime **2026-10-29 19:17:20**（北京时间）、CodeSize **4056407**。Event/Nodejs24.11/index.main/30s/256MB、原角色、空自定义环境变量与timer保持不变；无新建或清理资源。相对D-021包仅probe.js、SOURCE_IDENTITY.json和修复范围计划JSON三项改变，1703份依赖文件及准入协议/CAS适配器字节不变。

更新后独立下载 **EXACT_MATCH1711/1711**，源码身份和配置通过。19:18:20取得唯一一次固定鉴权调用的 **PASS**；实际回传Node **v24.11.1**，SDK **2.11.0**。事件仍为固定case，只兼容CloudBase观察到的空tcbContext/userInfo，非空元数据及额外业务字段仍拒绝。客户端重试关闭，没有再调用其他业务函数。D-021的失败记录保留，不将两批调用混算为本批重试。

真实云端SDK add/get/条件update完成本批隔离验证：旧快照CAS被拒、同一次函数调用中的8路并发准入只有1个赢家、排空期间拒绝切换、完成后owner/epoch切换正确、active归null且COMPLETE回执保留、旧owner不执行、UNKNOWN与确认丢失保留执行槽。随后通过独立只读通道回查**恰好五个固定主键**，对应状态全部匹配：cas revision2/DRAINING；race revision2/单个RUNNING回执；drain revision5/new/epoch2/空槽；unknown revision3/HOLD/UNKNOWN；ack-lost revision2/占用槽。

本批并发为单次云函数调用内的8个SDK请求，不是多函数实例性能或全场景证明。UNKNOWN和确认丢失是固定代码模拟的异常分支，并非真实网络故障注入。88个数据库请求是本地固定流程回放计数，不声称已对云端请求数作独立测量。该结果只证明本集合/固定用例中的SDK写入、条件更新和协议行为；不等于生产写链迁移、长期回执、外部调用方封闭或真实在途排空验收。

边界PASS：除本批目标外的13个既有函数的完整受控配置及列表代码/配置字段不变；仅该隔离探针代码元数据更新，运行配置保持。函数14→14、集合33→33，名称清单不变；全部域名路由、ETF前端67对象元数据及本次观察的全部托管对象元数据不变；pointer/runtime未变。无生产决策/物化/抓取/后台写函数调用、timer/权限/策略/ML变更、资源创建/删除、fixture重置或回退。

源码本机Node24 Stage A **89/89**，实际修复候选在观测事件封装下的Node22/24离线回放通过；Actions [#202](https://github.com/iquelee/etf-decision-engine/actions/runs/40854167148) 六组成功，portable87、两份私有历史及15段收据NOT_RUN证明边界保留。V368候选content SHA `9969ae7472e6690af962cb6a2fb3e7d5c75a2a1a00d6934b82c440911d845aa1`与冻结23项保持本批既定指纹。

证据：仓外 `_v3-core-review-20261027/runtime24-admission-probe-v3/execution/` 的授权、更新结果、前后独立下载、invocation-verification.json、fixture-verification.json、boundary-verification.json及DEPLOYMENT_REPORT.json。五条fixture保留，不作未经授权清理。生产RDE仍为D-018源码/原运行时，生产API仍为D-020路由；后续文档提交不改变已部署探针源码身份。PR保持draft、未合并。

---

### D-023 · 2026-10-29 · 隔离事务账本与136条持久回执验证

源码 `7380081f5fdcaa92190bda01d19c6f2306f6b586`，ZIP `382e23ba6f0580b1be6e47dc9b7704926049694b3912490fc973c18e931823dc`。用户对精确源码/包/资源/最多29调用申请连续回复“继续”，授权仅限该隔离范围。

北京时间 2026-10-29 23:35:21 新建 writerJournalRuntime24，CodeSize 4062080，Event/Nodejs24.11/index.main/30s/256MB，现有角色、零timer/自定义变量/公开路由，不安装依赖。仅另建 runtime24_journal_probe_20261029，初始独立回读为空。独立下载1713/1713字节精确匹配，1703依赖不变。

29次固定调用均成功，实际 Node v24.11.1 / SDK2.11.0 / database1.4.1。8个客户端重叠调用具有8个唯一requestId和8个独立加载实例标记，1个准入；其余7个均 STALE_REVISION。完成、owner/epoch切换、去重、136条durable回执、UNKNOWN槽及最终审计通过。

独立只读查询279个固定主键：137 COMPLETE+1 UNKNOWN，双索引逐个一致，durable控制revision273/空槽，race revision5/new/epoch2/空槽，unknown revision3/HOLD/保留槽。最早 durable:0 在136次完成后仍拒绝，未使用TTL/删除/缓存驱逐。

边界PASS：其他14个既有函数完整受控配置及列表代码/配置不变（含D-022旧探针）；函数14→15仅新增本探针，集合33→34仅新增隔离集合。全部域路由、ETF67及观察的全部托管元数据、pointer/runtime不变；无生产写函数调用、IAM/timer/策略/ML改动、删除/重置或回退。

限制：此次没有触发底层事务写冲突，不能把7次旧revision拒绝当成DATABASE_TRANSACTION_CONFLICT实证。UNKNOWN仅为模拟handler异常；实际网络故障未注入。生产准入接线、真实入口/延迟重试/排空、门面时限、生产迁移及Node24自然验收仍未完成。下一步补强制共同快照事务冲突/回滚用例，须新源码/包/更新范围绑定。

证据位于 execution/ 下的授权、创建结果、独立下载、22个调用阶段收据（共29调用）、race-platform-verification、fixture-verification、boundary-verification 和 DEPLOYMENT_REPORT.json。全部fixture保留，不进行未经授权清理。准备请求的待批准标签保留历史原样，实际执行以本报告为准。

---

### D-024 · 2026-10-30 · 共同快照事务冲突与三文档回滚补测

owner明确回复“批准”，仅覆盖源码 `85bc24e7762105fb44db9250b653252314c1a2e3`、ZIP `42957f01544b5da8af28c318c828c739a40a86a9218146b2438a62815328c646`、私有配置 `1c3a6e7a983ffc5686934aaa04453cadb094de97f73bf440c56090fea477e105`，更新既有隔离探针一次和固定调用一次；未授权生产切换。

北京时间2026-10-30 07:35:14仅更新 writerJournalRuntime24，CodeSize4062434。更新前后各独立下载1713/1713字节精确匹配，原Event/Nodejs24.11/index.main/30s/256MB/角色/零timer/自定义变量配置保持。与D-023相比，仅probe.js、SOURCE_IDENTITY.json和隔离计划JSON换名/内容变化，1703依赖及四个准入/适配模块不变。

唯一一次固定调用PASS，实际Node v24.11.1、SDK2.11.0、database1.4.1。两个原生手动事务都先读control revision1及空索引，事务A提交control+双RUNNING回执后，事务B用原快照写明确返回 DATABASE_TRANSACTION_CONFLICT，未提交B。随后forced回执完成，control revision3/空槽；另一个事务暂存control+rolled-back双索引后显式rollback，原control保持revision3，forced双索引保持COMPLETE，rolled-back双索引不存在。

独立只读回查共282主键，仅新增指定scope的3主键；原279主键的原始内容全部不变，两份应回滚的主键不存在。边界PASS：其他14个函数完整受控配置及列表代码/配置不变；目标运行配置保持，仅代码更新；函数15→15、集合34→34且名称清单一致。全部路由、ETF67及全部已观察托管元数据、pointer/runtime不变，无生产写函数调用、IAM/timer/策略/ML变更、新建/删除/重置资源或回退。

本批补齐D-023未触发的共同快照数据库写冲突和真实显式回滚；不计真实网络故障注入、多实例性能或生产写链迁移完成。D-023的8独立实例准入和136条回执证明继续独立保留，不能把不同批次混成一个无边界的全场景资格。

执行源码本机完整Stage A91/91、Node22/24真实SDK内存传输及实际候选main通过；Actions #207六组成功：https://github.com/iquelee/etf-decision-engine/actions/runs/40905316365 。原31文件候选content与冻结23项不变。证据位于仓外runtime24-journal-conflict-v1/execution/，包含批准、前后下载、一次调用、独立fixture/边界与DEPLOYMENT_REPORT.json；282文档保留，不作清理。准备请求/计划中的待批准和未部署标签保留历史封存原样。

下一步是生产入口身份、门面返回/时限、旧/新共同准入和真实排空的可审核接线候选。生产RDE仍为D-018/Node16，尚无Node24生产自然运行验收；目标保持进行中。

---

### D-025 · 2026-11-02 · 隔离入口资源创建，异步配置被拒后停止

owner回复“批准上述精确范围”，绑定源码`9ad435620057efa8d0c409c7848e70c77ba9b08c`、申请SHA256 `572b913bc7b53c07ba54bfa391b978d44e9a26e819f062bf5cee7b841eb5d1f4`、facade ZIP `a33b649134086416eebd80cec2a9e227bda02e00d314d780ef8c980dfbd91a66`、worker ZIP `5d10bca8ea5e7d65683a9c491aaf8ac2cbd00192c836a0d1469fdfdaca8ea2e6`、私有部署配置`7643e06713cc5b002c787ad8763ecb6e3953fb14923dd5d00b89d9d8be501b08`及异步配置体`ddc28e6949d375613d34446de90c593a00e10576be5205b01eeed688038c4d9e`。

初次只读预检因管理凭据invalid token停止，没有云写；恢复现有账号设备登录后，新鲜15函数/34集合与原15完整受控配置通过，新资源名不存在。仅新建空集合`runtime24_journal_probe_entry_20261102`，以及`writerEntryFacade24`（Add/ModTime北京时间14:26:31，CodeSize4067502，150s）和`writerEntryWorker24`（14:27:00，CodeSize4067507，120s）。均Event/Nodejs24.11/index.main/256MB，复用已批准角色，空自定义环境变量、无timer和公开路由。两包独立下载分别EXACT_MATCH1714/1714，1703份依赖原字节匹配。未调用main，不声称实际process.version已验证。

唯一一次新facade异步配置请求被拒：`InvalidParameterValue.AsyncTriggerConfig`。按范围立即停止，没有提交worker异步配置、没有prepare/timer/audit/worker调用、没有重试或资源清理。独立回读两新函数均保持默认MsgTTL21600/default RetryNum2+60s/432 RetryNum-1+60s，新集合0条、两新函数触发器为空。原申请希望的TTL600及432零重试未生效；不能在默认配置下继续原定自然Timer验证。

本批发现：读回ErrorCode/RetryInterval被误用于写请求，官方RetryConfig写入类型仅声明RetryNum，服务端未指出具体无效字段；原本地回读检查也应解包`data.AsyncTriggerConfig`。只能先修复离线契约并重新明确配置范围，不能把本批批准用于失败后试发不同参数。

边界PASS：原15函数配置/代码元数据不变，函数15→17、集合34→35且仅上述新增；D-023/D-024旧282条journal原始内容全部不变，完整路由、已观察托管元数据、生产pointer/runtime不变。本批函数调用0、timer创建0，无生产调用、IAM/资源权限、策略或ML修改，无删除/重置/应急CLOSE。

资格**NOT_QUALIFIED**：真实Timer事件身份、原生重试及真实115秒转发均NOT_RUN；本地93/93、Actions #210六组成功和内存115秒模型不替代这些证据。生产主要写函数仍Node16，目标未完成。所有新旧资源/记录保留。仓外证据`runtime24-entry-proof-v1/execution/DEPLOYMENT_REPORT.json`及授权、封包、独立下载、配置拒绝和边界记录；详见[实际结果](V368_WRITER_ENTRY_CLOUD_PROOF.md)。

---

### D-026 · 2026-11-02 · 既有隔离函数配置通过，真实长转发失败，迟到完成后HOLD

owner对配置源码`ff0f7205d23870278fc06cc33d21d0deeadcd5e2`、完整申请SHA256 `3910477dc47eb121649bfa8411beec1372b8bf70bdb3e57c5ef9b745ee6ae851`和配置请求体`107ec78cedf41c1c84a4f5a375c551f2f7447dfb0f02f99962831c46da5244a7`回复“批准上述精确范围”。申请明确区别D-025：仅使用公开RetryNum写入字段，接受432/系统错误重试到TTL，名义6次调用不是平台总调用硬上限。无代码更新，两个函数仍是D-025源码`9ad435620057efa8d0c409c7848e70c77ba9b08c`与原两包SHA；批准前及执行前独立下载两包均EXACT_MATCH1714/1714。

只对既有writerEntryFacade24、writerEntryWorker24各提交一次配置，两次成功，独立回读TTL600、default RetryNum1/0、432 RetryNum-1、间隔60秒。函数/集合不重建，角色/运行时/150秒及120秒预算/依赖不变。连接器提供已登录环境/集合/路由读和SCF配置更新，CLI提供函数下载与原始EJSON读，未重复登录、改IAM或资源权限。

prepare唯一一次于北京时间14:52:50返回PREPARED，实际Node v24.11.1。14:53:10只新建一次writerEntryOnce20261102，固定cron `0 56 14 2 11 ? 2026`；14:56:00真实Timer事件Time匹配准备发生时刻，而非创建时刻。这是单次发生身份的证据，不证明重试稳定性。

原生timer请求c292098d-ed8d-4105-8f6d-06284cf793b9总耗时67332ms，14:57:09.892以平台status200/retCode0返回业务STOPPED/FIRST_RESULT_NOT_CONFIRMED；attempt-0为FAILED/WRITER_EXECUTION_UNKNOWN。worker请求37eba246-345b-4cf5-b9bf-b292af11fa63继续执行，14:58:02.766以COMPLETE成功，原生总耗时117909ms，业务标记等待115006ms，Node v24.11.1/SDK2.11.0。**当前显式135秒SDK转发端到端失败**；由于底层异常被折叠为UNKNOWN，没有证据确定具体HTTP错误或统一60秒上限，不作此类归因。

14:58:23发起唯一一次仅新timer的CLOSE，原生完整回读Enable0。按规则不重提、不fallback、不reset/delete，不再调用prepare/audit/worker，未执行“首笔完整返回后主动抛错”及其预期平台重试。只读观察超过15:06 TTL，最终日志只有prepare1+timer1+worker1，共3个执行请求；原生重试身份与去重NOT_RUN。

独立最终6主键全部核对：schedule、FAILED attempt-0、一个business、control、双COMPLETE索引，无attempt-1。control revision4/new/epoch1/HOLD/active=null/receipts=[]。首次结果未知时槽被保留，真实迟到完成清槽但不重开HOLD；这一安全行为通过，不等于长转发或生产迁移资格。

边界为**PASS_SCOPED_WITH_SHARED_HOSTING_CHANGES**：原15函数受控配置/代码元数据不变，两隔离函数前后独立下载各1714文件一致，17函数/35集合名称不变，旧282条原始EJSON内容全部不变，完整路由/ETF67资源元数据/生产pointer/runtime不变。全托管2062对象中仅8个kindle/路径并发变化，本批无托管写入，外部操作者未确认；不能声称全托管不变。CLI简化Trigger遗漏CustomArgument/Enable导致边界脚本KeyError，独立原生SCF完整回读已核对同一timer名称/Message/cron/Enable0，未伪造缺失投影字段。

本批**NOT_QUALIFIED**。源提交本地94/94、Actions #212六组成功仅证明对应本地门禁，不替代本批失败的云端长转发。按既定备选路线准备全调用方切换，保留120秒业务契约、原包common边界、共同准入、稳定身份与旧入口/6小时队列封闭要求；不为凑通过缩短业务时限。生产主要写函数仍Node16，无生产写链自然运行验收。所有新旧资源和6+282记录保留。证据：仓外`runtime24-entry-async-v1/execution/DEPLOYMENT_REPORT.json`、原生日志、前后下载、6主键、配置与timer回读、TTL后观测和托管差异归档；详见[实际结果与后续路线](V368_WRITER_ENTRY_CLOUD_PROOF.md)。


---

### D-027 · 2026-11-28 · V3 Core 前后台 UI 静态发布

| 字段 | 值 |
| --- | --- |
| 授权 | Owner 在完整源码 SHA、候选 ZIP SHA256 及静态托管范围给出后回复「批准上述精确范围」。 |
| 源码 | `551941cc59f79b8ce1cae4036c2e54a48a4e40dc`，干净 Git archive，Node 22.12.0，Rewrite 根入口。 |
| 环境 | `tradingview-etf-d0fa42yy57cbc11b` 静态托管根目录。 |
| 候选 | `f368b11b6d70b94554a5576751dc0cd62ad7403d5f6e863f7b54238695f8dcc4`，52 个文件。 |
| 回退 | `515aa6533ae3c5c63d703a47aa0bdb8e83924d860e2f962f104fc05ecf4c199c`，68 个回退基线文件。本次未执行回退。 |
| 执行 | 新增 46 个哈希资源，核验资源后依次更新 `legacy.html`、`rewrite.html`、`index.html`，根入口切换于北京时间 2026-11-28 00:26:00。 |
| 验收 | 52/52 线上字节匹配。公开页面、复盘登录守卫、旧链接跳转通过。后台鉴权内页采用本地数据验收。 |
| 边界 | 托管对象从 2100 增至 2146，恰好新增 46 项、修改三个入口、删除 0。33 个云函数的身份、运行时与修改时间一致，托管站点配置一致。 |
| 证据 | 仓外 `_v3-core-review-20261027/frontend-551941c-20261128/DEPLOYMENT_REPORT.md` 及批准、写入、独立对拍与浏览器回执。 |

本批前台和后台只展示 V3 Core 正式决策。正式发布结果核对为工程发布 V3.6.8、正式策略 V3.6.1，已发布交易日 2026-11-27，修订号 51。


---

### D-028 · 2026-11-28 · 标的页五只 ETF 切换修复

| 字段 | 值 |
| --- | --- |
| 授权与源码 | Owner 对本批精确范围回复「批准」。源码 `2ac4a53ef7ffab0876f85505015853925470b762`，干净 Git archive，Node 22.12.0。 |
| 发布候选 | `259225a352a415bbbd1f336ce8d0905164a372707e45da5db076447ef6c713e3`，54 个文件。 |
| 回退包 | `f368b11b6d70b94554a5576751dc0cd62ad7403d5f6e863f7b54238695f8dcc4`，52 个文件。 |
| 实际托管变化 | 新增 14 个指纹资源，更新 `rewrite.html` 与 `index.html`，删除 0。根入口于北京时间 2026-11-28 08:26:07 核验。 |
| 验收 | 原域 54/54 文件逐字节匹配。五只正式 ETF 切换、旧看盘深链接和移动端通过。 |
| 证据 | 仓外 `_v3-core-review-20261027/frontend-etf-navigation-2ac4a53/DEPLOYMENT_REPORT.md` 及附带核验记录。 |

---

### D-029 · 2026-11-28 · V3 Core 账户估值自动化

| 字段 | 值 |
| --- | --- |
| 授权与源码 | Owner 对完整源码和封存范围回复「批准」。源码 `75deed7fa50f60d48ab98c570a2b08be85331d96`，发布申请 SHA256 `824da562a1c350c8eb05f40a045d33f0261a183d724c7e847e0ed159c404d352`。 |
| 前台网关 | `apiGatewayNode24` 仅更新代码。线上 ZIP SHA256 `cfa99cd9606e188ce4e4618f3cf5c10db8af7b48f9eac9b22ae565a09f1b8a44`，原包和配置均独立核对，候选文件 1798/1798 匹配。 |
| 后台网关 | `adminGatewayNode24` 仅更新代码。线上 ZIP SHA256 `be2a936067a518b2990f12a4561c3c21262971fc808186b8dc552d452fc3dbd8`，候选文件 1825/1825 匹配。匿名读请求仍通过鉴权返回 401。 |
| 静态托管 | 新增 27 个指纹资源，依次更新 `legacy.html`、`rewrite.html`、`index.html`，删除 0 个对象。北京时间 14:59:44 根入口上传完成，生产域 54/54 文件和根入口均匹配。 |
| 账户验收 | 独立回放 17 笔成交。生产首页与组合接口的现金、持仓市值、总资产和持仓浮盈均匹配对账结果。后台账户估值为只读，成交录入入口可见。后台浏览器使用成交列表展示夹具，云端提交成交 0 次。 |
| 写入恢复 | 北京时间 14:52:59 后台维护门进入 CLOSED/revision 5，18:11:52 恢复 OPEN/revision 6。恢复后两个既有网关均为 Active，后台控制记录为 ACTIVE/owner=new。 |
| 证据 | 仓外 `_v3-core-review-20261027/portfolio-account-75deed7/DEPLOYMENT_RESULT.json` 及同目录申请、代码回读、账户对账和浏览器记录。 |

---

### D-030 · 2026-11-29 · V3 Core 持仓执行与后台状态修正

| 字段 | 值 |
| --- | --- |
| 授权与源码 | Owner 确认修正后的封存发布范围。源码 `e004bdb7a4b249a1fa281ef9b1fea908f5e17911`，申请 SHA256 `9fb3af7922cdafbc0b548cae3437eeae477cee015fd93597923e0efd6d07706d`。 |
| 首次回退 | 初次前端封包遗漏网关路径，浏览器验收出现 HTTP 404。两个网关和三个静态入口按原包恢复，后台于北京时间 09:09:37 恢复 OPEN／8。 |
| 前台网关 | `apiGatewayNode24` 仅更新代码。线上 ZIP SHA256 `bb4f7bc76b43caca8abd170cd79b3bc3eea0733e6e1bd1de969403ce65dee7e1`，文件 1799/1799 匹配。 |
| 后台网关 | `adminGatewayNode24` 仅更新代码。线上 ZIP SHA256 `d95420cca5f23ed46031970cb4733a1de09c8fa264b3419ead132c315b45339f`，文件 1826/1826 匹配。风险和参数的匿名读请求均通过鉴权返回 401。 |
| 静态托管 | 修正包 SHA256 `b09ccced5958574eef9672b67acb78a170ba5643a0315b03eb778f3889a0682f`。新增 31 个指纹资源，依次切换 `legacy.html`、`rewrite.html`、`index.html`。55/55 个文件及根入口逐字节匹配，删除 0 个对象。 |
| 验收 | 生产公开接口读回 5 个标的。513310 和 159582 确认空仓，当前执行均为 WAIT、调整量为 0。正式策略 V3.6.1，正式批次 2026-11-27 修订 51。桌面与移动端使用线上只读接口核验，后台风险、参数和操作记录使用浏览器读夹具核验。 |
| 写入恢复 | 后台维护门于北京时间 09:36:19 进入 CLOSED／9，09:38:24 恢复 OPEN／10。验收期间提交业务写入 0 次。 |
| 证据 | 仓外 `_v3-core-review-20261027/account-admin-e004bdb-gateway-paths/DEPLOYMENT_RESULT.json` 及同目录申请、代码回读、浏览器报告。 |


---

### D-031 · 2026-11-29 · V3 Core 数据状态与后台入口优化

| 字段 | 值 |
| --- | --- |
| 授权与源码 | Owner 确认源码 `c1b06a545e99b9b97be19c6c49df1c7c6321fe4c` 与首次申请，并再次确认三个入口的续发。首次申请 SHA256 `7fb7e57cdd0c2be0b2ba3cb990137c5e7dcf2dd83695a40dccbbdec1d1c3d175`，补充申请 SHA256 `944a3bd07d3f89eaef12919f57ca174c88fa2b1fde159fd586f20e08e86ae5de`。 |
| 候选与回退 | Node 22.12.0 从 Git archive 构建。候选 ZIP SHA256 `10f9d7eadeaaff6a60900c2004c00b26c97d89e59ef620ae819f0cd5998a9925`，三入口回退 ZIP SHA256 `1f44f65c8f8b134dd8065247be435feada86e74a05bf67e1efa129b6e8b5207a`。 |
| 首次执行 | 新增 35 个指纹资源，切换三个入口并对拍。浏览器检查未处理 CloudBase 测试域名访问提示，验收超时。三个入口逆序恢复并复核，已经上传的资源保留。 |
| 续发 | 修正验收流程后复用 35 个资源，依次切换 `legacy.html`、`rewrite.html`、`index.html`，北京时间 16:22:30 完成根入口上传，续发未回退。 |
| 生产验收 | 原域 53/53 个候选文件及根入口逐字节匹配。移动端全局、五只标的、情报、复盘与后台登录守卫通过。登录后的五个表单用封存候选和本地样例验证。 |
| 边界 | 续发前后均为 2,290 个托管对象，恰好三个入口变化。托管配置及 33 个云函数身份、运行时、修改时间和状态一致。生产浏览器仅发出读请求。 |
| 正式批次 | 工程发布 v3.6.8，正式策略 v3.6.1，交易日 2026-11-27，修订 51。 |
| 证据 | 仓外 `_v3-core-review-20261027/frontend-data-states-c1b06a5-20261129/CONTINUATION_RESULT.json` 及同目录授权、首次回退、续发对拍、对象清单和生产浏览器回执。 |

---

### D-032 · 2026-11-30 · V3 Core 账户仓位读写修复

| 字段 | 值 |
| --- | --- |
| 授权与源码 | Owner 批准发布、维护和五条仓位修复，随后确认续发。源码 `9b433f6c66e3b0624cd0e49cd330fe67272348ed`，原申请 SHA256 `9202f1fb1ca490b73bfbf21be75736061043238f3b66048e238a6a9d796f1357`，补充申请 SHA256 `5e23f94fd526ca0e27b5b909dee264e6ce828c6344a083077305cf559ef39a88`。 |
| 首次停止 | 后台维护门更新响应缺少执行器假设的 `data` 层。首次执行在更新函数代码和仓位前停止，独立回读确认已恢复 OPEN／12。 |
| 续发 | 复用已暂存的三个 ZIP，新增上传 0 次。北京时间 09:51:44 回读 CLOSED／13，等待在途写入结束。依次更新 `runDecisionEngineNode24`、`adminGatewayNode24`、`apiGatewayNode24` 的代码。线上下载后分别对拍 1,815、1,826、1,799 个文件，三个函数配置指纹与基线一致。 |
| 仓位修复 | 回放 17 笔成交并逐条按原值校正。515880、513310、159582、518880 确认空仓，实际份额及各仓位均为 0。159570 保留 1,400 份、实际仓位 1.9%，恢复账本可核对的持仓均价，核心仓和交易仓拆分待确认。决策引擎今后仅回写建议仓位及慢变量，实际仓位由账户登记和成交维护。 |
| 生产验收 | 公开全局、组合、标的列表及五个详情接口一致。390 像素视口复核四只空仓显示和 159570 的持仓与待确认拆分，浏览器生产 POST 为 0。后台受保护读请求返回 401。北京时间 09:53:47 回读 OPEN／14。 |
| 正式批次 | 正式策略 v3.6.1，交易日 2026-11-27，修订 52，状态 COMPLETE。该批次由北京时间 08:00 的定时运行产生，早于本次发布。 |
| 边界与证据 | 核对 33 个函数和 4 条路由，30 个函数与基线一致。静态首页指纹一致。成交记录、定时器、运行配置及 Gen-1／Gen-2 无变更，手动业务调用 0 次。证据位于仓外 `_v3-core-review-20261027/account-position-integrity-20261129/`，以 `CONTINUATION_RESULT.json`、`PRODUCTION_VERIFICATION.json` 和 `PRODUCTION_BROWSER_HOLDINGS.json` 为入口。 |

---

### D-033 · 2026-11-30 · V3 Core 展示修复与 DeepSeek 调用去重

| 字段 | 值 |
| --- | --- |
| 源码和批准 | 发布源码 `26026236fc9b78b8dcd44d84a530999db32b4706`，其中前端变更提交 `f65cd0d38f08aa1b7adc34ad17b24b443a24095a`。原函数申请 SHA256 `34d93cd679c064d03f072d0dcabcb3476e9035b89da825328eb187757c685c06`。Owner 对续发申请 `ae49a8cdec2ec5e4fd9f8ba8cfdb54534313c14dae8265769ae90ad36d5ecaeb` 回复「批准续发」。 |
| 抽取恢复 | 11 月 29 日 16:05 的抽取在 180 秒超时，控制、请求及令牌索引继续占用。11 月 30 日 11:40:13 回读控制为 ACTIVE／624。原记录留存于不可变处置审计，结果标为 NOT_ASSERTED，原调用重放 0 次。12:05 和 14:35 的自然抽取按原版完成。 |
| 首次回退 | 初次切换通过文件回读，发布脚本将同期 9 个 Kindle 页面更新纳入全站清单校验并触发回退。两个函数和两个入口均独立回读确认恢复原版。续发改核对本次 V3 资源。 |
| 函数 | 复用暂存的两个 ZIP。北京时间 15:10:10 更新 `fetchFundamentalNewsNode24`，独立下载文件 1,749 个。15:10:18 更新 `extractFundamentalNode24`，独立下载文件 1,748 个。两个文件清单逐字节匹配，配置指纹及定时器与基线一致。 |
| 静态托管 | 候选 ZIP SHA256 `4ec9fe4c80da1c354b6e0eb66416e1d16a977b009bf8e1ae36a12cc73888914b`。复用 16 个暂存资源，依次切换 `rewrite.html` 和 `index.html`。15:10:38 完成 26 个候选文件、根入口、既有 V3 资源及 API 回读。移动端和桌面通过全局、标的、复盘及登录守卫验收，登录后复盘使用本地会话夹具。 |
| 自然运行 | 15:30 新闻采集完成，ClinicalTrials.gov 有 1 项连接超时。15:35 抽取成功，读取 20 条新闻并生成 9 条提取结果，耗时 60.647 秒。首轮共 30 次 DeepSeek 调用，包含 26 次财报和 4 次新闻。提供方返回模型 `deepseek-flash`，26 条财报复用记录已独立回读确认。首轮为缓存建立基线，实际节省额待后续样本。 |
| 边界与证据 | 正式策略 v3.6.1，交易日 2026-11-27，修订 52。续发仅更新两个 Core 函数和两个静态入口，人工业务调用和数据库直写均为 0。Gen-1／Gen-2 未涉及。证据位于仓外 `_v3-core-review-20261027/deepseek-dedup-20261130/`，以 `RETRY_LIVE_RESULT.json`、`COMBINED_PRODUCTION_BROWSER.json`、`COMBINED_NATURAL_RESULT.json` 和 `COMBINED_USAGE_READBACK.json` 为入口。 |

---

### D-034 · 2026-12-01 · V3 Core 成交自动分仓与执行建议展示

| 字段 | 值 |
| --- | --- |
| 源码与批准 | 发布源码 `a4ae9666899f16a1fd331fba958d9fae78b2c292`。原申请 SHA256 `99ef187829d0cd70dd68ca096a0b894eaeee3c2dc9c07566bf5dc416313e46dd`，补充申请 SHA256 `d3104c3a5ff9d6748b91d02e6b8802799cb05b5261a2fd79bc0168b9f2b825ab`。Owner 分别确认两次范围。 |
| 函数 | 北京时间 09:30 更新 `runDecisionEngineNode24`、`apiGatewayNode24` 和 `adminGatewayNode24` 的代码。独立下载 ZIP 与封存包逐字节一致，分别包含 1,815、1,799 和 1,826 个文件。配置、触发器、路由及其他函数与基线一致。 |
| 首次回退 | 首次构建遗漏 `VITE_API_BASE` 和 `VITE_ADMIN_BASE`，切换后浏览器请求返回 404。09:33 恢复两个网页入口与 159570 原分仓字段，保留已核验的函数代码及阶段性上传的静态资源。 |
| 续发 | 用同一源码和生产网关路径重新构建，候选 ZIP SHA256 `c238233b9a2b589f6f055721aa9eedc21b3603885453b043c9c08063d2b04c08`。切换前在 390 和 1536 像素视口以候选静态文件连接生产只读接口，核对数据加载。新增 16 个指纹资源，切换 `rewrite.html`、`index.html`。24 个依赖资源、两个入口及根入口逐字节通过核验。 |
| 分仓与验收 | 09:40:19 后台写入口进入 CLOSED／17。仅回填 159570 可由成交记录复算的分仓字段，持仓总量、成交记录和其他标的仓位通过独立回读。真实生产页面通过全局、标的详情与复盘登录守卫检查，后台匿名请求仍返回 401。09:40:52 回读 OPEN／18。 |
| 正式批次 | 交易日 2026-11-30，批次修订 54，状态 COMPLETE。正式策略 v3.6.1，工程版本 v3.6.8。159570 当前执行状态为 `POSITION_SPLIT_CHANGED`，等待新正式批次绑定新分仓。历史决策留存。新代码首轮自然发布仍待验收。 |
| 边界与证据 | 手动业务调用 0 次，Gen-1／Gen-2 无变更。证据位于仓外 `_v3-core-review-20261027/auto-split-release-20261130/`，以 `BROWSER_RECOVERY_VERIFIED.json`、`CORRECTED_LIVE_VERIFIED.json`、`CORRECTED_BROWSER_LIVE.json` 和 `CORRECTED_POST_RELEASE_READBACK.json` 为入口。 |


---

### D-035 · 2026-12-01 · V3 Core 独立验收整改发布

| 字段 | 值 |
| --- | --- |
| 源码和授权 | Owner 对修正后的精确范围回复「批准」。源码 `43117586975520d3070d1a6f844bf8466092163a`，申请 SHA256 `f82f53679a955dcb85afef037867f29f37afdf6ece3368a7432a8cb0680c663f`。发布前实测东财可能返回超过请求数量的日线，已按交易日期过滤和排序后截取约定窗口。 |
| 函数 | `adminGatewayNode24`、`fetchDailyDataNode24`、`materializeIndicatorsNode24`、`runDecisionEngineNode24`、`fetchFundamentalNewsNode24`、`extractFundamentalNode24`、`apiGatewayNode24` 各更新一次代码。发布后独立下载七个函数，包内文件和配置均与封存范围相符。 |
| 静态托管 | 候选 ZIP SHA256 `3158e21b3a529804638348cef9b93b4930e695b13786c5653c7eb9efff3da618`。上传 34 个新资源，更新 `legacy.html`、`rewrite.html`、`index.html`。50 个依赖资源、三个入口和根路径的实际响应均逐字节匹配。 |
| 维护恢复 | 北京时间 13:10:59 回读后台写入门 CLOSED／19，13:12:31 回读 OPEN／20。无回退，人工业务调用 0 次。33 个函数的清单、4 条路由和静态托管配置通过边界核对。 |
| 账号和页面 | 8 个账户及复盘的匿名读入口返回 HTTP 401，带 `no-store`。6 个公开接口通过账户字段检查，独立回读五只 ETF 的公开详情。生产移动端和桌面验证全局、标的页面和复盘登录守卫。 |
| 正式批次 | 当前权威指针仍为 2026-11-30 正式批次 r54，状态 COMPLETE。正式策略 V3.6.1、工程版本 V3.6.8、影子策略 V3.8 沿用现有职责。生产真实登录、首个新代码自然批次及新归档仍待复验。交易日历有效期为 2026-12-31。 |
| 证据 | 仓外 `_v3-core-review-20261027/acceptance-remediation-20261201/`，以 `REMEDIATION_PRODUCTION_VERIFIED.json`、`REMEDIATION_INDEPENDENT_READBACK.json` 和两份维护门回执为入口。 |


---

### D-036 · 2026-12-02 · V3 Core 当晚定稿日线补采

| 字段 | 值 |
| --- | --- |
| 源码和授权 | Owner 对源码 `1162ce072aaf11244afe9577e64ecafa95785781` 的发布范围回复「确认上线」。候选清单 SHA256 `beed981fc1db97f269cb9b244f06197b6b7631d47803be026d6dfc55eb223769`。 |
| 云函数 | 北京时间 10:15:14 更新 `fetchDailyDataNode24` 代码。独立下载与候选 ZIP 逐字节一致，SHA256 为 `d1412bbfae1ca6316da93214174a6e5afb5d5873a857c91729418fbd661057bc`。早间短重试和回退包基线 SHA256 为 `4616a5d3883d0a82ca823b9b920c2d801b39400ae464aa286c4fbcecb61d3c32`。 |
| 定时器 | 北京时间 10:17:59 通过 SCF 单触发器创建接口新增 `dailyFetch-retry`，工作日北京时间 22:10、22:40。CloudBase 和 SCF 回读两条定时配置，原 `dailyFetch-2200` 的表达式、启用状态和修改时间均一致。 |
| 边界 | 32 个其他函数与发布预检一致。目标运行配置、写入控制和正式批次指针通过对比。发布时正式指针仍为 2026-11-30 的 r54。人工业务调用 0 次。 |
| 回归与待验收 | 151 个测试文件、冻结校验、密钥扫描均通过。待自然采集确认新日线和正式批次，待真实缺口验证补采路径。 |
| 证据 | 仓外 `_v3-core-review-20261027/daily-recovery-20261202/`，以 `CANDIDATE.json`、`LIVE_CODE_VERIFIED.json`、`PRODUCTION_VERIFIED.json` 为入口。 |
