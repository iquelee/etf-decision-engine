<script setup>
import { useCoreProduction } from '../../compose/corePages.js';
import PageStateBlock from '../../components/common/PageStateBlock.vue';
import SectionHeader from '../../components/SectionHeader.vue';

const { data, phase, error, refresh } = useCoreProduction();
</script>

<template>
  <section class="section">
    <SectionHeader title="当前正式发布">
      <template #actions>
        <div class="row-wrap gap-2">
          <RouterLink class="badge outline touch" to="/admin/data">查看数据源</RouterLink>
          <button type="button" class="badge outline touch" :disabled="phase === 'loading'" @click="refresh">刷新</button>
        </div>
      </template>
    </SectionHeader>
    <PageStateBlock v-if="phase !== 'ready'" :phase="phase" :error="error" loading-text="正在核对当前正式批次"
      empty-text="暂无法确认当前正式决策批次。" @retry="refresh" />
    <dl v-else class="kv-grid core-status">
      <div class="kv"><dt class="kv-k">本批次使用的行情交易日</dt><dd class="kv-v">{{ data.tradeDate ?? '待核实' }}</dd></div>
      <div class="kv"><dt class="kv-k">发布状态</dt><dd class="kv-v">{{ data.finalityText }}</dd></div>
      <div class="kv"><dt class="kv-k">工程发布版本</dt><dd class="kv-v">{{ data.release ?? '待核实' }}</dd></div>
      <div class="kv"><dt class="kv-k">正式策略版本</dt><dd class="kv-v">{{ data.strategy ?? '待核实' }}</dd></div>
      <div class="kv"><dt class="kv-k">批次修订号</dt><dd class="kv-v">{{ data.revision ?? '待核实' }}</dd></div>
    </dl>
    <details v-if="data?.runId" class="fold mt-3">
      <summary>查看排查编号</summary>
      <p class="core-wrap">{{ data.runId }}</p>
    </details>
    <div v-if="data?.calendarHealth?.coverage_end" class="mt-4">
      <p>交易日历覆盖至 {{ data.calendarHealth.coverage_end }}</p>
      <p v-if="data.calendarHealth.blocked_reason" role="status">交易日历暂无法确认正式交易日，保留最近一次正式发布。</p>
      <p v-else-if="data.calendarHealth.status === 'WARNING'" role="status">
        日历将在 {{ data.calendarHealth.days_remaining }} 天后到达覆盖终点，等待新一年度交易所公告并更新。
      </p>
    </div>
  </section>
</template>
