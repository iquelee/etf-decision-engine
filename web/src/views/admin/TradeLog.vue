<script setup>
import { ref, computed, onMounted } from 'vue';
import { api, adminApi } from '../../api/request.js';
import { accountStatusText, formatNumber, formatShares, formatPrice, formatPercent } from '../../utils/format.js';
import { etfName } from '../../utils/etf.js';

const loading = ref(true);
const error = ref('');
const trades = ref([]);
const etfs = ref([]);
const etfListFailed = ref(false);

const filter = ref({ code: '', action: '' });
const showModal = ref(false);
const editing = ref(null); // null=新增，否则为编辑对象
const form = ref({ trade_date: '', code: '', action: 'buy', shares: '', price: '', position_after: '', reason: '' });
const overridePosition = ref(false);

const account = ref(null);
const accountLoading = ref(true);
const accountReadFailed = ref(false);
const accountRows = [
  { label: '总资产', key: 'total_asset' },
  { label: '现金余额', key: 'cash_balance' },
  { label: '持仓市值', key: 'holdings_mv' },
  { label: '持仓浮盈', key: 'total_pnl' }
];

const filtered = computed(() => trades.value.filter((t) => {
  if (filter.value.code && t.code !== filter.value.code) return false;
  if (filter.value.action && t.action !== filter.value.action) return false;
  return true;
}));

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const res = await adminApi.tradeList();
    if (!Array.isArray(res?.list)) throw new Error('操作记录返回异常。');
    trades.value = res.list;
  } catch (e) {
    trades.value = [];
    error.value = e.message || String(e);
  } finally {
    loading.value = false;
  }
}

async function loadEtfs() {
  etfListFailed.value = false;
  try {
    const res = await api.etfList();
    if (!Array.isArray(res?.list)) throw new Error('标的列表返回异常。');
    etfs.value = res.list;
  } catch (e) {
    etfListFailed.value = true;
  }
}

async function loadAccount() {
  accountLoading.value = true;
  accountReadFailed.value = false;
  try {
    const d = await api.dashboard();
    account.value = d?.overview ?? null;
  } catch (e) {
    account.value = null;
    accountReadFailed.value = true;
  } finally {
    accountLoading.value = false;
  }
}

function openCreate() {
  editing.value = null;
  overridePosition.value = false;
  form.value = { trade_date: new Date().toISOString().slice(0, 10), code: etfs.value.length ? etfs.value[0].code : '', action: 'buy', shares: '', price: '', position_after: '', reason: '' };
  showModal.value = true;
}

function openEdit(t) {
  editing.value = t;
  overridePosition.value = false;
  form.value = {
    trade_date: t.trade_date, code: t.code, action: t.action,
    shares: t.shares, price: t.price, position_after: '', reason: t.reason || ''
  };
  showModal.value = true;
}

async function save() {
  if (!form.value.reason) { window.alert('原因必填'); return; }
  if (!form.value.trade_date || !form.value.code || !form.value.shares || !form.value.price) {
    window.alert('日期/ETF/数量/价格必填'); return;
  }
  if (overridePosition.value && form.value.position_after === '') {
    window.alert('请填写手动仓位，或取消手动覆盖');
    return;
  }
  const body = {
    trade_date: form.value.trade_date,
    code: form.value.code,
    action: form.value.action,
    shares: Number(form.value.shares),
    price: Number(form.value.price),
    position_after: overridePosition.value ? Number(form.value.position_after) : undefined,
    position_override: overridePosition.value ? true : undefined,
    reason: form.value.reason
  };
  try {
    let res;
    if (editing.value) {
      res = await adminApi.tradeUpdate({ _id: editing.value._id, ...body });
    } else {
      res = await adminApi.tradeCreate(body);
    }
    showModal.value = false;
    await Promise.all([load(), loadAccount()]);
    // 仓位联动结果提示（自动算仓 / 手动填 / 失败原因）
    const sync = res && res.sync;
    if (sync) {
      if (sync.ok && !sync.manual) {
        const detail = sync.shares > 0
          ? `持仓 ${sync.shares} 份 × 现价 ${sync.price} ÷ 总资产 ${sync.total_asset}`
          : '已无持仓';
        window.alert(`已自动计算仓位：当前 ${sync.position}%（${detail}）`);
      } else if (sync.ok && sync.manual) {
        window.alert(`已按手动填写更新仓位：当前 ${sync.position}%`);
      } else {
        window.alert(`操作已保存，但自动算仓未生效：${sync.error || '未知原因'}`);
      }
    }
  } catch (e) {
    error.value = e.message || String(e);
  }
}

async function remove(t) {
  if (!window.confirm(`确认删除 ${t.trade_date} ${etfName(t.code, etfs.value)}（${t.code}） ${t.action === 'buy' ? '买入' : '卖出'} ${t.shares} 份？\n删除将影响复盘偏差统计。`)) return;
  try {
    const res = await adminApi.tradeDelete(t._id);
    await Promise.all([load(), loadAccount()]);
    if (res?.sync?.ok === false) error.value = res.sync.error;
  } catch (e) {
    error.value = e.message || String(e);
  }
}

onMounted(() => { load(); loadEtfs(); loadAccount(); });
</script>

