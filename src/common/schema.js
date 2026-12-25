/**
 * 14 集合 schema（字段定义 + 索引定义）——单点真相
 * 供 init-collections.js 与业务代码复用。
 *
 * @module schema
 */

'use strict';

const { COLLECTIONS } = require('./constants');
// WP-RH1：v365 集合名的**唯一来源**（OD-5 冻结）。
// ⛔ 不把 v365 集合名复制进 `constants.js` —— 该文件属 `DECISION_CALCULATION_CORE`（HD12-D8），
//    受**绝对**保护（无授权路径）；且 OD-5 已裁定集合名收敛到 `v365-contracts.js`
//    ⇒ 复制会造成双源漂移（正是 HD12-0 实测过的那类问题）。
const { V365_COLLECTIONS } = require('./utils/v365-contracts');

/**
 * 每个集合定义：
 * {
 *   name: 集合名,
 *   fields: { 字段名: { type, required, desc } },
 *   indexes: [ { name, keys: [{field, direction}], unique } ],
 *   permission: '仅创建者读写'
 * }
 */

const SCHEMAS = [
  {
    name: COLLECTIONS.ETF_BASIC,
    fields: {
      code: { type: 'string', required: true, desc: 'ETF 代码，如 513310' },
      name: { type: 'string', required: true, desc: '名称' },
      sector: { type: 'string', required: true, desc: '赛道：storage/ai_network/semi_equip/gold/biotech' },
      is_qdii: { type: 'boolean', required: true, desc: '是否 QDII（触发溢价硬规则）' },
      max_position: { type: 'number', required: true, desc: '最大仓位%' },
      target_position: { type: 'number', required: true, desc: '目标仓位%' },
      status: { type: 'string', required: false, desc: 'enable/disable' },
      sort_order: { type: 'number', required: false, desc: '展示排序' }
    },
    indexes: [
      { name: 'uk_code', keys: [{ field: 'code', direction: 'asc' }], unique: true }
    ]
  },
  {
    name: COLLECTIONS.ETF_DAILY,
    fields: {
      code: { type: 'string', required: true, desc: '' },
      trade_date: { type: 'string', required: true, desc: '交易日 YYYY-MM-DD' },
      open: { type: 'number', required: true, desc: '开盘价' },
      high: { type: 'number', required: true, desc: '最高价' },
      low: { type: 'number', required: true, desc: '最低价' },
      close: { type: 'number', required: true, desc: '收盘价' },
      volume: { type: 'number', required: true, desc: '成交量（份）' },
      amount: { type: 'number', required: true, desc: '成交额（元）' },
      premium_rate: { type: 'number', required: false, desc: '折溢价率%' },
      iopv: { type: 'number', required: false, desc: '参考净值' },
      source: { type: 'string', required: true, desc: 'akshare/eastmoney/tencent/sina' },
      is_final: { type: 'boolean', required: false, desc: 'WP-G1-DATA-02 当日 bar 定稿标记：只有过了 15:30 定稿时点写入的当日 bar 才会带 true；历史 bar 不需要（按 trade_date 天然定稿）' },
      realtime: { type: 'object', required: false, desc: '盘中快照 {price,time}' }
    },
    indexes: [
      { name: 'uk_code_trade', keys: [{ field: 'code', direction: 'asc' }, { field: 'trade_date', direction: 'asc' }], unique: true },
      { name: 'idx_trade_date', keys: [{ field: 'trade_date', direction: 'asc' }], unique: false }
    ]
  },
  {
    name: COLLECTIONS.ETF_WEEKLY,
    fields: {
      code: { type: 'string', required: true, desc: '' },
      week_end_date: { type: 'string', required: true, desc: '周结束日 YYYY-MM-DD' },
      open: { type: 'number', required: true, desc: '周开盘' },
      high: { type: 'number', required: true, desc: '周最高' },
      low: { type: 'number', required: true, desc: '周最低' },
      close: { type: 'number', required: true, desc: '周收盘' },
      volume: { type: 'number', required: false, desc: '周成交量' },
      ma20w: { type: 'number', required: true, desc: '周 MA20' },
      ma60w: { type: 'number', required: true, desc: '周 MA60' },
      ma20w_slope: { type: 'number', required: true, desc: '周 MA20 斜率' },
      ma60w_slope: { type: 'number', required: true, desc: '周 MA60 斜率' },
      w_state: { type: 'string', required: true, desc: 'W1~W5' }
    },
    indexes: [
      { name: 'uk_code_week', keys: [{ field: 'code', direction: 'asc' }, { field: 'week_end_date', direction: 'asc' }], unique: true }
    ]
  },
  {
    name: COLLECTIONS.INDICATOR_SNAPSHOT,
    fields: {
      code: { type: 'string', required: true, desc: '' },
      calc_date: { type: 'string', required: true, desc: '计算日 YYYY-MM-DD' },
      ma5: { type: 'number', required: true, desc: '' },
      ma10: { type: 'number', required: true, desc: '' },
      ma20: { type: 'number', required: true, desc: '' },
      ma60: { type: 'number', required: true, desc: '' },
      ma120: { type: 'number', required: true, desc: '' },
      ma250: { type: 'number', required: true, desc: '' },
      atr20: { type: 'number', required: true, desc: '20 日 ATR' },
      vol20: { type: 'number', required: true, desc: '20 日均量' },
      sideway_days: { type: 'number', required: true, desc: '横盘天数' },
      sideway_range: { type: 'number', required: false, desc: '横盘区间振幅%' },
      ma20_slope: { type: 'number', required: false, desc: 'MA20 5日斜率%（走平判定）' },
      trend_context: { type: 'string', required: false, desc: '横盘前趋势 UP/DOWN/RANGE_CONSOLIDATION' },
      consolidation_score: { type: 'number', required: false, desc: '横盘评分 0~100' },
      volume_ratio: { type: 'number', required: true, desc: '5日均量/20日均量' },
      volume_slope: { type: 'number', required: true, desc: '近5日量趋势' },
      v_state: { type: 'string', required: true, desc: 'V1~V5' },
      w_state: { type: 'string', required: true, desc: 'W1~W5' },
      d_state: { type: 'string', required: true, desc: 'D1~D5' },
      h_state: { type: 'string', required: true, desc: 'H1~H5' },
      high_volume_stagnation: { type: 'boolean', required: true, desc: '放量滞涨' },
      high_volume_decline: { type: 'boolean', required: true, desc: '放量下跌' },
      price_position: { type: 'number', required: true, desc: '收盘价在20日区间位置 0~1' },
      premium_rate: { type: 'number', required: false, desc: '最新折溢价率%（拥挤度用）' },
      change_5d: { type: 'number', required: false, desc: '近5日涨幅%（拥挤度用）' },
      bias_20d: { type: 'number', required: false, desc: '偏离20日均线%（拥挤度用）' },
      data_complete: { type: 'boolean', required: true, desc: '数据完整性标记' },
      version: { type: 'number', required: true, desc: '参数版本 param_config.version' }
    },
    indexes: [
      { name: 'uk_code_calc', keys: [{ field: 'code', direction: 'asc' }, { field: 'calc_date', direction: 'asc' }], unique: true },
      { name: 'idx_calc_date', keys: [{ field: 'calc_date', direction: 'asc' }], unique: false }
    ]
  },
  {
    name: COLLECTIONS.FUNDAMENTAL_CONFIG,
    fields: {
      code: { type: 'string', required: true, desc: '' },
      indicator: { type: 'string', required: true, desc: '指标 key，如 dram_price' },
      name: { type: 'string', required: false, desc: '显示名' },
      weight: { type: 'number', required: true, desc: '雷达权重' },
      freq: { type: 'string', required: true, desc: 'daily/monthly/quarterly' },
      source: { type: 'string', required: true, desc: 'manual 或自动源' },
      unit: { type: 'string', required: false, desc: '单位' },
      metric_type: { type: 'string', required: false, desc: 'quantitative=量化/qualitative=定性' },
      layer: { type: 'string', required: false, desc: 'hard_data/earnings/events（V2.1 三层基本面）' },
      signal_invert: { type: 'boolean', required: false, desc: 'true=数值升对 F 为利空（黄金利率/美元）' }
    },
    indexes: [
      { name: 'uk_code_ind', keys: [{ field: 'code', direction: 'asc' }, { field: 'indicator', direction: 'asc' }], unique: true }
    ]
  },
  {
    name: COLLECTIONS.FUNDAMENTAL_SERIES,
    fields: {
      code: { type: 'string', required: true, desc: '' },
      indicator: { type: 'string', required: true, desc: '' },
      data_date: { type: 'string', required: true, desc: '数据日期 YYYY-MM-DD' },
      value: { type: 'number', required: true, desc: '数值' },
      prev: { type: 'number', required: false, desc: '上期值（自动记录）' },
      direction: { type: 'string', required: true, desc: 'up/down/flat/na' },
      source: { type: 'string', required: true, desc: '来源' },
      confidence: { type: 'number', required: true, range: [0, 1], desc: '置信度 0~1' },
      unit: { type: 'string', required: false, desc: '单位' },
      note: { type: 'string', required: false, desc: '备注' },
      layer: { type: 'string', required: false, desc: '写入层（展示用；F 合成读 config.layer）' },
      citations: { type: 'array', required: false, desc: '定性引用 [{stock_code,stock_name,title,source}]' }
    },
    indexes: [
      { name: 'uk_code_ind_date', keys: [{ field: 'code', direction: 'asc' }, { field: 'indicator', direction: 'asc' }, { field: 'data_date', direction: 'asc' }], unique: true }
    ]
  },
  {
    name: COLLECTIONS.FUNDAMENTAL_STATE,
    fields: {
      code: { type: 'string', required: true, desc: '' },
      f_state: { type: 'string', required: true, desc: 'F1~F5' },
      f_score: { type: 'number', required: true, desc: '25/20/15/10/5' },
      detail: { type: 'object', required: false, desc: '各指标方向汇总' },
      updated_at: { type: 'date', required: true, desc: '' }
    },
    indexes: [
      { name: 'uk_code', keys: [{ field: 'code', direction: 'asc' }], unique: true }
    ]
  },
  {
    name: COLLECTIONS.RISK_EVENTS,
    fields: {
      code: { type: 'string', required: true, desc: 'ETF 代码或 ALL' },
      event_type: { type: 'string', required: true, desc: 'policy/tech/demand/structure/falsify/other' },
      risk_flag: { type: 'string', required: true, desc: 'NORMAL/YELLOW/RED' },
      risk_override: { type: 'boolean', required: true, desc: '是否 RISK_OVERRIDE' },
      trigger_time: { type: 'date', required: true, desc: '触发时间' },
      resolve_time: { type: 'date', required: false, desc: '解除时间' },
      status: { type: 'string', required: true, desc: 'active/resolved' },
      reason: { type: 'string', required: true, desc: '理由' },
      note: { type: 'string', required: false, desc: '备注' }
    },
    indexes: [
      { name: 'idx_code_status', keys: [{ field: 'code', direction: 'asc' }, { field: 'status', direction: 'asc' }], unique: false },
      { name: 'idx_trigger', keys: [{ field: 'trigger_time', direction: 'asc' }], unique: false }
    ]
  },
  {
    name: COLLECTIONS.PORTFOLIO_POSITION,
    fields: {
      code: { type: 'string', required: true, desc: '' },
      current_position: { type: 'number', required: true, desc: '当前仓位%' },
      target_position: { type: 'number', required: false, desc: '[deprecated] 旧单一目标仓位，等价 target_std' },
      max_position: { type: 'number', required: false, desc: '[deprecated] 旧最大仓位，等价 target_max' },
      target_min: { type: 'number', required: false, desc: '目标下限%' },
      target_std: { type: 'number', required: false, desc: '标准目标%（常态持有中枢）' },
      target_max: { type: 'number', required: false, desc: '目标上限%（超过即被动超配）' },
      max_strategic_position: { type: 'number', required: false, desc: '最大战略仓位%（硬上限）' },
      core_position: { type: 'number', required: false, desc: '实际核心仓%（成交回写，减仓地板）' },
      trade_position: { type: 'number', required: false, desc: '实际交易仓%（= current - core）' },
      split_status: { type: 'string', required: false, desc: '实际分仓核对状态（CONFIRMED / UNCONFIRMED）' },
      core_shares: { type: 'number', required: false, desc: '系统分配的核心仓份额' },
      trade_shares: { type: 'number', required: false, desc: '系统分配的交易仓份额' },
      split_source: { type: 'string', required: false, desc: '实际分仓来源' },
      split_opening_ratio: { type: 'number', required: false, desc: '旧成交的期初核心比例，用于确定性回放' },
      split_revision: { type: 'number', required: false, desc: '实际分仓份额修订号' },
      suggested_core: { type: 'number', required: false, desc: '决策建议核心仓%（本次输出，仅展示）' },
      suggested_trade: { type: 'number', required: false, desc: '决策建议交易仓%（本次输出，仅展示）' },
      core_ratio_grade: { type: 'string', required: false, desc: '核心仓比例等级 S/A/B/C/D' },
      trade_ratio_grade: { type: 'string', required: false, desc: '交易仓比例等级（10 日确认，独立于核心仓）' },
      trade_pending_grade: { type: 'string', required: false, desc: '交易仓待确认等级（慢变量）' },
      trade_pending_since: { type: 'string', required: false, desc: '交易仓待确认起始日' },
      trade_changed_at: { type: 'date', required: false, desc: '交易仓等级最近调整日（慢变量）' },
      core_ratio_changed_at: { type: 'date', required: false, desc: '核心仓比例最近调整日（慢变量）' },
      pending_grade: { type: 'string', required: false, desc: '待确认的核心仓等级（慢变量）' },
      pending_since: { type: 'string', required: false, desc: '待确认起始日' },
      shares: { type: 'number', required: false, desc: '持仓份数（操作记录自动累计，供自动算仓）' },
      avg_cost: { type: 'number', required: false, desc: '成本' },
      updated_at: { type: 'date', required: true, desc: '' }
    },
    indexes: [
      { name: 'uk_code', keys: [{ field: 'code', direction: 'asc' }], unique: true }
    ]
  },
  {
    name: COLLECTIONS.PORTFOLIO_SNAPSHOT,
    fields: {
      snapshot_date: { type: 'string', required: true, desc: 'YYYY-MM-DD' },
      total_asset: { type: 'number', required: false, desc: '总资产（持股市值+现金）' },
      cash_balance: { type: 'number', required: false, desc: '现金余额（元，随买卖变、不随行情变）' },
      trade_cash_flow: { type: 'number', required: false, desc: '本快照现金已计入的成交净现金流（元）' },
      holdings_mv: { type: 'number', required: false, desc: '持股市值合计（元）' },
      asset_source: { type: 'string', required: false, desc: 'live=市值+现金；manual=后台录入' },
      tech_position: { type: 'number', required: false, desc: '科技仓位%（storage+ai_network+semi_equip）' },
      gold_position: { type: 'number', required: false, desc: '黄金仓位%' },
      cash_ratio: { type: 'number', required: false, desc: '现金比例%' },
      total_pnl: { type: 'number', required: false, desc: '浮盈' },
      strategic_cash: { type: 'number', required: false, desc: '战略防守现金%' },
      deployable_cash: { type: 'number', required: false, desc: '可部署现金%' },
      semi_position: { type: 'number', required: false, desc: '半导体仓位%（storage+semi_equip）' },
      drug_position: { type: 'number', required: false, desc: '创新药仓位%（biotech）' },
      market_regime: { type: 'string', required: false, desc: '组合环境 aggressive/structural/range/defensive/crisis' },
      // ---- V3.6.1 Safety Hardening R1：只读诊断（真实现金/隐性杠杆 + regime 单一真相）----
      cash_ratio_raw: { type: 'number', required: false, desc: 'R1 未夹钳现金比例%（可 <0，暴露 book>100%）' },
      leverage_excess: { type: 'number', required: false, desc: 'R1 隐性杠杆超出量%（= max(0, total_position-100)）' },
      overbooked: { type: 'boolean', required: false, desc: 'R1 是否超配（book>100%）' },
      decision_market_regime: { type: 'string', required: false, desc: 'R1 决策路径实际使用的 regime（与 market_regime 并列对照）' },
      market_regime_divergent: { type: 'boolean', required: false, desc: 'R1 决策 regime ≠ 快照 regime' },
      market_regime_sources: { type: 'string', required: false, desc: 'R1 两条 regime 来源标识（decision_source|snapshot_source）' },
      w5_majority_gate_reachable: { type: 'boolean', required: false, desc: 'R1 W5 多数闸是否可达（宽基指数个数 ≥ 闸门下限）' },
      index_state_count: { type: 'number', required: false, desc: 'R1 参与打分的宽基指数个数' },
      portfolio_detected_etf_count: { type: 'number', required: false, desc: 'R1 诊断：探测到的标的数量（universe 声明值，非决策输入）' },
      portfolio_mode_expected: { type: 'boolean', required: false, desc: 'R1 诊断：按标的数量本应处于组合轨' },
      portfolio_mode_effective: { type: 'boolean', required: false, desc: 'R1 诊断：实际生效轨（isV3PortfolioMode 结果）' },
      portfolio_mode_suspected_mismatch: { type: 'boolean', required: false, desc: 'R1 诊断：本应组合轨但实际跑单票轨' },
      production_advisory_engine: { type: 'string', required: false, desc: '人工主建议引擎 gen1/v3.6.1' },
      risk_core_engine: { type: 'string', required: false, desc: '风险骨架引擎，固定 v3.6.1' },
      ml_advisory_enabled: { type: 'boolean', required: false, desc: 'Gen-1 Advisory 总闸' },
      ml_fast_path_enabled: { type: 'boolean', required: false, desc: 'Gen-1 Fast Path 人工建议闸门' },
      ml_execution_enabled: { type: 'boolean', required: false, desc: '自动/券商执行闸门，必须为 false' },
      positions: { type: 'array', required: true, desc: '[{code,position,value,core,trade}]' }
    },
    indexes: [
      { name: 'uk_date', keys: [{ field: 'snapshot_date', direction: 'asc' }], unique: true }
    ]
  },
  {
    name: COLLECTIONS.DECISION_RESULT,
    fields: {
      code: { type: 'string', required: true, desc: '' },
      decision_date: { type: 'string', required: true, desc: '决策日 YYYY-MM-DD' },
      w_state: { type: 'string', required: true, desc: '' },
      d_state: { type: 'string', required: true, desc: '' },
      h_state: { type: 'string', required: true, desc: '' },
      v_state: { type: 'string', required: true, desc: '' },
      f_state: { type: 'string', required: true, desc: '' },
      c_state: { type: 'string', required: true, desc: '' },
      risk_flag: { type: 'string', required: true, desc: '' },
      risk_override: { type: 'boolean', required: true, desc: '' },
      premium_flag: { type: 'string', required: false, desc: '正常/轻度溢价/明显溢价/极端溢价' },
      scores: { type: 'object', required: true, desc: '{trend,volume,fundamental,crowding,risk,total}' },
      opportunity_score: { type: 'number', required: true, desc: '机会分' },
      final_action: { type: 'string', required: true, desc: '观察/建仓/加仓/持有/减仓/清仓' },
      target_position: { type: 'number', required: false, desc: '[deprecated] 等价 final_target' },
      opportunity_grade: { type: 'string', required: false, desc: '机会等级 A~F' },
      opportunity_factor: { type: 'number', required: false, desc: '机会系数' },
      target_min: { type: 'number', required: false, desc: '三档目标下限' },
      target_std: { type: 'number', required: false, desc: '三档标准目标' },
      target_max: { type: 'number', required: false, desc: '三档目标上限' },
      final_target: { type: 'number', required: false, desc: '最终目标仓位%（经组合约束）' },
      v361_baseline_stage: { type: 'string', required: false, desc: 'V3.6.1 基线阶段（Gen-1 Advisory 对照）' },
      v361_baseline_target: { type: 'number', required: false, desc: 'V3.6.1 基线目标仓位%' },
      v361_baseline_action: { type: 'string', required: false, desc: 'V3.6.1 基线动作' },
      gen1_effective_stage: { type: 'string', required: false, desc: 'Gen-1 Advisory 有效阶段' },
      gen1_advisory_target: { type: 'number', required: false, desc: 'Gen-1 Advisory 主建议目标仓位%' },
      gen1_advisory_action: { type: 'string', required: false, desc: 'Gen-1 Advisory 主建议动作' },
      ml_advisory_effective: { type: 'boolean', required: false, desc: '本次是否由 Gen-1 影响人工主建议' },
      ml_model_id: { type: 'string', required: false, desc: '生效/观察模型 ID' },
      position_gap: { type: 'number', required: false, desc: '仓位缺口 final_target - current' },
      core_position: { type: 'number', required: false, desc: '建议核心仓%' },
      trade_position: { type: 'number', required: false, desc: '建议交易仓%' },
      suggested_position: { type: 'number', required: false, desc: '本次建议调整到仓位%' },
      add_mode: { type: 'string', required: false, desc: '横盘加仓/突破加仓/无' },
      add_eligibility: { type: 'object', required: false, desc: '加仓资格 8 项 {trend,structure,volume,fund,chase,limit,sector,risk,overall}' },
      cooldown_days: { type: 'number', required: false, desc: '距下次可加仓剩余交易日' },
      over_alloc_status: { type: 'string', required: false, desc: '正常/轻度/中度/明显/极端' },
      next_add_condition: { type: 'string', required: false, desc: '下一加仓条件' },
      decision_reason: { type: 'object', required: false, desc: 'V3 正式决策主因（{code, text, ...}）' },
      strategy_revision: { type: 'string', required: false, desc: 'V3 核心策略修订版（如 v3.6.3）' },
      v38_shadow_status: { type: 'string', required: false, desc: 'V3.8 影子执行状态（AVAILABLE/FAILED/DISABLED）' },
      explain_chain: { type: 'array', required: true, desc: '[{step,condition,result}] 决策链' },
      rule_hits: { type: 'array', required: false, desc: '命中 P0~P7 规则' },
      account_split_revision: { type: 'number', required: false, desc: '决策计算时使用的账户分仓修订号' },
      // ---- GE03-02：Gen-1 runtime 写入字段登记补齐（registered ↔ actual write 对齐）----
      // 来源：src/common/utils/gen1-overlay.js 的显式写入（本轮前仅存在于运行期、未登记）。
      // ⛔ 纯登记（字段可发现性与契约完整性），不参与任何 production 计算。
      // —— Safety Core Permission（唯一许可来源）
      ml_rule_permission: { type: 'string', required: false, desc: 'Safety Core 许可（PERMIT/BLOCK 等）—— 对外唯一许可来源' },
      ml_rule_permission_reason_code: { type: 'string', required: false, desc: 'Safety Core 许可原因码' },
      ml_rule_permission_reason: { type: 'string', required: false, desc: 'Safety Core 许可原因文本' },
      ml_rule_permission_source: { type: 'string', required: false, desc: '许可来源（默认 SAFETY_CORE）' },
      // —— EOD 阶段预检（与 Safety 分列，避免混淆）
      eod_precheck_permission: { type: 'string', required: false, desc: 'EOD 阶段预检许可' },
      eod_precheck_reason_code: { type: 'string', required: false, desc: 'EOD 预检原因码' },
      eod_precheck_reason: { type: 'string', required: false, desc: 'EOD 预检原因文本' },
      // —— G1.1-01 Model Candidate（Safety PERMIT ≠ 模型触发）
      gen1_model_candidate: { type: 'boolean', required: false, desc: '模型是否真的触发' },
      gen1_model_candidate_reason_code: { type: 'string', required: false, desc: '模型未触发原因码' },
      gen1_model_probability: { type: 'number', required: false, desc: '模型校准概率' },
      gen1_model_threshold_p: { type: 'number', required: false, desc: '模型触发阈值 P' },
      // —— Gen-1 授权档 / canary 输入资格
      gen1_authority: { type: 'string', required: false, desc: 'Gen-1 authority 档（OFF/SHADOW/ADVISORY/CANARY/GUARDED_EFFECTIVE）' },
      gen1_canary_eligible: { type: 'boolean', required: false, desc: 'canary 输入资格（effective_canary）' },
      // —— G1.2-01 健康唯一真相（持久化 latch）+ 信号快照分列
      gen1_health_status: { type: 'string', required: false, desc: '持久化 latch 健康（唯一对外真相）' },
      gen1_health_source: { type: 'string', required: false, desc: '健康来源（默认 GEN1_HEALTH_STATE_LATCH）' },
      gen1_health_gate_status: { type: 'string', required: false, desc: '健康闸 ACTIVE/PENDING/READ_ERROR' },
      gen1_health_manual_review_required: { type: 'boolean', required: false, desc: '健康降级需人工复核' },
      gen1_health_economic_status: { type: 'string', required: false, desc: '经济健康 PENDING/OK/WARNING/DEGRADED/ML_OFF' },
      gen1_health_read_reason_code: { type: 'string', required: false, desc: '健康读取原因码' },
      gen1_signal_health_snapshot: { type: 'object', required: false, desc: '当日信号侧健康快照（与 latch 分列）' },
      // —— Canary 反事实（单只意图）
      gen1_canary_target: { type: 'number', required: false, desc: 'canary 单只意图 target' },
      gen1_canary_action: { type: 'string', required: false, desc: 'canary 动作' },
      gen1_canary_delta: { type: 'number', required: false, desc: 'canary − baseline' },
      gen1_canary_effective: { type: 'boolean', required: false, desc: 'canary 是否生效' },
      gen1_canary_reason_code: { type: 'string', required: false, desc: 'canary 未生效原因码' },
      gen1_canary_clamped: { type: 'boolean', required: false, desc: '组合层科技额度 clamp' },
      gen1_canary_sector_remaining: { type: 'number', required: false, desc: 'clamp 后赛道剩余额度' },
      gen1_canary_suggested_position: { type: 'number', required: false, desc: 'canary 建议执行仓（实际占用口径）' },
      // —— G1.3-01/04 完整组合反事实（共享 cap 后、账本实际采用）
      gen1_counterfactual_target: { type: 'number', required: false, desc: '组合一致后的实际 target（可能 ≠ 单只意图）' },
      gen1_counterfactual_delta: { type: 'number', required: false, desc: '反事实 − baseline' },
      gen1_counterfactual_suggested_position: { type: 'number', required: false, desc: '反事实建议执行仓（账本占用依据）' },
      gen1_counterfactual_clamped: { type: 'boolean', required: false, desc: '反事实是否被 clamp' },
      gen1_counterfactual_sector_remaining: { type: 'number', required: false, desc: '反事实赛道剩余额度' },
      gen1_counterfactual_stage_changed: { type: 'boolean', required: false, desc: '阶段是否被共享硬约束改变' },
      gen1_counterfactual_baseline_floor_breached: { type: 'boolean', required: false, desc: '目标被压到 baseline 之下（组合所致，非模型降级）' },
      // ---- WP-G1-GE-02：Guarded Effective 采纳审计（章程 §6.1，纯审计，不参与 production 计算）----
      decision_source: { type: 'string', required: false, desc: 'V361_SAFETY_CORE | V361_SAFETY_CORE_WITH_GEN1' },
      gen1_run_id: { type: 'string', required: false, desc: '当日 Gen-1 EOD 运行标识（ml_shadow_signal.signal_run_id）' },
      gen1_candidate_hash: { type: 'string', required: false, desc: '候选输入稳定哈希（~ 分隔 + 字典序 + | + sha256）' },
      gen1_adopted: { type: 'boolean', required: false, desc: 'Gen-1 候选是否被采纳进生产计算（GE-02 恒 false）' },
      gen1_reject_reason_code: { type: 'string', required: false, desc: '未采纳原因码' },
      gen1_safety_core_adjust_reason: { type: 'string', required: false, desc: 'V3 采纳后又被裁剪的原因' },
      gen1_guarded_baseline_stage: { type: 'string', required: false, desc: 'baseline 阶段' },
      gen1_guarded_effective_stage: { type: 'string', required: false, desc: 'guarded 重跑使用的阶段（S4）' },
      gen1_guarded_baseline_target: { type: 'number', required: false, desc: 'baseline target' },
      gen1_guarded_result_target: { type: 'number', required: false, desc: 'guarded V3 重算 target' },
      gen1_guarded_delta: { type: 'number', required: false, desc: 'guarded − baseline' },
      gen1_guarded_selector_source: { type: 'string', required: false, desc: 'BASELINE | GUARDED（GE-02 恒 BASELINE）' },
      gen1_guarded_shadow_source: { type: 'string', required: false, desc: 'GE-03：Guarded Shadow 并行来源标识（V361_RERUN_S4_GUARDED_SHADOW）；未产出 shadow 时 null' },
      gen1_effective_guarded: { type: 'boolean', required: false, desc: '受控阶段输入资格是否成立（≠ 生产写权限）' },
      gen1_guarded_reason_code: { type: 'string', required: false, desc: '守住门未通过时的首个原因码' },
      gen1_guarded_freeze_seal_status: { type: 'string', required: false, desc: 'MISSING/PENDING/APPROVED/REVOKED（与 runtime_status 同名登记）' },
      gen1_guarded_evidence_seal_status: { type: 'string', required: false, desc: 'MISSING/PENDING/PASS/FAIL（与 runtime_status 同名登记）' },
      // ---- V3.6.1 Safety Hardening R1：只读诊断字段登记（纯登记，不参与 production 计算）----
      trend_stage_state: { type: 'object', required: false, desc: 'V3.6 trend stage 持久化状态；R1 起含交易日锚点 last_evaluated_trade_date / day_start_state（同一 calc_date 幂等）以及 pending/persistence/soft_down/s5_risk 四个 last_counted_date' },
      version: { type: 'number', required: true, desc: '参数版本' }
    },
    indexes: [
      { name: 'uk_code_date', keys: [{ field: 'code', direction: 'asc' }, { field: 'decision_date', direction: 'asc' }], unique: true },
      { name: 'idx_date', keys: [{ field: 'decision_date', direction: 'asc' }], unique: false }
    ]
  },
  {
    name: COLLECTIONS.TRADE_LOG,
    fields: {
      trade_date: { type: 'string', required: true, desc: 'YYYY-MM-DD' },
      code: { type: 'string', required: true, desc: '' },
      action: { type: 'string', required: true, desc: 'buy/sell' },
      shares: { type: 'number', required: true, desc: '份额' },
      price: { type: 'number', required: true, desc: '价格' },
      amount: { type: 'number', required: false, desc: '金额' },
      reason: { type: 'string', required: false, desc: '原因' },
      decision_id: { type: 'string', required: false, desc: '关联决策 _id' },
      position_after: { type: 'number', required: false, desc: '操作后仓位%' },
      split_core_ratio: { type: 'number', required: false, desc: '系统登记成交时采用的已确认核心比例' },
      add_mode: { type: 'string', required: false, desc: '建仓时 add_mode（横盘加仓/突破加仓/无），供冷静期按上次买入模式计算' }
    },
    indexes: [
      { name: 'idx_trade_date', keys: [{ field: 'trade_date', direction: 'asc' }], unique: false },
      { name: 'idx_code', keys: [{ field: 'code', direction: 'asc' }], unique: false }
    ]
  },
  {
    name: COLLECTIONS.PARAM_CONFIG,
    fields: {
      key: { type: 'string', required: true, desc: 'sideway_days / volume_ratio / weight.opportunity 等' },
      value: { type: 'object', required: true, desc: '当前值（数字/对象）' },
      prev_value: { type: 'object', required: false, desc: '上一值（改参对比）' },
      description: { type: 'string', required: false, desc: '说明' },
      category: { type: 'string', required: false, desc: '阈值/权重/仓位' },
      version: { type: 'number', required: true, desc: '每次改动 +1' },
      updated_at: { type: 'date', required: true, desc: '' }
    },
    indexes: [
      { name: 'uk_key', keys: [{ field: 'key', direction: 'asc' }], unique: true }
    ]
  },
  {
    name: COLLECTIONS.FETCH_LOG,
    fields: {
      source: { type: 'string', required: true, desc: 'akshare/eastmoney/tencent/sina/fred' },
      fetch_time: { type: 'date', required: true, desc: '' },
      status: { type: 'string', required: true, desc: 'success/fail/partial' },
      item_count: { type: 'number', required: false, desc: '抓取条数' },
      error: { type: 'string', required: false, desc: '错误信息' },
      task_name: { type: 'string', required: false, desc: '触发任务' },
      duration_ms: { type: 'number', required: false, desc: '耗时' }
    },
    indexes: [
      { name: 'idx_source_status', keys: [{ field: 'source', direction: 'asc' }, { field: 'status', direction: 'asc' }], unique: false },
      { name: 'idx_fetch_time', keys: [{ field: 'fetch_time', direction: 'asc' }], unique: false }
    ]
  },
  {
    name: COLLECTIONS.NEWS_FEED,
    fields: {
      code: { type: 'string', required: true, desc: '关联 ETF 代码' },
      sector: { type: 'string', required: true, desc: '赛道' },
      title: { type: 'string', required: true, desc: '公告/新闻标题' },
      sec_name: { type: 'string', required: false, desc: '公司/机构名' },
      publish_time: { type: 'date', required: true, desc: '发布时间' },
      direction: { type: 'string', required: true, desc: 'positive/negative/neutral 关键词初筛' },
      confidence: { type: 'number', required: true, range: [0, 1], desc: '方向置信度 0~1' },
      source: { type: 'string', required: true, desc: 'cninfo 等' },
      url: { type: 'string', required: false, desc: '公告链接' },
      status: { type: 'string', required: true, desc: 'new/processed/extract_empty（无有效指标，可重试）' },
      created_at: { type: 'date', required: true, desc: '入库时间' },
      stock_code: { type: 'string', required: false, desc: '重仓股代码' },
      stock_name: { type: 'string', required: false, desc: '重仓股名称' },
      holding_weight: { type: 'number', required: false, desc: '占净值%' },
      summary: { type: 'string', required: false, desc: '快讯摘要' }
    },
    indexes: [
      { name: 'idx_code_time', keys: [{ field: 'code', direction: 'asc' }, { field: 'publish_time', direction: 'asc' }], unique: false },
      { name: 'idx_status', keys: [{ field: 'status', direction: 'asc' }], unique: false }
    ]
  },
  {
    name: COLLECTIONS.ETF_HOLDINGS,
    fields: {
      code: { type: 'string', required: true, desc: 'ETF 代码' },
      stock_code: { type: 'string', required: true, desc: '重仓股代码' },
      stock_name: { type: 'string', required: true, desc: '重仓股名称' },
      weight: { type: 'number', required: true, desc: '占净值%' },
      rank: { type: 'number', required: true, desc: '1~10' },
      market: { type: 'string', required: false, desc: 'cn/hk/kr/us' },
      report_date: { type: 'string', required: true, desc: '持仓截止日 YYYY-MM-DD' },
      updated_at: { type: 'date', required: true, desc: '' }
    },
    indexes: [
      { name: 'uk_etf_stock_date', keys: [{ field: 'code', direction: 'asc' }, { field: 'stock_code', direction: 'asc' }, { field: 'report_date', direction: 'asc' }], unique: true }
    ]
  },
  {
    name: COLLECTIONS.FUNDAMENTAL_EVIDENCE,
    fields: {
      code: { type: 'string', required: true, desc: 'ETF 代码' },
      indicator: { type: 'string', required: true, desc: '雷达指标 key' },
      week_date: { type: 'string', required: true, desc: '自然周周一 YYYY-MM-DD' },
      title: { type: 'string', required: true, desc: '标题' },
      stock_code: { type: 'string', required: false, desc: '重仓股代码' },
      stock_name: { type: 'string', required: false, desc: '重仓股名称' },
      holding_weight: { type: 'number', required: false, desc: '占净值%' },
      grade: { type: 'number', required: false, desc: '定性 1~5' },
      direction: { type: 'string', required: false, desc: '量化方向' },
      score: { type: 'number', required: false, desc: '量化强度分' },
      confidence: { type: 'number', required: true, range: [0, 1], desc: '置信度' },
      source: { type: 'string', required: true, desc: 'deepseek/sec/manual_veto' },
      reason: { type: 'string', required: false, desc: '判定理由' },
      news_id: { type: 'string', required: false, desc: 'news_feed._id' },
      created_at: { type: 'date', required: true, desc: '' }
    },
    indexes: [
      { name: 'idx_code_ind_week', keys: [{ field: 'code', direction: 'asc' }, { field: 'indicator', direction: 'asc' }, { field: 'week_date', direction: 'asc' }], unique: false }
    ]
  },
  {
    name: COLLECTIONS.MARKET_ENV,
    fields: {
      index_code: { type: 'string', required: true, desc: '指数代码，如 000300' },
      name: { type: 'string', required: false, desc: '指数名称' },
      trade_date: { type: 'string', required: false, desc: '最新周线日期 YYYY-MM-DD' },
      weekly_bars: { type: 'array', required: false, desc: '最近 60 根周线 [{date,open,high,low,close,volume}]' },
      updated_at: { type: 'date', required: false, desc: '' }
    },
    indexes: [
      { name: 'uk_index_code', keys: [{ field: 'index_code', direction: 'asc' }], unique: true }
    ]
  },
  {
    name: COLLECTIONS.GLOBAL_QUOTE,
    fields: {
      symbol: { type: 'string', required: true, desc: '行情 symbol，如 usMU/usNDX/KS11' },
      name: { type: 'string', required: false, desc: '标的名称' },
      code: { type: 'string', required: false, desc: '代码，如 MU/NDX/KS11' },
      market: { type: 'string', required: true, desc: 'us/us_index/em_index' },
      related: { type: 'string', required: false, desc: '关联 ETF 代码或 ALL' },
      factor: { type: 'string', required: false, desc: '传导因子说明' },
      trade_date: { type: 'string', required: true, desc: '交易日 YYYY-MM-DD' },
      open: { type: 'number', required: false, desc: '开盘' },
      high: { type: 'number', required: false, desc: '最高' },
      low: { type: 'number', required: false, desc: '最低' },
      close: { type: 'number', required: true, desc: '收盘' },
      volume: { type: 'number', required: false, desc: '成交量' },
      pct_change: { type: 'number', required: false, desc: '日涨跌幅%' }
    },
    indexes: [
      { name: 'uk_symbol_trade', keys: [{ field: 'symbol', direction: 'asc' }, { field: 'trade_date', direction: 'asc' }], unique: true }
    ]
  },
  {
    name: COLLECTIONS.GLOBAL_FINANCIAL,
    fields: {
      symbol: { type: 'string', required: true, desc: '行情 symbol，如 usMU' },
      name: { type: 'string', required: false, desc: '公司名' },
      code: { type: 'string', required: false, desc: '代码，如 MU' },
      cik: { type: 'string', required: false, desc: 'SEC CIK' },
      related: { type: 'array', required: false, desc: '关联 ETF 代码数组' },
      factor: { type: 'string', required: false, desc: '传导因子' },
      entity_name: { type: 'string', required: false, desc: 'SEC 实体名' },
      period_end: { type: 'string', required: true, desc: '财报期截止日 YYYY-MM-DD' },
      form: { type: 'string', required: false, desc: '10-Q/10-K' },
      fy: { type: 'number', required: false, desc: '财年' },
      fp: { type: 'string', required: false, desc: '季度 Q1/Q2/Q3/FY' },
      filed: { type: 'string', required: false, desc: '提交日' },
      revenue: { type: 'number', required: false, desc: '单季营收(美元)' },
      revenue_yoy: { type: 'number', required: false, desc: '营收同比%' },
      net_income: { type: 'number', required: false, desc: '单季净利(美元)' },
      net_income_yoy: { type: 'number', required: false, desc: '净利同比%' },
      gross_profit: { type: 'number', required: false, desc: '单季毛利(美元)' },
      gross_margin: { type: 'number', required: false, desc: '毛利率%' },
      operating_income: { type: 'number', required: false, desc: '营业利润(美元)' },
      rd_expense: { type: 'number', required: false, desc: '研发费用(美元)' },
      inventory: { type: 'number', required: false, desc: '库存(美元)' },
      inventory_qoq: { type: 'number', required: false, desc: '库存环比%' },
      capex_ytd: { type: 'number', required: false, desc: 'CapEx累计(美元)' },
      eps: { type: 'number', required: false, desc: '每股收益(美元)' },
      created_at: { type: 'date', required: false, desc: '创建时间' }
    },
    indexes: [
      { name: 'uk_symbol_period', keys: [{ field: 'symbol', direction: 'asc' }, { field: 'period_end', direction: 'asc' }], unique: true }
    ]
  },
  {
    name: COLLECTIONS.MACRO,
    fields: {
      indicator: { type: 'string', required: true, desc: '指标 key：cpi/pmi/ppi/gdp' },
      name: { type: 'string', required: false, desc: '指标名称' },
      report_date: { type: 'string', required: true, desc: '报告期 YYYY-MM' },
      period_label: { type: 'string', required: false, desc: '报告期标签，如 2026年07月份' },
      value: { type: 'number', required: true, desc: '核心指标值' },
      unit: { type: 'string', required: false, desc: '单位 % / 亿元 / 空' },
      note: { type: 'string', required: false, desc: '对决策的影响说明' },
      updated_at: { type: 'date', required: false, desc: '更新时间' }
    },
    indexes: [
      { name: 'uk_ind_date', keys: [{ field: 'indicator', direction: 'asc' }, { field: 'report_date', direction: 'asc' }], unique: true }
    ]
  },
  {
    name: COLLECTIONS.ML_SHADOW_SIGNAL,
    fields: {
      date: { type: 'string', required: true, desc: '信号日 YYYY-MM-DD' },
      source_trade_date: { type: 'string', required: false, desc: '推理所用 EOD 交易日 YYYY-MM-DD' },
      code: { type: 'string', required: true, desc: 'ETF 代码' },
      stage: { type: 'string', required: false, desc: '趋势阶段' },
      ml_probability: { type: 'number', required: false, desc: '原始概率' },
      calibrated_probability: { type: 'number', required: false, desc: '校准概率' },
      ml_fast: { type: 'boolean', required: false, desc: '是否 ML 快速意图' },
      rule_gate: { type: 'string', required: false, desc: 'PERMIT/BLOCK' },
      permission_hit: { type: 'boolean', required: false, desc: '许可命中' },
      fast_path_would_trigger: { type: 'boolean', required: false, desc: '若开闸是否会触发' },
      signal_status: { type: 'string', required: false, desc: 'NO_OPPORTUNITY/OBSERVED/CANDIDATE/BLOCKED/DEGRADED' },
      ml_counterfactual_target: { type: 'number', required: false, desc: '反事实目标仓' },
      v361_target: { type: 'number', required: false, desc: '正式目标仓（记录）' },
      delta_target: { type: 'number', required: false, desc: '差额' },
      decision_hash: { type: 'string', required: false, desc: '决策哈希' },
      feature_schema_hash: { type: 'string', required: false, desc: '冻结特征 schema 哈希' },
      model_id: { type: 'string', required: false, desc: '规范模型 ID' },
      ml_model_id: { type: 'string', required: false, desc: '模型 ID' },
      ml_effective: { type: 'boolean', required: false, desc: '底层信号是否直接写入交易决策（保持 false）' },
      ml_advisory_enabled: { type: 'boolean', required: false, desc: '是否允许 Gen-1 Advisory' },
      advisory_effective: { type: 'boolean', required: false, desc: '本行是否满足 Advisory 候选条件' },
      ml_execution_enabled: { type: 'boolean', required: false, desc: '自动/券商执行，必须为 false' },
      updated_at: { type: 'string', required: false, desc: '更新时间 ISO' }
    },
    indexes: [
      { name: 'uk_date_code', keys: [{ field: 'date', direction: 'desc' }, { field: 'code', direction: 'asc' }], unique: true },
      { name: 'idx_code_date', keys: [{ field: 'code', direction: 'asc' }, { field: 'date', direction: 'desc' }], unique: false }
    ]
  },

  /* ===== WP-G1.3 G1.3-10：补齐「constants 有、SCHEMAS 缺」的运行时集合 =====
   * 之前 G1.1-03 新增的 gen1_health_state（以及既有 runtime_status / shadow_v3_log /
   * Gen-2 · Integrated Shadow 集合）只登记在 constants.js，未进入 SCHEMAS →
   * init-collections.js 不会创建它们，线上是否存在完全靠人工保证。
   * 对 gen1_health_state 而言这是**上线前置风险**：集合缺失会被健康读取判为
   * READ_ERROR → ML_OFF → Canary 关闭（fail-closed 正确，但会让人误判为接线 bug）。
   * 由 `tests/schema-collections-parity.test.js` 守卫：constants 与 SCHEMAS 必须一一对应。
   */
  {
    name: COLLECTIONS.RUNTIME_STATUS,
    fields: {
      key: { type: 'string', required: true, desc: "固定 'runtime-status'（单文档，运行状态单一真相）" },
      production_engine: { type: 'string', required: false, desc: '生产引擎版本（V3.6.1）' },
      shadow_engine: { type: 'string', required: false, desc: '对照/shadow 引擎版本（V3.8）' },
      ml_effective: { type: 'boolean', required: false, desc: 'legacy alias，单向派生自 gen1_guarded_effective_active' },
      gen1_authority: { type: 'string', required: false, desc: 'OFF/SHADOW/ADVISORY/CANARY/GUARDED_EFFECTIVE/PRODUCTION（PRODUCTION 不可达）' },
      gen1_health_status: { type: 'string', required: false, desc: '持久化 latch 健康（唯一真相）' },
      gen1_health_gate_status: { type: 'string', required: false, desc: 'ACTIVE/PENDING/READ_ERROR' },
      gen1_allow_advisory: { type: 'boolean', required: false, desc: '是否允许 ADVISORY' },
      gen1_allow_canary: { type: 'boolean', required: false, desc: '是否允许 CANARY' },
      // ---- WP-G1-GE-02：Guarded Effective 运行状态（章程 §6.2 + 封印可观测）----
      gen1_guarded_effective_authorized: { type: 'boolean', required: false, desc: 'Key 1 成立' },
      gen1_guarded_effective_evidence_allowed: { type: 'boolean', required: false, desc: 'Key 3 成立（PASS 且 evidence_positive 且事件 >= 30）' },
      gen1_guarded_effective_health_allowed: { type: 'boolean', required: false, desc: '运行时 Health 门成立（health=OK 且 gate_status 显式 ACTIVE）' },
      gen1_guarded_effective_active: { type: 'boolean', required: false, desc: 'effective_guarded 合成结果' },
      gen1_guarded_effective_invocations: { type: 'number', required: false, desc: '真实采纳次数（selector 采纳 guarded 结果）；**不是**资格成立次数。GE-02 恒 0' },
      gen1_guarded_shadow_eligible_count: { type: 'number', required: false, desc: 'GE-03：本轮满足 guarded shadow eligibility 的次数（⛔ 不是采纳次数、⛔ 不是 Evidence 事件）' },
      gen1_guarded_shadow_invocations: { type: 'number', required: false, desc: 'GE-03：本轮实际完成 Guarded Shadow V3 rerun 的次数（⛔ 不是采纳次数、⛔ 不是 Evidence 事件）' },
      gen1_guarded_freeze_seal_status: { type: 'string', required: false, desc: 'MISSING/PENDING/APPROVED/REVOKED' },
      gen1_guarded_freeze_seal_reason_code: { type: 'string', required: false, desc: 'Freeze Seal 未通过原因码' },
      gen1_guarded_evidence_seal_status: { type: 'string', required: false, desc: 'MISSING/PENDING/PASS/FAIL' },
      gen1_guarded_evidence_seal_reason_code: { type: 'string', required: false, desc: 'Evidence Seal 未通过原因码（含 EVIDENCE_SEAL_NOT_POSITIVE）' },
      gen1_guarded_evidence_independent_events: { type: 'number', required: false, desc: '独立事件数（证据门硬前置 >= 30）' },
      gen1_guarded_selector_source: { type: 'string', required: false, desc: '权威结果来源（GE-02 恒 BASELINE）' },
      gen1_counterfactual_canary_active: { type: 'boolean', required: false, desc: '反事实通路本轮是否 active' },
      gen1_counterfactual_ledger_ok: { type: 'boolean', required: false, desc: '反事实账本是否未越 cap' },
      gen1_production_write: { type: 'boolean', required: false, desc: '恒 false' },
      gen1_auto_execution: { type: 'boolean', required: false, desc: '恒 false' },
      /* ---- V3.6.5 (B1)：run 完整性 telemetry（只读字段，不参与任何决策计算）----
       * 写入方 = cloudfunctions/runDecisionEngine/index.js（runtimeStatus 对象 → upsert RUNTIME_STATUS）。
       * 此前只写未登记 ⇒ gen1-ge03-regression-guard 的 D12 前向守卫打红；此处补齐登记。 */
      v365_mode: { type: 'string', required: false, desc: "V3.6.5 运行模式：'ENFORCE' 或 'LEGACY'" },
      v365_run_integrity: { type: 'object', required: false, desc: 'V3.6.5 run 完整性 telemetry（buildRunTelemetry 输出，只读）' },
      v365_finality_status: { type: 'string', required: false, desc: 'run 终局状态 COMPLETE/PARTIAL/FAILED' },
      v365_authoritative_published: { type: 'boolean', required: false, desc: '⚠️ DEPRECATED（OD-6 批2）：按 mode !== ENFORCE 推断"已发布" —— 推理链错误；值未改，请改用 v365_authoritative_publish_status' },
      /** OD-6 批2 派生字段：反映真相（null=LEGACY / PROMOTED / NOT_PROMOTED / PROMOTION_FAILED） */
      v365_authoritative_publish_status: { type: 'string', required: false, desc: 'authoritative 发布状态（派生；⛔ 不由 mode 推断）' },
      /** R2-c：CAS 提升是否被尝试（null=非 ENFORCE；false=计划未达 PROMOTE 或未授权；true=已执行 CAS 尝试） */
      v365_promotion_attempted: { type: 'boolean', required: false, desc: 'R2-c：本轮是否真正执行了 CAS 指针提升尝试' },
      /** R2-c：结构化 CAS 拒因（STALE_EXPECTED_POINTER / NON_MONOTONIC_REVISION / ALREADY_ACTIVE …） */
      v365_cas_reason: { type: 'string', required: false, desc: 'R2-c：CAS 结构化拒因（无拒因 ⇒ null）' },
      /** R2-d：唯一 history row 写入结果（null=非 ENFORCE / not_written / ok / failed） */
      v365_history_status: { type: 'string', required: false, desc: 'R2-d：run_history 写入结果' },
      /** R2-d：history 写失败原因（⛔ 失败不得静默；成功 ⇒ null） */
      v365_history_write_error: { type: 'string', required: false, desc: 'R2-d：run_history 写失败原因' },
      updated_at: { type: 'string', required: false, desc: '更新时间 ISO' }
    },
    indexes: [{ name: 'uk_key', keys: [{ field: 'key', direction: 'asc' }], unique: true }]
  },
  {
    name: COLLECTIONS.GEN1_HEALTH_STATE,
    fields: {
      key: { type: 'string', required: true, desc: "固定 'gen1-health-state'（单文档持久化 latch）" },
      current_health: { type: 'string', required: false, desc: '本轮即时健康 OK/WARNING/DEGRADED/ML_OFF' },
      latched_health: { type: 'string', required: true, desc: '对外权威健康（含 latch 效果）' },
      manual_review_required: { type: 'boolean', required: false, desc: 'DEGRADED/ML_OFF 需人工复核' },
      degraded_at: { type: 'string', required: false, desc: '进入降级时间 ISO' },
      ml_off_at: { type: 'string', required: false, desc: '进入停用时间 ISO' },
      reviewed_at: { type: 'string', required: false, desc: '人工复核时间 ISO' },
      reviewed_by: { type: 'string', required: false, desc: '人工复核人' },
      recovery_allowed: { type: 'boolean', required: false, desc: '是否已允许恢复' },
      runtime_data_health: { type: 'string', required: false, desc: '运行时数据健康 OK/DEGRADED/BLOCKED' },
      economic_health: { type: 'string', required: false, desc: '经济健康 PENDING/OK/WARNING/DEGRADED/ML_OFF' },
      economic: { type: 'object', required: false, desc: '经济健康明细（独立事件数等）' },
      updated_at: { type: 'string', required: false, desc: '更新时间 ISO' }
    },
    indexes: [{ name: 'uk_key', keys: [{ field: 'key', direction: 'asc' }], unique: true }]
  },
  {
    name: COLLECTIONS.SHADOW_V3_LOG,
    fields: {
      snap_date: { type: 'string', required: true, desc: '快照日 YYYY-MM-DD' },
      payload: { type: 'object', required: false, desc: 'V3.8 对照明细' },
      updated_at: { type: 'date', required: false, desc: '更新时间' }
    },
    indexes: [{ name: 'idx_snap_date', keys: [{ field: 'snap_date', direction: 'desc' }], unique: false }]
  },
  {
    name: COLLECTIONS.GEN2_SHADOW,
    fields: {
      type: { type: 'string', required: true, desc: "文档类型（run 文档为 'gen2_run'）" },
      run_id: { type: 'string', required: true, desc: 'Gen-2 运行 ID' },
      trade_date: { type: 'string', required: false, desc: '交易日 YYYY-MM-DD' },
      updated_at: { type: 'date', required: false, desc: '更新时间' }
    },
    indexes: [{ name: 'uk_type_run', keys: [{ field: 'type', direction: 'asc' }, { field: 'run_id', direction: 'asc' }], unique: true }]
  },
  {
    name: COLLECTIONS.GEN2_DAILY,
    fields: {
      code: { type: 'string', required: true, desc: 'ETF 代码' },
      trade_date: { type: 'string', required: false, desc: '交易日 YYYY-MM-DD' },
      close: { type: 'number', required: false, desc: '收盘价（qfq 前复权）' }
    },
    indexes: []
  },
  {
    name: COLLECTIONS.INTEGRATED_SHADOW_RUN,
    fields: {
      run_id: { type: 'string', required: true, desc: 'Integrated Shadow 运行 ID' },
      trade_date: { type: 'string', required: false, desc: '交易日 YYYY-MM-DD' },
      status: { type: 'string', required: false, desc: 'OK/DEPENDENCY_BLOCKED 等' },
      production_write: { type: 'boolean', required: false, desc: '恒 false（只读反事实）' },
      updated_at: { type: 'date', required: false, desc: '更新时间' }
    },
    indexes: [{ name: 'uk_run_id', keys: [{ field: 'run_id', direction: 'asc' }], unique: true }]
  },
  {
    name: COLLECTIONS.INTEGRATED_SHADOW_RESULT,
    fields: {
      run_id: { type: 'string', required: true, desc: 'Integrated Shadow 运行 ID' },
      code: { type: 'string', required: true, desc: 'ETF 代码' },
      trade_date: { type: 'string', required: false, desc: '交易日 YYYY-MM-DD' },
      layer: { type: 'string', required: false, desc: '权限层（四层模型）' },
      production_write: { type: 'boolean', required: false, desc: '恒 false' },
      updated_at: { type: 'date', required: false, desc: '更新时间' }
    },
    indexes: [{ name: 'uk_run_code', keys: [{ field: 'run_id', direction: 'asc' }, { field: 'code', direction: 'asc' }], unique: true }]
  },

  /* ================================================================== *
   * V3.6.5 Run Lifecycle（WP-RH1）
   *
   * ⚠️ 集合名取自 `v365-contracts.js::V365_COLLECTIONS`（**唯一来源**，OD-5 冻结），
   *    ⛔ 不复制进 `constants.js`（该文件属 DECISION_CALCULATION_CORE / HD12-D8，绝对保护）。
   * ⚠️ `init-collections.js` 由 `SCHEMAS` 驱动 ⇒ 登记即会被创建。
   * ⛔ 生产建表需**单独授权**（本登记只保证"清单完整"，不代表已创建）。
   * ================================================================== */

  /* ---- ① run_manifest：run 内部完整性 ---- */
  {
    name: V365_COLLECTIONS.RUN_MANIFEST,
    fields: {
      engine_version: { type: 'string', required: false, desc: '工程发布身份（与策略族分列）' },
      strategy_version: { type: 'string', required: false, desc: '策略族身份' },
      source_commit: { type: 'string', required: false, desc: '干净构建来源提交；无法观测时 null' },
      input_context_sha256: { type: 'string', required: false, desc: 'run context 元数据 SHA256；非全量行情内容指纹' },
      input_hash_basis: { type: 'string', required: false, desc: 'legacy input_hash 的语义：LEGACY_RUN_IDENTITY' },
      run_id: { type: 'string', required: true, desc: 'engine_run_id（candidate 身份；与 pipeline_run_id 语义不同）' },
      expected_trade_date: { type: 'string', required: false, desc: 'YYYY-MM-DD（该 run 声明的交易日）' },
      revision: { type: 'number', required: false, desc: '单调修订号（NON_MONOTONIC_REVISION 拒因依据）' },
      input_hash: { type: 'string', required: false, desc: '输入契约哈希' },
      expected_codes: { type: 'array', required: false, desc: '声明的标的清单（⛔ 不是"实际写成功条数"）' },
      status: { type: 'string', required: false, desc: 'run 终局 COMPLETE/PARTIAL/FAILED' },
      finality_health: { type: 'string', required: false, desc: '终局健康语义' },
      validation_passed: { type: 'boolean', required: false, desc: 'candidate 校验是否通过' },
      validation_reason: { type: 'string', required: false, desc: '校验拒因' },
      candidate_class: { type: 'string', required: false, desc: 'candidate 集合分类' },
      updated_at: { type: 'date', required: false, desc: '更新时间' }
    },
    indexes: [{ name: 'uk_run_id', keys: [{ field: 'run_id', direction: 'asc' }], unique: true }]
  },

  /* ---- ② run_candidate_decision：逐票候选（run 隔离）---- */
  {
    name: V365_COLLECTIONS.CANDIDATE_DECISION,
    fields: {
      run_id: { type: 'string', required: true, desc: 'engine_run_id' },
      candidate_key: { type: 'string', required: true, desc: '候选键（逐票 = code）' },
      written_at: { type: 'date', required: false, desc: '写入时刻' },
      code: { type: 'string', required: false, desc: 'ETF 代码（payload 冗余，便于查询）' },
      decision_date: { type: 'string', required: false, desc: '决策日（payload 冗余）' },
      final_target: { type: 'number', required: false, desc: '建议目标仓位%（payload 冗余，便于核对）' },
      final_action: { type: 'string', required: false, desc: '建议动作（payload 冗余，便于核对）' }
    },
    indexes: [{
      name: 'uk_run_candidate',
      keys: [{ field: 'run_id', direction: 'asc' }, { field: 'candidate_key', direction: 'asc' }],
      unique: true
    }]
  },

  /* ---- ③ run_candidate_portfolio：组合候选（run 隔离）---- */
  {
    name: V365_COLLECTIONS.CANDIDATE_PORTFOLIO,
    fields: {
      run_id: { type: 'string', required: true, desc: 'engine_run_id' },
      candidate_key: { type: 'string', required: true, desc: '候选键（组合固定 = "portfolio"）' },
      written_at: { type: 'date', required: false, desc: '写入时刻' },
      snapshot_date: { type: 'string', required: false, desc: '快照日（payload 冗余）' },
      market_regime: { type: 'string', required: false, desc: '组合环境（payload 冗余）' },
      cash_ratio: { type: 'number', required: false, desc: '现金比例%（payload 冗余）' }
    },
    indexes: [{
      name: 'uk_run_candidate',
      keys: [{ field: 'run_id', direction: 'asc' }, { field: 'candidate_key', direction: 'asc' }],
      unique: true
    }]
  },

  /* ---- ④ active_run_pointer：★ current state（1 行 / scope）---- */
  {
    name: V365_COLLECTIONS.ACTIVE_POINTER,
    fields: {
      scope: { type: 'string', required: true, desc: '作用域（生产 = production）；确定性 _id = active_run_pointer::<scope>' },
      run_id: { type: 'string', required: true, desc: '当前 authoritative run 的 engine_run_id' },
      revision: { type: 'number', required: true, desc: '单调修订号（CAS 比较依据）' },
      expected_trade_date: { type: 'string', required: false, desc: 'YYYY-MM-DD' },
      promoted_from_run_id: { type: 'string', required: false, desc: '本次提升的来源 run（⚠️ 只保留**上一次**；⛔ 不是时间线）' },
      updated_at: { type: 'date', required: false, desc: '更新时间' }
    },
    indexes: [{ name: 'uk_scope', keys: [{ field: 'scope', direction: 'asc' }], unique: true }]
  },

  /* ---- ⑤ run_history：★ timeline（append-only；OD-1 方案 A′）---- */
  {
    name: V365_COLLECTIONS.RUN_HISTORY,
    fields: {
      source_commit: { type: 'string', required: false, desc: '该 run 的干净构建来源提交' },
      input_context_sha256: { type: 'string', required: false, desc: '该 run context 元数据指纹' },
      run_id: { type: 'string', required: true, desc: 'engine_run_id（一行一 run）' },
      scope: { type: 'string', required: false, desc: '作用域（与 pointer 同语义）' },
      expected_trade_date: { type: 'string', required: false, desc: '★ 时间轴检索键 YYYY-MM-DD' },
      revision: { type: 'number', required: false, desc: '单调修订号' },
      status: { type: 'string', required: false, desc: 'COMPLETE / PARTIAL / FAILED' },
      engine_version: { type: 'string', required: false, desc: '引擎版本' },
      input_hash: { type: 'string', required: false, desc: '输入契约哈希' },
      expected_codes: { type: 'array', required: false, desc: '声明的标的清单' },
      decision_count: { type: 'number', required: false, desc: 'RH-2：该 run 实际写入的候选数' },
      portfolio_present: { type: 'boolean', required: false, desc: 'RH-2：该 run 是否有组合候选' },
      // ⚠️ 只存**前向**指针（⛔ 无 `superseded_by_run_id`）—— 反向字段需更新既有行 ⇒ 破坏严格 append-only
      supersedes_run_id: { type: 'string', required: false, desc: '同日被本 run 替代的 run（前向；查询靠 idx_supersedes）' },
      /** RH3：同一交易日 supersede 显式标记（R4「必须显式可追溯」）；与 supersedes_run_id **同源** */
      same_trade_date_supersede: { type: 'boolean', required: false, desc: 'RH3：是否同日 supersede（取自 promotion 前的 plan）' },
      promoted: { type: 'boolean', required: false, desc: '本 run 是否被提升为 authoritative（含"尝试但被拒"时的 false）' },
      promoted_at: { type: 'date', required: false, desc: '★ 提升**事件**时刻（⛔ 不是 is_active 布尔）' },
      promoted_from_run_id: { type: 'string', required: false, desc: '提升时的前一个 run（CAS 回执 previous_run_id）' },
      /** RH3：与 `promoted_from_run_id` 同源（pointer plan.next_pointer.promoted_from_run_id） */
      promoted_from_pointer_run_id: { type: 'string', required: false, desc: 'RH3：promotion 前 pointer 记录的 active run（plan 同源）' },
      /** RH3：CAS-7 写后独立回读一致性；⛔ 仅提升成功时有意义，其余 ⇒ null */
      read_after_write_consistent: { type: 'boolean', required: false, desc: 'RH3：CAS 写后回读一致性（失败/未提升 ⇒ null）' },
      cas_reason: { type: 'string', required: false, desc: 'CAS 判定（PROMOTED/ALREADY_ACTIVE/…；被拒时留痕）' },
      created_at: { type: 'date', required: false, desc: '写入时刻（本行一次写入，永不更新）' }
    },
    indexes: [
      { name: 'uk_run_id', keys: [{ field: 'run_id', direction: 'asc' }], unique: true },
      { name: 'idx_trade_date', keys: [{ field: 'expected_trade_date', direction: 'desc' }], unique: false },
      { name: 'idx_supersedes', keys: [{ field: 'supersedes_run_id', direction: 'asc' }], unique: false }
    ]
  }
];

