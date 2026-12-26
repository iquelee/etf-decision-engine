# V3.6.2 决策核心锁升级记录（`decision-v3.js` params 解构缺陷）

- **日期**：2026-12-17
- **独立立项分支**：`feat/v362-decision-core`（基于 `master` `93ad1fe`）
- **状态**：已合并（PR #77，`b6e92a8`，2026-12-17）；后续已升级为 **V3.6.3**（`654b370` 纯 V3 Core 收口，PR #81 `05db97d`，2026-12-25），并已部署至 `runDecisionEngineNode24`（`2026-12-25 23:17`，`2026-12-26 11:27` 随 PR #84 解耦包更新，`master` `b140dab`）

---

## 1. 缺陷与修复

### 1.1 缺陷根因

`src/common/utils/decision-v3.js` 的 `patchRunStateMachine(ctx)`：

- 原第 924 行解构 `ctx` 时漏写 `params`；
- 第 1014 行宏驱动分支引用 `resolveV3BuildFirstLot(params)`；
- 触发条件：`isMacroDriven(profile)`（如 `518880`）且 `addMode === '横盘加仓'` 且 `current <= 0` 且 `gap >= resolveV3BuildFirstLot(params) * 0.5`，并走到该分支（`eligibilityOverall !== 'allow'`、S6 probe 不继续、bullMode 未激活）。

修复前只读复现结果：`ReferenceError: params is not defined`；对照 `eligibilityOverall='allow'` 返回 `BUILD`。

### 1.2 修复内容（1 行逻辑 + 注释）

- `src/common/utils/decision-v3.js`：`patchRunStateMachine` 解构补齐 `params = {}`（与其他函数一致，缺省安全回落空对象）。

### 1.3 回归测试

新增 `tests/v362-decision-core.test.js`（5 例，只读离线）：

1. 宏驱动 `518880` 空仓 + 横盘加仓 + `eligibilityOverall!='allow'` 不再抛 `ReferenceError`，返回 `BUILD`；
2. 尊重 `ctx.params.v3_build_first_lot_pct` 覆盖（20 → gap 6 回落 `WAIT`；8 → `BUILD`）；
3. `ctx` 缺 `params` 时回落 `{}`，按默认首仓 8% 判定；
4. 对照：`eligibilityOverall='allow'` 时宏驱动/趋势驱动均 `BUILD`；趋势驱动 `pause` 仍 `WAIT`；
5. V361 锁已显式升级至 `v3.6.2`，且锁内 `decision_v3_sha256` / `decision_sha256` 与磁盘文件逐位一致。

---

## 2. 锁升级（V3.6.1 → V3.6.2）

| 项目 | 升级前 | 升级后 |
|---|---|---|
| `engine_version`（`V361_IMMUTABLE_LOCK.json`） | `v3.6.1` | `v3.6.2` |
| `decision_v3_sha256` | `677fd675cc48f079e551ea28200ecda5f9398c7566e2b1dcad60b8a6f4200393` | `8be8084e8349ea08a72452c1442bb89e487d6f940c18d5d725732d5aa95d8278` |
| `decision_sha256` | `0a05fe7f0d6cc169ffe35ba51a9e35524e2bd5d8b1c95ac270ccf53f86b4681a` | 不变 |
| `sealed_at` | `2026-09-08` | `2026-12-17` |
| `V361_IMMUTABLE_LOCK.json` LF-sha256 | `1c724381e533dd51e4fd0268bdc14aca0b4f444a458eab6c75c97be78a78f1bd` | `a389e58011fba8f9240b277bebd52ec744c45746f8db600d12bf44bb79323c6f` |

同步更新的根锚与守卫：

- `scripts/verify-immutable.js` `ROOT_ANCHORS`：V361 锁 SHA 更新为新值（检查项数保持 **23/23**，不增删条目）；
- `tests/gen1-ge03-regression-guard.test.js` R6：`ROOT_ANCHORS` 字面量同步为新锁 SHA（显式 PR diff，等同审批动作）。

### 2.1 V364 遗留差异的处理（沿用 V3.6.5+ 候选机制）

