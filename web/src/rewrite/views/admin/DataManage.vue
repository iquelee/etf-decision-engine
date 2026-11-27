<script setup>
import { useCoreFetchLog } from '../../compose/corePages.js';
import PageStateBlock from '../../components/common/PageStateBlock.vue';
import SectionHeader from '../../components/SectionHeader.vue';
import ToneBadge from '../../components/domain/ToneBadge.vue';

const { data, phase, error, refresh } = useCoreFetchLog();
</script>

<template>
  <section class="section">
    <SectionHeader title="抓取日志">
      <template #actions>
        <a href="./legacy.html#/admin/data" class="badge outline touch">抓取操作</a>
        <button type="button" class="badge outline touch" :disabled="phase === 'loading'" @click="refresh">刷新</button>
      </template>
    </SectionHeader>
    <PageStateBlock v-if="phase !== 'ready'" :phase="phase" :error="error" loading-text="正在读取抓取日志" @retry="refresh" />
    <p v-else-if="!data.length" class="state-sub">暂无抓取日志。</p>
    <div v-else class="core-table">
      <table class="tbl">
        <thead><tr><th>时间</th><th>来源</th><th>任务</th><th>状态</th><th>条数</th><th>说明</th></tr></thead>
        <tbody>
          <tr v-for="(row, index) in data" :key="index">
            <td>{{ row.time }}</td><td>{{ row.source }}</td><td>{{ row.task }}</td>
            <td><ToneBadge :text="row.status" :tone="row.tone" small /></td>
            <td>{{ row.count }}</td><td class="core-wrap">{{ row.error || '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
