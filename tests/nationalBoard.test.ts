import { strict as assert } from 'node:assert';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { funds, NationalBoard, selectInstrument } from '../src/nationalBoard';
import type { NationalBar, NationalSignal } from '../src/nationalBars';
import type { NationalShareSeries } from '../src/nationalShares';
import type { Quote, Security } from '../src/types';

const opening = '2026-12-18T09:31:00+08:00';
const closed = '2026-12-19T12:00:00+08:00';
const fund = 'sh510300';
const stock: Security = { id: 'sz000001', code: '000001', name: '平安银行', market: 'sz', kind: 'stock', currency: 'CNY' };
const other: Security = { ...stock, id: 'sh600000', code: '600000', market: 'sh', name: '浦发银行' };
const portfolio = { [stock.id]: stock, [other.id]: other };

function prices(ids: string[], price = 4.02, time = '20261218093100') {
  return new Response(ids.map(id => {
    const fields = Array<string>(40).fill('');
    fields[1] = 'ETF';
    fields[2] = id.slice(2);
    fields[3] = String(price);
    fields[4] = '4';
    fields[30] = time;
    fields[35] = price + '/30500/12200000';
    fields[36] = '30500';
    return 'v_' + id + '="' + fields.join('~') + '";';
  }).join('\n'));
}

function fixture(url: URL) {
  if (url.host === 'qt.gtimg.cn') return prices(url.pathname.slice(3).split(','));
  const id = url.searchParams.get('param')?.split(',')[0] ?? url.searchParams.get('code')!;
  if (url.pathname.endsWith('/mkline')) return Response.json({ code: 0, data: { [id]: { m1: [
    ['202612180930', '4', '4', '4', '4', '500'],
    ['202612180931', '4.01', '4.02', '4.05', '3.99', '30000'],
  ] } } });
  if (url.pathname.endsWith('/day/query')) return Response.json({ code: 0, data: { [id]: {
    data: [18, 17, 16, 15, 14].map(day => ({
      date: '202612' + day,
      data: ['0930 4 500 200000', day === 18 ? '0931 4.02 30500 12200000' : '0931 4 3000 1200000'],
    })),
  } } });
  return new Response(null, { status: 503 });
}

interface Message {
  symbol: string;
  open: boolean;
  quotes: Record<string, Quote>;
  bars?: NationalBar[];
  signals: NationalSignal[];
  flows?: Record<string, NationalShareSeries>;
  quoteError: boolean;
  chartError: boolean;
  flowError: boolean;
}

function harness(t: TestContext, initial = opening) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse(initial) });
  const requests: { url: URL; signal?: AbortSignal | null }[] = [];
  const received: Message[] = [];
  const storage = new Map<string, unknown>();
  const memory = {
    get: (key: string) => structuredClone(storage.get(key)),
    keys: () => [...storage.keys()],
    update: async (key: string, value: unknown) => { storage.set(key, structuredClone(value)); },
  } as ConstructorParameters<typeof NationalBoard>[0];
  const server: { reply: (url: URL) => Response | Promise<Response> } = { reply: fixture };
  const intercept: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    requests.push({ url, signal: init?.signal });
    return server.reply(url);
  };
  t.mock.method(globalThis, 'fetch', intercept);
  const create = () => {
    const instance = new NationalBoard(memory, value => received.push(structuredClone(value) as Message));
    t.after(() => instance.pause());
    return instance;
  };
  const tick = async (ms = 0) => {
    t.mock.timers.tick(ms);
    await setImmediate(); // drain fetch and response-body promises independently of the fake clock
  };
  return { board: create(), create, tick, server, requests, received, last: () => received.at(-1)! };
}

test('国家队未启用或仅更新隐藏选项时不发请求，启用后只查询内置 ETF 和明确选中的股票', async t => {
  const { board, tick, requests, received, last } = harness(t);
  await tick(1_000);
  board.select({ symbol: stock.id, chart: false }, portfolio, false);
  board.refresh();
  await tick(1_000);
  assert.equal(requests.length, 0);
  assert.equal(received.length, 0);
  board.visible(true);
  await tick();
  assert.equal(requests.length, 1);
  assert.deepEqual(Object.keys(last().quotes).sort(), [...funds.map(s => s.id), stock.id].sort());
  assert.ok(requests[0].url.href.includes(stock.id));
  assert.ok(!requests[0].url.href.includes(other.id));
  assert.equal(last().quotes[stock.id].price, 4.02);
  await tick(999);
  assert.equal(requests.length, 1);
  await tick(1);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(r => r.url.host === 'qt.gtimg.cn'));
});

test('拒绝非自选股、错误市场、证券种类和注入字符串', () => {
  assert.equal(selectInstrument(stock.id, portfolio).id, stock.id);
  for (const symbol of ['sh600519', 'hk00700', 'sh600519&x=1', {}, null]) {
    assert.equal(selectInstrument(symbol, portfolio).id, fund);
  }
  assert.equal(selectInstrument(stock.id, { [stock.id]: other }).id, fund);
  assert.equal(selectInstrument(stock.id, { [stock.id]: { ...stock, kind: 'index' } }).id, fund);
  assert.equal(selectInstrument(stock.id, { [stock.id]: { ...stock, currency: 'HKD' } }).id, fund);
});