/** 按名称取集合定义 */
function getSchema(name) {
  return SCHEMAS.find((s) => s.name === name) || null;
}

/** 全部集合名列表 */
function getCollectionNames() {
  return SCHEMAS.map((s) => s.name);
}

/**
 * 字段校验（P2-1：把 schema.js 接入写入路径，做类型/必填/范围检查）。
 * @param {string} collection 集合名
 * @param {object} doc 待校验文档
 * @param {object} opts { skipRequired } 跳过必填检查（部分更新场景）
 * @returns {{ok:boolean, errors:string[]}}
 */
function validateDoc(collection, doc, opts = {}) {
  const schema = getSchema(collection);
  const errors = [];
  if (!schema) return { ok: true, errors }; // 未定义 schema 的集合不拦截
  const fields = schema.fields || {};
  for (const [field, def] of Object.entries(fields)) {
    const val = doc[field];
    const isUndef = val === undefined || val === null || val === '';
    // 必填检查
    if (def.required && isUndef && !opts.skipRequired) {
      errors.push(`${field} 必填`);
      continue;
    }
    if (isUndef) continue;
    // 类型检查
    const type = def.type;
    if (type === 'number') {
      if (typeof val !== 'number' && !(typeof val === 'string' && val.trim() !== '' && !Number.isNaN(Number(val)))) {
        errors.push(`${field} 应为数字`);
        continue;
      }
      const num = Number(val);
      // 范围检查（0~100 的百分比类字段常见）
      if (def.range) {
        if (num < def.range[0] || num > def.range[1]) {
          errors.push(`${field} 应在 ${def.range[0]}~${def.range[1]} 范围`);
        }
      }
    } else if (type === 'string') {
      if (typeof val !== 'string') errors.push(`${field} 应为字符串`);
    } else if (type === 'boolean') {
      if (typeof val !== 'boolean' && val !== true && val !== false && val !== 0 && val !== 1) {
        errors.push(`${field} 应为布尔`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

module.exports = {
  SCHEMAS,
  getSchema,
  getCollectionNames,
  validateDoc
};
