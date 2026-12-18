<script setup>
/**
 * 机会 / 辅助信号（web/src/rewrite/components/workbench/OpportunityRadar.vue）
 * 规范依据：owner M4-P1b §三 / §九.1 ＋ owner 裁定 M5-P1（2026-10-01）
 *
 * ★★ 命名纪律（本组件的**首要约束**）：
 *   后端已有正式 `action` / `final_target` / `position_gap` ⇒ 属 **V3 Safety Core 正式决策**；
 *   本区只呈现**辅助信号**，⛔ **不得**出现「建议加仓」这类措辞，
 *   ⛔ **不得**因 `position_gap > 0` 推导「应该加仓」。
 *
 * ★ 量纲：机会分 = 点数（⛔ 不加 %）；机会系数 = 乘性系数（⛔ 不是百分比）。
 *
 * ★ M5-P1（Single-Source）本区**主位**：机会分 / 机会等级 / 机会系数 · 加仓资格 10 项 ·
 *   加仓模式 / 冷静期 / 下一加仓条件。
 *   `position_gap` 为**引用位**（主位「仓位与风险」），⛔ 不据它推导动作。
 *   `next_add_condition` 文案中与结构化字段冲突的「Gap 数字」片段已被移除（owner D-M5-5 / DS-006）。
 */
import SectionHeader from '../SectionHeader.vue';
import FieldValue from '../domain/FieldValue.vue';
import ToneBadge from '../domain/ToneBadge.vue';
import Fact from '../domain/Fact.vue';
import { FACT } from '../../domain/ownership.js';

defineProps({
  /** adapter 的 `vm.opportunity` */
  opportunity: { type: Object, required: true },
  formalReason: { type: String, default: '' }
});
</script>

<template>
  <section class="section prio-advisory">
    <SectionHeader
      title="机会评分与新增仓位筛查"
      :subtitle="opportunity.sectionNote"
    >

    </SectionHeader>

    <div v-if="!opportunity.available" class="banner mb-3">
      <div class="banner-text">本批暂无机会评分或加仓条件记录。</div>
    </div>

    <template v-else>
      <!-- 主行：机会分（点） + 等级 + 系数 -->
      <div class="def-hero">
        <div class="def-hero-cell">
          <div class="def-hero-label">机会分</div>
          <div class="def-hero-num" :class="{ 'is-missing': opportunity.scoreText.missing }">
            <Fact :fact="FACT.OPPORTUNITY_SCORE">{{ opportunity.scoreText.text }}</Fact>
          </div>
          <div class="def-hero-note">满分 100</div>
        </div>
        <div class="def-hero-cell">
          <div class="def-hero-label">机会等级</div>
          <div class="def-hero-value">
            <Fact :fact="FACT.OPPORTUNITY_GRADE">
              <ToneBadge
                :text="opportunity.gradeText + ' · ' + opportunity.levelText"
                :tone="opportunity.levelTone"
              />
            </Fact>
          </div>
        </div>
      </div>

      <div class="kv-grid">
        <div class="kv">
          <span class="kv-k">策略识别的加仓模式</span>
          <span class="kv-v">{{ opportunity.addModeText }}</span>
        </div>
        <div class="kv">
          <span class="kv-k">加仓冷静期</span>
          <span class="kv-v">
            <Fact :fact="FACT.COOLDOWN">{{ opportunity.cooldownText.text }}</Fact>
            <span v-if="!opportunity.cooldownText.missing" class="text-11 text-3"> 个交易日</span>
          </span>
        </div>
      </div>

      <details class="fold mt-3">
        <summary>查看新增仓位的筛查项目</summary>
        <p v-if="!opportunity.nextAddConditionText.missing && opportunity.nextAddConditionText.text !== formalReason" class="state-sub mt-2">
          <Fact :fact="FACT.NEXT_ADD_CONDITION"><FieldValue :d="opportunity.nextAddConditionText" /></Fact>
        </p>
        <p v-if="opportunity.eligibility.available" class="state-sub mb-2">单项通过代表该项符合条件。是否调整由上方的正式决策确定。</p>
        <Fact v-if="opportunity.eligibility.available" :fact="FACT.ADD_ELIGIBILITY">
          <span class="elig-grid">
            <span v-for="it in opportunity.eligibility.items" :key="it.key" class="elig-item">
              <span class="elig-label">{{ it.label }}</span>
              <span class="elig-value" :class="'text-tone-' + it.tone">{{ it.statusText }}</span>
            </span>
          </span>
        </Fact>
      </details>
    </template>
  </section>
</template>
