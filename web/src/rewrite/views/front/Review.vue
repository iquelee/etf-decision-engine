<script setup>
import { computed, reactive } from 'vue';
import { useCoreReview } from '../../compose/corePages.js';
import SectionHeader from '../../components/SectionHeader.vue';
import PageStateBlock from '../../components/common/PageStateBlock.vue';

const filters = reactive({ from: '', to: '', code: '', action: '' });
const { data, phase, error, refresh } = useCoreReview(filters);
const invalidDates = computed(() => filters.from && filters.to && filters.from > filters.to);
const codes = computed(() => [...new Set([...(data.value?.decisions || []), ...(data.value?.trades || [])]
  .map((row) => row.code).filter(Boolean))]);
const actions = computed(() => [...new Map((data.value?.decisions || []).filter((row) => row.action)
  .map((row) => [row.action, row.actionText]))]);
const decisions = computed(() => (data.value?.decisions || []).filter((row) =>
  (!filters.code || filters.code === row.code) && (!filters.action || filters.action === row.action)));
const trades = computed(() => (data.value?.trades || []).filter((row) => !filters.code || filters.code === row.code));
</script>

<template>
  <div class="page">
    <section class="section">
      <SectionHeader title="正式决策复盘" subtitle="这里回看发布时的建议，以及复盘关联的持仓记录。当前操作建议见全局或标的页。" />
      <form class="row-wrap gap-4" @submit.prevent="!invalidDates && refresh()">
        <label>起始日 <input v-model="filters.from" type="date" class="core-input" /></label>
        <label>截止日 <input v-model="filters.to" type="date" class="core-input" /></label>
        <button type="submit" class="badge outline touch" :disabled="!!invalidDates || phase === 'loading'">按日期查询</button>
      </form>
      <p v-if="invalidDates" role="alert" class="state-sub">截止日须等于或晚于起始日。</p>

      <PageStateBlock v-if="phase !== 'ready'" :phase="phase" :error="error" loading-text="正在读取已发布的历史记录" @retry="!invalidDates && refresh()" />
      <template v-else>
        <p v-if="data.incomplete" class="state-sub" role="status">历史覆盖不完整，以下为已核验的记录。</p>
        <div class="row-wrap gap-4 mt-3">
          <label>标的
            <select v-model="filters.code" class="core-input">
              <option value="">全部标的</option>
              <option v-for="code in codes" :key="code" :value="code">{{ code }}</option>
            </select>
          </label>
          <label>当时策略动作
            <select v-model="filters.action" class="core-input">
              <option value="">全部动作</option>
              <option v-for="[code, title] in actions" :key="code" :value="code">{{ title }}</option>
            </select>
          </label>
        </div>
        <p v-if="!data.decisionsAvailable" class="state-sub">暂无法确认该范围的历史决策。</p>
        <p v-else-if="!decisions.length" class="state-sub">{{ data.incomplete ? '当前条件下暂无已核验的决策记录。' : '当前条件下暂无决策记录。' }}</p>
        <div v-else class="core-table">
          <table class="tbl">
            <thead><tr><th>批次交易日</th><th>标的</th><th>当时策略动作</th><th>关联持仓记录</th><th>当时建议操作后仓位</th><th>当时建议净调整</th><th>当时策略目标</th></tr></thead>
            <tbody>
              <tr v-for="(row, index) in decisions" :key="index">
                <td>{{ row.date }}</td><td>{{ row.code }}</td><td>{{ row.actionText }}</td>
                <td>{{ row.current }}</td><td>{{ row.suggested }}</td><td>{{ row.adjustment }}</td><td>{{ row.target }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </section>

    <section v-if="phase === 'ready'" class="section">
      <SectionHeader title="已登记成交" />
      <p v-if="!data.tradesAvailable" class="state-sub">暂无法确认登记操作。</p>
      <p v-else-if="!trades.length" class="state-sub">当前日期和标的范围内暂无登记操作。</p>
      <div v-else class="core-table">
        <table class="tbl">
          <thead><tr><th>日期</th><th>标的</th><th>登记方向</th><th>操作后仓位</th></tr></thead>
          <tbody>
            <tr v-for="(row, index) in trades" :key="index">
              <td>{{ row.date }}</td><td>{{ row.code }}</td><td>{{ row.action }}</td><td>{{ row.positionAfter }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>
