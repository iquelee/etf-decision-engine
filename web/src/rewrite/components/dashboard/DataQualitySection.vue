<script setup>
import SectionHeader from '../SectionHeader.vue';
import FieldValue from '../domain/FieldValue.vue';
import FreshnessBadge from '../domain/FreshnessBadge.vue';
import ProvenanceLine from '../domain/ProvenanceLine.vue';

defineProps({
  asOf: { type: Object, required: true },
  freshness: { type: Object, required: true },
  provenance: { type: Object, required: true },
  production: { type: Object, default: null }
});
</script>

<template>
  <section class="section">
    <SectionHeader
      eyebrow="数据质量"
      title="数据更新时间"
    />

    <div class="kv-grid">
      <div class="kv">
        <span class="kv-k">组合快照交易日</span>
        <span class="kv-v"><FieldValue :d="asOf.snapshotDate" /></span>
      </div>
      <div class="kv">
        <span class="kv-k">最近决策运行时间（北京时间）</span>
        <span class="kv-v">{{ asOf.decisionRunTime }}</span>
      </div>
      <div class="kv">
        <span class="kv-k">标的卡数据时点</span>
        <span class="kv-v">{{ asOf.cardDataTimeText }}</span>
      </div>
      <div class="kv">
        <span class="kv-k">取数时刻（北京时间）</span>
        <span class="kv-v">{{ asOf.retrievedAtText }}</span>
      </div>
    </div>

    <div class="row-wrap gap-4 mt-3">
      <span class="kv-k">总体</span><FreshnessBadge :freshness="freshness.overall" />
      <span class="kv-k">组合快照</span><FreshnessBadge :freshness="freshness.snapshot" />
      <span class="kv-k">正式决策</span><FreshnessBadge :freshness="freshness.decision" />
    </div>

    <details class="fold mt-3">
      <summary>查看数据来源</summary>
      <ProvenanceLine :source="provenance.source" :retrieved-at="asOf.retrievedAtText" />
    </details>

    <hr class="divider" />

    <SectionHeader title="当前正式批次" />
    <dl v-if="production" class="kv-grid">
      <div class="kv"><dt class="kv-k">正式交易日</dt><dd class="kv-v">{{ production.tradeDate || '待核实' }}</dd></div>
      <div v-if="production.strategy" class="kv"><dt class="kv-k">正式策略版本</dt><dd class="kv-v">{{ production.strategy }}</dd></div>
      <div v-if="production.release" class="kv"><dt class="kv-k">工程发布版本</dt><dd class="kv-v">{{ production.release }}</dd></div>
      <div class="kv"><dt class="kv-k">发布状态</dt><dd class="kv-v">{{ production.finalityText }}</dd></div>
    </dl>
    <p v-else class="state-sub">当前正式批次暂无法确认。</p>
  </section>
</template>
