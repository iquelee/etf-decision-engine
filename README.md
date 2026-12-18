# ETF 智能仓位决策引擎

CloudBase 生产系统源码。环境：`tradingview-etf-d0fa42yy57cbc11b`。各云函数按独立批次部署。

## 当前状态（2026-12-10 线上只读接口实测；带日期的状态行过期即 stale）

- **master 最新**：`be2953e`（2026-12-10；PR #68 与 PR #73 均已合并）。
- **线上引擎**：策略族 `v3.6.1`，工程发布 `v3.6.8`（V3.8 为 shadow 对照）。最新交易日 2026-12-09，revision 64，市场环境 crisis，5 只标的全 WAIT（半导体设备目标仓位 1.5%，其余 0%）。
- **生产运行时**：11 个云函数仍为 Nodejs16.13。Node24 迁移与 writer 迁移只在仓库内 staged，未部署、未达标，见 `docs/V368_UPDATE_STATUS.md`（最近更新 2026-11-12）。
- **自动部署已生效**：`.github/workflows/deploy.yml`。前端 push 到 master 改 `web/**` 即自动部署；后端只手动触发，默认 dry-run。凭证为仓库 Secret `TCB_CLOUDBASE_API_KEY`（CloudBase 环境 API 密钥）。
- **日历**：交易日历覆盖至 2026-12-31，剩 21 天，WARNING，未开自动更新，年底前须续数据。
- **待办**：CodeQL 8 条告警未修（7 High、1 Medium，见 PR #68 检查页），后续修；其中 2 条是 master 已有告警在新行号上重报。

生产源码基线及逐函数观察记录见 `release/production-baseline.json`（2026-10-27 观察的冻结记录，发布门禁仍以它做祖先检查，不随每次线上变化重写）。发布前必须通过祖先关系检查，不能仅凭当前目录名或版本字符串判断可部署。

## 架构

```
生产决策链：runDecisionEngine（V3.6.1 主决策，Safety Core）
  ├─ Gen-1：runGen1ShadowEod（ML 影子，frozen，仅 advisory）
  ├─ Gen-2：runGen2ShadowEod（选池影子，只读观察，不写生产仓位）
  └─ Integrated：runIntegratedShadowEod（Gen-2 选池 + Gen-1 择时 + V3.6.1 安全 → 反事实建议，只写 integrated_shadow_*）
```

- **cloudfunctions/** — 云函数源码（含 Gen-1/Gen-2/Integrated 三个影子引擎）
- **web/** — 前端（Vue3 + Vite），V3.6.1 + Gen-1 状态页 + Gen-2 选池观察页；构建产出三个入口：index.html、legacy.html、rewrite.html
- **ml/** — Gen-2 Python 研究代码（选池/回测/OOS）
- **src/common/** — 单一公共源码源，构建时注入各函数
- **scripts/** — 部署/构建/回测/诊断脚本（build-cloudfunctions.js 源构建 + SHA256 parity）
- **tests/** — Node + Python 测试（统一入口 scripts/test-all.js，A–G 七阶段门禁）
- **docs/** — 主链冻结契约、Selection/Integrated Shadow 接口契约、Engine Authority Matrix、Test & CI Gates

## 版本真相源

- 策略族 = 后端 `runtime_status.production_engine`（当前 `v3.6.1`）；它不等于工程发布版本。
- 工程发布 = `v365_run_integrity.engine_version` / `run_history.engine_version`（当前 `v3.6.8`，2026-12-10 线上实测；旧 V3.6.7 为 2026-10-27 观察）。
- 正式决策 selector = `active_run_pointer[production].run_id`，不能用最近一次 runtime 更新代替正式发布。
- `/api/constants` 下发版本给前端；前端 `web/src/utils/constants.js` 兜底值须同步为 V3.6.1
- **禁止用文件名日期代替版本**；所有变更走 git commit + SHA256 契约

## 安全红线

- `config.json` / `cloudbaserc.json` / `.env*` 含真实密钥与 envId，**严禁提交**（已 .gitignore）
- 只保留 `cloudbaserc.example.json` 与 `*.config.example.json` 模板
- 提交前须全文扫描 `sk-` / `FRED_API_KEY` / `DEEPSEEK_API_KEY` / `OPENDART_API_KEY` 等密钥模式，0 命中

## 测试门禁

```bash
npm test   # A–G：Node / Python / Immutable / 跨语言 parity / Secret scan / 构建 parity / Gen-1 门禁
```

任何阶段失败 → 整体退出非零。CI（`.github/workflows/test.yml`，矩阵 Node 16/22/24 × Python 3.11/3.12）在 push/PR 上跑同套门禁，另加 Gate 6 Immutable、G1-A~H、V365、V365-RM、V364 五道显式门禁。`deploy.yml` 在任何部署前重跑同一套发布门禁。详见 `docs/Test-And-CI-Gates.md`。

## 部署

**先生成本地发布计划（默认不上传）**：

```bash
node scripts/release-preflight.js --functions apiGateway --out ../api-release-plan.json
node scripts/release-preflight.js --frontend-only --out ../web-release-plan.json
```

`scripts/deploy.sh` 只是同一入口的 Bash 包装。已移除固定开发机路径、隐式全量函数集、自动 pull master、凭证目录和代理覆盖。`--pull` 不再支持。

实际上传需在计划命令后显式加 `--apply --env <envId> --cli <CloudBase CLI JS入口>`；后端还需 `--baseline <已核验的函数ZIP目录>`。入口要求源码基线齐全、Git 干净、全量门禁通过；前端另外运行 rewrite 测试。后端只准备和上传 `--functions` 声明的函数，构建或测试改变源码则停止。

`prepare-deploy.py --baseline <目录> --functions apiGateway --env <envId>` 只恢复所选函数依赖与本地配置；从所选 ZIP 重建依赖，避免旧缓存混包。计划与 hash 不构成新的线上一致性证明，上传后的逐函数身份、全包对拍和自然运行验收仍须执行。

- 仓库不存 node_modules / config.json / cloudbaserc.json（安全），由 prepare-deploy.py 动态生成。
- 发布后核对目标函数元数据、完整部署树与正式 pointer；线上读链验证与自然运行验收分别记录。

### 自动部署（CI，2026-12-10 起生效）

- 前端：push 到 master 且改动 `web/**` 时自动部署：门禁 → `npm ci` → rewrite 测试 → `vite build` → `tcb hosting deploy web/dist / --verify --safe`。
- 后端：只接受 workflow_dispatch，选函数名，默认 `dry_run=true`（只打印计划）。CI 不走 `release-preflight.js --apply`（它硬要 `--baseline` 线上函数 ZIP 快照，CI 拿不到），改走门禁 → `build-cloudfunctions.js` → 各函数 `npm install` → 生成最小 `cloudbaserc.json` → `tcb fn deploy`；环境变量与触发器不覆盖，云端现状不变。
- 凭证：仓库 Secret `TCB_CLOUDBASE_API_KEY`（CloudBase 环境 API 密钥，仅授本环境）。没有它，部署步骤在登录处失败；门禁与构建不受影响。
- 红线：静态托管部署绝不用 `--prune`，同一桶根目录下还有 `/kindle/`（Kindle 任务看板），prune 会删掉它。
