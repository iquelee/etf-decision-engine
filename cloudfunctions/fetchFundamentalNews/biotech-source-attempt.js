'use strict';

function biotechError(error) {
  const code = String(error?.code || '');
  const message = String(error?.message || '');
  if ((error?.syscall === 'connect' && code === 'ETIMEDOUT') || /^connect ETIMEDOUT\b/.test(message)) {
    return 'CONNECT_TIMEOUT';
  }
  if (code === 'ETIMEDOUT' || code === 'ECONNABORTED' || /^timeout\b/i.test(message)) return 'REQUEST_TIMEOUT';
  const status = error?.response?.status;
  if (Number.isInteger(status) && status >= 400 && status <= 599) return 'HTTP_' + status;
  return 'SOURCE_ERROR';
}

async function attemptBiotechSource({source, request, hasTime, onError, sleep}) {
  if (!hasTime()) {
    onError(source, 'BUDGET_SKIP');
    return [];
  }
  let items;
  try {
    items = await request();
  } catch (error) {
    onError(source,biotechError(error));
    items = [];
  }
  await sleep(250);
  return items;
}

module.exports = {attemptBiotechSource, biotechError};
