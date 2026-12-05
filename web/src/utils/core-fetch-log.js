export function coreFetchLogRows(rows) {
  if (!Array.isArray(rows)) return rows;
  return rows.filter((row) => row && !/gen[-_ ]*[12](?!\d)|ml[-_]shadow/i.test(
    [row.source, row.task_name].join(' ')
  ));
}


const SOURCE_LABELS = Object.freeze({
  daily: '日线行情', realtime: '盘中行情', tencent: '腾讯行情', eastmoney: '东方财富',
  'sina-identity-qfq': '新浪行情', eastmoney_search: '东方财富搜索', dollar_index: '美元指数',
  storage_price: '存储价格', gold_etf_holding: '黄金 ETF 持仓', fred: '美国实际利率',
  global: '海外行情', sec_financial: '美国上市公司财报', fundamental_news: '基本面新闻',
  llm_extract: '情报整理', clinicaltrials: '美国临床试验登记', openfda: '美国药监数据'
});

const TASK_LABELS = Object.freeze({
  'dailyFetch-2200': '晚间日线采集', dailyFetch: '日线采集', 'dailyFetch-retry': '日线补采',
  'dailyPipeline-0800': '盘前计算与发布', materializeIndicators: '计算技术指标',
  runDecisionEngine: '计算正式决策', fetchDailyData: '日线采集', fetchRealtimeData: '盘中行情采集',
  fetchFundamentalNews: '情报采集', extractFundamental: '情报整理'
});

export function fetchSourceLabel(source) {
  return SOURCE_LABELS[source] || (source ? '其他数据来源' : '来源未记录');
}

export function fetchTaskLabel(task) {
  return TASK_LABELS[task] || (task ? '其他采集任务' : '任务未记录');
}
