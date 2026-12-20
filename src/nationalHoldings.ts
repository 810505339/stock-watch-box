/** ETF 持有人公开报告。数字均为直接持有的原始份额，不含资管计划。 */
export interface HoldingSnapshot {
  date: string;
  published: string;
  url: string;
  holders: { name: string; shares: number; delta?: number }[];
  total: number;
  from?: string;
  delta?: number;
}

export interface FundTotal {
  code: string;
  date: string;
  published: string;
  url: string;
  /** 全基金份额（份），不能传入上市流通份额、市值或取整后的万份。 */
  shares: number;
  /** 已核实份额类别一致且无拆分、合并、折算的连续区间起点。未核实则省略。 */
  comparableSince?: string;
}

export interface HoldingEstimate {
  from: string;
  date: string;
  published: string;
  url: string;
  fromUrl: string;
  prior: number;
  fundTotal: number;
  minimum: number;
  status: 'reduced' | 'unknown' | 'incomparable';
}

export interface NationalHoldings {
  code: string;
  snapshots: HoldingSnapshot[];
  estimates: HoldingEstimate[];
  note: string;
  observationUrl?: string;
}

type NamedReport = [date: string, published: string, url: string, investment: number, management: number];
type TotalReport = [date: string, published: string, url: string, shares: number, comparableSince: string];

function sse(code: string, date: string, file: string, page: number): string {
  return `https://www.sse.com.cn/disclosure/fund/announcement/c/new/${date}/${code}_${date.replaceAll('-', '')}_${file}.pdf#page=${page}`;
}

function cninfo(date: string, file: string, page: number): string {
  return `https://static.cninfo.com.cn/finalpage/${date}/${file}.PDF#page=${page}`;
}

// 各报告「期末上市基金前十名持有人」。两列固定为汇金投资、汇金资管，不能按排名匹配。
// 只收录两者均具名、期间无份额折算的可比报告。缺报不补零。URL 指向原报告持有人表。
const reports: Record<string, NamedReport[]> = {
  '510300': [
    ['2024-12-31', '2025-03-31', sse('510300', '2025-03-31', '07Z1', 72), 35_654_598_859, 26_621_328_344],
    ['2025-06-30', '2025-08-30', sse('510300', '2025-08-30', '9SZQ', 58), 35_654_598_859, 37_858_474_974],
    ['2025-12-31', '2026-03-31', sse('510300', '2026-03-31', 'W6CZ', 75), 35_654_598_859, 37_858_474_974],
  ],
  '510310': [
    ['2024-12-31', '2025-03-31', sse('510310', '2025-03-31', '2FYG', 71), 27_355_388_757, 19_607_770_466],
    ['2025-06-30', '2025-08-30', sse('510310', '2025-08-30', 'S9LF', 56), 27_355_388_757, 28_538_696_695],
    ['2025-12-31', '2026-03-31', sse('510310', '2026-03-31', 'K996', 75), 27_355_388_757, 28_538_696_695],
  ],
  '510330': [
    ['2024-12-31', '2025-03-31', cninfo('2025-03-31', '1222963503', 64), 20_937_230_572, 11_645_863_223],
    ['2025-06-30', '2025-08-30', encodeURI('https://www.chinaamc.com/upload/resources/file/2025/08/29/30sh华夏沪深300交易型开放式指数证券投资基金2025年中期报告.pdf#page=53'), 20_937_230_572, 21_090_791_723],
    ['2025-12-31', '2026-03-31', sse('510330', '2026-03-31', 'X8KM', 68), 20_937_230_572, 21_090_791_723],
  ],
  '159919': [
    ['2024-12-31', '2025-03-28', 'https://pdf.dfcfw.com/pdf/H2_AN202503271648268497_1.pdf#page=62', 19_543_686_916, 10_297_802_662],
    ['2025-06-30', '2025-08-29', cninfo('2025-08-29', '1224605190', 51), 19_543_686_916, 15_954_808_069],
    ['2025-12-31', '2026-03-30', cninfo('2026-03-30', '1225041523', 66), 19_543_686_916, 15_954_808_069],
  ],
  '510050': [
    ['2024-12-31', '2025-03-31', sse('510050', '2025-03-31', 'INT5', 55), 28_791_513_899, 11_784_827_531],
    ['2025-06-30', '2025-08-30', sse('510050', '2025-08-30', 'PB5F', 40), 28_791_513_899, 19_967_517_877],
    ['2025-12-31', '2026-03-31', sse('510050', '2026-03-31', 'O8IB', 53), 28_791_513_899, 19_967_517_877],
  ],
  '510500': [
    ['2024-12-31', '2025-03-31', sse('510500', '2025-03-31', 'RRCI', 86), 8_235_101_633, 2_615_889_755],
    ['2025-06-30', '2025-08-30', sse('510500', '2025-08-30', 'XOCN', 57), 8_235_101_633, 5_981_977_518],
    ['2025-12-31', '2026-03-31', sse('510500', '2026-03-31', 'Q394', 90), 8_235_101_633, 5_981_977_518],
  ],
  '512100': [
    ['2024-12-31', '2025-03-31', cninfo('2025-03-31', '1222963778', 113), 8_956_692_256, 7_557_031_966],
    ['2025-06-30', '2025-08-30', sse('512100', '2025-08-30', 'AYOJ', 69), 8_956_692_256, 13_212_186_794],
    ['2025-12-31', '2026-03-31', sse('512100', '2026-03-31', 'H7TX', 113), 8_956_692_256, 13_212_186_794],
  ],
};

