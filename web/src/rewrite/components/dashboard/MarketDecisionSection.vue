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
  { label: '持仓浮动盈亏', d: props.portfolio.money.totalPnl }
]));
const hasAnyMoney = computed(() => moneyRows.value.some((r) => !r.d.missing));

</script>

<template>
  <div class="dash-primary">

    <!-- ============ 正式决策 ============ -->
    <section class="section hero-decision">
      <SectionHeader eyebrow="正式决策" title="当前操作建议" />
      <p v-if="formalUnavailable" role="status" class="state-sub">暂无法确认当前正式批次。</p>
      <template v-else>
        <p class="section-title">
          {{ decision.adjustmentCount ? decision.adjustmentCount + ' 只标的建议调整' : '暂无已确认的调整建议' }}
          <span v-if="decision.unconfirmedCount" class="state-sub"> · {{ decision.unconfirmedCount }} 只标的的执行建议待确认</span>
        </p>
        <p class="state-sub mt-2">
          正式市场环境 <b :class="'text-tone-' + market.regimeTone">{{ market.regimeLabel }}</b>
        </p>
        <p v-if="decision.bindingConstraints.length" class="state-sub mt-2">
          本批生效的仓位限制 · {{ decision.bindingConstraintText }}
        </p>
      </template>
    </section>

    <slot />

    <section class="section">
      <SectionHeader title="账户仓位与估值" />
      <div class="kv-grid">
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
          :aria-pressed="String(moneyVisible)" :aria-label="moneyVisible ? '隐藏账户金额' : '显示账户金额'"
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
