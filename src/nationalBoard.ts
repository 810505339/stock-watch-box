import type { Memento } from 'vscode';
import type { Security, Quote } from './types';
import { marketIsOpen, lastStockClose } from './market-hours';
import { fetchQuotes } from './quotes';
import { fetchHistory, type History } from './history';
import { NATIONAL_MIN_RATIO, NATIONAL_MIN_AMOUNT, fiveMinuteBars, fetchNationalBars, nationalSignals, updateNationalBars, type NationalSeries } from './nationalBars';
import { fetchNationalShares, type NationalShareSeries } from './nationalShares';
import { nationalHoldings } from './nationalHoldings';
import { fetchStockHolders, type StockHolders } from './nationalStocks';

export const funds: Security[] = [
  ['sh510300', '沪深300 · 华泰柏瑞'], ['sh510310', '沪深300 · 易方达'],
  ['sh510330', '沪深300 · 华夏'], ['sz159919', '沪深300 · 嘉实'],
  ['sh510050', '上证50 · 华夏'], ['sh510500', '中证500 · 南方'],
  ['sh512100', '中证1000 · 南方'], ['sh588000', '科创50 · 对照'],
].map(([id, name]) => ({ id, code: id.slice(2), name, kind: 'fund', market: id === 'sz159919' ? 'sz' : 'sh', currency: 'CNY' }));
const bank: Security = {id: 'sh601288', code: '601288', name: '农业银行', kind: 'stock', market: 'sh', currency: 'CNY'};
const base = [...funds, bank];
const CACHE = 'national.v1';
const MIN = 60_000;
type Timed<T> = { at: number; data: T };
type Cache = {
  quotes: Record<string, Quote>;
  series: Record<string, Timed<NationalSeries>>;
  days: Record<string, Timed<History>>;
  flows?: Timed<Record<string, NationalShareSeries>>;
  owners: Record<string, Timed<StockHolders>>;
  signals: ReturnType<typeof nationalSignals>;
};

function put<T>(map: Record<string, Timed<T>>, id: string, data: T) {
  delete map[id];
  map[id] = {at: Date.now(), data};
  if (Object.keys(map).length > 16) delete map[Object.keys(map)[0]];
}

export function selectInstrument(symbol: unknown, portfolio: Record<string, Security>) {
  const known = base.find(s => s.id === symbol);
  if (known) return known;
  if (typeof symbol === 'string' && /^(sh|sz)\d{6}$/.test(symbol)) {
    const item = portfolio[symbol];
    if (item?.kind === 'stock' && item.id === symbol && item.currency === 'CNY') return item;
  }
  return funds[0];
}

/** Owned by the sidebar. Never adds monitored securities to portfolio or position calculations. */
export class NationalBoard {
  private selected = funds[0];
  private section = 'live';
  private period = '1';
  private chart = true;
  private session?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private lastSave = 0;
  private dirty = false;
  private cache: Cache;
  private readonly pending = new Set<string>();
  private readonly attempts = new Map<string, number>();
  private readonly errors = new Map<string, string>();
  private nextQuote = 0;
  private manual = false;
  private priorOpen?: boolean;

  constructor(private memory: Memento, private send: (value: unknown) => void) {
    this.cache = memory.get<Cache>(CACHE) ?? { quotes: {}, series: {}, days: {}, owners: {}, signals: [] };
  }

  select(message: Record<string, unknown>, portfolio: Record<string, Security>, active: boolean) {
    const next = selectInstrument(message.symbol, portfolio);
    const section = message.section === 'flows' || message.section === 'owners' ? message.section : 'live';
    const period = ['line','1','5','day'].includes(String(message.period)) ? String(message.period) : '1';
    const chart = message.chart !== false;
    if (this.selected.id !== next.id || section !== this.section || period !== this.period || chart !== this.chart) {
      this.pause();
      if (next.id !== this.selected.id) {
        this.nextQuote = 0;
        this.attempts.delete('quotes');
      }
      this.selected = next;
      this.section = section;
      this.period = period;
      this.chart = chart;
    }
    this.visible(active);
  }
  visible(value: boolean) {
    if (!value) { this.pause(); return; }
    if (!this.session) {
      this.session = new AbortController();
      this.tick();
    }
    this.publish();
  }
  pause() {
    this.session?.abort();
    this.session = undefined;
    clearTimeout(this.timer);
    for (const key of this.pending) this.attempts.delete(key);
    this.pending.clear();

    this.save(true);
  }
  refresh() {
    if (!this.session) return;
    this.pause();
    this.attempts.clear();
    this.nextQuote = 0;
    this.manual = true;
    this.visible(true);
  }
  private save(force = false) {
    if (!this.dirty || (!force && Date.now() - this.lastSave < MIN)) return;
    this.dirty = false;
    this.lastSave = Date.now();
    void Promise.resolve(this.memory.update(CACHE, this.cache)).catch(() => { this.dirty = true; });
  }