// 季报 §6 和中报 §9 开放式基金份额变动。已核对各期拆分项。510310 的总份额包含场外份额，
// 使用更大的全基金口径得出保守下限，不能以较小的场内流通份额替代。
const funds: Record<string, TotalReport[]> = {
  '510300': [
    ['2026-03-31', '2026-04-22', sse('510300', '2026-04-22', 'XODY', 12), 44_828_587_690, '2025-12-31'],
    ['2026-06-30', '2026-08-29', 'https://static.howbuy.com/gkxx/ggfile/2026/2026-8/2026-08-29/5497945.pdf#page=60', 18_914_887_690, '2025-12-31'],
    ['2026-09-30', '2026-10-27', 'https://static.howbuy.com/gkxx/ggfile/2026/2026-10/2026-10-27/5625023.pdf#page=12', 24_119_587_690, '2025-12-31'],
  ],
  '510310': [
    ['2026-03-31', '2026-04-22', sse('510310', '2026-04-22', '8962', 13), 31_788_203_922, '2025-12-31'],
    ['2026-06-30', '2026-08-31', encodeURI('https://cdn.efunds.com.cn/owch/data/bulletin/20260831/易方达沪深300交易型开放式指数发起式证券投资基金2026年中期报告.pdf#page=58'), 11_644_903_922, '2025-12-31'],
    ['2026-09-30', '2026-10-27', 'https://dataclouds.cninfo.com.cn/sjother2/fund/2026/20261026/061effaa6a9065df39827ce0c6c9aeae.pdf#page=13', 12_031_903_922, '2025-12-31'],
  ],
  '510330': [
    ['2026-03-31', '2026-04-22', 'https://fund.chinaamc.com/upload/resources/file/2026/04/22/234c3bb2aee44873b80a7590ce991686.pdf#page=14', 19_437_549_828, '2025-12-31'],
    ['2026-06-30', '2026-08-31', 'https://www.9fzt.com/detail/fund_510330_2_10808364.html', 7_489_149_828, '2025-12-31'],
    ['2026-09-30', '2026-10-27', encodeURI('https://www.chinaamc.com/front/front/file/preview/8d2d29d1dd5227dc7a92f89a4203b709/华夏沪深300交易型开放式指数证券投资基金2026年第3季度报告.pdf#page=15'), 8_507_049_828, '2025-12-31'],
  ],
  '159919': [
    ['2026-03-31', '2026-04-22', cninfo('2026-04-22', '1225135164', 11), 19_964_916_676, '2025-12-31'],
    ['2026-06-30', '2026-08-31', cninfo('2026-08-31', '1225528257', 52), 6_939_216_676, '2025-12-31'],
    ['2026-09-30', '2026-10-27', cninfo('2026-10-27', '1225624302', 11), 6_866_316_676, '2025-12-31'],
  ],
  '510050': [
    ['2026-03-31', '2026-04-22', sse('510050', '2026-04-22', '5ENX', 13), 23_022_666_757, '2025-12-31'],
    ['2026-06-30', '2026-08-31', 'https://www.9fzt.com/detail/fund_510050_2_10808363.html', 6_392_466_757, '2025-12-31'],
    ['2026-09-30', '2026-10-27', 'https://dataclouds.cninfo.com.cn/sjother2/fund/2026/20261026/1af566669b456161971779d473d6c9b6.pdf#page=13', 6_938_766_757, '2025-12-31'],
  ],
  '510500': [
    ['2026-03-31', '2026-04-22', sse('510500', '2026-04-22', '8WT3', 12), 9_436_568_617, '2025-12-31'],
    ['2026-06-30', '2026-08-31', 'https://www.9fzt.com/detail/fund_510500_2_10808674.html', 4_148_568_617, '2025-12-31'],
    ['2026-09-30', '2026-10-27', 'https://dataclouds.cninfo.com.cn/sjother2/fund/2026/20261026/d792c41f2751310415558300f8abeff2.pdf#page=14', 5_611_368_617, '2025-12-31'],
  ],
  '512100': [
    ['2026-03-31', '2026-04-22', sse('512100', '2026-04-22', 'JBJV', 12), 7_565_217_646, '2025-12-31'],
    ['2026-06-30', '2026-08-31', 'https://pdf.dfcfw.com/pdf/H2_AN202608301828742444_1.pdf#page=73', 3_077_217_646, '2025-12-31'],
    ['2026-09-30', '2026-10-27', 'https://dataclouds.cninfo.com.cn/sjother2/fund/2026/20261026/07120f9327bfb5397bfbc6ce1f328584.pdf#page=12', 6_951_217_646, '2025-12-31'],
  ],
};

