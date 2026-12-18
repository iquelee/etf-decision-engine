<script setup>
import { useCoreFetchLog } from '../../compose/corePages.js';
import PageStateBlock from '../../components/common/PageStateBlock.vue';
import SectionHeader from '../../components/SectionHeader.vue';
import ToneBadge from '../../components/domain/ToneBadge.vue';

const { data, phase, error, refresh } = useCoreFetchLog();
</script>

<template>
  <section class="section">
    <SectionHeader title="数据源与抓取">
      <template #actions>
        <a href="./legacy.html#/admin/data" class="badge outline touch">手动更新数据</a>
        <button type="button" class="badge outline touch" :disabled="phase === 'loading'" @click="refresh">刷新</button>
      </template>
    </SectionHeader>
    <PageStateBlock v-if="phase !== 'ready'" :phase="phase" :error="error" loading-text="正在读取数据更新记录" @retry="refresh" />
    <template v-else>
      <div class="mb-4">
        <h3>日线定稿与正式发布</h3>
        <dl class="kv-grid daily-summary">
          <div class="kv"><dt class="kv-k">当前正式批次</dt><dd class="kv-v">{{ data.daily.publication }}</dd></div>
          <template v-if="data.daily.latest">
            <div class="kv"><dt class="kv-k">最近一轮 · {{ data.daily.latest.task }}</dt><dd class="kv-v">
              {{ data.daily.latest.date }} <ToneBadge :text="data.daily.latest.status" :tone="data.daily.latest.tone" small />
            </dd></div>
            <div class="kv"><dt class="kv-k">已定稿</dt><dd class="kv-v">{{ data.daily.latest.count }}</dd></div>
            <div class="kv"><dt class="kv-k">缺失标的</dt><dd class="kv-v">{{ data.daily.latest.missingCodes }}</dd></div>
            <div class="kv"><dt class="kv-k">最近结果时间（北京时间）</dt><dd class="kv-v">{{ data.daily.latest.time }}</dd></div>
          </template>
        </dl>
        <p v-if="!data.daily.latest" class="state-sub">{{ data.daily.absentText }}</p>
        <ul v-else-if="data.daily.latest.failures.length">
          <li v-for="failure in data.daily.latest.failures" :key="failure">{{ failure }}</li>
        </ul>
      </div>
      <div v-if="data.providers.length || data.controls.length" class="mb-4">
        <h3>情报采集与整理</h3>
        <ul>
          <li v-for="task in data.controls" :key="task.title">{{ task.title }} · {{ task.status }}</li>
          <li v-for="source in data.providers" :key="source.title">
            {{ source.title }} <ToneBadge :text="source.status" :tone="source.tone" small />
            <span v-if="source.lastComplete"> · 最近完整成功（北京时间） {{ source.lastComplete }}</span>
            <span v-if="source.lastPartial"> · 最近部分成功（北京时间） {{ source.lastPartial }}</span>
            <span v-if="source.affectedCodes"> · 本轮受影响标的 {{ source.affectedCodes }}</span>
            <span v-if="source.issue"> · {{ source.issue }}</span>
          </li>
        </ul>
      </div>
      <p v-if="!data.rows.length" class="state-sub">暂无抓取日志。</p>
      <div v-else class="core-table">
        <table class="tbl">
        <thead><tr><th>时间</th><th>来源</th><th>任务</th><th>状态</th><th>条数</th><th>说明</th></tr></thead>
        <tbody>
          <tr v-for="(row, index) in data.rows" :key="index">
            <td>{{ row.time }}</td><td>{{ row.source }}</td><td>{{ row.task }}</td>
            <td><ToneBadge :text="row.status" :tone="row.tone" small /></td>
            <td>{{ row.count }}</td><td class="core-wrap">{{ row.error ? '有处理记录' : '—' }}<details v-if="row.error" class="fold"><summary>查看排查信息</summary>{{ row.error }}</details></td>
          </tr>
        </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<style scoped>
.daily-summary dd { margin: 0; }
</style>
