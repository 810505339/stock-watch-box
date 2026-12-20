import { lastStockClose } from './market-hours';

export interface NationalShareRow {
  date: string;
  shares: number; // 基金总份额，单位为份
  nav: number | null;
  shareChange: number | null;
  estimatedFlow: number | null; // 全基金净申购估算（元），不代表特定持有人交易
}

export interface NationalShareSeries {
  id: string;
  source: string;
  sourceUrl: string;
  navSourceUrl: string;
  rows: NationalShareRow[];
  error?: string;
}

const SSE = 'https://www.sse.com.cn/assortment/fund/etf/list/scale/';
const SZSE = 'https://www.szse.cn/market/fund/volume/etf/index.html';
const DAYS = 5;

function closingDates(now: number): string[] {
  // lastStockClose also returns the lunch break. Only include completed trading days.
  const today = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
  const midnight = (date: string) => Date.parse(date + 'T00:00:00+08:00');
  let before = now < midnight(today) + 15 * 3600_000 ? midnight(today) : now;
  // Include the comparison day and one spare if today's clearing is still pending.
  return Array.from({ length: DAYS + 2 }, () => {
    const date = new Date(lastStockClose('sh', before)).toISOString().slice(0, 10);
    before = midnight(date);
    return date;
  });
}

async function request(url: string, referer: string, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(8000);
  const response = await fetch(url, {
    headers: { Referer: referer, 'User-Agent': 'Mozilla/5.0' },
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

function decimal(value: unknown): number | null {
  const raw = String(value).trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw)) return null;
  const n = Number(raw.replace(/,/g, ''));
  return n > 0 && Number.isFinite(n) ? n : null;
}

type Fund = {
  series: NationalShareSeries;
  shares: Map<string, number>;
  nav: Map<string, number>;
  conversion: Set<string>;
};

// Both exchanges report in 万份. Convert once, before comparing two sessions.
function addShares(fund: Fund, date: string, value: unknown): void {
  const units = decimal(value);
  if (units === null) return;
  const shares = Math.round(units * 10000);
  if (Number.isSafeInteger(shares) && shares > 0) fund.shares.set(date, shares);
}

async function shanghai(funds: Map<string, Fund>, date: string, signal?: AbortSignal): Promise<void> {
  const url = 'https://query.sse.com.cn/commonQuery.do?isPagination=true&pageHelp.pageSize=10000' +
    '&pageHelp.pageNo=1&pageHelp.beginPage=1&pageHelp.cacheSize=1&pageHelp.endPage=1' +
    '&sqlId=COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L&STAT_DATE=' + date;
  const data = await request(url, SSE, signal) as {
    result: { STAT_DATE: string; SEC_CODE: string; TOT_VOL: string }[];
  };
  for (const row of data.result) {
    const fund = funds.get('sh' + row.SEC_CODE);
    if (fund && row.STAT_DATE === date) addShares(fund, date, row.TOT_VOL);
  }
}

async function shenzhen(fund: Fund, dates: string[], signal?: AbortSignal): Promise<void> {
  const code = fund.series.id.slice(2);
  const url = 'https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON&CATALOGID=scsj_fund_jjgm' +
    '&TABKEY=tab1&txtStart=' + dates.at(-1) + '&txtEnd=' + dates[0] + '&jjlb=ETF&txtDm=' + code;
  const data = await request(url, SZSE, signal) as {
    data: { size_date: string; fund_code: string; current_size: string }[];
  }[];
  for (const row of data[0].data) {
    if (row.fund_code?.trim() === code && dates.includes(row.size_date)) {
      addShares(fund, row.size_date, row.current_size);
    }
  }
}

async function netValues(fund: Fund, signal?: AbortSignal): Promise<void> {
  const code = fund.series.id.slice(2);
  const url = 'https://api.fund.eastmoney.com/f10/lsjz?fundCode=' + code +
    '&pageIndex=1&pageSize=12&startDate=&endDate=';
  const data = await request(url, fund.series.navSourceUrl, signal) as {
    Data: { LSJZList: { FSRQ: string; DWJZ: string; FHSP?: string; FHFCZ?: string }[] };
  };
  for (const row of data.Data.LSJZList) {
    const nav = decimal(row.DWJZ);
    if (nav !== null) fund.nav.set(row.FSRQ, nav);
    if (/拆分|折算|合并/.test([row.FHSP, row.FHFCZ].join(''))) fund.conversion.add(row.FSRQ);
  }
}

function summarize(fund: Fund, dates: string[]): NationalShareSeries {
  const { series, shares, nav, conversion } = fund;
  for (const [i, date] of dates.entries()) {
    const current = shares.get(date);
    if (current === undefined) continue;
    const value = nav.get(date) ?? null;
    const previous = shares.get(dates[i + 1]);
    const change = previous !== undefined && !conversion.has(date) ? current - previous : null;
    series.rows.push({
      date, shares: current, nav: value, shareChange: change,
      estimatedFlow: change !== null && value !== null ? Math.round(change * value * 100) / 100 : null,
    });
    if (series.rows.length === DAYS) break;
  }
  if (!series.rows.length) series.error = '暂无交易所份额数据';
  else if (series.rows[0].date !== dates[0]) series.error = '最近交易日份额尚未取得，显示此前数据';
  else if (series.rows.some(row => row.shareChange === null)) series.error = '部分日期缺少可比份额';
  else if (series.rows.some(row => row.nav === null)) series.error = '部分日期缺少同期净值';
  return series;
}

/** Latest exchange clearing data, newest first. Only public fund codes leave the extension. */
export async function fetchNationalShares(
  symbols: readonly string[], signal?: AbortSignal,
): Promise<Record<string, NationalShareSeries>> {
  signal?.throwIfAborted();
  const dates = closingDates(Date.now());
  const funds = new Map<string, Fund>();
  const jobs: (() => Promise<void>)[] = [];
  for (const id of new Set(symbols)) {
    if (!/^(sh5\d{5}|sz1\d{5})$/.test(id)) continue;
    const sh = id.startsWith('sh');
    const fund: Fund = {
      series: {
        id, source: sh ? '上交所' : '深交所', sourceUrl: sh ? SSE : SZSE,
        navSourceUrl: 'https://fundf10.eastmoney.com/jjjz_' + id.slice(2) + '.html', rows: [],
      },
      shares: new Map(), nav: new Map(), conversion: new Set(),
    };
    funds.set(id, fund);
    if (!sh) jobs.push(() => shenzhen(fund, dates, signal));
    jobs.push(() => netValues(fund, signal));
  }
  // Each Shanghai response is market-wide. Fetch once per day, sequentially:
  // simultaneous large queries can cause empty or interrupted responses.
  async function loadShanghai() {
    if (![...funds.keys()].some(id => id.startsWith('sh'))) return;
    for (const date of dates) {
      signal?.throwIfAborted();
      try {
        await shanghai(funds, date, signal);
      } catch {
        signal?.throwIfAborted();
        if (date === dates[0] || date === dates[1]) {
          await shanghai(funds, date, signal).catch(() => undefined);
        }
      }
    }
  }
  async function run(): Promise<void> {
    while (jobs.length) {
      signal?.throwIfAborted();
      // A single missing source/day must not discard usable rows from the others.
      await jobs.shift()!().catch(() => undefined);
    }
  }
  await Promise.all([run(), run(), loadShanghai()]);
  signal?.throwIfAborted();
  return Object.fromEntries([...funds].map(([id, fund]) => [id, summarize(fund, dates)]));
}
