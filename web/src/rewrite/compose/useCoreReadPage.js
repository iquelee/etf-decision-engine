import { ref, onMounted } from 'vue';
import { describeError } from './useDashboard.js';

export function useCoreReadPage(load) {
  const data = ref(null);
  const phase = ref('loading');
  const error = ref('');
  let sequence = 0;

  async function refresh() {
    const request = ++sequence;
    phase.value = 'loading';
    error.value = '';
    try {
      const result = await load();
      if (request !== sequence) return;
      data.value = result;
      phase.value = result == null ? 'empty' : 'ready';
    } catch (cause) {
      if (request !== sequence) return;
      error.value = describeError(cause);
      phase.value = 'error';
    }
  }

  onMounted(refresh);
  return { data, phase, error, refresh };
}
