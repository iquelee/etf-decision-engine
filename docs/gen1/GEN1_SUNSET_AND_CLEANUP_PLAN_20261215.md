# Gen-1 试运行有序退场与治理清理方案

- **日期**：2026-12-15
- **分支**：`feat/gen1-pilot-sunset-prep`（基于 `origin/master` `1675631`）
- **适用对象**：线上试运行批次 `gen1-formal-pilot-20261201`（模型 `HVT-A-ET-20260830`）及仓库 Gen-1 冗余治理面
- **状态**：Phase 1 已于 `2026-12-15` 执行并生效（`param_config`：`gen1_authority = "OFF"`、`ml_shadow_observe = false`、`ml_advisory_enabled = false`、`ml_fast_path_enabled = false`、`config_version = "2026-12-15-gen1-pilot-sunset"`），并在 `2026-12-15 22:01:21` 与 `2026-12-16 08:00:44`（+08:00）两个自然调度窗验收通过；**请勿重复执行 `--apply`**。Phase 2 已于 `2026-12-17` 经用户授权执行：移除 `runGen1ShadowEod` 定时触发器 `gen1-eod-weekdays-2220`（云函数与历史集合保留）。Phase 3 清理路线图见 §4。

---

## 1. 退场依据与第一性原理实证摘要

基于 2026-12-15 对生产与仓库的只读全链审计及独立离线对照实验（`D:\AI-Projects\Codex\etf-decision-engine\_gen1_v2_research_20261215\REPORT.md`）：

1. **旧版 `HVT-A-ET-20260830`（`S2→S4` 跃迁预测）无可用决策空间**：
   - 在真实 `decision-v3.js`（V3.6.1）组合框架下，`Oracle S2→S4` 理论上限在现行 Pilot 规则下仅 **`+0.04pp/yr`**（即使无约束也仅 `+0.35pp/yr`），远非早期离线假设的 `+2.95pp`。
   - 冻结后严格样本外（`2026-08-25..2026-12-14`，74 交易日）Main5 32 次 `S2` 日中触发 **`0` 次**（最高 `p = 0.1202 < 0.65`），且排序反向（最高分四分位 T+10 平均 **`-12.93%`** vs 下半区 `-2.27%`）。
   - `ml/universe-train-pool.json` 单标签赛道与 `OrdinalEncoder` 导致 `4/5` Main5 ETF 被 `IN_DOMAIN` 闸门永久拒之门外；线上试运行前 10 个交易日 `published_adoptions = 0`，`gen1_counterfactual_ledger` / `gen1_economic_events` 均为 0 行。
2. **Gen-1 v2 防御性 Meta-Labeling（P1 买点过滤 / P2 `S4/S5` 提前减仓）亦未达到独立 ML 服务上线标准**：
   - 虽在 P2 事件级获得强样本外排序能力（`OOS_MAIN5_EQUITY` ROC-AUC **`0.7899`**，`OOS_29ETF` **`0.7112`**，25 只非 Main5 零样本 **`0.7830`**），但因 `atr_pct_14` / `bias_60d` 等绝对波动/乖离特征受 2025–2026 高波动周期漂移影响，开发期冻结阈值在 OOS 触发率膨胀至 **`77.1% ~ 80.6%`**（未通过预注册门禁 G3 `5%–40%`），叠加上线每日对半复利减仓后组合净收益受损（`P2_M2`: `20.90%` vs 纯 V3.6.1 `45.78%`），未通过门禁 G5（超越简单透明规则）。
   - 反之，零 ML 依赖的 1 行微结构规则 **`down_vol_ratio_10d > 0.60`**（P1 买入前近 10 日下跌放量占比过滤）在 Dev OOF（`32.99%` vs `28.25%`，Calmar `3.86` vs `2.57`）与冻结 OOS（`47.76%` vs `45.78%`，6bps 下 `+4.37pp`，Calmar `2.05` vs `1.86`）均稳健改善收益与回撤。

