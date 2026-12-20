import test from 'node:test';
import assert from 'node:assert/strict';
import { nationalHoldings, type FundTotal } from '../src/nationalHoldings';

const external: FundTotal = {
  code: 'sh510300', date: '2026-11-20', published: '2026-11-23', shares: 60_000_000_000,
  comparableSince: '2025-12-31', url: 'https://example.org/report',
};

test('汇金投资与汇金资管按实名比较，比例变化不能替代持有份额变化', () => {
  const [end, mid, start] = nationalHoldings('sh510300').snapshots;
  assert.equal(start.delta, undefined);
  assert.equal(mid.from, '2024-12-31');
  assert.equal(mid.delta, 11_237_146_630);
  assert.deepEqual(mid.holders.map(h => [h.name, h.delta]), [['汇金投资', 0], ['汇金资管', 11_237_146_630]]);
  assert.equal(end.from, '2025-06-30');
  assert.equal(end.total, 73_513_073_833);
  assert.equal(end.delta, 0);
  assert.equal(end.holders[1].shares, 37_858_474_974);
  assert.equal(end.holders[1].delta, 0);
});

test('510300 一季末下限按份精确计算，按公开日展示并附两份原文', () => {
  const { estimates } = nationalHoldings('510300');
  const q1 = estimates.find(e => e.date === '2026-03-31')!;
  assert.equal(q1.status, 'reduced');
  assert.equal(q1.published, '2026-04-22');
  assert.equal(q1.from, '2025-12-31');
  assert.equal(q1.prior, 73_513_073_833);
  assert.equal(q1.fundTotal, 44_828_587_690);
  assert.equal(q1.minimum, 28_684_486_143);
  assert.match(q1.url, /510300_20260422_XODY\.pdf#page=12$/);
  assert.match(q1.fromUrl, /510300_20260331_W6CZ\.pdf#page=75$/);
});

test('七只 ETF 的署名记录及推算各自独立，不重复计算资管计划', () => {
  for (const id of ['sh510300', 'sh510310', 'sh510330', 'sz159919', 'sh510050', 'sh510500', 'sh512100']) {
    const { snapshots, estimates } = nationalHoldings(id);
    assert.deepEqual(snapshots.map(x => x.date), ['2025-12-31', '2025-06-30', '2024-12-31']);
    for (const entry of snapshots) {
      assert.ok(entry.published > entry.date);
      assert.match(entry.url, /^https:.*#page=\d+$/);
      assert.equal(new Set(entry.holders.map(h => h.name)).size, 2);
      assert.equal(entry.total, entry.holders.reduce((sum, h) => sum + h.shares, 0));
    }
    assert.equal(snapshots[0].delta, 0);
    assert.ok(snapshots[1].delta! > 0);
    assert.deepEqual(estimates.map(row => row.date), ['2026-09-30', '2026-06-30', '2026-03-31']);
    for (const row of estimates) {
      assert.equal(row.status, 'reduced');
      assert.equal(row.from, '2025-12-31');
      assert.equal(row.fromUrl, snapshots[0].url);
      assert.ok(row.date <= row.published);
      assert.equal(row.minimum, snapshots[0].total - row.fundTotal);
    }
  }
  assert.equal(nationalHoldings('510310').snapshots[0].total, 55_894_085_452);
  assert.equal(nationalHoldings('510500').snapshots[0].total, 14_217_079_151);
});

test('三季度基金总份额回升，仍以最后实名时点为基准，不能推断机构增持或累计下限', () => {
  const { estimates: [third, mid, first] } = nationalHoldings('510300');
  assert.equal(first.minimum, 28_684_486_143);
  assert.equal(mid.minimum, 54_598_186_143);
  assert.equal(third.minimum, 49_393_486_143);
  assert.equal(third.status, 'reduced');
  assert.equal(third.from, '2025-12-31');
});

test('未入前十或缺报保留未知，不能据此自动清仓', () => {
  const comparison = nationalHoldings('sh588000');
  assert.equal(comparison.snapshots.length, 0);
  assert.equal(comparison.estimates.length, 0);
  assert.match(comparison.observationUrl!, /588000/);
  assert.deepEqual(nationalHoldings('sz510300').snapshots, []);
  assert.deepEqual(nationalHoldings('__proto__').snapshots, []);
});

test('推算按区间单列，非正差额只说明无法判断，存在未核实折算时不推算', () => {
  const result = (fields: Partial<FundTotal>) => nationalHoldings('510300', { ...external, ...fields }).estimates[0];
  assert.equal(result({}).minimum, 13_513_073_833);
  assert.equal(result({}).from, '2025-12-31');
  assert.equal(result({ shares: 73_513_073_833 }).status, 'unknown');
  assert.equal(result({ shares: 100_000_000_000 }).status, 'unknown');
  assert.equal(result({ comparableSince: undefined }).status, 'incomparable');
  assert.equal(result({ comparableSince: '2026-01-02' }).status, 'incomparable');
  assert.equal(result({ comparableSince: '2025-02-30' }).status, 'incomparable');
});

test('已有实名、重复、跨基金及无效来源不能产生第二笔估算', () => {
  const original = nationalHoldings('510300');
  for (const patch of [
    { date: '2025-12-31' }, { date: '2026-03-31' }, { date: '2026-02-30' }, { code: '510500' },
    { shares: -1 }, { shares: 0 }, { shares: NaN }, { shares: 0.25 }, { shares: 1e18 },
    { published: '2026-11-19' }, { url: '' }, { url: 'javascript:alert(1)' },
  ]) {
    assert.deepEqual(nationalHoldings('510300', { ...external, ...patch }), original);
  }
});
