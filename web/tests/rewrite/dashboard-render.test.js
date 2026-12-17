/**
 * Dashboard 渲染测试（M3 · SSR 真渲染，非字符串拼接）
 *
 * 做法：用 **vite 的 SSR 模块加载器**加载真实 `.vue` 组件（含 SFC 编译），
 *       再用 `@vue/server-renderer` 渲染成 HTML，对 HTML 做结构化断言。
 *       ⇒ 断言对象是**组件真实输出**，不是「我以为它会输出什么」。
 *
 * 覆盖 owner 指定的渲染场景：
 *   canonical · 线上旧响应 · canonical 字段为 null · canonical 字段缺失 · legacy-only · malformed
 *   + loading / empty / error / stale / Gen-1 未提供 / 生命周期未提供
 *   + 数字语义（0.5 → 0.5%，⛔ 不是 50%）+ XSS 转义 + 双形态（桌面表 / 移动卡）
 *
 * ⚠️ 本套件会启动一个 vite dev server（middleware 模式，⛔ 不 spawn 子进程），
 *     必须在 finally 中关闭，否则 runner 进程不会退出。
 */
import { createServer } from 'vite';
import { createSSRApp } from 'vue';
import { renderToString } from '@vue/server-renderer';
import { adaptDashboard } from '../../src/rewrite/adapters/dashboard.js';
import { FORBIDDEN_LIFECYCLE_PHRASES } from '../../src/rewrite/domain/lifecycle.js';
import { FIXTURES, assert } from './_fixtures.js';

const clone = (o) => JSON.parse(JSON.stringify(o));
const RS = () => FIXTURES.liveConstants().runtime_status;
const REAL = '2026-09-30T18:00:00.000Z';

let pass = 0;
async function ok(label, fn) {
  await fn();
  pass++;
  console.log('[PASS] ' + label);
}

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] }
});

