export interface StockHolders {
  snapshots: {
    date: string;
    published: string;
    url: string;
    holders: { name: string; shares: number; delta?: number }[];
    from?: string;
  }[];
  note: string;
}

type Snapshot = StockHolders['snapshots'][number];
type Row = Record<string, unknown>;
const institutions = new Set([
  '中央汇金投资有限责任公司', '中央汇金资产管理有限责任公司', '中国证券金融股份有限公司',
  '国新投资有限公司', '北京诚通金控投资有限公司', '北京诚旸投资有限公司',
]);
const f10 = 'https://emweb.securities.eastmoney.com/PC_HSF10/ShareholderResearch/';
const dataCenter = 'https://datacenter-web.eastmoney.com/api/data/v1/get?';

function isoDate(input: unknown): string {
  if (typeof input !== 'string' || !/^\d{4}-\d\d-\d\d(?: 00:00:00)?$/.test(input)) return '';
  const date = input.slice(0, 10);
  const parsed = Date.parse(date);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().startsWith(date) ? date : '';
}

function quarter(date: string): number {
  return Number(date.slice(0, 4)) * 4 + Number(date.slice(5, 7)) / 3;
}

function count(value: unknown): number | undefined {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return;
  const n = Number(value);
  if (Number.isSafeInteger(n) && n > 0) return n;
}

type StockRequest = (url: string) => Promise<{ result?: { data?: Row[] }; sdgd?: Row[] }>;
async function reports(request: StockRequest, code: string): Promise<{ date: string; published: string }[]> {
  const url = dataCenter + 'reportName=RPT_LICO_FN_CPD&columns=SECURITY_CODE,REPORTDATE,NOTICE_DATE' +
    '&filter=(SECURITY_CODE%3D%22' + code + '%22)&sortColumns=REPORTDATE&sortTypes=-1&pageSize=4';
  const { result } = await request(url);
  const dates = new Map<string, string>();
  for (const row of result?.data ?? []) {
    const date = isoDate(row.REPORTDATE);
    const published = isoDate(row.NOTICE_DATE);
    if (row.SECURITY_CODE !== code || !/-(03-31|06-30|09-30|12-31)$/.test(date) || published < date) continue;
    if ((dates.get(date) ?? '') < published) dates.set(date, published);
  }
  return [...dates.keys()].sort().reverse().slice(0, 4).map(date => ({ date, published: dates.get(date)! }));
}

async function capitalHistory(request: StockRequest, secuCode: string): Promise<Row[]> {
  const url = dataCenter + 'reportName=RPT_F10_EH_EQUITY&columns=SECUCODE,END_DATE,TOTAL_A_SHARES,' +
    'CHANGE_REASON,CHANGE_REASON_EXPLAIN,TOTAL_SHARES_CHANGE&filter=(SECUCODE%3D%22' +
    secuCode + '%22)&sortColumns=END_DATE&sortTypes=-1&pageSize=20';
  const { result } = await request(url);
  const data = result?.data;
  if (!data?.length || !data.every(row => row.SECUCODE === secuCode && isoDate(row.END_DATE))) return [];
  return data.sort((a, b) => isoDate(b.END_DATE).localeCompare(isoDate(a.END_DATE)));
}

function comparable(events: Row[], from: string, to: string): boolean {
  if (quarter(to) - quarter(from) !== 1) return false;
  // If the returned window does not cover the earlier quarter we cannot rule out a capital action.
  const baseline = events.find(row => isoDate(row.END_DATE) <= from);
  const shares = count(baseline?.TOTAL_A_SHARES);
  if (!shares) return false;
  return events.every(row => {
    const date = isoDate(row.END_DATE);
    if (date <= from || date > to) return true;
    const reason = [row.CHANGE_REASON, row.CHANGE_REASON_EXPLAIN].join(' ').trim();
    return count(row.TOTAL_A_SHARES) === shares && row.TOTAL_SHARES_CHANGE === 0 &&
      !!reason && !/折算|拆分|拆股|缩股|合并|送股|送转|送红股|转增|配股/.test(reason);
  });
}

