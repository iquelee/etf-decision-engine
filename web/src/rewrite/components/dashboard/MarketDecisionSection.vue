<script setup>
/**
 * 第一主区：市场环境 + 正式决策（web/src/rewrite/components/dashboard/MarketDecisionSection.vue）
 * 规范依据：SPEC §3.1 / §4.2 / §9
 *
 * ★ 视觉权重（owner 要求）：**正式决策 > Gen-1**。
 *   本区放在首屏第一主区，Gen-1 单独成第二主区，且字号/边界条更弱。
 *
 * ★ 三处职责分离（SPEC §3）：
 *   · 市场环境 → 后端枚举 + 已本地化文案（Safety Core 口径）
 *   · 正式决策 / 风险 → V3 Safety Core（= 最终权威）
 *   · 本区 ⛔ 不呈现 Gen-2（Selection / Shadow / Research），也不呈现交易明细
 *
 * ⛔ 组件不做：数字格式化、gap 重算、阈值判断、文案拼装（全部来自 adapter 的 VM）。
 */
import { ref, computed } from 'vue';
import SectionHeader from '../SectionHeader.vue';
import ActionBadge from '../domain/ActionBadge.vue';
import RiskBadge from '../domain/RiskBadge.vue';
import ToneBadge from '../domain/ToneBadge.vue';
import FieldValue from '../domain/FieldValue.vue';

const props = defineProps({
  market: { type: Object, required: true },
  decision: { type: Object, required: true },
  portfolio: { type: Object, required: true },
  formalUnavailable: { type: Boolean, default: false }
});

/** 金额遮罩：**默认隐藏**（owner 既定隐私默认），仅本页会话内可显隐。 */
const moneyVisible = ref(false);

/** 已确认有值的金额项（缺失项不参与遮罩切换，避免把「缺失」伪装成「已隐藏」） */
const moneyRows = computed(() => ([
  { label: '总资产', d: props.portfolio.money.totalAsset },
  { label: '持仓市值', d: props.portfolio.money.holdingsMv },
  { label: '现金', d: props.portfolio.money.cashBalance },
  { label: '持仓浮盈', d: props.portfolio.money.totalPnl }
]));
const hasAnyMoney = computed(() => moneyRows.value.some((r) => !r.d.missing));

const dist = computed(() => ([
  { k: '加仓/建仓', v: props.decision.counts.add },
  { k: '持有', v: props.decision.counts.hold },
  { k: '减仓/清仓', v: props.decision.counts.reduce },
  { k: '等待', v: props.decision.counts.wait }
]));
</script>