try {
  const mod = await server.ssrLoadModule('/src/rewrite/components/dashboard/DashboardView.vue');
  const DashboardView = mod.default;
  assert.ok(DashboardView, '未能加载 DashboardView.vue');

  /** 渲染一个页面状态 */
  async function render(state) {
    const full = Object.assign(
      { phase: 'ready', vm: null, error: '', emptyText: '后端未返回可用数据。', refreshing: false, refresh() {} },
      state
    );
    const app = createSSRApp(DashboardView, { state: Object.freeze(full) });
    return renderToString(app);
  }
  const renderVm = (vm, phase = 'ready') => render({ phase, vm });

  /* ==================== A canonical ==================== */

  await ok('A canonical：首屏渲染出市场环境、正式决策及批次信息', async () => {
    const vm = adaptDashboard(FIXTURES.canonicalDashboard(), RS(), { retrievedAt: REAL });
    const html = await renderVm(vm);

    assert.ok(html.includes('防守'), '市场环境应渲染「防守」');
    assert.ok(html.includes('正式决策'), '必须显式标注正式决策的权威归属');
    assert.match(html, /当前正式批次/);
    assert.doesNotMatch(html, /组合目标合计|代码上线|资格演进|后端枚举/);
    assert.ok(html.includes('战略减仓'), '关注标的需要渲染动作');
    // 双形态 DOM 同时存在（由 CSS 决定可见性）
    assert.ok(html.includes('tbl-wrap') && html.includes('tbl-mobile'), '必须同时具备桌面表与移动卡两种形态');
  });

  await ok('只呈现正式动作及执行仓位，忽略配对的其他策略数据', async () => {
    const data = clone(FIXTURES.canonicalDashboard());
    const card = data.cards[0];
    card.current_position = card.suggest_position = 8.3;
    card.final_target = card.position_gap = 0;
    card.action = 'STRATEGIC_REDUCE';
    card.gen1.advisory = { action_label: 'EXCLUDED_ADVISORY' };
    card.gen2 = { action: 'EXCLUDED_SELECTION' };
    const html = await renderVm(adaptDashboard(data, RS(), { retrievedAt: REAL }));
    assert.doesNotMatch(html, /gen[-_ ]?[12]|EXCLUDED_ADVISORY|EXCLUDED_SELECTION|反事实/i);
    assert.match(html, /战略减仓/);
    assert.match(html, /本次无需调整/);
    assert.match(html, /建议操作后仓位/);
    assert.match(html, /8\.3%/);
    assert.match(html, /0\.0%/);
    assert.match(html, /href="#\/etf\/513310"/);
  });

  await ok('明确区分建仓、零调整和仓位未知', async () => {
    const data = clone(FIXTURES.liveDashboard());
    const card = data.cards[0];
    card.action = 'BUILD';
    card.current_position = 0;
    card.suggest_position = card.final_target = card.position_gap = 5;
    const vm = adaptDashboard(data, RS(), { retrievedAt: REAL });
    const html = await renderVm(vm);
    assert.match(html, /1 只标的建议调整/);
    assert.match(html, /建仓/);
    assert.match(html, /5\.0%/);
    card.position_gap = null;
    const missing = await renderVm(adaptDashboard(data, RS(), { retrievedAt: REAL }));
    assert.match(missing, /执行仓位待确认/);
    assert.doesNotMatch(missing, /1 只标的建议调整/);
  });

  await ok('已空仓的历史减仓只显示当前等待，并从待调整列表移除', async () => {
    const data = clone(FIXTURES.liveDashboard());
    data.cards = ['513310', '159582'].map((code, i) => ({
      ...data.cards[0], code, current_position: 0, suggest_position: i ? 7.1 : 8.3,
      final_target: 0, position_gap: -4, action: 'STRATEGIC_REDUCE',
      over_alloc_status: '明显',
      current_execution: { action: 'WAIT', suggested_position: 0, position_gap: 0, reason: 'ALREADY_FLAT' }
    }));
    const vm = adaptDashboard(data, RS());
    const html = await renderVm(vm);
    assert.equal(vm.decision.counts.wait, 2);
    assert.equal(vm.decision.counts.reduce, 0);
    assert.equal(vm.decision.adjustmentCount, 0);
    assert.equal(vm.decision.attention.length, 0);
    assert.equal(vm.cards.value[0].action.value, 'STRATEGIC_REDUCE');
    assert.ok(vm.cards.value.every((card) => card.display.overAlloc === '已空仓'));
    assert.match(html, /已空仓，无需卖出/);
    assert.doesNotMatch(html, /战略减仓|8\.3%|7\.1%/);
  });

  await ok('仓位变化后不以发布时的动作和超配指导当前账户', async () => {
    const data = clone(FIXTURES.liveDashboard());
    data.cards = [{
      ...data.cards[0], current_position: 1.9, suggest_position: 10.7, position_gap: 5.7,
      action: 'ADD', over_alloc_status: '明显', current_execution: { reason: 'POSITION_CHANGED' }
    }];
    const vm = adaptDashboard(data, RS());
    const html = await renderVm(vm);
    assert.equal(vm.decision.adjustmentCount, 0);
    assert.equal(vm.cards.value[0].display.overAlloc, '待核对');
    assert.match(html, /持仓已变化，待重新评估/);
    assert.doesNotMatch(html, /10\.7%/);
  });

  await ok('分仓待确认且净调整为零的标的显示持有，同时保留历史动作', async () => {
    const data = clone(FIXTURES.liveDashboard());
    data.cards = [{
      ...data.cards.find(({ code }) => code === '159570'), current_position: 1.9, suggest_position: 1.9,
      final_target: 0, position_gap: 0, action: 'STRATEGIC_REDUCE',
      current_execution: { action: 'HOLD', suggested_position: 1.9, position_gap: 0, reason: 'NO_POSITION_ADJUSTMENT' }
    }];
    const vm = adaptDashboard(data, RS());
    const html = await renderVm(vm);
    assert.equal(vm.cards.value[0].display.action, '持有');
    assert.equal(vm.cards.value[0].display.suggested.text, '1.9%');
    assert.equal(vm.decision.adjustmentCount, 0);
    assert.match(html, /本次无需调整/);
    assert.match(html, /本批策略动作 · 战略减仓/);
    assert.doesNotMatch(html, /分仓待确认/);
  });

  /* ==================== C 字段为 null ==================== */

  await ok('C 当前仓位为 null：提示待核对，保留未知状态', async () => {
    const data = clone(FIXTURES.canonicalDashboard());
    data.cards = [data.cards[0]];
    data.cards[0].current_position = null;
    data.cards[0].current_execution = { reason: 'POSITION_UNCONFIRMED' };
    const vm = adaptDashboard(data, RS(), { retrievedAt: REAL });
    const html = await renderVm(vm);
    assert.match(html, /待核对持仓/);
    assert.equal(vm.cards.value[0].display.current.missing, true);
  });

  /* ==================== D 字段缺失 ==================== */

  await ok('D canonical 字段缺失：整块进入显式缺失态且不抛错', async () => {
    const data = clone(FIXTURES.canonicalDashboard());
    data.cards = [data.cards[0]];
    delete data.cards[0].gen1.safety;
    delete data.cards[0].production;
    const vm = adaptDashboard(data, RS(), { retrievedAt: REAL });
    const html = await renderVm(vm);
    assert.match(html, /当前正式批次暂无法确认/);
    assert.ok(!html.includes('undefined'));
  });

  /* ==================== E legacy-only ==================== */

  await ok('E legacy-only：缺少正式批次信息时使用一个说明', async () => {
    const vm = adaptDashboard(FIXTURES.liveDashboard(), null, { retrievedAt: REAL });
    const html = await renderVm(vm, 'ready-degraded');
    assert.match(html, /当前正式批次暂无法确认/);
    assert.doesNotMatch(html, /项无数据|资格演进/);
  });

  await ok('正式批次区分两个版本，空筛选结果与未核对持仓', async () => {
    const data = clone(FIXTURES.liveDashboard());
    Object.assign(data, {
      authority: { available: true, active_run_id: 'test:core:51', active_revision: 51,
        expected_trade_date: '2026-11-27', latest_fallback_used: false, finality_status: 'COMPLETE' },
      version_identity: { release_version: 'v3.6.8', strategy_version: 'v3.6.1' },
      three_questions: { market_status: '防守', most_worth: null, most_defend: null }
    });
    const telecom = data.cards.find(({ code }) => code === '515880');
    Object.assign(telecom, { current_position: null, current_execution: { reason: 'POSITION_UNCONFIRMED' } });
    const drug = data.cards.find(({ code }) => code === '159570');
    Object.assign(drug, { current_position: 1.9, current_execution: { reason: 'POSITION_CHANGED' } });

    const vm = adaptDashboard(data, RS(), { retrievedAt: REAL });
    const html = await renderVm(vm);
    assert.match(html, /当前操作建议/);
    assert.doesNotMatch(html, /暂无关注标的|暂无已确认的防守标的/);
    assert.match(html, /正式策略版本[\s\S]{0,120}v3\.6\.1/);
    assert.match(html, /工程发布版本[\s\S]{0,120}v3\.6\.8/);
    assert.match(html, /已核对的 ETF 仓位/);
    assert.match(html, /1 只标的持仓待核对/);
    assert.doesNotMatch(html, /其它 2|组合目标合计/);
    assert.equal(vm.cards.value.find(({ code }) => code.value === '515880').display.suggested.text, '待核对持仓');
    assert.equal(vm.cards.value.find(({ code }) => code.value === '159570').display.suggested.text, '待重新评估');

    data.three_questions.most_worth = { code: '515880', name: telecom.name };
    delete data.three_questions.most_defend;
    const selection = adaptDashboard(data, RS(), { retrievedAt: REAL });
    assert.equal(selection.market.mostWorthText.text, telecom.name);
    assert.equal(selection.market.mostDefendLabel, '暂无法确认');
    data.authority.available = false;
    const unavailable = await renderVm(adaptDashboard(data, RS(), { retrievedAt: REAL }));
    assert.match(unavailable, /暂无法确认当前正式批次/);
    assert.doesNotMatch(unavailable, /暂无已确认的防守标的|标的风险汇总/);
  });

  /* ==================== F malformed ==================== */

  await ok('F malformed：畸形响应仍能渲染，不抛异常、不出现 undefined', async () => {
    const vm = adaptDashboard(FIXTURES.malformed(), RS(), { retrievedAt: REAL });
    const html = await renderVm(vm);
    assert.ok(html.length > 300);
    assert.ok(!html.includes('undefined'), '⛔ 页面不得出现 undefined');
    assert.ok(!html.includes('[object Object]'), '⛔ 页面不得出现 [object Object]');
    assert.ok(!html.includes('NaN'), '⛔ 页面不得出现 NaN');
  });

  /* ==================== stale ==================== */

  await ok('★ stale：过期数据在页面上有专门提示，⛔ 不与「无时间戳」混同', async () => {
    const data = clone(FIXTURES.liveDashboard());
    data.overview.snapshot_date = '2020-01-01';
    const vm = adaptDashboard(data, { decision_date: '2020-01-01' }, { retrievedAt: REAL });
    const html = await renderVm(vm, 'ready-degraded');
    assert.ok(html.includes('数据滞后'), '过期必须显式提示');
    assert.ok(html.includes('freshness stale'), '过期状态需要有独立样式钩子（可测）');
  });

  await ok('★ 无时间戳（MISSING）与过期（STALE）文案不同', async () => {
    const data = clone(FIXTURES.liveDashboard());
    delete data.overview.snapshot_date;
    const vm = adaptDashboard(data, null, { retrievedAt: REAL });
    const html = await renderVm(vm, 'ready-degraded');
    assert.ok(html.includes('无时间戳'));
    assert.ok(!html.includes('数据滞后'));
  });

  /* ==================== 页面级状态：loading / error / empty ==================== */

  await ok('loading：渲染骨架，⛔ 不渲染任何业务数字（防「0%」被误读）', async () => {
    const html = await render({ phase: 'loading', vm: null });
    assert.ok(html.includes('读取中'));
    assert.ok(html.includes('skeleton'));
    for (const bad of ['0.0%', '防守', '战略减仓', '数据未提供']) {
      assert.ok(!html.includes(bad), 'loading 态不得出现「' + bad + '」');
    }
  });

  await ok('error：渲染可读错误 + 重试按钮，⛔ 不回显堆栈', async () => {
    const html = await render({ phase: 'error', vm: null, error: '网络不可达，请检查网络后重试。' });
    assert.ok(html.includes('数据读取失败'));
    assert.ok(html.includes('网络不可达'));
    assert.ok(html.includes('重试'));
    assert.ok(!html.includes('at '), '⛔ 不得出现堆栈片段');
  });

  await ok('empty：显式空态文案（⛔ 不留白屏）', async () => {
    const vm = adaptDashboard(FIXTURES.emptyArrays(), null, { retrievedAt: REAL });
    const html = await renderVm(vm, 'empty');
    assert.ok(html.includes('暂无数据'));
    assert.ok(html.includes('后端未返回可用数据'));
  });

  /* ==================== 生命周期未提供（专用断言） ==================== */

  await ok('★ 正式批次未确认：不渲染重复的治理状态占位', async () => {
    const data = clone(FIXTURES.canonicalDashboard());
    delete data.system_runtime;                     // 无契约
    const vm = adaptDashboard(data, null, { retrievedAt: REAL });   // 且无 runtime_status
    const html = await renderVm(vm);
    assert.match(html, /当前正式批次暂无法确认/);
    assert.doesNotMatch(html, /V3\.6\.5|前瞻周期|线上源码一致性/i);
    // ⛔ 台账值绝不得出现在页面上
    for (const s of ['NOT_STARTED', 'NOT_GRANTED', 'NOT_EXECUTED', 'EXACT_MATCH']) {
      assert.ok(!html.includes(s), '⛔ 页面不得出现状态字面量 ' + s);
    }
    for (const p of FORBIDDEN_LIFECYCLE_PHRASES) {
      assert.ok(!html.includes(p), '⛔ 页面不得出现违规文案「' + p + '」');
    }
  });

  /* ==================== 数字语义（集成级） ==================== */

  await ok('★ 数字语义：final_target=0.5 渲染为 0.5%（⛔ 页面上不得出现 50%）', async () => {
    const vm = adaptDashboard(FIXTURES.liveDashboard(), RS(), { retrievedAt: REAL });
    const html = await renderVm(vm, 'ready-degraded');
    assert.ok(html.includes('0.5%'), 'final_target 0.5 必须渲染为 0.5%');
    assert.ok(!html.includes('50.0%'), '⛔ 不得渲染成 50.0%');
    assert.ok(!html.includes('>50%'), '⛔ 不得渲染成 50%');
    assert.ok(html.includes('8.3%'), '当前仓位 8.3% 应正常渲染');
    assert.ok(html.includes('15.4%'), '组合仓位 15.4% 应正常渲染');
    assert.doesNotMatch(html, /0\.4% ~ 0\.5%/, '详细参考区间在标的页查看');
  });

  await ok('★ 金额默认遮罩：页面渲染 •••• 而非真实金额（隐私默认）', async () => {
    const vm = adaptDashboard(FIXTURES.liveDashboard(), RS(), { retrievedAt: REAL });
    const html = await renderVm(vm, 'ready-degraded');
    assert.ok(html.includes('••••'), '默认应遮罩');
    assert.ok(html.includes('显示'), '应提供显隐开关');
    assert.ok(!html.includes('9.92 万'), '⛔ 遮罩态不得渲染真实金额');
  });

  /* ==================== 安全：XSS 转义 ==================== */

  await ok('★ 安全：后端字段中的 HTML 必须被转义（⛔ 不产生可执行标签）', async () => {
    const data = clone(FIXTURES.liveDashboard());
    data.cards[0].name = 'X<script>alert(1)</script>';
    data.three_questions.most_defend = { code: '513310', name: '<img src=x onerror=alert(1)>' };
    const vm = adaptDashboard(data, RS(), { retrievedAt: REAL });
    const html = await renderVm(vm, 'ready-degraded');
    assert.ok(!html.includes('<script>alert(1)</script>'), '⛔ 未转义脚本');
    assert.ok(!html.includes('<img src=x'), '⛔ 未转义标签');
    assert.ok(html.includes('&lt;script&gt;'), '应转义为实体');
  });

  /* ==================== 布局回归守卫 ==================== */

  await ok('★ 布局结构：全部标的位于 .dash-primary 之外全宽显示，且 .tbl-wrap 具备横向溢出保护', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const vm = adaptDashboard(FIXTURES.canonicalDashboard(), RS(), { retrievedAt: REAL });
    const html = await renderVm(vm);
    const idxPrimary = html.indexOf('class="dash-primary"');
    const idxAcct = html.indexOf('账户仓位与估值');
    const idxCards = html.indexOf('全部标的');
    assert.ok(idxPrimary >= 0 && idxAcct > idxPrimary && idxCards > idxAcct,
      '全部标的必须排在账户仓位与估值（.dash-primary 双栏）之后全宽渲染');
    const compCss = fs.readFileSync(path.resolve('src/rewrite/styles/components.css'), 'utf8');
    const utilCss = fs.readFileSync(path.resolve('src/rewrite/styles/utilities.css'), 'utf8');
    assert.match(compCss, /\.tbl-wrap\s*\{[^}]*overflow-x:\s*auto/);
    assert.match(utilCss, /\.section\s*\{[^}]*min-width:\s*0/);
  });

  console.log('\ndashboard-render.test: ' + pass + ' 项全过');
} finally {
  await server.close();
}
