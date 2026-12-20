import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchNationalBars, fiveMinuteBars, nationalSignals, parseNationalBars, updateNationalBars } from '../src/nationalBars';
import type { Quote } from '../src/types';

const symbol = 'sh510300';
const date = '2026-12-18';
const wrap = (item: unknown) => ({ code: 0, data: { [symbol]: item } });
const m1 = wrap({ m1: [
  ['202612171500', '4', '4', '4', '4', '1000'],
  ['202612180930', '4', '4', '4', '4', '500'],
  ['202612180931', '4.01', '4.02', '4.05', '3.99', '10000', {}, '0.01'],
  ['202612180932', '4.01', '4.12', '4.05', '3.99', '100'],
  ['202612181300', '4', '4', '4', '4', '0'],
  ['202612181506', '4', '4', '4', '4', '0'],
  ['202613771500', '4', '4', '4', '4', '10'],
] });
const history = wrap({ data: [
  { date: '20261218', data: ['0930 4 500 200000', '0931 4.02 10500 4200000'] },
  ...[750000, 1100000, 900000, 33000000].map((amount, i) => ({
    date: String(20261217 - i), data: ['0930 4 500 200000', '0931 4 4500 ' + (amount + 200000)],
  })),
] });
const quote: Quote = { id: symbol, date, time: date + ' 09:31:08', price: 4.03, previousClose: 4,
  name: '沪深300', change: 0.03, changePercent: 0.75, currency: 'CNY', fetchedAt: 1, volume: 11000, turnover: 4401500 };

test('m1 reads Tencent OHLC field order and merges exact yuan deltas by minute', () => {
  const result = parseNationalBars(symbol, m1, history);
  assert.equal(result.date, date);
  assert.equal(result.sampled, false);
  assert.equal(result.bars.length, 2);
  assert.deepEqual(result.bars.at(-1), { time: '09:31', open: 4.01, close: 4.02, high: 4.05, low: 3.99,
    volume: 10000, amount: 4000000 });
  assert.equal(result.baseline['09:31'], 1_000_000);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test('missing K data yields a sampled line; missing turnover or history cannot produce signals', () => {
  const sampled = parseNationalBars(symbol, undefined, history);
  assert.equal(sampled.sampled, true);
  assert.equal(sampled.bars[1].close, 4.02);
  assert.equal(sampled.bars[1].volume, 10000);
  const candles = parseNationalBars(symbol, m1, null);
  assert.equal(candles.bars[1].amount, null);
  assert.deepEqual(nationalSignals([candles]), []);
  const sparse = parseNationalBars(symbol, m1, wrap({ data: [
    { date: '20261218', data: ['0930 4 500 200000', '0931 4.02 10500 4200000'] },
    { date: '20261217', data: ['0930 4 100 40000', '0931 4 1000 400000'] },
    { date: '20261216', data: ['0930 4 100 40000', '0931 4 1000 400000'] },
  ] }));
  assert.deepEqual(sparse.baseline, {});
  assert.deepEqual(nationalSignals([sparse]), []);
  assert.throws(() => parseNationalBars(symbol, { code: 1 }, undefined), /分钟行情/);
});

test('missing samples, cumulative counter resets, lunch and outside-session trades', () => {
  const sampled = parseNationalBars(symbol, null, wrap({ data: [{ date: '20261218', data: [
    '0930 4 1 400', '0932 4 3 1200', '0933 4 1 400', '0934 4 6 2400', '1130 4 25 10000', '1300 4 25 10000',
    '1301 4 30 12000', '1500 4 40 16000', '1506 4 41 16400',
  ] }] }));
  assert.deepEqual(sampled.bars.map(bar => [bar.time, bar.amount]),
    [['09:30', 400], ['09:32', null], ['09:33', null], ['09:34', null], ['11:30', null], ['13:01', 2000], ['15:00', null]]);
});

test('live updates compute partial minute values from a cumulative quote, without double counting', () => {
  const base = parseNationalBars(symbol, m1, history);
  const first = updateNationalBars(base, quote);
  assert.equal(base.bars.length, 2);
  assert.deepEqual(first.bars.at(-1), { time: '09:32', open: 4.03, high: 4.03, low: 4.03,
    close: 4.03, volume: 500, amount: 201500 });
  const second = updateNationalBars(first, { ...quote, time: date + ' 09:31:22', volume: 11500, turnover: 4602000, price: 4.01 });
  assert.deepEqual(second.bars.at(-1), { time: '09:32', open: 4.03, high: 4.03, low: 4.01,
    close: 4.01, volume: 1000, amount: 402000 });
  for (const partial of [{}, { stale: true }, { date: '2026-12-19' }, { time: '12:30:00' }, { time: '09:36:15' },
    { time: date + ' 09:31:33', volume: 11000 }, { id: 'sh510310' }]) {
    assert.equal(updateNationalBars(second, { ...quote, ...partial }), second);
  }
});

test('5-minute periods include opening auction and align with the two sessions', () => {
  const base = parseNationalBars(symbol, m1, history);
  const bars = fiveMinuteBars([...base.bars, ...['09:35', '09:36', '11:30', '13:01', '13:05', '15:00']
    .map(time => ({ ...base.bars[0], time }))]);
  assert.deepEqual(bars.map(bar => bar.time), ['09:35', '09:40', '11:30', '13:05', '15:00']);
  assert.deepEqual(bars[0], { time: '09:35', open: 4, high: 4.05, low: 3.99, close: 4, volume: 11000, amount: 4400000 });
  assert.equal(base.bars[0].time, '09:30');
});

test('signals compare against prior-day median; only unique symbols on the same date and minute are peers', () => {
  const base = parseNationalBars(symbol, m1, history);
  base.bars[1].amount = 12_000_000;
  const peer = { ...base, symbol: 'sz159919', bars: [base.bars[0], { ...base.bars[1], close: 3.99 }] };
  const differentDay = { ...peer, symbol: 'sh510050', date: '2026-12-17' };
  const normal = { ...base, symbol: 'sh510330', baseline: { '09:31': 2_000_001 } };
  const tooSmall = { ...base, symbol: 'sh510310', bars: [base.bars[0], { ...base.bars[1], amount: 9_999_999 }] };
  const signals = nationalSignals([base, peer, differentDay, normal, tooSmall, base]);
  assert.equal(signals.length, 3);
  assert.equal(signals[0].ratio, 12);
  assert.deepEqual(signals[0].peers, ['sz159919']);
  assert.ok(signals[0].changePct > 0 && signals[1].changePct < 0);
  assert.deepEqual(signals[2].peers, []);
});

test('only mainland symbols are sent and cancellation is honored before requests', async () => {
  await assert.rejects(fetchNationalBars('https://example.com'), /沪深/);
  await assert.rejects(fetchNationalBars(symbol, AbortSignal.abort()), /已取消/);
});
