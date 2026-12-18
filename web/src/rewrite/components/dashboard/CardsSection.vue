<script setup>
/**
 * 标的区（web/src/rewrite/components/dashboard/CardsSection.vue）
 * 规范依据：SPEC §4.1 / §4.2 / §13
 *
 * ★ 响应式要求：⛔ 不用「桌面表格横向滚动」当移动方案。
 *   桌面（>900px）→ 表格；移动（≤900px）→ 一行一标的的堆叠卡（信息不丢）。
 *
 * ★ 数值全部来自 adapter 的 `display.*`（⛔ 组件不格式化数字、不重算 gap）。
 */
import { computed } from 'vue';
import SectionHeader from '../SectionHeader.vue';
import ActionBadge from '../domain/ActionBadge.vue';
import ToneBadge from '../domain/ToneBadge.vue';
import FieldValue from '../domain/FieldValue.vue';

const props = defineProps({
  /** adapter 的 cards Field<Array> */
  cards: { type: Object, required: true },
  title: { type: String, default: '标的' },
  accountLimited: { type: Boolean, default: false },
  subtitle: { type: String, default: '' }
});
const priority = { adjust: 0, unknown: 1, steady: 2 };
const displayRows = computed(() => {
  const rows = props.cards.value || [];
  return props.accountLimited ? rows : [...rows].sort((a, b) =>
    priority[a.display.execution.state] - priority[b.display.execution.state]);
});
</script>

<template>
  <section class="section">
    <SectionHeader :title="title" :subtitle="subtitle" />

    <!-- 卡片整块缺失 -->
    <div v-if="cards.state !== 'PROVIDED'" class="banner">
      <div class="banner-text">暂无法读取本批标的列表。</div>
    </div>

    <div v-else-if="cards.value.length === 0" class="banner">
      <div class="banner-text">本批暂无标的记录。</div>
    </div>

    <ul v-else-if="accountLimited" class="etf-navigation-list row-wrap gap-3">
      <li v-for="c in displayRows" :key="c.display.code">
        <a class="badge outline touch" :href="c.display.detailHref">{{ c.display.name }} {{ c.display.code }}</a>
      </li>
    </ul>

    <template v-else>
      <!-- 桌面：表格 -->
      <div class="tbl-wrap">
        <table class="tbl">
          <thead>
            <tr>
              <th class="col-name">标的</th>
              <th>当前操作建议</th>
              <th class="num">当前持仓</th>
              <th class="num">建议操作后仓位</th>
              <th class="num">策略参考仓位</th>
              <th>仓位偏离</th>
              <th>机会</th>
              <th>风险事件</th>
              <th>趋势阶段</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in displayRows" :key="c.display.code">
              <td class="col-name">
                <a v-if="c.display.detailHref" class="fw-semibold" :href="c.display.detailHref">{{ c.display.name }}</a>
                <div v-else class="fw-semibold">{{ c.display.name }}</div>
                <div class="attn-code">{{ c.display.code }} · {{ c.sectorLabel }}</div>
              </td>
              <td>
                <ActionBadge :text="c.display.action" :tone="c.display.actionTone" small />
                <div class="state-sub">{{ c.display.execution.text }}</div>
                <div v-if="c.display.waitReasonText" class="state-sub">{{ c.display.waitReasonText }}</div>
                <div v-if="c.display.publishedActionText" class="state-sub">本批策略动作 · {{ c.display.publishedActionText }}</div>
              </td>
              <td class="num"><FieldValue :d="c.display.current" /></td>
              <td class="num"><FieldValue :d="c.display.suggested" strong /></td>
              <td class="num"><FieldValue :d="c.display.target" strong /></td>
              <td>{{ c.display.overAlloc }}</td>
              <td><ToneBadge :text="c.display.opportunity" :tone="c.display.opportunityTone" small /></td>
              <td>{{ c.display.risk }}</td>
              <td class="stage-cell" :title="c.display.stageText">{{ c.display.trendStageText }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 移动：一行一标的（避免横滑） -->
      <div class="tbl-mobile">
        <article v-for="c in displayRows" :key="c.display.code" class="row-card">
          <div class="row-head">
            <div>
              <a v-if="c.display.detailHref" class="fw-semibold" :href="c.display.detailHref">{{ c.display.name }}</a>
              <div v-else class="fw-semibold">{{ c.display.name }}</div>
              <div class="attn-code">{{ c.display.code }} · {{ c.sectorLabel }}</div>
            </div>
            <ActionBadge :text="c.display.action" :tone="c.display.actionTone" small />
          </div>
          <div class="row-nums">
            <div class="kv"><span class="kv-k">当前持仓</span><span class="kv-v"><FieldValue :d="c.display.current" /></span></div>
            <div class="kv"><span class="kv-k">建议操作后仓位</span><span class="kv-v"><FieldValue :d="c.display.suggested" strong /></span></div>
            <div class="kv"><span class="kv-k">策略参考仓位</span><span class="kv-v"><FieldValue :d="c.display.target" /></span></div>
            <div class="kv"><span class="kv-k">仓位偏离</span><span class="kv-v">{{ c.display.overAlloc }}</span></div>
            <div class="kv"><span class="kv-k">机会</span><span class="kv-v">{{ c.display.opportunity }}</span></div>
            <div class="kv"><span class="kv-k">风险事件</span><span class="kv-v">{{ c.display.risk }}</span></div>
          </div>
          <p class="state-sub mt-2">{{ c.display.trendStageText }}</p>
          <p v-if="c.display.waitReasonText" class="state-sub">{{ c.display.waitReasonText }}</p>
          <p class="state-sub">{{ c.display.execution.text }} · 数据时点 {{ c.display.dataTime }}</p>
          <p v-if="c.display.publishedActionText" class="state-sub">本批策略动作 · {{ c.display.publishedActionText }}</p>
        </article>
      </div>
    </template>
  </section>
</template>