function normalizeCode(code: string): string {
  return code.toLowerCase().replace(/^(?:sh(?=5)|sz(?=1))/, '');
}

function validDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(date);
}

function namedSnapshots(code: string): HoldingSnapshot[] {
  const snapshots: HoldingSnapshot[] = [];
  for (const [date, published, url, investment, management] of reports[code]) {
    const prior = snapshots.at(-1);
    const holders = [
      { name: '汇金投资', shares: investment },
      { name: '汇金资管', shares: management },
    ].map((holder, i) => ({
      ...holder, delta: prior ? holder.shares - prior.holders[i].shares : undefined,
    }));
    const total = investment + management;
    snapshots.push({ date, published, url, holders, total, from: prior?.date, delta: prior && total - prior.total });
  }
  return snapshots.reverse();
}

function estimate(prior: HoldingSnapshot, report: FundTotal): HoldingEstimate {
  const { date, published, shares: fundTotal, url, comparableSince } = report;
  const comparable = comparableSince && validDate(comparableSince) && comparableSince <= prior.date;
  const minimum = comparable ? Math.max(0, prior.total - fundTotal) : 0;
  return {
    from: prior.date, date, published: published > prior.published ? published : prior.published,
    url, fromUrl: prior.url, prior: prior.total, fundTotal, minimum,
    status: !comparable ? 'incomparable' : minimum > 0 ? 'reduced' : 'unknown',
  };
}

/** 时间倒序。每个推算区间独立，不能将重叠区间相加或把差额解释为卖出金额。 */
export function nationalHoldings(id: string, latest?: FundTotal): NationalHoldings {
  const code = normalizeCode(id);
  if (code === '588000') {
    return {
      code, snapshots: [], estimates: [], observationUrl: sse(code, '2026-03-31', '65O5', 64),
      note: '市场对照 · 2025 年末前十大持有人未列出汇金投资和汇金资管，不能据此认定持仓为零。',
    };
  }
  if (!Object.hasOwn(reports, code)) {
    return { code, snapshots: [], estimates: [], note: '暂无可核实的实名持仓。' };
  }
  const snapshots = namedSnapshots(code);
  const totals: FundTotal[] = funds[code].map(([date, published, url, shares, comparableSince]) =>
    ({ code, date, published, url, shares, comparableSince }));
  // 同日季报优先于外部滞后或重复的总份额。仅接受同一基金有日期、单位和来源的完整记录。
  if (latest && normalizeCode(latest.code) === code && validDate(latest.date) && validDate(latest.published) &&
      latest.date <= latest.published && /^https:\/\//.test(latest.url) &&
      Number.isSafeInteger(latest.shares) && latest.shares > 0 && !totals.some(t => t.date === latest.date)) {
    totals.push(latest);
  }
  const estimates: HoldingEstimate[] = [];
  for (const report of totals) {
    // 比较时使用该报告日期之前最近的实名快照，实际持仓已知的日期不再给出推算。
    const prior = snapshots.find(snapshot => snapshot.date <= report.date);
    if (prior && prior.date < report.date) estimates.push(estimate(prior, report));
  }
  estimates.sort((a, b) => b.date.localeCompare(a.date));
  return {
    code, snapshots, estimates,
    note: '仅统计汇金投资与汇金资管具名直接持仓。推算仅为区间合计减少下限，无法确认交易方式或资金流向。',
  };
}
