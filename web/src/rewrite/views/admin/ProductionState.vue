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
    <PageStateBlock v-if="phase !== 'ready'" :phase="phase" :error="error" loading-text="正在核对正式发布指针"
      empty-text="当前无法通过正式发布指针确认决策批次。" @retry="refresh" />
    <dl v-else class="kv-grid core-status">
      <div class="kv"><dt class="kv-k">正式交易日</dt><dd class="kv-v">{{ data.tradeDate ?? '未提供' }}</dd></div>
      <div class="kv"><dt class="kv-k">发布状态</dt><dd class="kv-v">{{ data.finality === 'COMPLETE' ? '已完成' : (data.finality ?? '未提供') }}</dd></div>
      <div class="kv"><dt class="kv-k">工程发布版本</dt><dd class="kv-v">{{ data.release ?? '未提供' }}</dd></div>
      <div class="kv"><dt class="kv-k">正式策略版本</dt><dd class="kv-v">{{ data.strategy ?? '未提供' }}</dd></div>
      <div class="kv"><dt class="kv-k">发布修订号</dt><dd class="kv-v">{{ data.revision ?? '未提供' }}</dd></div>
      <div class="kv"><dt class="kv-k">运行 ID</dt><dd class="kv-v core-wrap">{{ data.runId }}</dd></div>
    </dl>
  </section>
</template>
