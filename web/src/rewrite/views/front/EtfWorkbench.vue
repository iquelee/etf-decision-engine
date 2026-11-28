<script setup>
/**
 * 标的 · ETF 工作台（web/src/rewrite/views/front/EtfWorkbench.vue）
 *
 * SPEC        §4.2 前台 B · ETF 工作台（前台最重要的页面）
 * 里程碑      M4-P1 标的工作台
 * 业务职责    展示所选 ETF 的正式决策、仓位、风险、行情及证据。
 * 数据来源    详情经 useEtfDetail 读取，列表经 useEtfNavigation 读取。
 *             列表的代码和名称用于导航，详情字段来自详情请求。
 */
import { watch } from 'vue';
import { useRoute } from 'vue-router';
import { useEtfDetail } from '../../compose/useEtfDetail.js';
import { useEtfNavigation } from '../../compose/useEtfNavigation.js';
import DetailView from '../../components/workbench/DetailView.vue';
import PageStateBlock from '../../components/common/PageStateBlock.vue';

const route = useRoute();
const code = () => String(route.params.code || '');
const { state, refresh } = useEtfDetail(code);
const { data: options, phase: navigationPhase, refresh: reloadOptions } = useEtfNavigation();

// ⚠️ SSR/测试环境下不自动取数（无 window），由调用方显式 refresh
if (typeof window !== 'undefined') {
  refresh();
  // 切换标的必须重新取数（否则会把上一只的数据留在屏上）
  watch(() => route.params.code, () => refresh());
}
</script>

<template>
  <nav class="section etf-navigation" aria-label="切换标的" :aria-busy="navigationPhase === 'loading'">
    <h2 class="section-title">切换标的</h2>
    <p v-if="navigationPhase === 'loading'" class="state-sub" role="status">正在读取标的列表…</p>
    <div v-else-if="navigationPhase === 'error'" class="row-wrap gap-2" role="status">
      <span class="state-sub">标的列表读取失败</span>
      <button type="button" class="badge outline touch" @click="reloadOptions">重试</button>
    </div>
    <p v-else-if="navigationPhase === 'empty'" class="state-sub" role="status">暂无可切换标的</p>
    <ul v-else class="etf-navigation-list">
      <li v-for="option in options" :key="option.code">
        <RouterLink class="etf-navigation-link" :to="{ name: 'EtfWorkbench', params: { code: option.code } }">
          <span v-if="option.name">{{ option.name }}</span>
          <span class="etf-navigation-code">{{ option.code }}</span>
        </RouterLink>
      </li>
    </ul>
  </nav>

  <PageStateBlock
    v-if="state.phase !== 'ready' && state.phase !== 'ready-degraded'"
    :phase="state.phase"
    :error="state.error"
    :empty-text="state.emptyText"
    loading-text="正在读取所选标的的决策、行情与历史"
    @retry="refresh"
  />
  <DetailView v-else :vm="state.vm" />
</template>

<style scoped>
.etf-navigation { margin-bottom: var(--sp-4); }
.etf-navigation-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 140px), 1fr));
  gap: var(--sp-2);
  padding: 0;
  margin: var(--sp-2) 0 0;
  list-style: none;
}
.etf-navigation-link {
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-height: 44px;
  height: 100%;
  padding: var(--sp-2) var(--sp-3);
  border: 1px solid var(--c-border);
  border-radius: var(--r-md);
  color: var(--c-text);
  font-size: var(--fs-13);
  overflow-wrap: anywhere;
}
.etf-navigation-link:hover, .etf-navigation-link[aria-current='page'] {
  border-color: var(--c-accent);
  color: var(--c-accent);
}
.etf-navigation-link[aria-current='page'] { font-weight: var(--fw-semibold); }
.etf-navigation-code { font-size: var(--fs-11); font-variant-numeric: tabular-nums; }
</style>
