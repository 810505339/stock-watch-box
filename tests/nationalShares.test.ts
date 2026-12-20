import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchNationalShares } from '../src/nationalShares';

const dates = ['2026-12-18', '2026-12-17', '2026-12-16', '2026-12-15', '2026-12-14', '2026-12-11', '2026-12-10'];
const afterClose = () => Date.parse('2026-12-20T12:30:00+08:00');

test('沪市按日共用请求，深市按代码查询，万份转份后与当日单位净值配对', async t => {
  t.mock.method(Date, 'now', afterClose);
  const calls: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const parsed = new URL(url);
    calls.push(parsed);
    if (parsed.hostname === 'query.sse.com.cn') {
      const date = parsed.searchParams.get('STAT_DATE')!;
      return Response.json({ result: ['510300', '588000'].map(code => ({
        SEC_CODE: code, STAT_DATE: date, TOT_VOL: date === dates[0] ? '6349008.77' : '6072168.77',
      })) });
    }
    if (parsed.hostname === 'www.szse.cn') {
      return Response.json([{ data: [
        ...dates.map((date, i) => ({
          fund_code: '159915  ', size_date: date, current_size: i ? '1,001.34' : '1,000.12',
        })),
        { fund_code: '159919', size_date: dates[0], current_size: '999.99' },
      ] }]);
    }
    const nav = parsed.searchParams.get('fundCode') === '159915' ? '2.50' : '4.0694';
    return Response.json({ Data: { LSJZList: dates.map((date, i) => ({
      FSRQ: date, DWJZ: i ? '1.00' : nav, LJJZ: '9.99',
    })).reverse() } });
  });
  const data = await fetchNationalShares(['sh510300', 'sh588000', 'sz159915', 'sz159915', 'x&invalid']);
  assert.deepEqual(Object.keys(data), ['sh510300', 'sh588000', 'sz159915']);
  const shCalls = calls.filter(url => url.hostname === 'query.sse.com.cn');
  assert.deepEqual(shCalls.map(url => url.searchParams.get('STAT_DATE')), dates);
  assert.equal(calls.length, dates.length + 4);
  assert.equal(calls.find(url => url.hostname === 'www.szse.cn')!.searchParams.get('txtDm'), '159915');
  assert.deepEqual(data.sh510300.rows[0], {
    date: dates[0], shares: 63490087700, nav: 4.0694, shareChange: 2768400000, estimatedFlow: 11265726960,
  });
  assert.deepEqual(data.sz159915.rows[0], {
    date: dates[0], shares: 10001200, nav: 2.5, shareChange: -12200, estimatedFlow: -30500,
  });
  assert.equal(data.sh588000.rows.length, 5);
  assert.equal(data.sh588000.rows[1].estimatedFlow, 0);
  assert.equal(data.sh588000.error, undefined);
});

test('交易日午休期间只查询上一个收盘日，忽略错日、无效份额、折算及缺净值', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-21T12:00:00+08:00'));
  const datesRequested: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const date = new URL(url).searchParams.get('STAT_DATE');
    if (!date) return Response.json({ Data: { LSJZList: [
      { FSRQ: dates[0], DWJZ: '2.1' },
      { FSRQ: dates[2], DWJZ: '--' },
      { FSRQ: dates[3], DWJZ: '1.1', FHSP: '基金份额折算' },
    ] } });
    datesRequested.push(date);
    return Response.json({ result: [
      { SEC_CODE: '510300', STAT_DATE: date, TOT_VOL: date === dates[1] ? '--' : '12.34' },
      { SEC_CODE: '510300', STAT_DATE: '2026-12-21', TOT_VOL: '22.22' },
    ] });
  });
  const series = (await fetchNationalShares(['sh510300'])).sh510300;
  assert.deepEqual(datesRequested, dates);
  assert.deepEqual(series.rows[0], {
    date: dates[0], shares: 123400, nav: 2.1, shareChange: null, estimatedFlow: null,
  });
  assert.equal(series.rows[1].date, dates[2]);
  assert.equal(series.rows[1].nav, null);
  assert.equal(series.rows[1].shareChange, 0);
  assert.equal(series.rows[1].estimatedFlow, null);
  assert.equal(series.rows[2].shareChange, null);
  assert.ok(series.error);
});

test('请求失败时保留此前清算份额，不把缺失净值当作零', async t => {
  t.mock.method(Date, 'now', afterClose);
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const date = new URL(url).searchParams.get('STAT_DATE');
    if (!date) return new Response('unavailable', { status: 503 });
    if (date === dates[0]) throw new Error('timeout');
    return Response.json({ result: [{ SEC_CODE: '510300', STAT_DATE: date, TOT_VOL: '10' }] });
  });
  const data = await fetchNationalShares(['sh510300', 'sz159915']);
  assert.deepEqual(data.sz159915.rows, []);
  assert.ok(data.sz159915.error);
  assert.equal(data.sh510300.rows[0].date, dates[1]);
  assert.equal(data.sh510300.rows[0].estimatedFlow, null);
  assert.equal(data.sh510300.rows.length, 5);
  assert.ok(data.sh510300.error);
});

test('取消请求后不继续排队或把取消当作无数据', async t => {
  const controller = new AbortController();
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    controller.abort();
    throw new Error('cancelled');
  });
  await assert.rejects(fetchNationalShares(['sh510300'], controller.signal), { name: 'AbortError' });
  assert.equal(requests, 1);
});
