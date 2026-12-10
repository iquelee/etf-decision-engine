'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const constants = require('../src/common/constants');
const { cloneJson } = require('./lib/clone-json');
const fund = require('../src/common/utils/fundamental');
const { COLLECTIONS: C } = constants;

function fixture() {
  const tables = new Map(Object.values(C).map((name) => [name, []]));
  const rows = (name) => tables.get(name);
  let nextId = 0;
  let interruptedEvidenceWrite = false;
  const matches = (row, where) => Object.entries(where).every(([key, value]) => {
    if (value && Object.hasOwn(value, 'exists')) return Object.hasOwn(row, key) === value.exists;
    if (value?.in) return value.in.includes(row[key]);
    return row[key] === value;
  });
  const update = (table, where, patch) => {
    const selected = rows(table).filter((row) => matches(row, where));
    selected.forEach((row) => Object.assign(row, cloneJson(patch)));
    return selected.length;
  };
  const add = (table, doc) => {
    const id = doc._id || String(++nextId);
    rows(table).push({ ...cloneJson(doc), _id: id });
    return { id };
  };
  const db = {
    query: async (table, where, options = {}) => {
      const found = rows(table).filter((row) => matches(row, where)).sort((a, b) => {
        for (const { field, direction } of options.orderBy || []) {
          if (a[field] < b[field]) return direction === 'desc' ? 1 : -1;
          if (a[field] > b[field]) return direction === 'desc' ? -1 : 1;
        }
        return 0;
      });
      return cloneJson(found.slice(0, options.limit || found.length));
    },
    upsert: async (table, doc, key) => {
      if (table === C.FUNDAMENTAL_EVIDENCE && interruptedEvidenceWrite) {
        interruptedEvidenceWrite = false;
        throw new Error('fixture evidence write stopped');
      }
      if (!update(table, key, doc)) add(table, doc);
    },
    updateById: async (table, _id, doc) => update(table, { _id }, doc),
    getCollection: (table) => ({
      add: async (doc) => add(table, doc),
      where: (where) => ({ update: async (doc) => ({ updated: update(table, where, doc) }) })
    }),
    getCommand: () => ({ exists: (exists) => ({ exists }), in: (values) => ({ in: values }) }),
    ensureCollection: async () => {},
    getEtfList: async () => [{ code: '513310' }]
  };

  const env = { DEEPSEEK_API_KEY: '{{TEST_DEEPSEEK_KEY}}' };
  const quote = { title: 'HBM expansion', summary: 'first report', code: 'test-article', show_time: '2026-11-30 10:00:00' };
  const latest = { period_end: '2026-09-30', filed: '2026-10-28', form: '10-Q', revenue: 1200000000,
    revenue_yoy: 20, capex_ytd: 300000000 };
  const calls = [];
  let nextReply;
  let newsOnlyEmpty = false;
  const datasource = {
    sleep: async () => {},
    fetchEastmoneyFastNews: async () => [quote],
    fetchSecCompanyFacts: async () => ({ entity_name: 'Fixture', currency: 'USD', latest }),
    http: { post: async (_url, body) => {
      const financial = body.messages[1].content.startsWith('公司财报：');
      calls.push(financial ? 'financial' : 'news');
      if (nextReply) {
        const reply = nextReply;
        nextReply = undefined;
        await reply();
      }
      const results = newsOnlyEmpty && !financial ? [] : [{
        related: '513310', index: 0, indicator: 'hbm_demand', grade: 4, confidence: 0.8, reason: 'fixture'
      }];
      return { data: { model: 'fixture-model', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ results }) } }],
        usage: { prompt_tokens: 100, prompt_cache_hit_tokens: 10, prompt_cache_miss_tokens: 90, completion_tokens: 20 } } };
    } }
  };
  const modules = {
    '@cloudbase/node-sdk': { init: () => ({}) },
    './common/constants': { ...constants, NEWS_SECTOR_KEYWORDS: { '513310': ['HBM'] }, MACRO_DEFS: [] },
    './common/utils/db': db,
    './common/utils/datasource': datasource,
    './common/utils/fetch-guard': require('../src/common/utils/fetch-guard'),
    './common/utils/fundamental': fund,
    './common/utils/overseas-filings': require('../src/common/utils/overseas-filings'),
    './common/utils/biotech-intel': require('../src/common/utils/biotech-intel'),
    './biotech-source-attempt': require('../cloudfunctions/fetchFundamentalNews/biotech-source-attempt')
  };
  function load(name) {
    const filename = join(__dirname, '..', 'cloudfunctions', name, 'index.js');
    const exports = {};
    runInNewContext(readFileSync(filename, 'utf8'), {
      exports, console, process: { env }, require: (id) => modules[id] || require(id)
    }, { filename });
    return exports.main;
  }
  const collect = load('fetchFundamentalNews');
  const extract = load('extractFundamental');
  return {
    env, quote, latest, calls, rows, add, extract,
    news: () => collect({ skip_news: true }, { getRemainingTimeInMillis: () => 30000 }),
    financial: () => collect({ single: 'MU', save: true }),
    interceptReply: (fn) => { nextReply = fn; },
    emptyNews: () => { newsOnlyEmpty = true; },
    interruptEvidenceWrite: () => { interruptedEvidenceWrite = true; }
  };
}