**结论**：停止继续投入当前 Gen-1 ML 推理与重型治理链条，按「**先零部署配置退场 → 再停用定时 EOD → 后置原子 PR 清理代码**」三阶段安全退出。

---

## 2. Phase 1：零部署配置退场（`param_config` → `OFF`）

不修改任何云函数代码、不改动 `V361_IMMUTABLE_LOCK.json` / `GEN1_IMMUTABLE_LOCK.json`，通过受控脚本 [release/sunset-gen1-pilot.js](file:///D:/AI-Projects/Codex/etf-decision-engine/etf-decision-engine/release/sunset-gen1-pilot.js) 直接写 `param_config` 并保留全量审计字段与一键回滚快照。

### 2.1 线上实测 `--dry-run` 变更清单（执行前记录，`env=tradingview-etf-d0fa42yy57cbc11b`）

| `param_config.key` | 当前线上值（ver） | 退场目标值（next ver） | 操作 | 说明 |
| :--- | :--- | :--- | :---: | :--- |
| `gen1_authority` | `"CANARY"`（v2） | `"OFF"`（v3） | `update` | 权限状态机收敛至 `OFF（已关闭）` |
| `ml_shadow_observe` | `true`（v4） | `false`（v5） | `update` | 关闭观察总闸（触发 `resolveAuthority` 强制 `OFF`） |
| `ml_advisory_enabled` | `true`（v2） | `false`（v3） | `update` | 关闭人工建议开关 |
| `ml_fast_path_enabled` | `true`（v3） | `false`（v4） | `update` | 关闭 S2→S4 快速路径建议 |
| `config_version` | `"2026-09-01-gen1-advisory-active"`（v2） | `"2026-12-15-gen1-pilot-sunset"`（v3） | `update` | 写入可审计退场配置戳 |

**显式保留（只读不变）的审计/安全键**：
- `ml_execution_enabled = false`、`ml_gen1_frozen = true`、`ml_challenger_model_id = "HVT-A-ET-20260830"`、`ml_shadow_bundle_id = "shadow-bundle-v1"`、`v3_shadow_enabled = true`、`v3_6_1_shadow = false`。

> **执行记录**：以上 5 项变更已于 `2026-12-15` 通过 `--apply --confirm-sunset` 执行完毕；执行前快照保存在 `D:/AI-Projects/Codex/etf-decision-engine/_gen1_sunset_receipts_20261215/param_config_before_20261215.json`（请勿删除）。

**权限模拟验证（调用真实 `src/common/utils/gen1-authority.js::resolveAuthority`）**：
- Before：`CANARY`（`灰度反事实`，`observe_enabled: true`，`config_fast_path_enabled: true`）
- After：`OFF`（`已关闭`，`observe_enabled: false`，`config_fast_path_enabled: false`，`production_write: false`，`auto_execution: false`）

### 2.2 执行与回滚命令

```bash
# 1. 只读预演（不写库）
node release/sunset-gen1-pilot.js --dry-run

# 2. 正式执行退场（已于 2026-12-15 执行完毕 —— ⛔ 请勿重复运行）
node release/sunset-gen1-pilot.js --apply --confirm-sunset

# 3. 紧急一键回滚（按落盘快照精确恢复）
node release/sunset-gen1-pilot.js --rollback --from-snapshot=<snapshot_path> --confirm-rollback
```

### 2.3 Phase 1 投产后自然窗口验收清单（2026-12-15 / 12-16 已通过）

在执行 `--apply --confirm-sunset` 后的首个自然调度周期（`22:00` 定稿与次日 `08:00` 复核）：
1. `runtime_status` 顶层及最新运行摘要显示 `gen1_authority === "OFF"`、`gen1_authority_label === "已关闭"`、`ml_shadow_observe === false`。
2. `active_run_pointer` 正常推进（`COMPLETE` 且 `promoted === true`，无 `blocked_reason`）。
3. `runDecisionEngine` 中 Gen-1 Safety/Domain/Execution 链对 V3.6.1 保持纯旁路（`final_target` / `final_action` 100% 由 V3.6.1 决定）。
4. 前台首页与后台控制台读回正常，无红色报错或空指针异常。

**验收记录**：`2026-12-15 22:01:21` 与 `2026-12-16 08:00:44`（+08:00）两个自然窗均通过：`runtime_status` 显示 `gen1_authority: "OFF"` / `gen1_authority_label: "已关闭"`；`2026-12-17` 只读复核：`active_run_pointer::production` 已推进至 `revision 74`（`expected_trade_date: "2026-12-16"`，`run_manifest: COMPLETE`），`gen1_pilot.published_adoptions: 0`。注意：Phase 2 停用触发器前，`runGen1ShadowEod` 仍于工作日 `22:20` 运行并向 `ml_shadow_signal` 写入 5 条/日（函数内硬编码 `ADVISORY`，实际 `advisory_effective: false` / `canary_allowed: false` / `signal_status: NO_OPPORTUNITY`）；该触发器已于 `2026-12-17` 移除（见 §3）。

---

## 3. Phase 2：停用 `runGen1ShadowEod` 定时触发（Phase 1 稳定 1–2 个交易日后）

> 执行记录（`2026-12-17`）：经用户授权，已移除 `runGen1ShadowEod` 的定时触发器 `gen1-eod-weekdays-2220`（`timer`，cron `0 20 22 * * 1-5 *`）；读回确认云函数 `runGen1ShadowEod` 仍为 `Active` 且 `Triggers: []`，历史集合 `ml_shadow_signal` / `gen1_health_state` 保留只读。

当 `ml_shadow_observe = false` 与 `gen1_authority = "OFF"` 连续稳定运行 1–2 个交易日且无回归后：
1. 在 CloudBase 控制台禁用 `runGen1ShadowEod` 的定时触发器（先停触发、暂不删除云函数及历史集合 `ml_shadow_signal` / `gen1_health_state`）。
2. 保留 `gen1-health-state` / `ml_shadow_signal` 只读历史文档至少一个完整季度作为治理审计留痕。

---

## 4. Phase 3：仓库冗余代码与门禁分层清理路线图（后续独立 PR）

以下清单按风险与 CI 门禁耦合度分为 4 个层级，建议后续在独立 PR 中按「Layer 1 → Layer 2 → Layer 3」递进清理，避免跨层大改：

### Tier 1 — 零 CI 门禁阻塞（可先清理或归档）
- `scripts/gen1/evidence-capture/`（共 **37** 个文件：V5/V6/R1/R3 历史证据抓取脚本、diff 与 fixtures）。
- 注：`scripts/verify-v364-immutable.js` 的 F-2 闭包校验仅检测受管面新增文件；删除 baseline 已有条目仅产生 `[INFO] V364_BASELINE_ENTRY_NOT_PRESENT` 提示，不会导致 Gate V364 失败（但仍建议清理前显式回归验证）。

### Tier 2 — EOD 函数与 Gen-1 冻结锁（需同步解绑门禁）
- `cloudfunctions/runGen1ShadowEod/`（**5** 个文件：`index.js`, `frozen-model.json`, `frozen-manifest.json`, `frozen-node-inference.js`, `package.json`）
- `ml/manifests/GEN1_IMMUTABLE_LOCK.json`、`ml/manifests/GEN1_FEATURE_PIPELINE_LOCK.json`、`ml/manifests/GEN1_MODEL_SHA.json`、`ml/manifests/GEN1_GUARDED_EFFECTIVE_*.json`、`ml/manifests/GEN1_RUNTIME_BUNDLE.json`、`ml/manifests/SHADOW_BUNDLE_v1.json`、`ml/manifests/GEN1_SECTOR_CONTRACT_AUDIT.json`
- 顶层 Gen-1 运维与验证脚本（**15** 个）：`audit-gen1-sector-contract.js`、`deploy-gen1-capability-metadata.js`、`gen-gen1-golden-fixture.js`、`gen-gen1-model-sha.js`、`gen-gen1-pipeline-lock.js`、`gen-gen1-source-sha.js`、`gen1-canary-replay.js`、`gen1-ge03-replay-gates.js`、`gen1-guarded-parity-local.js`、`gen1-health-aggregator.js`、`gen1-production-gates.js`、`gen1-ui-samples.js`、`promote-gen1-advisory.js`、`promote-ml-shadow-observe.js`、`verify-gen1-pipeline.js`
- **同步需要调整的门禁配置**：
  - `scripts/verify-immutable.js`（移除 Gen-1 3 文件与 `model_id` 锁校验；注意同步解除 `tests/gen1-ge03-regression-guard.test.js` 的 `23/23` 字符串断言）
  - `scripts/test-all.js`（Stage C/G 拆分）与 `.github/workflows/test.yml`（移除 `Gate G1-A~H`）
  - `cloudfunctions/MANIFEST.json`（移除 `runGen1ShadowEod` 构建项，保留其余 9 个函数）

### Tier 3 — 运行时共享模块、API/前端适配与单测（高耦合，需保留兼容层）
- `src/common/utils/gen1-*.js`（**17** 个文件：`gen1-authority.js`、`gen1-canary.js`、`gen1-capability.js`、`gen1-circuit-breaker.js`、`gen1-data-health.js`、`gen1-domain-permission.js`、`gen1-economic-health.js`、`gen1-execution-boundary.js`、`gen1-guarded-seal.js`、`gen1-guarded-selector.js`、`gen1-health-state.js`、`gen1-overlay.js`、`gen1-rule-permission.js`、`gen1-safety-permission.js`、`gen1-shadow-eligibility.js`、`gen1-ui-view-model.js`、`gen1-view-model.js`）
- `tests/gen1-*.test.js`（**34** 个单测文件）
- 调用方分布：`cloudfunctions/runDecisionEngine/index.js`、`cloudfunctions/apiGateway/index.js`、`cloudfunctions/adminGateway/index.js`、`web/src/rewrite/adapters/{gen1.js,gen1Detail.js,dashboard.js,constants.js}`。
- **建议策略**：在正式下线前后端 Gen-1 页面字段前，保留极简 `gen1-authority.js`（恒返回 `OFF`）及 `runtime_status` 字段兼容契约，逐步收敛 `runDecisionEngine` 中的 canary/guarded 分支。

### Tier 4 — 严禁在本主题内改动的受保护资产
- `src/common/utils/decision-v3.js`、`src/common/utils/decision.js`、`src/common/utils/trend-stage.js`
- `ml/manifests/V361_IMMUTABLE_LOCK.json`、`ml/manifests/V365_CANDIDATE_MANIFEST.json`、`ml/manifests/V368_CANDIDATE_MANIFEST.json`
- `ml/gen2/*`（Gen-2 规则包与双语 Parity 链）及 V3.6.5/V3.6.8 原子发布与生命周期链路。

---

## 5. 单独排期跟踪的关联后续事项（不在本分支范围内）

1. **V3.6.2 候选评估（需走独立冻结锁升级）**：
   - 评估将极简规则 `down_vol_ratio_10d > 0.60` 买入过滤门禁合入 V3.6.x 策略（需补全包含实时基本面/风险事件的全量回测与参数开关）。
   - 修复离线回测中顺带发现的 `src/common/utils/decision-v3.js:1014` 潜在缺陷（`patchRunStateMachine` 引用了 `params` 但第 924 行解构 `ctx` 时漏写 `params`，影响 `518880` 空仓命中 `横盘加仓 && eligibility !== 'allow'` 分支）。
2. **2027 年交易日历更新**：生产日历将于 `2026-12-31` 到期，待 `2026-12-22` 前后上交所/深交所正式发布 2027 休市公告后更新 `src/common/data/sources/cn-trading-calendar.source.v1.json` 并重新生成发布。
