<script setup>
import SectionHeader from '../SectionHeader.vue';
import ToneBadge from '../domain/ToneBadge.vue';

defineProps({
  vm: { type: Object, required: true }
});

const freshTone = (level) => (level === 'FRESH' ? 'good' : level === 'STALE' ? 'risk' : 'muted');
</script>

<template>
  <section class="section prio-evidence">
    <SectionHeader
      eyebrow="数据质量"
      title="数据更新时间"
    />

    <div class="kv-grid">
      <div class="kv">
        <span class="kv-k">决策</span>
        <span class="kv-v"><ToneBadge :text="vm.freshness.decision.text" :tone="freshTone(vm.freshness.decision.level)" small /></span>
      </div>
      <div class="kv">
        <span class="kv-k">快照</span>
        <span class="kv-v"><ToneBadge :text="vm.freshness.snapshot.text" :tone="freshTone(vm.freshness.snapshot.level)" small /></span>
      </div>
      <div class="kv">
        <span class="kv-k">K 线</span>
        <span class="kv-v"><ToneBadge :text="vm.freshness.kline.text" :tone="freshTone(vm.freshness.kline.level)" small /></span>
      </div>
      <div class="kv">
        <span class="kv-k">基本面</span>
        <span class="kv-v"><ToneBadge :text="vm.freshness.fundamental.text" :tone="freshTone(vm.freshness.fundamental.level)" small /></span>
      </div>
      <!-- ★ M5-P1：组合环境新鲜度（只读引用 `/api/dashboard`；无契约 ⇒ 未提供，⛔ 不猜） -->
      <div class="kv">
        <span class="kv-k">{{ vm.marketRegime.title }}</span>
        <span class="kv-v">
          <ToneBadge
            :text="vm.marketRegime.available ? vm.marketRegime.freshness.text : '暂无法确认'"
            :tone="vm.marketRegime.available ? freshTone(vm.marketRegime.freshness.level) : 'muted'"
            small
          />
        </span>
      </div>
      <div class="kv">
        <span class="kv-k">取数时刻</span>
        <span class="kv-v">{{ vm.provenance.retrievedAtText || '—' }}</span>
      </div>
    </div>

    <details class="fold mt-3">
      <summary>查看数据来源与诊断</summary>
      <p class="state-sub">标的数据 · {{ vm.provenance.source }}</p>
      <p class="state-sub">{{ vm.boundaries.singleSourcePrinciple }}</p>
      <p class="state-sub">市场环境 · {{ vm.marketRegime.sourceNote }}</p>
      <ul v-if="vm.missingItems.length" class="block-list">
        <li v-for="m in vm.missingItems" :key="m.k">
          <b>{{ m.k }}</b> · {{ m.r || m.v }}
        </li>
      </ul>
    </details>
  </section>
</template>