test('same reports and news cost nothing to classify twice, revisions are processed', async () => {
  const f = fixture();
  await f.financial();
  await f.news();
  assert.equal((await f.extract()).processed, 1);
  assert.deepEqual(f.calls, ['financial', 'news']);
  assert.equal(f.rows(C.NEWS_FEED)[0].status, 'processed');
  assert.equal(f.rows(C.FUNDAMENTAL_EVIDENCE).length, 2);
  const usage = f.rows(C.FETCH_LOG).find((row) => row.source === 'llm_extract').llm_usage;
  assert.equal(usage.financial.attempts, 1);
  assert.equal(usage.financial.models[0].model, 'fixture-model');
  assert.equal(usage.news.models[0].prompt_cache_miss_tokens, 90);

  await f.financial();
  f.quote.summary = '  first  report ';
  await f.news();
  assert.equal((await f.extract()).processed, 0);
  assert.deepEqual(f.calls, ['financial', 'news']);
  const repeat = f.rows(C.FETCH_LOG).filter((row) => row.source === 'llm_extract').at(-1).llm_usage;
  assert.equal(repeat.financial.reused, 1);
  assert.equal(repeat.financial.attempts + repeat.news.attempts, 0);

  f.latest.filed = '2026-11-30';
  f.latest.capex_ytd = 400000000;
  f.quote.summary = 'updated company announcement';
  await f.financial();
  await f.news();
  assert.equal(f.rows(C.GLOBAL_FINANCIAL)[0].capex_ytd, 400000000);
  assert.equal(f.rows(C.NEWS_FEED)[0].status, 'new');
  await f.extract();
  assert.deepEqual(f.calls, ['financial', 'news', 'financial', 'news']);
  assert.equal(f.rows(C.GLOBAL_FINANCIAL).length, 1);
  assert.equal(f.rows(C.NEWS_FEED).length, 1);
});

test('valid empty results are preserved, a news revision during extraction stays queued', async () => {
  const f = fixture();
  await f.news();
  f.interceptReply(async () => {
    f.quote.summary = 'material amendment';
    await f.news();
  });
  assert.equal((await f.extract()).processed, 0);
  assert.equal(f.rows(C.NEWS_FEED)[0].status, 'new');
  assert.equal(f.rows(C.FUNDAMENTAL_EVIDENCE).length, 0);
  f.emptyNews();
  await f.extract();
  assert.equal(f.rows(C.NEWS_FEED)[0].status, 'extract_empty');
  await f.news();
  await f.extract();
  assert.deepEqual(f.calls, ['news', 'news']);
});

test('legacy news can finish processing and hard data updates without a DeepSeek key', async () => {
  const f = fixture();
  f.add(C.NEWS_FEED, { status: 'new', code: '513310', title: 'legacy news' });
  await f.extract();
  assert.equal(f.rows(C.NEWS_FEED)[0].status, 'processed');
  await f.financial();
  delete f.env.DEEPSEEK_API_KEY;
  const result = await f.extract();
  assert.equal(result.ok, false);
  assert.equal(result.financial_extracted, 1);
  assert(f.rows(C.FUNDAMENTAL_SERIES).some((row) => row.indicator === 'capex' && row.source === 'sec_hard'));
  assert.deepEqual(f.calls, ['news']);
});

test('financial evidence write retries reuse the saved classification', async () => {
  const f = fixture();
  await f.financial();
  f.interruptEvidenceWrite();
  const first = await f.extract();
  assert(first.errors.some((error) => error.includes('fixture evidence write stopped')));
  assert.equal(f.rows(C.GLOBAL_FINANCIAL)[0].llm_financial.applied_week, null);
  assert.equal(f.rows(C.FUNDAMENTAL_EVIDENCE).length, 0);
  const second = await f.extract();
  assert.equal(second.errors.length, 0);
  assert.deepEqual(f.calls, ['financial']);
  assert.equal(f.rows(C.FUNDAMENTAL_EVIDENCE).length, 1);
  assert.equal(f.rows(C.GLOBAL_FINANCIAL)[0].llm_financial.applied_week, fund.weekDataDate());
});
