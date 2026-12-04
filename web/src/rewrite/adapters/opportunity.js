/**
 * 机会 / 辅助信号适配器（web/src/rewrite/adapters/opportunity.js）
 * 规范依据：owner M4-P1b §三 / §九.1
 *
 * ★★ 命名纪律（本模块存在的**首要理由**）：
 *   后端已有正式的 `action` / `final_target` / `position_gap` ⇒ 那属 **V3 Safety Core 正式决策**；
 *   本模块只呈现**额外辅助信号**，⛔ **不得**叫「建议加仓」、⛔ 不得包装成第二个决赛层。
 *
 * ⛔ 明文禁止（用户 §三）：
 *   · ⛔ **不得**因为 `position_gap > 0` 就推导「应该加仓」——缺口是后端计算结果；
 *   · ⛔ 不得重算 `position_gap`（M4-P1a 已确立）。
 *
 * ★ 量纲（schema 可证，⛔ 不得猜）：
 *   · `opportunity_score`  = 机会分（点数，⛔ 不加 %）
 *   · `opportunity_factor` = **机会系数**（⛔ 不是百分比）
 *   · `add_mode`           = 字符串枚举（'横盘加仓' / '突破加仓' / '无'）
 */
import { unavailable, provenance, hasValue } from '../domain/provenance.js';
import { FIELD_STATE, MISSING_REASON, AUTHORITY } from '../domain/enums.js';
import { scoreText, ratioText, rawText, positionChangeText } from '../domain/display.js';
import {
  actionLabel, fieldStateText, addModeLabel, eligibilityStatusLabel,
  OPPORTUNITY_FACTOR_NOTE, OPPORTUNITY_SCORE_NOTE,
  OPPORTUNITY_SECTION_NOTE, OPPORTUNITY_NO_DERIVE_NOTE, OPPORTUNITY_SCOPE_NOTE,
  CONDITION_QUANT_STRIPPED_NOTE
} from '../domain/labels.js';
import { ELIGIBILITY_ITEMS, eligibilityOverallLabel, eligibilityTone, opportunityLevel } from '../domain/thresholds.js';
import { sanitizeConditionText } from '../domain/condition.js';

const SRC = 'api:/api/etf/:code#decision';
const P = (f) => provenance({ source: SRC + '.' + f, authority: AUTHORITY.SAFETY_CORE });

/**
 * @param {object} decisionVm `adaptDecision()` 的输出
 */
export function adaptOpportunity(decisionVm) {
  const d = decisionVm || {};
  const gradeF = d.opportunity ? d.opportunity.grade : null;
  const scoreF = d.opportunity ? d.opportunity.score : null;

  /** 机会/加仓族是否**至少有一项**有值（⛔ 不以「decision 存在」代替） */
  const avail = !!(d.available && (
    hasValue(gradeF) || hasValue(scoreF) || hasValue(d.opportunityFactor) || hasValue(d.addMode)
  ));

  /** ★ M5-P1：条件文案去冲突定量（只做一次，供下面复用；⛔ 不在此处判断业务语义） */
  const condSanitized = sanitizeConditionText(
    hasValue(d.nextAddCondition) ? String(d.nextAddCondition.value) : null
  );
  const publishedAction = hasValue(d.action) ? d.action.value : null;
  const genericGap = /^仓位缺口不足（需\s*≥\s*\d+(?:\.\d+)?%\s*触发加仓）/.test(condSanitized.text);
  let nextConditionText = condSanitized.text;
  if (genericGap) {
    nextConditionText = '后续新增仓位条件将在下一批次重新评估。';
    if (publishedAction === 'WAIT' || publishedAction === 'HOLD') {
      nextConditionText = d.finalTarget?.value === 0
        ? '本批策略目标为 0%，等待策略重新评估。'
        : '本批策略目标与当时持仓的差额较小。';
    }
  }

  return Object.freeze({
    available: avail,
    publishedActionText: publishedAction ? actionLabel(publishedAction) : '',
    sectionNote: OPPORTUNITY_SECTION_NOTE,
    noDeriveNote: OPPORTUNITY_NO_DERIVE_NOTE,
    /** ★ M5-P1：本区边界自述（承载什么 / 只引用什么） */
    scopeNote: OPPORTUNITY_SCOPE_NOTE,

    /* ---- 机会分 / 等级（★ 点数，⛔ 不加 %） ---- */
    score: scoreF || unavailable(MISSING_REASON.CONTRACT_NOT_PROVIDED, P('opportunity_score')),
    scoreText: scoreText(scoreF || unavailable(MISSING_REASON.CONTRACT_NOT_PROVIDED, P('opportunity_score'))),
    scoreNote: OPPORTUNITY_SCORE_NOTE,
    grade: gradeF || unavailable(MISSING_REASON.CONTRACT_NOT_PROVIDED, P('opportunity_grade')),
    gradeText: hasValue(gradeF) ? String(gradeF.value) : fieldStateText(gradeF ? gradeF.state : FIELD_STATE.UNAVAILABLE),
    level: d.opportunity && d.opportunity.level ? d.opportunity.level : { grade: null, label: '—', tone: 'muted' },
    levelText: d.opportunity && d.opportunity.level ? d.opportunity.level.label : '—',
    levelTone: d.opportunity && d.opportunity.level ? d.opportunity.level.tone : 'muted',

    /* ---- 机会系数（⛔ 不是百分比） ---- */
    factor: d.opportunityFactor || unavailable(MISSING_REASON.FIELD_ABSENT, P('opportunity_factor')),
    factorText: ratioText(d.opportunityFactor || unavailable(MISSING_REASON.FIELD_ABSENT, P('opportunity_factor')), 2),
    factorNote: OPPORTUNITY_FACTOR_NOTE,

    /* ---- 加仓模式（字符串枚举） ---- */
    addMode: d.addMode || unavailable(MISSING_REASON.FIELD_ABSENT, P('add_mode')),
    addModeText: hasValue(d.addMode) ? addModeLabel(d.addMode.value) : fieldStateText(d.addMode ? d.addMode.state : FIELD_STATE.UNAVAILABLE),

    /* ---- 冷静期 ---- */
    cooldownDays: d.cooldownDays || null,
    cooldownText: scoreText(d.cooldownDays || unavailable(MISSING_REASON.FIELD_ABSENT, P('cooldown_days'))),

    /* ---- 下一加仓条件（★ M5-P1 第六阶段：移除与结构化字段冲突的缺口数字片段） ----
     * 实测冲突：原文含「Gap -8%」，而同块 `position_gap = 0`（口径见 DS-006）。
     * 处置：**只移除**该片段，其余文字**逐字保留**（⛔ 不换算、⛔ 不重算、⛔ 不用 position_gap 生成新文案）。
     */
    nextAddCondition: d.nextAddCondition || null,
    /** ⛔ 后端原文（供审计与测试；**UI 不得渲染**） */
    nextAddConditionRaw: hasValue(d.nextAddCondition) ? String(d.nextAddCondition.value) : null,
    nextAddConditionText: hasValue(d.nextAddCondition)
      ? Object.freeze({
        field: d.nextAddCondition,
        text: nextConditionText,
        missing: false,
        reason: null,
        reasonText: ''
      })
      : rawText(d.nextAddCondition || unavailable(MISSING_REASON.FIELD_ABSENT, P('next_add_condition'))),
    /** 被移除的片段（⛔ UI 不得渲染） */
    conditionQuantRemoved: condSanitized.removed,
    conditionQuantStripped: condSanitized.hadConflict,
    conditionQuantNote: condSanitized.hadConflict && !genericGap ? CONDITION_QUANT_STRIPPED_NOTE : '',

    /* ---- 加仓资格（★ 10 项判据 + overall） ---- */
    eligibility: adaptEligibility(d.addEligibility),

    /* ---- 缺口：**只引用正式决策的值**（⛔ 不重算、⛔ 不据它推导动作） ---- */
    gap: d.positionGap || null,
    gapText: positionChangeText(d.positionGap || unavailable(MISSING_REASON.FIELD_ABSENT, P('position_gap'))),
    gapNote: d.gapNote || ''
  });
}

