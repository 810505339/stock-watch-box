import { normalizeSymbol, requestText } from './quotes';
import type { Quote } from './types';

/** China time, tagged with the end of the interval, as in Tencent m1. */
export interface NationalBar {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
  amount: number | null;
}

export interface NationalSeries {
  symbol: string;
  date: string;
  bars: NationalBar[];
  baseline: Record<string, number>;
  sampled?: boolean;
  quoteTime?: string;
}

export interface NationalSignal {
  symbol: string;
  date: string;
  time: string;
  amount: number;
  ratio: number;
  changePct: number;
  peers: string[];
}

export const NATIONAL_MIN_AMOUNT = 10_000_000;
export const NATIONAL_MIN_RATIO = 6;

// Tencent m1 includes the opening auction. A 13:00 day/query record merely
// repeats 11:30. Post-close fixed-price trading is outside the m1 session.
function minutes(clock: string) {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
}

function label(value: number) {
  const two = (n: number) => String(n).padStart(2, '0');
  return two(Math.floor(value / 60)) + ':' + two(value % 60);
}

function tradingMinute(clock: string) {
  if (!/^[0-2]\d[0-5]\d$/.test(clock)) return;
  const time = clock.slice(0, 2) + ':' + clock.slice(2);
  if ((time >= '09:30' && time <= '11:30') || (time > '13:00' && time <= '15:00')) return time;
}

function nextTo(a: string, b: string) {
  return (a === '11:30' && b === '13:01') || minutes(b) === minutes(a) + 1;
}

function sessionDate(raw: unknown) {
  if (typeof raw !== 'string' || !/^\d{8}$/.test(raw)) return;
  const date = raw.slice(0, 4) + '-' + raw.slice(4, 6) + '-' + raw.slice(6);
  const epoch = Date.parse(date);
  if (Number.isFinite(epoch) && new Date(epoch).toISOString().startsWith(date)) return date;
}