  private universe() {
    return this.selected.kind === 'stock' ? [...funds, this.selected] : funds;
  }
  private due(key: string, fetched: number | undefined, threshold: number) {
    return !this.pending.has(key) && Math.max(fetched ?? 0, this.attempts.get(key) ?? 0) < threshold;
  }
  private run<T>(key: string, load: (signal: AbortSignal) => Promise<T>, apply: (data: T) => void) {
    const session = this.session!;
    this.pending.add(key);
    this.attempts.set(key, Date.now());
    this.errors.delete(key);
    void load(session.signal).then(result => {
      if (session.signal.aborted) return;
      apply(result);
      this.dirty = true;
    }).catch(() => {
      if (!session.signal.aborted) this.errors.set(key, '数据暂不可用');
    }).finally(() => {
      if (session.signal.aborted) return;
      this.pending.delete(key);
      this.publish();
      this.save(!this.pending.size && !this.priorOpen);
    });
  }
  private tick() {
    if (!this.session) return;
    const now = Date.now();
    const open = marketIsOpen('sh', now);
    const close = lastStockClose('sh', now);
    const manual = this.manual;
    this.manual = false;
    const { quotes, series, days, flows, owners } = this.cache;
    const { id, kind } = this.selected;
    if (this.priorOpen !== open) { this.nextQuote = 0; this.priorOpen = open; }
    const securities = this.universe();
    if (!this.pending.has('quotes') && now >= this.nextQuote &&
        (manual || open || securities.some(s => this.due('quotes', quotes[s.id]?.fetchedAt, close)))) {
      this.nextQuote = now + 1000;
      this.run('quotes', signal => fetchQuotes(securities, signal), result => {
        for (const item of securities) {
          const q = result[item.id];
          if (q && q.price !== null && q.time && q.time >= (quotes[item.id]?.time ?? '')) {
            quotes[item.id] = q;
            if (this.chart && open && series[item.id]) {
              const entry = series[item.id];
              entry.data = updateNationalBars(entry.data, q);
            }
          } else if (quotes[item.id]) quotes[item.id].stale = true;
        }
        for (const key of Object.keys(quotes).slice(0,-24)) if (!securities.some(s => s.id === key)) delete quotes[key];
        if (!Object.keys(result).length) throw new Error('暂无报价');
      });
    }
    if (this.chart) {
      // Prioritize the selected instrument. Limit concurrent historical downloads.
      const targets = this.period === 'day' && this.section !== 'live' ? [] :
        this.section === 'live' ? [this.selected, ...securities.filter(item => item.id !== id)] : [this.selected];
      for (const item of targets) {
        if ([...this.pending].filter(key => key.startsWith('m:')).length >= 3) break;
        const key = 'm:' + item.id;
        if (!this.due(key, series[item.id]?.at, open ? now - MIN : close) && !manual) continue;
        this.run(key, signal => fetchNationalBars(item.id, signal), data => {
          const q = quotes[item.id];
          const cached = series[item.id]?.data;
          if (cached && cached.date > data.date) throw new Error('旧行情');
          if (cached?.date === data.date) {
            if (!Object.keys(data.baseline).length) data.baseline = cached.baseline;
            if (!cached.sampled && data.sampled) throw new Error('保留原生分钟线');
            const known = new Map(cached.bars.map(b => [b.time,b]));
            for (const b of data.bars) b.amount ??= known.get(b.time)?.amount ?? null;
          }
          put(series, item.id, q && open ? updateNationalBars(data, q) : data);
        });
      }
      if (this.period === 'day' && (manual || this.due('d:' + id, days[id]?.at, open ? now - MIN : close))) {
        this.run('d:' + id, signal => fetchHistory(id, 'day', signal), data => put(days, id, data));
      }
    }
    if ((this.section === 'flows' || (kind === 'fund' && this.period === 'day')) &&
        (manual || this.due('flows', flows?.at, Math.max(close, now - 6 * 60 * MIN)))) {
      this.run('flows', signal => fetchNationalShares(funds.map(f => f.id), signal), data => {
        let loaded = 0;
        for (const item of funds) {
          const old = flows?.data[item.id];
          const fresh = data[item.id];
          if (old?.rows.length && (!fresh?.rows.length || old.rows[0].date > fresh.rows[0].date)) {
            data[item.id] = { ...old, error: '更新失败，保留上次份额' };
          } else if (fresh?.rows.length) loaded++;
        }
        if (!loaded) throw new Error('交易所数据暂不可用');
        this.cache.flows = { at: Date.now(), data };
      });
    }
    if (kind === 'stock' && (this.section === 'owners' || this.period === 'day') &&
        (manual || this.due('o:' + id, owners[id]?.at, now - 6 * 60 * MIN))) {
      this.run('o:' + id, signal => fetchStockHolders(id, signal), data => put(owners, id, data));
    }
    const remaining = this.chart && this.section === 'live' && securities.some(s =>
      this.due('m:' + s.id, series[s.id]?.at, open ? now - MIN : close));
    this.timer = setTimeout(() => this.tick(), remaining ? 400 : open ? Math.max(200, this.nextQuote - Date.now()) :
      MIN - Date.now() % MIN);
  }

