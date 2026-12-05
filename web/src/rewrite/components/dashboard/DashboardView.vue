<script setup>
/**
 * Dashboard 参考实现根组件（web/src/rewrite/components/dashboard/DashboardView.vue）
 * 规范依据：SPEC §2 / §4.1 / §4.2 / §9
 *
 * ★ 分层（SPEC §2.2）：
 *   api → adapter → **本组件只接收 ViewModel（`state.vm`）** → 子组件渲染
 *   ⛔ 本组件不 import api / adapters；⛔ 不解释后端字段；⛔ 不格式化数字。
 *
 * ★ 页面状态：loading / error / empty / ready 四态显式建模（SPEC §9）。
 *   ⛔ 加载中不得渲染任何业务数字（避免「0%」被误读）。
 *
 * 生命周期：M3（本文件为 M3 参考实现；M4+ 的其它页面照此结构落地）
 */
import PageStateBlock from '../common/PageStateBlock.vue';
import MarketDecisionSection from './MarketDecisionSection.vue';
import CardsSection from './CardsSection.vue';
import DataQualitySection from './DataQualitySection.vue';
import FreshnessBadge from '../domain/FreshnessBadge.vue';
import ToneBadge from '../domain/ToneBadge.vue';

const props = defineProps({
  /**
   * 页面状态对象（由 compose/useDashboard 提供）：
   * {
   *   phase: 'loading' | 'error' | 'empty' | 'ready',
   *   error: string,
   *   vm: DashboardViewModel | null,
   *   refresh: () => void,
   *   refreshing: boolean
   * }
   */
  state: { type: Object, required: true }
});
</script>

<template>
  <div class="page">

    <!-- ============ 顶部：标题 + 数据时点 + 新鲜度 ============ -->
    <header class="dash-head">
      <div>
        <div class="eyebrow">V3 仓位决策</div>
        <h2 class="dash-title">全局</h2>
      </div>

      <div class="dash-meta grow">
        <template v-if="state.vm">
          <span>数据快照 <b>{{ state.vm.asOf.snapshotDate.text }}</b></span>
          <span>正式交易日 <b>{{ state.vm.production?.tradeDate || '待核实' }}</b></span>
          <FreshnessBadge :freshness="state.vm.freshness.overall" />
        </template>
        <ToneBadge v-else text="数据未就绪" tone="muted" small />
      </div>

      <button
        type="button"
        class="badge outline touch"
        :disabled="state.refreshing"
        @click="state.refresh"
      >{{ state.refreshing ? '刷新中…' : '刷新' }}</button>
    </header>

    <!-- ============ 页面级状态（loading / error / empty） ============ -->
    <PageStateBlock
      v-if="state.phase !== 'ready' && state.phase !== 'ready-degraded'"
      :phase="state.phase"
      :error="state.error"
      :empty-text="state.emptyText"
      @retry="state.refresh"
    />

    <!-- ============ 正常内容 ============ -->
    <template v-else>
      <!-- 第一主区：市场环境 + 正式决策（视觉权重最高） -->
      <section v-if="state.vm.accountLoginRequired" class="section">
        <h3 class="section-title">正式市场环境</h3>
        <p v-if="state.vm.market.regime.state === 'PROVIDED'">{{ state.vm.market.regimeLabel }}</p>
        <p v-else class="state-sub">暂无法确认正式市场环境。</p>
        <p>登录后查看资产、持仓和执行建议。</p>
        <RouterLink class="badge outline touch" :to="{ name: 'Login', query: { redirect: '/dashboard' } }">登录查看账户</RouterLink>
      </section>
      <MarketDecisionSection
        v-else
        :market="state.vm.market"
        :decision="state.vm.decision"
        :portfolio="state.vm.portfolio"
        :formal-unavailable="state.vm.formalUnavailable"
      >
        <CardsSection :cards="state.vm.cards" title="全部标的" />
      </MarketDecisionSection>

      <CardsSection v-if="state.vm.accountLoginRequired" :cards="state.vm.cards" title="全部标的" account-limited />

      <!-- 底部：数据质量 / 来源 / 生命周期 -->
      <DataQualitySection
        :as-of="state.vm.asOf"
        :freshness="state.vm.freshness"
        :provenance="state.vm.provenance"
        :production="state.vm.production"
      />
    </template>
  </div>
</template>
