<script setup>
import { ref, computed, onMounted } from 'vue';
import { api, adminApi } from '../../api/request.js';
import { formatDateTime } from '../../utils/format.js';
import { etfName } from '../../utils/etf.js';
import { RISK_FLAG_LABELS } from '../../utils/constants.js';
import { adminDecisionStatus } from '../../utils/admin-decision-status.js';

const loading = ref(true);
const error = ref('');
const events = ref([]);
const etfs = ref([]);
const publication = ref(null);
const publishedRisk = ref([]);
const notice = ref('');
const saving = ref(false);

const form = ref({ code: 'ALL', event_type: 'policy', risk_flag: 'YELLOW', risk_override: false, reason: '' });
const resolving = ref(null);
const resolveReason = ref('');

const usesCircuitBreaker = (record) => record.risk_flag === 'RED' || record.risk_override === true;
const circuitBreakerSelected = computed(() => usesCircuitBreaker(form.value));

const eventTypes = [
  { key: 'falsify', label: '证伪' },
  { key: 'policy', label: '政策' },
  { key: 'tech', label: '技术路线' },
  { key: 'demand', label: '需求' },
  { key: 'structure', label: '结构' },
  { key: 'other', label: '其他' }
];

function typeLabel(t) {
  const m = eventTypes.find((x) => x.key === t);
  return m?.label || (t ? '其他已登记事件' : '类型未记录');
}

function riskFlagLabel(flag) {
  return RISK_FLAG_LABELS[flag] || '等级待核实';
}

function riskFlagTone(flag) {
  if (flag === 'RED') return 'bad';
  if (flag === 'YELLOW') return 'warn';
  if (flag === 'GREEN' || flag === 'NORMAL') return 'good';
  return '';
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const res = await adminApi.riskList();
    if (!Array.isArray(res?.list)) throw new Error('风险事件返回异常。');
    events.value = res.list;
    publication.value = res.publication ?? null;
    publishedRisk.value = res.published_risk ?? [];
  } catch (e) {
    events.value = [];
    publication.value = null;
    publishedRisk.value = [];
    error.value = e.message || String(e);
  } finally {
    loading.value = false;
  }
}

async function loadEtfs() {
  try {
    const res = await api.etfList();
    etfs.value = res.list || [];
  } catch (e) { /* 忽略 */ }
}

async function trigger() {
  if (saving.value) return;
  if (!form.value.reason) { window.alert('理由必填'); return; }
  saving.value = true;
  notice.value = '';
  error.value = '';
  try {
    const response = await adminApi.postRisk({
      code: form.value.code,
      event_type: form.value.event_type,
      risk_flag: form.value.risk_flag,
      risk_override: form.value.risk_override,
      reason: form.value.reason
    });
    form.value.reason = '';
    await load();
    notice.value = `风险事件已登记。 ${adminDecisionStatus(response?.recomputed, publication.value)}。`;
  } catch (e) {
    error.value = e.message || String(e);
  } finally {
    saving.value = false;
  }
}

function startResolve(ev) {
  resolving.value = ev._id;
  resolveReason.value = '';
}

async function confirmResolve(ev) {
  if (saving.value) return;
  if (!resolveReason.value) { window.alert('解除必须填写解除理由'); return; }
  saving.value = true;
  notice.value = '';
  error.value = '';
  try {
    const response = await adminApi.postRisk({ action: 'resolve', event_id: ev._id, resolve_reason: resolveReason.value });
    resolving.value = null;
    resolveReason.value = '';
    await load();
    notice.value = `解除已登记。 ${adminDecisionStatus(response?.recomputed, publication.value)}。`;
  } catch (e) {
    error.value = e.message || String(e);
  } finally {
    saving.value = false;
  }
}

onMounted(() => { load(); loadEtfs(); });
</script>