function numeric(raw: unknown): number | null {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

type Feed = { code?: number; data?: Record<string, { m1?: unknown; data?: unknown }> };

function parseCandles(raw: unknown, symbol: string) {
  const data = raw as Feed | null;
  const rows = data?.code === 0 ? data.data?.[symbol]?.m1 : undefined;
  const bars = new Map<string, NationalBar>();
  let date = '';
  if (Array.isArray(rows)) for (const row of rows) {
    if (!Array.isArray(row) || typeof row[0] !== 'string' || row[0].length !== 12) continue;
    const day = sessionDate(row[0].slice(0, 8));
    const time = tradingMinute(row[0].slice(8));
    if (!day || day < date || !time) continue;
    // m1 field order is open, close, high, low, volume. Field 7 is NOT turnover in yuan.
    const [open, close, high, low, volume] = row.slice(1, 6).map(numeric);
    if (!open || !close || !high || !low || high < Math.max(open, close) || low > Math.min(open, close)) continue;
    if (day > date) {
      date = day;
      bars.clear();
    }
    bars.set(time, { time, open, close, high, low, volume: volume ?? null, amount: null });
  }
  return { date, bars };
}

interface MinuteSample { time: string; price: number; amount: number | null; volume: number | null; }

function delta(curr: number | null, prev: number | null) {
  return curr !== null && prev !== null && curr >= prev ? Math.round((curr - prev) * 100) / 100 : null;
}

function parseDays(raw: unknown, symbol: string) {
  const data = raw as Feed | null;
  const days = data?.code === 0 ? data.data?.[symbol]?.data : undefined;
  const sessions = new Map<string, Map<string, MinuteSample>>();
  if (Array.isArray(days)) for (const day of days) {
    const date = sessionDate(day?.date);
    if (!date || !Array.isArray(day.data)) continue;
    const rawPoints = new Map<string, MinuteSample>();
    for (const line of day.data) {
      if (typeof line !== 'string') continue;
      const [clock, priceText, lots, yuan] = line.trim().split(/\s+/);
      const time = tradingMinute(clock);
      const price = numeric(priceText);
      if (time && price) rawPoints.set(time, { time, price, volume: numeric(lots), amount: numeric(yuan) });
    }
    // day/query reports cumulative lots and yuan. Never attribute several
    // minutes of turnover to one minute after missing data.
    const points = new Map<string, MinuteSample>();
    let previous: MinuteSample | undefined;
    for (const sample of [...rawPoints.values()].sort((a, b) => a.time.localeCompare(b.time))) {
      const adjacent = previous ? nextTo(previous.time, sample.time) : sample.time === '09:30';
      points.set(sample.time, {
        ...sample,
        volume: adjacent ? delta(sample.volume, previous ? previous.volume : 0) : null,
        amount: adjacent ? delta(sample.amount, previous ? previous.amount : 0) : null,
      });
      // Do not turn a temporary reset of the cumulative feed into a surge
      // when the next observation returns to its normal level.
      const volumeReset = previous?.volume != null && sample.volume !== null && sample.volume < previous.volume;
      const amountReset = previous?.amount != null && sample.amount !== null && sample.amount < previous.amount;
      previous = (volumeReset || amountReset) ? { ...sample, volume: null, amount: null } : sample;
    }
    if (points.size) sessions.set(date, points);
  }
  return sessions;
}

/** The present trading day must never be included in its own benchmark. */
export function parseNationalBars(symbol: string, candles: unknown, history: unknown): NationalSeries {
  const m1 = parseCandles(candles, symbol);
  const days = parseDays(history, symbol);
  const dates = [...days.keys()].sort().reverse();
  const date = m1.date >= (dates[0] ?? '') ? m1.date : dates[0];
  if (!date) throw new Error('腾讯暂未返回此 ETF 的分钟行情');
  const today = days.get(date);
  const sampled = date !== m1.date;
  const bars: NationalBar[] = sampled
    ? [...today!.values()].map(({ price, time, volume, amount }) => ({
        time, close: price, open: price, high: price, low: price, volume, amount,
      }))
    : [...m1.bars.values()].sort((a, b) => a.time.localeCompare(b.time))
        .map(bar => ({ ...bar, amount: today?.get(bar.time)?.amount ?? null }));
  const prior = dates.filter(d => d < date).slice(0, 4).map(d => days.get(d)!);
  const baseline: Record<string, number> = {};
  if (prior.length >= 3) {
    const times = new Set(prior.flatMap(day => [...day.keys()]));
    for (const time of times) {
      const samples = prior.map(day => day.get(time)?.amount)
        .filter((n): n is number => n != null).sort((a, b) => a - b);
      if (samples.length < 3) continue;
      const median = samples.length === 3 ? samples[1] : (samples[1] + samples[2]) / 2;
      if (median > 0) baseline[time] = median;
    }
  }
  return { symbol, date, bars, baseline, sampled };
}

export async function fetchNationalBars(symbol: string, signal?: AbortSignal): Promise<NationalSeries> {
  const id = normalizeSymbol(symbol);
  if (!id || !/^(?:sh|sz)\d{6}$/.test(id)) throw new Error('仅支持沪深证券');
  const load = async (url: string): Promise<unknown> => JSON.parse(await requestText(url, signal, 'utf-8'));
  // Either endpoint may temporarily be unavailable. With m1 alone we have
  // candles but no basis for an alert. day/query alone is a sampled line.
  const [m1, days] = await Promise.allSettled([
    load('https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=' + id + ',m1,,241'),
    load('https://web.ifzq.gtimg.cn/appstock/app/day/query?code=' + id),
  ]);
  if (signal?.aborted) throw new Error('请求已取消');
  if (m1.status === 'rejected' && days.status === 'rejected') throw m1.reason;
  return parseNationalBars(id, m1.status === 'fulfilled' ? m1.value : null,
    days.status === 'fulfilled' ? days.value : null);
}

function quoteMinute(time: string) {
  const match = /^(?:\d{4}-\d\d-\d\d )?(\d\d:[0-5]\d):[0-5]\d$/.exec(time);
  if (!match) return;
  const clock = match[1];
  if (clock === '11:30' || clock === '15:00') return clock;
  if ((clock >= '09:30' && clock < '11:30') || (clock >= '13:00' && clock < '15:00')) {
    return label(minutes(clock) + 1);
  }
}

function sum(a: number | null, b: number | null) {
  return a === null || b === null ? null : a + b;
}

/** Live OHLC is based on received ticks until the next m1 reconciliation. */
export function updateNationalBars(series: NationalSeries, quote: Quote): NationalSeries {
  const { bars } = series;
  const last = bars.at(-1);
  const price = numeric(quote.price);
  const time = quoteMinute(quote.time);
  if (!last || quote.id !== series.symbol || quote.stale || !price || quote.date !== series.date ||
      !time || time < last.time || (series.quoteTime && series.quoteTime >= quote.time)) return series;
  const same = time === last.time;
  // If a panel just became visible again, let the next history load fill the gap.
  if (!same && !nextTo(last.time, time)) return series;
  const prefix = bars.slice(0, same ? -1 : bars.length);
  let volumeBefore: number | null = 0;
  let amountBefore: number | null = 0;
  for (let i = 0; i < prefix.length; i++) {
    if (i === 0 ? prefix[i].time !== '09:30' : !nextTo(prefix[i - 1].time, prefix[i].time)) {
      volumeBefore = amountBefore = null;
      break;
    }
    volumeBefore = sum(volumeBefore, prefix[i].volume);
    amountBefore = sum(amountBefore, prefix[i].amount);
  }
  const volume = delta(numeric(quote.volume), volumeBefore);
  const amount = delta(numeric(quote.turnover), amountBefore);
  // Ignore a stale cumulative snapshot. Tencent's two feeds can differ
  // slightly in turnover due to rounding, so lots take precedence.
  if (volumeBefore !== null && numeric(quote.volume) !== null &&
      (volume === null || (same && last.volume !== null && volume < last.volume))) return series;
  if (!same && volume === 0 && price === last.close) return series;
  const bar: NationalBar = {
    time, close: price, open: same ? last.open : price,
    high: same ? Math.max(last.high, price) : price,
    low: same ? Math.min(last.low, price) : price,
    volume: volume ?? (same ? last.volume : null),
    amount: amount ?? (same ? last.amount : null),
  };
  return { ...series, bars: [...prefix, bar], quoteTime: quote.time };
}

/** Match m5: the opening auction is rolled into 09:35, and 13:01 starts 13:05. */
export function fiveMinuteBars(bars: readonly NationalBar[]): NationalBar[] {
  const output: NationalBar[] = [];
  for (const bar of bars) {
    const time = bar.time === '09:30' ? '09:35' : label(Math.ceil(minutes(bar.time) / 5) * 5);
    const last = output.at(-1);
    if (!last || last.time !== time) {
      output.push({ ...bar, time });
      continue;
    }
    last.close = bar.close;
    last.high = Math.max(last.high, bar.high);
    last.low = Math.min(last.low, bar.low);
    last.volume = sum(last.volume, bar.volume);
    last.amount = sum(last.amount, bar.amount);
  }
  return output;
}

export function nationalSignals(series: readonly NationalSeries[]): NationalSignal[] {
  const result: NationalSignal[] = [];
  const groups = new Map<string, Set<string>>();
  for (const { symbol, date, bars, baseline } of series) {
    for (let i = 1; i < bars.length; i++) {
      const { time, amount, close } = bars[i];
      const previous = bars[i - 1];
      const normal = baseline[time];
      if (amount === null || amount < NATIONAL_MIN_AMOUNT || !(normal > 0) || amount / normal < NATIONAL_MIN_RATIO ||
          close === previous.close || !nextTo(previous.time, time)) continue;
      const key = date + ' ' + time;
      const group = groups.get(key) ?? new Set<string>();
      if (group.has(symbol)) continue;
      group.add(symbol);
      groups.set(key, group);
      result.push({ symbol, date, time, amount, ratio: amount / normal,
        changePct: (close / previous.close - 1) * 100, peers: [] });
    }
  }
  for (const row of result) {
    row.peers = [...groups.get(row.date + ' ' + row.time)!].filter(id => id !== row.symbol);
  }
  return result.sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time));
}