  private publish() {
    if (!this.session) return;
    const { id, kind } = this.selected;
    const { quotes, days, series, owners, flows } = this.cache;
    const intraday = series[id]?.data;
    const history = days[id]?.data;
    const relevant = this.universe();
    const current = relevant.map(item => series[item.id]?.data).filter((s): s is NationalSeries => Boolean(s));
    const signals = [
      ...nationalSignals(current.filter(s => s.symbol !== 'sh588000' && funds.some(f => f.id === s.symbol))),
      ...current.filter(s => s.symbol === 'sh588000' || s.symbol === id && kind === 'stock').flatMap(s => nationalSignals([s])),
    ];
    const refreshed = new Set(current.filter(s => Object.keys(s.baseline).length).map(s => s.symbol + s.date));
    const archive = this.cache.signals.filter(row => !refreshed.has(row.symbol + row.date));
    this.cache.signals = [...signals, ...archive].sort((a,b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time)).slice(0, 800);
    const daily = this.period === 'day';
    let candles = history?.candles;
    const latest = candles?.at(-1);
    const q = quotes[id];
    if (daily && candles && latest && this.priorOpen && q && !q.stale && q.price !== null &&
        q.date === latest.date && (latest.volume == null || q.volume == null || q.volume >= latest.volume)) {
      candles = [...candles.slice(0,-1), { ...latest, close:q.price, high:Math.max(latest.high,q.price),
        low:Math.min(latest.low,q.price), volume:q.volume ?? latest.volume }];
    }
    const key = (daily ? 'd:' : 'm:') + id;
    this.send({
      type: 'nationalData', symbol: id, period: this.period, section: this.section,
      instruments: base, open: this.priorOpen,
      quotes: Object.fromEntries(relevant.map(s => [s.id, quotes[s.id]])),
      bars: daily ? candles : this.period === '5' && intraday ? fiveMinuteBars(intraday.bars) : intraday?.bars,
      date: daily ? history?.candles.at(-1)?.date : intraday?.date,
      adjusted: history?.adjusted, sampled: intraday?.sampled,
      baseline: intraday && Object.keys(intraday.baseline).length > 0,
      signals: this.cache.signals.filter(s => relevant.some(i => i.id === s.symbol)),
      minAmount: NATIONAL_MIN_AMOUNT, minRatio: NATIONAL_MIN_RATIO,
      flows: flows?.data, flowsAt: flows?.at,
      holdings: kind === 'fund' ? nationalHoldings(id) : owners[id]?.data,
      chartError: this.errors.has(key), quoteError: this.errors.has('quotes'),
      flowError: this.errors.has('flows'), ownerError: this.errors.has('o:' + id),
      loading: this.pending.has(key), flowLoading: this.pending.has('flows'), ownerLoading: this.pending.has('o:' + id),
    });
  }
}