`V364_IMMUTABLE_LOCK.json` 与 `scripts/verify-v364-immutable.js` **保持原样不改写**（其自身 `freeze_rule` 声明永久保留 V3.6.1 历史基线）。`decision-v3.js` 内容变化在 V364 视角下产生一条新的 `V364_CODE_HASH_MISMATCH`，按仓库既有候选差异机制登记：

- `scripts/gen-v365-candidate-manifest.js`：`QUALIFIED_FILES` 增加 `src/common/utils/decision-v3.js`；
- 重新生成 `ml/manifests/V368_CANDIDATE_MANIFEST.json`：合格文件 36 → 37，`candidate_content_sha` `665165ce…` → `79a3a1a9c0e4382d510c8d541cc820db3ea887d54ce8adc19f09354845eeae4c`（`engine_version` 仍为 `v3.6.8`，`qualification_status` 仍为 `CANDIDATE`）；
- `release/verify-legacy-divergence.js`：`EXTENSION` 增加 `'src/common/utils/decision-v3.js': 'V364_CODE_HASH_MISMATCH'`（8 → 9 项，selftest 计数改为动态 `Object.keys(EXTENSION).length`）；
- `tests/v368-legacy-extension.test.js`：扩展项计数断言 8 → 9。

未改动（历史保留）：`ml/manifests/V365_CANDIDATE_MANIFEST.json`、`ml/manifests/V364_IMMUTABLE_LOCK.json`、`ml/manifests/V364_LOCK_ANCHOR_REGISTRY.json`、`scripts/verify-v364-immutable.js`、`scripts/v364-freeze-manifest.js`、`deliverables/v365-production-history/*`。

---

## 3. 本地验证记录（2026-12-17）

| 检查 | 结果 |
|---|---|
| `node tests/v362-decision-core.test.js` | 5/5 通过 |
| `node scripts/verify-immutable.js` | 23/23 项锁定 PASS |
| `node tests/gen1-ge03-regression-guard.test.js` | 通过（含 R6 root-of-trust） |
| `node tests/v361-safety-hardening.test.js` | 39/39 通过 |
| `node tests/v365-b0-manifest.test.js` | 12/12 通过 |
| `node scripts/gen-v365-candidate-manifest.js --check` | BYTE-EQUIVALENT |
| `node scripts/verify-v365-candidate-manifest.js` | PASS（37 个合格文件逐字节一致） |
| `node release/verify-legacy-divergence.js`（及 `--selftest`） | `ok: true` / violations 0 / selftest ok |
| 全量 `npm test` | **162/162 通过**（Stage A 154/154 + Stage B~G 全绿；提交 `0ed7013` 后实测） |

> 备注：`tests/v365-rh3-promotion-history.test.js` 与 `tests/v365-rpg-f2a.test.js` 的 CALC 守卫以 `git diff --name-only HEAD` 判定；未提交工作区改动会临时触发失败，提交后复测通过（属守卫实现口径，非实际回归）。

## 4. 未做事项（2026-12-17 快照）

- 未 push、未创建 PR、未合并、未部署、未改 `param_config`；
- 规则 `down_vol_ratio_10d > 0.60` 未写入生产决策代码（评估见 `docs/V362_DOWN_VOL_RATIO_EVALUATION_20261217.md`）；
- 生产运行时版本字符串（`v3-shadow.js` 等）保持原样，V3.6.2 仅在锁身份层显式声明。

### 后续进展（2026-12-26 补注）

- **PR #77 合并**：`feat/v362-decision-core` 已于 2026-12-17 合并入 `master`（`b6e92a8`）；
- **升级至 V3.6.3 并上线**：PR #81（`05db97d`，2026-12-25）在 V3.6.2 基础上完成 `654b370` 纯 V3 Core 收口并将锁升级至 `v3.6.3`，`runDecisionEngineNode24` 已于 `2026-12-25 23:17` 部署验证，并于 `2026-12-26 11:27` 随 PR #84（`b140dab`）完成 Gen-1 Tier 3 解耦包更新；
- 候选规则 `down_vol_ratio_10d > 0.60` **仍未写入生产核心**。
