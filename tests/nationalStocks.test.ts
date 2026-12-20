import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { fetchStockHolders } from '../src/nationalStocks';

const periods = ['2026-09-30', '2026-06-30', '2026-03-31', '2025-12-31'];
const disclosed = ['2026-10-31', '2026-08-29', '2026-04-30', '2026-03-27'];
const huijin = '中央汇金投资有限责任公司';
const asset = '中央汇金资产管理有限责任公司';
const finance = '中国证券金融股份有限公司';
const guoxin = '国新投资有限公司';
const chengtong = '北京诚通金控投资有限公司';
const chengyang = '北京诚旸投资有限公司';
const holder = (name: string, shares: number, kind = '流通A股') =>
  ({ HOLDER_NAME: name, HOLD_NUM: shares, SHARES_TYPE: kind });
const baseline = { SECUCODE: '601288.SH', END_DATE: '2023-07-03', TOTAL_A_SHARES: 10000 };
const holderSets = [
  [
    holder(huijin, 120), holder(huijin, 120), holder(asset, 100), holder(finance, 70),
    holder(guoxin, 40), holder(chengtong, 35, '流通A股,限售流通A股'), holder(chengyang, 10),
    holder(chengyang + '－诚旸2号私募证券投资基金', 500), holder(huijin, 200, '流通H股'),
    holder('其他投资人', 2000),
  ],
  [holder(huijin, 100), holder(asset, 100), holder(finance, 80),
    holder(guoxin, 33, '流通A股,流通H股'), holder(chengtong, 40), holder(chengtong, 35)],
  [holder('另一家公司', 300), holder(huijin + '资管计划', 50), holder(finance, -1)],
  [holder(huijin, 300)],
];

function mockSource(t: TestContext, capital: object[] = [baseline], missingDate?: string) {
  const calls: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (target: string) => {
    const url = new URL(target);
    calls.push(url);
    const name = url.searchParams.get('reportName');
    if (name === 'RPT_F10_EH_EQUITY') return Response.json({ result: { data: capital } });
    if (name === 'RPT_LICO_FN_CPD') return Response.json({ result: {
      data: periods.map((date, index) => ({
        SECURITY_CODE: '601288', REPORTDATE: date + ' 00:00:00', NOTICE_DATE: disclosed[index],
      })).reverse(),
    } });
    const date = url.searchParams.get('date')!;
    if (date === missingDate) return new Response('unavailable', { status: 503 });
    return Response.json({ sdgd: holderSets[periods.indexOf(date)].map(row => ({
      ...row, SECURITY_CODE: '601288', END_DATE: date,
    })) });
  });
  return calls;
}

test('按报告日倒序保留未上榜期间，六家仅按实名与 A 股统计，不跨期或合并', async t => {
  const calls = mockSource(t);
  const { snapshots } = await fetchStockHolders('sh601288');
  assert.equal(calls.length, 6);
  assert.deepEqual(snapshots.map(row => row.date), periods);
  assert.deepEqual(snapshots.map(row => row.published), disclosed);
  assert.equal(snapshots[0].from, periods[1]);
  assert.equal(snapshots[0].url, 'https://emweb.securities.eastmoney.com/PC_HSF10/ShareholderResearch/Index?type=web&code=SH601288');
  assert.deepEqual(snapshots[0].holders, [
    { name: huijin, shares: 120, delta: 20 }, { name: asset, shares: 100, delta: 0 },
    { name: finance, shares: 70, delta: -10 }, { name: guoxin, shares: 40 },
    { name: chengtong, shares: 35 }, { name: chengyang, shares: 10 },
  ]);
  assert.equal(snapshots[1].from, undefined);
  assert.deepEqual(snapshots[2].holders, []);
  assert.deepEqual(snapshots[3].holders, [{ name: huijin, shares: 300 }]);
});

test('股本转换、记录未覆盖基准期或股本表缺失时不输出变化方向', async t => {
  for (const capital of [
    [], [{ ...baseline, END_DATE: '2026-07-01' }],
    [{ ...baseline, END_DATE: '2026-08-30', CHANGE_REASON: '转增股本', TOTAL_SHARES_CHANGE: 0 }, baseline],
    [{ ...baseline, END_DATE: '2026-08-30', CHANGE_REASON: '增发', TOTAL_SHARES_CHANGE: 100 }, baseline],
  ]) {
    mockSource(t, capital);
    const { snapshots, note } = await fetchStockHolders('sh601288');
    assert.equal(snapshots[0].holders[0].shares, 120);
    assert.equal(snapshots[0].holders[0].delta, undefined);
    assert.equal(snapshots[0].from, undefined);
    assert.match(note, /不比较/);
    t.mock.restoreAll();
  }
});

test('未改变总股本且非送转的变更可比，单期查询失败保留其他报告', async t => {
  mockSource(t, [{ ...baseline, END_DATE: periods[0], CHANGE_REASON: '高管股份变动', TOTAL_SHARES_CHANGE: 0 }, baseline], periods[2]);
  const { snapshots, note } = await fetchStockHolders('sh601288');
  assert.equal(snapshots.length, 3);
  assert.equal(snapshots[0].holders[0].delta, 20);
  assert.equal(snapshots[1].holders[0].delta, undefined);
  assert.match(note, /缺失/);
});

test('非法代码、已取消请求和无定期报告返回明确错误', async t => {
  const stub = t.mock.method(globalThis, 'fetch', async () => Response.json({ result: null }));
  await assert.rejects(fetchStockHolders('sh510300'), /A 股/);
  await assert.rejects(fetchStockHolders('sh601288?x=1'), /A 股/);
  await assert.rejects(fetchStockHolders('sh601288', AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(stub.mock.callCount(), 0);
  await assert.rejects(fetchStockHolders('sh601288'), /未查到/);
});