<template>
  <div class="dash-primary">

    <!-- ============ 正式决策 ============ -->
    <section class="section hero-decision">
      <SectionHeader
        eyebrow="正式决策 · V3 Safety Core"
        title="当前操作建议"
      >
        <template v-if="!formalUnavailable" #actions>
          <RiskBadge :text="'风险事件 · ' + decision.riskLabel" :tone="decision.riskTone" />
        </template>
      </SectionHeader>

      <p v-if="formalUnavailable" role="status" class="state-sub">当前正式决策暂无法确认。</p>
      <!-- 动作分布（⛔ 计数，不是仓位数字） -->
      <div v-if="!formalUnavailable" class="dist">
        <ToneBadge v-for="d in dist" :key="d.k" :text="d.k + ' ' + d.v" tone="outline" small />
      </div>

      <!-- 需要动作的标的 -->
      <div v-if="!formalUnavailable" class="mt-3">
        <div class="section-title mb-2">
          {{ decision.adjustmentCount ? decision.adjustmentCount + ' 只标的建议调整' : '暂无已确认的调整建议' }}
          <span v-if="decision.unconfirmedCount" class="state-sub"> · {{ decision.unconfirmedCount }} 只执行仓位待确认</span>
        </div>

        <div v-if="decision.attention.length === 0" class="banner">
          <div class="banner-text">各标的的动作和执行仓位见下方列表。</div>
        </div>

        <div v-else class="attn">
          <article
            v-for="c in decision.attention"
            :key="c.display.code"
            class="attn-item"
            :class="'tone-' + c.display.actionTone"
          >
            <div class="grow">
              <div class="row gap-2">
                <a v-if="c.display.detailHref" class="attn-name" :href="c.display.detailHref">{{ c.display.name }}</a>
                <span v-else class="attn-name">{{ c.display.name }}</span>
                <span class="attn-code">{{ c.display.code }}</span>
                <ActionBadge :text="c.display.action" :tone="c.display.actionTone" small />
                <ToneBadge :text="c.display.execution.text" :tone="c.display.execution.state === 'adjust' ? 'accent' : 'muted'" small />
              </div>
              <div class="attn-nums mt-1">
                <span>当前持仓 <b><FieldValue :d="c.display.current" /></b></span>
                <span>建议操作后仓位 <b><FieldValue :d="c.display.suggested" /></b></span>
                <span>本批策略目标 <b><FieldValue :d="c.display.target" /></b></span>
                <span v-if="c.display.execution.deltaText">建议净调整 <b>{{ c.display.execution.deltaText }}</b></span>
              </div>
              <p class="state-sub mt-1">{{ c.display.stageText }}</p>
            </div>

            <details class="fold grow">
              <summary>
                为什么（决策链 {{ c.display.chain.text }}）
              </summary>
              <div class="chain">
                <div class="chain-step">目标带 {{ c.display.band }}</div>
                <div v-for="(s, i) in c.display.chain.collapsed" :key="i" class="chain-step">
                  <span class="k">{{ s.step }}</span> · {{ s.condition }} ⇒ <b>{{ s.result }}</b>
                </div>
                <div v-if="c.display.chain.more" class="chain-step text-3">
                  另有 {{ c.display.chain.more }} 步未展开（完整链路见「标的」页）
                </div>
                <div v-if="c.display.chain.available && c.display.chain.steps.length === 0" class="chain-step text-3">
                  决策链为空（后端下发 0 步）
                </div>
              </div>
            </details>
          </article>
        </div>
      </div>

      <p v-if="decision.bindingConstraints.length" class="state-sub mt-3">
        仓位约束 · {{ decision.bindingConstraintText }}
      </p>
    </section>

    <!-- ============ 市场环境 ============ -->
    <section class="section">
      <SectionHeader eyebrow="市场环境" title="系统怎么看市场" />

      <p v-if="formalUnavailable" class="state-sub">等待正式批次确认市场和标的状态。</p>
      <div v-else class="hero-top mb-3">
        <span class="hero-action" :class="'text-tone-' + market.regimeTone">{{ market.regimeLabel }}</span>
        <ToneBadge v-if="market.statusText.text && !market.statusText.missing" :text="market.statusText.text" tone="outline" small />
      </div>

      <div class="kv-grid">
        <div v-if="!formalUnavailable" class="kv">
          <span class="kv-k">标的风险事件汇总</span>
          <span class="kv-v"><RiskBadge :text="market.riskLabel" :tone="market.riskTone" /></span>
        </div>
        <div v-if="!formalUnavailable" class="kv">
          <span class="kv-k">防守关注</span>
          <span class="kv-v">{{ market.mostDefendLabel }}</span>
        </div>
        <div v-if="!formalUnavailable" class="kv">
          <span class="kv-k">值得关注</span>
          <span class="kv-v"><FieldValue :d="market.mostWorthText" /></span>
        </div>
        <div v-if="portfolio.hasKnownPosition" class="kv">
          <span class="kv-k">{{ portfolio.positionComplete ? '组合 ETF 仓位' : '已核对的 ETF 仓位' }}</span>
          <span class="kv-v"><FieldValue :d="portfolio.etfTotal" strong /></span>
        </div>
        <div v-if="portfolio.positionComplete" class="kv">
          <span class="kv-k">现金比例</span>
          <span class="kv-v"><FieldValue :d="portfolio.cashRatio" /></span>
        </div>
        <div v-if="portfolio.positionComplete" class="kv">
          <span class="kv-k">科技 / 黄金 / 创新药</span>
          <span class="kv-v">
            <FieldValue :d="portfolio.techPosition" /> ·
            <FieldValue :d="portfolio.goldPosition" /> ·
            <FieldValue :d="portfolio.innovationPosition" />
          </span>
        </div>
      </div>

      <hr class="divider" />

      <p v-if="portfolio.positionUnknownCount" class="state-sub mb-2">
        {{ portfolio.positionUnknownCount }} 只标的持仓待核对，完整仓位和现金比例待确认。
      </p>

      <div class="row-between mb-2">
        <span class="kv-k">组合金额（默认隐藏）</span>
        <button
          v-if="hasAnyMoney"
          type="button"
          class="badge outline sm"
          :aria-pressed="String(moneyVisible)"
          @click="moneyVisible = !moneyVisible"
        >{{ moneyVisible ? '隐藏' : '显示' }}</button>
      </div>
      <div class="kv-grid">
        <div v-for="r in moneyRows" :key="r.label" class="kv">
          <span class="kv-k">{{ r.label }}</span>
          <span class="kv-v">
            <template v-if="r.d.missing">暂无法估算</template>
            <template v-else>{{ moneyVisible ? r.d.text : '••••' }}</template>
          </span>
        </div>
      </div>
      <p v-if="!portfolio.assetSource.missing" class="state-sub mt-2">资产来源 · {{ portfolio.assetSource.text }}</p>
      <p v-if="portfolio.accountStatusText" class="state-sub mt-2">{{ portfolio.accountStatusText }}</p>

    </section>
  </div>
</template>