<template>
  <div>
    <div v-if="error" class="warning-bar">{{ error }}</div>

    <div class="card">
      <div class="card-title">账户估值</div>
      <div v-if="accountLoading" class="muted">加载中…</div>
      <div v-else-if="accountReadFailed" class="muted" role="status"><span>账户估值读取失败。</span> <button class="btn" @click="loadAccount">重试</button></div>
      <div v-else-if="!account" class="muted">账户估值暂无法确认。</div>
      <div v-else>
        <dl class="grid-2 mb-8">
          <div v-for="{ label, key } in accountRows" :key="key">
            <dt class="field-label">{{ label }}（元）</dt>
            <dd>{{ account[key] == null ? '暂无法估算' : formatNumber(account[key]) }}</dd>
          </div>
        </dl>
        <p v-if="accountStatusText(account.account_status)" class="muted">{{ accountStatusText(account.account_status) }}</p>
      </div>
    </div>

    <div class="card">
      <div class="card-title flex-between">
        操作记录
        <button class="btn primary" :disabled="!etfs.length" @click="openCreate">新增操作</button>
      </div>

      <p v-if="etfListFailed" class="text-small text-2" role="status">标的列表读取失败。 <button class="btn" @click="loadEtfs">重试</button></p>
      <div class="filter-bar flex gap-8 mb-8">
        <select v-model="filter.code" class="select" style="width:220px">
          <option value="">全部 ETF</option>
          <option v-for="e in etfs" :key="e.code" :value="e.code">{{ e.name }}（{{ e.code }}）</option>
        </select>
        <select v-model="filter.action" class="select" style="width:120px">
          <option value="">全部动作</option>
          <option value="buy">买入</option>
          <option value="sell">卖出</option>
        </select>
      </div>

      <div v-if="loading" class="empty">加载中…</div>
      <table v-else-if="filtered.length" class="table">
        <thead>
          <tr><th>日期</th><th>标的</th><th>成交方向</th><th>成交份额</th><th>成交价（元）</th><th>登记成交后仓位</th><th>原因</th><th>操作</th></tr>
        </thead>
        <tbody>
          <tr v-for="t in filtered" :key="t._id">
            <td>{{ t.trade_date }}</td>
            <td><span class="etf-cell"><span class="etf-name">{{ etfName(t.code, etfs) }}</span><span class="etf-code">{{ t.code }}</span></span></td>
            <td><span class="badge" :class="t.action === 'buy' ? 'good' : 'bad'">{{ t.action === 'buy' ? '买入' : '卖出' }}</span></td>
            <td>{{ formatShares(t.shares) }}</td>
            <td>{{ formatPrice(t.price) }}</td>
            <td>{{ formatPercent(t.position_after) }}</td>
            <td class="text-small text-2">{{ t.reason || '—' }}</td>
            <td>
              <button class="btn" @click="openEdit(t)">编辑</button>
              <button class="btn danger" @click="remove(t)">删除</button>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-else class="empty">{{ error ? '暂无法确认操作记录。' : '当前条件下暂无操作记录。' }}</div>
    </div>

    <!-- 弹窗 -->
    <div v-if="showModal" class="modal-mask" @click.self="showModal = false">
      <div class="modal">
        <div class="modal-title">{{ editing ? '编辑操作' : '新增操作' }}</div>
        <div class="grid-2">
          <div class="form-row"><label class="form-label">日期 *</label><input v-model="form.trade_date" type="date" class="input" /></div>
          <div class="form-row">
            <label class="form-label">ETF *</label>
            <select v-model="form.code" class="select">
              <option v-for="e in etfs" :key="e.code" :value="e.code">{{ e.name }}（{{ e.code }}）</option>
            </select>
          </div>
          <div class="form-row">
            <label class="form-label">动作 *</label>
            <select v-model="form.action" class="select">
              <option value="buy">买入</option>
              <option value="sell">卖出</option>
            </select>
          </div>
          <div class="form-row"><label class="form-label">数量(份) *</label><input v-model="form.shares" type="number" class="input" /></div>
          <div class="form-row"><label class="form-label">价格 *</label><input v-model="form.price" type="number" step="any" class="input" /></div>
          <div class="form-row">
            <label class="form-label"><input v-model="overridePosition" type="checkbox" /> 手动填写登记成交后的仓位</label>
            <input v-if="overridePosition" v-model="form.position_after" type="number" min="0" max="100" step="any" class="input" aria-label="手动仓位百分比" placeholder="输入 0–100 的仓位百分比" />
          </div>
        </div>
        <div class="form-row"><label class="form-label">原因 *</label><textarea v-model="form.reason" class="textarea" placeholder="必填，如：按计划买入 / 风险因素卖出"></textarea></div>
        <div class="text-small text-2" style="margin:-8px 0 4px">仓位按持仓市值 ÷ 总资产自动计算。总资产由现金余额与持仓市值相加得出。</div>
        <div class="flex gap-8 mt-12">
          <button class="btn primary" @click="save">保存</button>
          <button class="btn" @click="showModal = false">取消</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-mask { position: fixed; inset: 0; background: rgba(0,0,0,.4); display: flex; align-items: center; justify-content: center; z-index: 100; }
.modal { background: #fff; border-radius: 10px; padding: 20px; width: 560px; max-width: 90vw; max-height: 85vh; overflow-y: auto; }
.modal-title { font-size: 16px; font-weight: 600; margin-bottom: 16px; }
@media (max-width: 768px) {
  .modal-mask { align-items: flex-end; padding-bottom: env(safe-area-inset-bottom, 0px); }
  .modal {
    width: 100%; max-width: 100%; max-height: min(90vh, 100dvh - 24px);
    border-radius: 14px 14px 0 0; padding: 16px 16px calc(16px + env(safe-area-inset-bottom, 0px));
  }
  .grid-2 { grid-template-columns: 1fr; }
  .filter-bar .select { width: 100% !important; }
}
.muted { color: #9ca3af; }
.field-label { font-size: 12px; color: var(--c-text-2); margin-bottom: 4px; }
</style>
