<script setup>
import { useCoreIntel } from '../../compose/corePages.js';
import SectionHeader from '../../components/SectionHeader.vue';
import PageStateBlock from '../../components/common/PageStateBlock.vue';

const { data, phase, error, refresh } = useCoreIntel();
</script>

<template>
  <div class="page">
    <section class="section">
      <SectionHeader title="基本面观察" subtitle="这些资料帮助解释标的表现，当前操作建议见「全局」和「标的」。">
        <template #actions>
          <button type="button" class="badge outline touch" :disabled="phase === 'loading'" @click="refresh">刷新</button>
        </template>
      </SectionHeader>

      <PageStateBlock v-if="phase !== 'ready'" :phase="phase" :error="error" loading-text="正在读取基本面与情报" @retry="refresh" />
      <template v-else>
        <p v-if="data.fundamentalsPhase === 'error'" class="state-sub" role="status">基本面读取失败，请刷新重试。</p>
        <p v-else-if="data.fundamentalsPhase === 'unavailable'" class="state-sub" role="status">暂无法确认基本面记录。</p>
        <p v-else-if="data.cards.length === 0" class="state-sub">暂无基本面记录。</p>
        <div v-else class="kv-grid">
          <details v-for="card in data.cards" :key="card.code" class="fold">
            <summary>{{ card.name }} · {{ card.code }}</summary>
            <p>基本面 {{ card.state }} · 评分 {{ card.score }}</p>
            <p v-if="card.updated" class="state-sub">更新时间 {{ card.updated }}</p>
            <ul v-if="card.indicators.length">
              <li v-for="(row, index) in card.indicators" :key="index">
                {{ row.name }} {{ row.value }} {{ row.unit }}<template v-if="row.date"> · {{ row.date }}</template><template v-if="row.source"> · {{ row.source }}</template>
              </li>
            </ul>
          </details>
        </div>
      </template>
    </section>

    <section v-if="phase === 'ready'" class="section">
      <SectionHeader title="最新事件与研究证据" />
      <p v-if="data.intelPhase === 'error'" class="state-sub" role="status">事件与研究记录读取失败，请刷新重试。</p>
      <p v-else-if="data.intelPhase === 'unavailable'" class="state-sub" role="status">暂无法确认事件与研究记录。</p>
      <p v-else-if="data.items.length === 0" class="state-sub">暂无事件与研究记录。</p>
      <ul v-else class="block-list">
        <li v-for="(item, index) in data.items" :key="index">
          <details class="fold">
            <summary>{{ item.title }}</summary>
            <p v-if="item.type || item.time" class="state-sub">{{ [item.type, item.time].filter(Boolean).join(' · ') }}</p>
            <p v-if="item.detail">{{ item.detail }}</p>
          </details>
        </li>
      </ul>
    </section>
  </div>
</template>