test('在途请求不重叠，切回隐藏时取消全部请求，迟到结果不得污染新会话', async t => {
  const { board, tick, requests, received, server, last } = harness(t);
  const release: (() => void)[] = [];
  server.reply = url => new Promise(resolve => release.push(() => resolve(
    url.host === 'qt.gtimg.cn' ? prices([fund], 9.99) : fixture(url))));
  board.visible(true);
  const inFlight = requests.slice();
  assert.ok(inFlight.some(r => r.url.host === 'qt.gtimg.cn'));
  assert.ok(inFlight.some(r => r.url.pathname.endsWith('/mkline')));
  await tick(2_000);
  assert.equal(requests.length, inFlight.length);
  board.visible(false);
  assert.ok(inFlight.every(r => r.signal?.aborted));
  const count = received.length;
  await tick(60_000);
  assert.equal(received.length, count);
  assert.equal(requests.length, inFlight.length);
  server.reply = fixture;
  board.select({ symbol: fund, chart: false }, {}, true);
  await tick();
  const resumed = received.length;
  release.forEach(resolve => resolve());
  await tick();
  assert.equal(received.length, resumed);
  assert.equal(last().quotes[fund].price, 4.02);
});

test('缺失或落后报价保留上次价格，离线保留图表和已归档异动，重新加载时恢复', async t => {
  const { board, create, tick, server, last } = harness(t);
  board.visible(true);
  await tick();
  const before = last();
  assert.equal(before.bars?.length, 2);
  assert.equal(before.quotes[fund].price, 4.02);
  assert.ok(before.signals.some(s => s.symbol === fund));
  server.reply = url => url.host === 'qt.gtimg.cn' ? prices(['sh510310'], 4.04) : fixture(url);
  await tick(1_000);
  assert.equal(last().quotes[fund].price, 4.02);
  assert.ok(last().quotes[fund].stale);
  assert.equal(last().quotes.sh510310.price, 4.04);
  server.reply = url => url.host === 'qt.gtimg.cn' ? prices([fund], 1, '20261217093000') : fixture(url);
  await tick(1_000);
  assert.equal(last().quotes[fund].price, 4.02);
  server.reply = async () => { throw new Error('offline'); };
  board.refresh();
  await tick();
  assert.ok(last().quoteError && last().chartError);
  assert.deepEqual(last().bars, before.bars);
  board.pause();
  const restored = create();
  restored.visible(true);
  assert.equal(last().quotes[fund].price, 4.02);
  assert.deepEqual(last().bars, before.bars);
  assert.ok(last().signals.some(s => s.symbol === fund));
  await tick();
});

test('同步异动排除科创对照和自选股，保留它们自身的单标的异动', async t => {
  const { board, tick, last } = harness(t);
  board.select({ symbol: stock.id }, portfolio, true);
  await tick();
  await tick(400);
  await tick(400);
  const rows = last().signals;
  assert.equal(rows.length, funds.length + 1);
  for (const row of rows) {
    if (row.symbol === 'sh588000' || row.symbol === stock.id) assert.deepEqual(row.peers, []);
    else {
      assert.equal(row.peers.length, funds.length - 2);
      assert.ok(!row.peers.includes(stock.id) && !row.peers.includes('sh588000'));
    }
  }
});

test('休市不重复查询，切换到新股票时仍补齐其上一交易日报价', async t => {
  const { board, create, tick, requests, last } = harness(t, closed);
  board.select({ symbol: fund, chart: false }, portfolio, true);
  await tick();
  assert.equal(requests.length, 1);
  await tick(120_000);
  assert.equal(requests.length, 1);
  board.select({ symbol: stock.id, chart: false }, portfolio, true);
  await tick(1_000);
  assert.equal(last().quotes[stock.id]?.price, 4.02);
  assert.ok(requests.some(r => r.url.href.includes(stock.id)));
  board.pause();
  const count = requests.length;
  const restored = create();
  restored.select({ symbol: stock.id, chart: false }, portfolio, true);
  await tick(60_000);
  assert.equal(requests.length, count);
  assert.equal(last().quotes[stock.id]?.price, 4.02);
});

test('午间休市最多补一次快照，下午恢复报价，无需重新打开标签', async t => {
  const { board, tick, requests, last } = harness(t, '2026-12-18T11:29:59+08:00');
  board.select({ symbol: fund, chart: false }, {}, true);
  await tick();
  assert.ok(last().open);
  await tick(1_000);
  assert.equal(last().open, false);
  const count = requests.length;
  assert.ok(count <= 2);
  await tick(89 * 60_000);
  assert.equal(requests.length, count);
  await tick(60_000);
  assert.ok(last().open);
  assert.equal(requests.length, count + 1);
});

test('单个 ETF 份额更新失败时显式保留其旧数据，不阻塞其他 ETF 更新', async t => {
  const { board, tick, server, last } = harness(t, closed);
  let partial = false;
  server.reply = url => {
    if (url.host !== 'query.sse.com.cn') return fixture(url);
    const date = url.searchParams.get('STAT_DATE');
    const codes = partial ? ['510310'] : ['510300', '510310'];
    return Response.json({ result: codes.map(SEC_CODE => ({ STAT_DATE: date, SEC_CODE, TOT_VOL: partial ? '123' : '100' })) });
  };
  board.select({ symbol: fund, section: 'flows', chart: false }, {}, true);
  await tick();
  assert.equal(last().flows?.[fund]?.rows[0]?.shares, 1_000_000);
  partial = true;
  board.refresh();
  await tick();
  assert.equal(last().flows?.[fund].rows[0].shares, 1_000_000);
  assert.match(last().flows?.[fund].error ?? '', /保留/);
  assert.equal(last().flows?.sh510310.rows[0].shares, 1_230_000);
  assert.equal(last().flowError, false);
});
