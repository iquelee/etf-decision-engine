import { api } from '../api.js';
import { useCoreReadPage } from './useCoreReadPage.js';

export async function loadEtfNavigation(loader = api) {
  const response = await loader.etfList();
  if (!Array.isArray(response?.list)) throw new Error('标的列表暂不可用');

  const options = new Map();
  for (const row of response.list) {
    const code = row?.code;
    if (typeof code !== 'string' || !/^\d{6}$/.test(code) || options.has(code)) continue;
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    options.set(code, { code, name });
  }
  return options.size ? [...options.values()] : null;
}

export function useEtfNavigation() {
  return useCoreReadPage(loadEtfNavigation);
}
