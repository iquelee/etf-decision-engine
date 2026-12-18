<script setup>
import { computed, ref, onMounted } from 'vue';
import { adminApi } from '../../api/request.js';
import { adminDecisionStatus } from '../../utils/admin-decision-status.js';

const loading = ref(true);
const error = ref('');
const list = ref([]);
const query = ref('');
const items = computed(() => {
  const term = query.value.trim().toLowerCase();
  return list.value.filter(item => !term || [item.key, item.description, item.category]
    .some(value => typeof value === 'string' && value.toLowerCase().includes(term)));
});
const editing = ref(null); // 正在编辑的 key
const editValue = ref('');
const saving = ref(false);
const notice = ref('');

function unwrap(value) {
  return value && typeof value === 'object' && Object.hasOwn(value, 'v') ? value.v : value;
}

function valueType(item) {
  const raw = unwrap(item.value);
  return item.value_type ?? (Array.isArray(raw) ? 'array' : typeof raw);
}

function valueLabel(raw) {
  if (typeof raw === 'boolean') return raw ? '已启用' : '已关闭';
  return raw == null ? '—' : typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
}

function displayValue(item) {
  const raw = unwrap(item.value);
  return valueType(item) === 'boolean' && typeof raw !== 'boolean' ? '类型异常，需重新选择' : valueLabel(raw);
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const res = await adminApi.params();
    if (!Array.isArray(res?.list)) throw new Error('参数列表返回异常。');
    list.value = res.list.filter((item) => !/^(?:ml_|gen[12](?:_|$))/i.test(item.key || ''));
    return res.publication ?? null;
  } catch (e) {
    list.value = [];
    error.value = e.message || String(e);
  } finally {
    loading.value = false;
  }
}

function startEdit(item) {
  editing.value = item.key;
  error.value = '';
  const raw = unwrap(item.value);
  if (valueType(item) === 'boolean') {
    editValue.value = typeof raw === 'boolean' ? raw : null;
  } else {
    editValue.value = raw != null && typeof raw === 'object' ? JSON.stringify(raw) : String(raw ?? '');
  }
}

function cancelEdit() {
  editing.value = null;
  editValue.value = '';
}

async function saveEdit(item) {
  if (saving.value) return;
  error.value = '';
  let parsed;
  try {
    parsed = parseValue(editValue.value, valueType(item));
  } catch (e) {
    error.value = e.message;
    return;
  }
  const confirmed = window.confirm(
    `参数「${item.key}」将从「${displayValue(item)}」改为「${valueLabel(parsed)}」。\n` +
    '保存后将请求联动重算。正式复盘仍按已发布批次读取。\n确认保存？'
  );
  if (!confirmed) return;

  saving.value = true;
  notice.value = '';
  try {
    const saved = await adminApi.updateParam({ key: item.key, value: parsed });
    cancelEdit();
    const published = await load();
    notice.value = `参数 ${item.key} 已保存（v${saved.version}）。 ${adminDecisionStatus(saved.recomputed, published)}。`;
  } catch (e) {
    error.value = e.message || String(e);
  } finally {
    saving.value = false;
  }
}

function parseValue(value, type) {
  if (type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error('请选择启用或关闭');
    return value;
  }
  const t = value.trim();
  if (!t) throw new Error('参数值不能为空');
  if (type === 'number') {
    const n = Number(t);
    if (!Number.isFinite(n)) throw new Error('请输入有效数字');
    return n;
  }
  if (type === 'array' || type === 'object') {
    let parsed;
    try { parsed = JSON.parse(t); } catch (_) { throw new Error('请输入有效的 JSON'); }
    if (type === 'array' ? !Array.isArray(parsed) : (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) {
      throw new Error(type === 'array' ? '请输入 JSON 数组' : '请输入 JSON 对象');
    }
    return parsed;
  }
  return value;
}

onMounted(load);
</script>

<template>
  <div>
    <div v-if="error" class="warning-bar">{{ error }}</div>
    <p v-if="notice" role="status">{{ notice }}</p>

    <div class="card">
      <div class="card-title">策略参数</div>
      <p class="text-small text-2">此处显示保存值。新结果以之后发布的正式批次为准。</p>
      <label v-if="list.length" class="form-row">查找参数
        <input v-model="query" class="input" type="search" placeholder="按说明或参数编号搜索" />
      </label>
      <div v-if="loading" class="empty">加载中…</div>
      <table v-else-if="items.length" class="table">
        <thead>
          <tr><th>用途</th><th>已保存值</th><th>上次保存值</th><th>操作</th></tr>
        </thead>
        <tbody>
          <tr v-for="item in items" :key="item.key">
            <td>
              {{ item.description || '暂无用途说明' }}
              <span v-if="item.frozen" class="badge muted">只读</span>
              <details>
                <summary>查看参数编号</summary>
                <span class="param-key">{{ item.key }}</span>
                <span v-if="item.version != null"> · 保存版本 {{ item.version }}</span>
              </details>
            </td>
            <td>
              <span v-if="editing === item.key">
                <select v-if="valueType(item) === 'boolean'" v-model="editValue" class="select" aria-label="布尔参数值">
                  <option :value="null" disabled>请选择</option>
                  <option :value="true">启用</option>
                  <option :value="false">关闭</option>
                </select>
                <input v-else v-model="editValue" class="input" aria-label="参数值" style="width:120px" />
              </span>
              <strong v-else>{{ displayValue(item) }}</strong>
            </td>
            <td class="text-2">{{ valueLabel(unwrap(item.prev_value)) }}</td>
            <td>
              <span v-if="editing === item.key" class="flex gap-8">
                <button class="btn primary" :disabled="saving" @click="saveEdit(item)">保存</button>
                <button class="btn" :disabled="saving" @click="cancelEdit">取消</button>
              </span>
              <button v-else-if="item.frozen" class="btn" disabled title="已冻结，禁止从后台改">不可改</button>
              <button v-else class="btn" :disabled="saving" @click="startEdit(item)">编辑</button>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-else class="empty">{{ error ? '暂无法确认参数记录。' : list.length ? '没有匹配的参数。' : '暂无参数。' }}</div>
    </div>
  </div>
</template>

<style scoped>
.param-key { font-family: monospace; font-size: 12px; color: #2563eb; }
</style>