<template>
  <div>
    <div v-if="error" class="warning-bar">{{ error }}</div>

    <p v-if="notice" role="status">{{ notice }}</p>

    <div class="card">
      <div class="card-title">
        正式决策中的标的风险
        <button class="btn" :disabled="loading || saving" @click="load">刷新</button>
      </div>
      <template v-if="publication">
        <p class="text-small text-2">{{ publication.trade_date }} · 修订 {{ publication.revision }}</p>
        <ul class="published-risk">
          <li v-for="risk in publishedRisk" :key="risk.code">
            {{ etfName(risk.code, etfs) }}
            <span class="badge" :class="riskFlagTone(usesCircuitBreaker(risk) ? 'RED' : risk.risk_flag)">
              {{ usesCircuitBreaker(risk) ? '风险熔断' : risk.risk_flag ? riskFlagLabel(risk.risk_flag) : '待核对' }}
            </span>
          </li>
        </ul>
      </template>
      <p v-else class="text-small text-2">{{ loading ? '正在读取正式发布' : '当前正式决策中的风险状态待核对' }}</p>
    </div>

    <!-- 触发表单 -->
    <div class="card">
      <div class="card-title">触发风险事件</div>
      <div class="grid-2">
        <div class="form-row">
          <label class="form-label">ETF 范围</label>
          <select v-model="form.code" class="select" style="width:220px">
            <option value="ALL">全部 ETF</option>
            <option v-for="e in etfs" :key="e.code" :value="e.code">{{ e.name }}（{{ e.code }}）</option>
          </select>
        </div>
        <div class="form-row">
          <label class="form-label">事件类型</label>
          <select v-model="form.event_type" class="select">
            <option v-for="t in eventTypes" :key="t.key" :value="t.key">{{ t.label }}</option>
          </select>
        </div>
        <div class="form-row">
          <label class="form-label">风险等级</label>
          <select v-model="form.risk_flag" class="select">
            <option value="RED">熔断</option>
            <option value="YELLOW">暂停加仓</option>
          </select>
        </div>
        <div class="form-row">
          <label class="form-label">处置方式</label>
          <select v-model="form.risk_override" class="select">
            <option :value="false">按风险等级处理</option>
            <option :value="true">启用强制防守</option>
          </select>
        </div>
        <div class="text-small text-2" style="margin:-6px 0 2px">
          {{ circuitBreakerSelected ? '红色风险或强制防守都会触发熔断规则。策略结合持仓和基本面判断减仓、清仓或等待。' : '黄色风险暂停加仓。' }}
        </div>
      </div>
      <div class="form-row">
        <label class="form-label">理由（必填，留痕可审计）</label>
        <textarea v-model="form.reason" class="textarea" placeholder="说明触发原因，如：核心产业逻辑被证伪 / 重大政策变化…"></textarea>
      </div>
      <button class="btn danger" :disabled="saving" @click="trigger">登记事件并请求重算</button>
    </div>

    <!-- 事件列表 -->
    <div class="card">
      <div class="card-title">事件列表</div>
      <div v-if="loading" class="empty">加载中…</div>
      <table v-else-if="events.length" class="table">
        <thead>
          <tr><th>触发时间</th><th>ETF 范围</th><th>类型</th><th>风险等级</th><th>是否启用风险熔断</th><th>登记状态</th><th>理由</th><th>操作</th></tr>
        </thead>
        <tbody>
          <tr v-for="ev in events" :key="ev._id" :class="{ 'row-over': ev.status === 'active' && usesCircuitBreaker(ev) }">
            <td>{{ formatDateTime(ev.trigger_time) }}</td>
            <td>
              <span class="etf-cell">
                <span class="etf-name">{{ etfName(ev.code, etfs) }}</span>
                <span v-if="ev.code && ev.code !== 'ALL'" class="etf-code">{{ ev.code }}</span>
              </span>
            </td>
            <td>{{ typeLabel(ev.event_type) }}</td>
            <td><span class="badge" :class="riskFlagTone(ev.risk_flag)">{{ riskFlagLabel(ev.risk_flag) }}</span></td>
            <td>{{ usesCircuitBreaker(ev) ? '满足' : '—' }}</td>
            <td><span class="badge muted">{{ ev.status === 'active' ? '已登记' : ev.status === 'resolved' ? '已登记解除' : '状态待核对' }}</span></td>
            <td class="text-small text-2">{{ ev.reason }}<template v-if="ev.note && ev.status !== 'active'"> → {{ ev.note }}</template></td>
            <td>
              <span v-if="ev.status === 'active'">
                <span v-if="resolving === ev._id" class="flex gap-8">
                  <input v-model="resolveReason" class="input" style="width:160px" placeholder="解除理由（必填）" />
                  <button class="btn primary" :disabled="saving" @click="confirmResolve(ev)">确认解除</button>
                </span>
                <button v-else class="btn" @click="startResolve(ev)">解除</button>
              </span>
              <span v-else class="text-2 text-small">—</span>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-else class="empty">{{ error ? '暂无法确认风险事件记录。' : '暂无风险事件记录。' }}</div>
    </div>
  </div>
</template>

<style scoped>
.published-risk { display: flex; flex-wrap: wrap; gap: 8px 16px; list-style: none; padding: 0; }
@media (max-width: 768px) {
  .grid-2 { grid-template-columns: 1fr; }
  .form-row .select { width: 100% !important; }
}
</style>