async function holdersAt(request: StockRequest, symbol: string, date: string): Promise<Snapshot['holders']> {
  const { sdgd } = await request(f10 + 'PageSDGD?code=' + symbol + '&date=' + date);
  if (!Array.isArray(sdgd) || !sdgd.length || sdgd.some(row =>
    row.SECURITY_CODE !== symbol.slice(2) || isoDate(row.END_DATE) !== date ||
    typeof row.HOLDER_NAME !== 'string' || !row.HOLDER_NAME.trim())) {
    throw new Error('十大股东表缺失或与报告期不符');
  }
  const observed = new Map<string, number | undefined>();
  for (const row of sdgd) {
    const name = String(row.HOLDER_NAME).trim();
    if (!institutions.has(name)) continue;
    // A combined A/H figure cannot be attributed to A shares alone. Never sum duplicate names.
    const onlyA = String(row.SHARES_TYPE).split(/[,，、]/).every(kind =>
      /^(?:限售流通|流通|限售)?A股$/.test(kind.trim()));
    if (!onlyA) continue;
    const shares = count(row.HOLD_NUM);
    observed.set(name, observed.has(name) && observed.get(name) !== shares ? undefined : shares);
  }
  return [...observed].flatMap(([name, shares]) => shares === undefined ? [] : [{ name, shares }]);
}

/** Four most recent publicly reported top-ten registers, including periods with no matched names. */
export async function fetchStockHolders(symbol: string, signal?: AbortSignal): Promise<StockHolders> {
  signal?.throwIfAborted();
  if (!/^(?:sh6|sz[03]|bj[489])\d{5}$/i.test(symbol)) throw new Error('请选择沪深北 A 股股票');
  const id = symbol.toUpperCase();
  const code = id.slice(2);
  const url = f10 + 'Index?type=web&code=' + id;
  const request: StockRequest = async target => {
    const timeout = AbortSignal.timeout(8000);
    const response = await fetch(target, {
      headers: { Referer: url, 'User-Agent': 'Mozilla/5.0' },
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response.json();
  };
  const capital = capitalHistory(request, code + '.' + id.slice(0, 2)).catch(() => []);
  const periods = await reports(request, code).catch(() => {
    signal?.throwIfAborted();
    throw new Error('定期报告查询失败，请稍后重试');
  });
  signal?.throwIfAborted();
  if (!periods.length) throw new Error('未查到该股票的定期报告');
  const [events, entries] = await Promise.all([capital, Promise.allSettled(periods.map(async period => ({
    ...period, url, holders: await holdersAt(request, id, period.date),
  })))]);
  signal?.throwIfAborted();
  const snapshots: Snapshot[] = entries.flatMap(entry => entry.status === 'fulfilled' ? [entry.value] : []);
  if (!snapshots.length) throw new Error('未取得十大股东表，请稍后重试');

  const notes = ['东方财富十大股东，仅列实名 A 股。未上榜不代表清仓，股数变化不等于买卖。'];
  if (snapshots.length !== periods.length) notes.push('部分报告期数据缺失。');
  if (!events.length) notes.push('未核实股本变动，暂不比较。');
  let skipped = false;
  for (const [i, current] of snapshots.entries()) {
    const prior = snapshots[i + 1];
    if (!prior) break;
    if (!comparable(events, prior.date, current.date)) {
      skipped = true;
      continue;
    }
    for (const holder of current.holders) {
      const before = prior.holders.find(row => row.name === holder.name);
      if (!before) continue;
      current.from = prior.date;
      holder.delta = holder.shares - before.shares;
    }
  }
  if (skipped && events.length) notes.push('报告期不连续、股本变动或记录不足时不比较。');
  return { snapshots, note: notes.join('') };
}