function adaptEligibility(block) {
  const prov0 = provenance({ source: SRC + '.add_eligibility', authority: AUTHORITY.SAFETY_CORE });
  if (!block || !block.available) {
    return Object.freeze({
      available: false,
      missingReason: (block && block.missingReason) || MISSING_REASON.CONTRACT_NOT_PROVIDED,
      items: Object.freeze(ELIGIBILITY_ITEMS.map((it) => Object.freeze({
        ...it, value: null, statusText: '数据未提供', tone: 'muted', blocked: false
      }))),
      overall: null,
      overallText: '数据未提供',
      overallTone: 'muted',
      blockedCount: 0,
      summary: '暂无筛查记录'
    });
  }
  const items = ELIGIBILITY_ITEMS.map((it) => {
    const f = block.items.find((x) => x.key === it.key);
    const field = f ? f.field : unavailable(MISSING_REASON.FIELD_ABSENT, prov0);
    const value = hasValue(field) ? String(field.value) : null;
    const v = ['ok', 'pause', 'forbid', 'block'].includes(value) ? value : null;
    return Object.freeze({
      key: it.key,
      label: it.label,
      value: v,
      statusText: v === null ? '待核对' : eligibilityStatusLabel(v === 'block' ? 'forbid' : v),
      tone: v === null ? 'muted' : eligibilityTone(v),
      /** 非 ok 即视为「未通过」（⛔ 语义由后端给定，前端只做展示映射） */
      blocked: v !== null && v !== 'ok'
    });
  });
  const overallF = block.overall;
  const overallValue = hasValue(overallF) ? String(overallF.value) : null;
  const overallV = ['ok', 'allow', 'pause', 'forbid', 'block'].includes(overallValue) ? overallValue : null;
  const blockedCount = items.filter((i) => i.blocked).length;
  const unknownCount = items.filter((i) => i.value === null).length;
  const overallText = overallV === null ? '待核对' : eligibilityOverallLabel(overallV);
  const summaryLabel = overallText === '通过' && (unknownCount || blockedCount) ? '筛查记录待核对' : '筛查' + overallText;
  return Object.freeze({
    available: true,
    missingReason: null,
    items: Object.freeze(items),
    overall: overallV,
    overallText,
    overallTone: eligibilityTone(overallV === 'allow' ? 'ok' : overallV),
    blockedCount,
    summary: [summaryLabel, blockedCount ? blockedCount + ' 项受限' : '', unknownCount ? unknownCount + ' 项待核对' : '']
      .filter(Boolean).join(' · ')
  });
}

export { opportunityLevel };
