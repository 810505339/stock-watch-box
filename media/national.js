import { chartView } from './national-chart';

function el(tag, cls, label) {
  const node = document.createElement(tag);
  node.className = cls;
  if (label != null) node.textContent = label;
  return node;
}
function button(label, title, action) {
  const btn = el('button', '', label);
  btn.type = 'button';
  btn.title = title;
  btn.addEventListener('click', action);
  return btn;
}
const tone = n => n > 0 ? 'nt-up' : n < 0 ? 'nt-down' : '';
const sign = n => n > 0 ? '+' : n < 0 ? '−' : '';
const pct = n => Number.isFinite(n) ? sign(n) + Math.abs(n).toFixed(2) + '%' : '—';
const num = n => Number.isFinite(n) ? n.toLocaleString('zh-CN') : '—';
const amount = (n, unit, signed = false) => Number.isFinite(n)
  ? (signed ? sign(n) : '') + window.stockCompactNumber(Math.abs(n), unit) : '—';
const direction = n => n > 0 ? '加仓' : n < 0 ? '减仓' : n === 0 ? '持平' : '未确认';
const tabLabels = {live: '盘中异动', flows: '盘后份额', owners: '机构持仓'};
const periods = {line: '分时', 1:'1分', 5:'5分', day:'日线'};

function source(label, url) {
  const a = el('a', '', label + ' ↗');
  a.href = url;
  a.title = '查看' + label;
  a.rel = 'noopener noreferrer';
  a.target = '_blank';
  return a;
}
function row(...parts) {
  const box = el('div', 'nt-row');
  box.append(...parts.map(part => typeof part === 'string' ? el('span','',part) : part));
  return box;
}
function note(label) { return el('p', 'nt-note', label); }
function block(caption, key, open) {
  const details = el('details','nt-block');
  details.dataset.key = key;
  const summary = el('summary','');
  summary.append(caption);
  details.open = open;
  details.append(summary);
  return details;
}

function ownership(data) {
  const result = [];
  if (data.ownerError) result.push(note('持仓更新失败 · ' + (data.holdings ? '显示上次披露' : '可点击顶部刷新重试')));
  const h = data.holdings;
  if (!h) return [...result, note(data.ownerLoading ? '正在核对十大股东…' : '暂无可核实的实名持仓')];
  const unit = data.symbol === 'sh601288' || !h.estimates ? '股' : '份';
  const latest = h.snapshots[0];
  if (latest) result.push(note('最近收录的实名报告期 · ' + latest.date + '　非实时持仓'));
  for (const e of h.estimates || []) {
    const reduced = e.status === 'reduced';
    const floor = Math.floor(e.minimum / 1e6) / 100;
    const bound = reduced ? '至少减少 ' + (floor > 0 ? floor.toFixed(2) + ' 亿份' : num(e.minimum) + ' 份') :
      e.status === 'unknown' ? '无法判断增减' : '无法计算';
    const details = block(row(e.date.slice(2).replaceAll('-','.') + (reduced ? ' 推算减持' : ' 份额核对'),
      el('span',reduced ? 'nt-down' : '',bound)), 'est'+e.date, false);
    details.append(note(e.from + ' 至 ' + e.date + ' · ' + e.published + ' 披露。重叠区间不可累加或相减。'),
      row('两家汇金期初直接持有',num(e.prior)),row('期末基金全部份额',num(e.fundTotal)));
    if (reduced) details.append(note(num(e.prior) + ' − ' + num(e.fundTotal) + ' = ' + num(e.minimum) + ' 份。仅为合计减少下限，无法确定卖出时间或金额。'));
    else details.append(note(e.status === 'unknown' ? '基金份额无法证明机构增减。' : '份额不可比或缺少折算依据。'));
    details.append(row(source('期初实名持仓',e.fromUrl),source('期末份额',e.url)));
    result.push(details);
  }
  for (const s of h.snapshots) {
    const text = Number.isFinite(s.delta) ? '合计' + direction(s.delta) + (s.delta ? ' ' + amount(Math.abs(s.delta),unit) : '') :
      s.holders.length ? s.holders.length + ' 家上榜' : '名单未列出';
    const details = block(row(s.date,el('span',tone(s.delta),text)), 's'+s.date, s === latest);
    details.append(note((s.from ? '较 ' + s.from + ' · ' : '') + '披露于 ' + s.published));
    for (const item of s.holders) {
      const delta = Number.isFinite(item.delta) ? direction(item.delta) + (item.delta ? ' ' + amount(Math.abs(item.delta),unit) : '') : '—';
      const line = row(item.name, amount(item.shares,unit), el('span',tone(item.delta),delta));
      line.title = item.name + ' · ' + num(item.shares) + unit +
        (Number.isFinite(item.delta) ? ' · 变动 ' + num(item.delta) + unit : ' · 缺少可比数据');
      details.append(line);
    }
    if (Number.isFinite(s.total)) details.append(row('直接持有合计',num(s.total) + unit));
    details.append(source('披露来源',s.url));
    result.push(details);
  }
  if (h.note) result.push(note(h.note));
  if (h.observationUrl) result.push(source('查看年报',h.observationUrl));
  return result;
}

function flows(data, choose) {
  const result = [note('全基金净申赎估算，涵盖所有持有人。份额变化 × 同日单位净值，缺数据时显示 —。')];
  if (data.flowLoading) result.push(note('正在核对沪深交易所份额与净值…'));
  if (data.flowError) result.push(note('更新失败 · ' + (data.flows ? '保留上次数据' : '请点击顶部刷新重试')));
  if (!data.flows) return result;
  if (data.flowsAt) result.push(note('更新于 ' + new Date(data.flowsAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})));
  for (const [id,item] of Object.entries(data.flows).sort(([a],[b])=> Number(b===data.symbol)-Number(a===data.symbol))) {
    const latest = item.rows[0];
    const details = block(row(id.slice(2), latest?.date || '暂无', el('span',tone(latest?.estimatedFlow),
      amount(latest?.estimatedFlow,'元',true))), 'f'+id, id===data.symbol);
    details.append(button(data.instruments.find(s=>s.id===id)?.name || id, '切换到这只 ETF', ()=>choose(id)));
    if (item.error) details.append(note(item.error));
    if (latest) details.append(row('日期','份额增减','净值','估算净申赎'));
    for (const r of item.rows) {
      const line = row(r.date.slice(5),el('span',tone(r.shareChange),amount(r.shareChange,'份',true)),
        r.nav?.toFixed(4) || '—',el('span',tone(r.estimatedFlow),amount(r.estimatedFlow,'元',true)));
      line.title = r.date + ' · 总份额 ' + num(r.shares) + ' 份 · 变动 ' + num(r.shareChange) + ' 份';
      details.append(line);
    }
    details.append(row(source(item.source,item.sourceUrl),source('历史净值',item.navSourceUrl)));
    result.push(details);
  }
  return result;
}

function signalText(s) {
  return s.date + ' ' + s.time + ' · ' + s.symbol.slice(2) + ' ' + pct(s.changePct) + ' · ' +
    amount(s.amount,'元') + ' · 同期 ' + s.ratio.toFixed(1) + ' 倍' +
    (s.peers.length ? ' · 同步 ' + s.peers.map(id => id.slice(2)).join('、') : '') + ' · 身份未知';
}

function markers(data, showAlerts, showReports) {
  const list = [];
  const daily = data.period === 'day';
  for (const s of data.signals) {
    if (!showAlerts || data.symbol !== s.symbol || (!daily && s.date !== data.date)) continue;
    list.push({ date:s.date, time:s.time, label:signalText(s), tone:tone(s.changePct),
      symbol:s.peers.length ? '◇' : s.changePct > 0 ? '△' : '▽' });
  }
  if (daily && showReports) {
    for (const s of data.holdings?.snapshots || []) {
      const changes = s.holders.filter(x=>x.delta);
      if (!changes.length || !s.published) continue;
      list.push({ date:s.published, symbol:'⚑', tone:'',
        label:s.published + ' 披露 · ' + s.from + ' 至 ' + s.date + ' · ' +
          changes.map(i => i.name + direction(i.delta) + num(Math.abs(i.delta)) + (data.holdings.estimates ? '份' : '股')).join('、') });
    }
    for (const r of data.flows?.[data.symbol]?.rows || []) if (r.shareChange != null) {
      list.push({date:r.date, symbol:'•', tone:'', label:r.date + ' · 全基金份额变化 ' + amount(r.shareChange,'份',true) +
        ' · 估算净申赎 ' + amount(r.estimatedFlow,'元',true)});
    }
  }
  return list;
}
function alerts(data, choose) {
  const result = [];
  const group = new Map();
  const forStock = !data.instruments.find(i => i.id === data.symbol && i.kind === 'fund') || data.symbol === 'sh588000';
  for (const item of data.signals) {
    if (forStock ? item.symbol !== data.symbol : item.symbol === 'sh588000') continue;
    const key = item.date + ' ' + item.time;
    if (!group.has(key)) group.set(key, []);
    group.get(key).push(item);
  }
  const ready = data.baseline && data.date;
  const help = block((forStock ? '当前标的' : '关联 ETF') + ' · 放量规则 · 交易主体未知','method',false);
  help.append(note('取近 4 个交易日同分钟成交额的中位数，至少需要 3 天。单分钟成交额达到 ' +
    amount(data.minAmount,'元') + '、达到基准 ' + data.minRatio + ' 倍且价格变动时标记。同一分钟多只关联 ETF 触发时合并。'));
  result.push(help);
  if (!ready && !data.loading) result.push(note('当前标的缺少分钟基准，不推断资金方向。'));
  if (!group.size) result.push(note(data.loading ? '正在加载分钟数据…' : '暂无可显示的放量记录'));
  let lastDay;
  for (const [key,list] of group) {
    const first = list.find(s=>s.symbol===data.symbol) || list[0];
    if (lastDay !== first.date) result.push(note(lastDay = first.date));
    const sync = list.length > 1;
    const head = row(first.time, sync ? '◇ ' + list.length + ' 只同步' : first.symbol.slice(2),
      el('span',tone(first.changePct),sync ? first.symbol.slice(2) : first.changePct > 0 ? '△ 放量上涨' : '▽ 放量下跌'),
      first.ratio.toFixed(1) + '×');
    const item = block(head,'a'+key,false);
    for (const s of list) {
      const link = button(s.symbol.slice(2),'查看此证券图表',()=>choose(s.symbol));
      const info = row(link, el('span',tone(s.changePct),pct(s.changePct)), amount(s.amount,'元'), s.ratio.toFixed(1)+'×');
      info.title = signalText(s);
      item.append(info);
    }
    result.push(item);
  }
  return result;
}

export function mountNational({ heading, identity, createGroupButton, saved, post, persist, onReturn }) {
  let active = !!saved?.active;
  let symbol = saved?.symbol || 'sh510300';
  let section = Object.hasOwn(tabLabels,saved?.section) ? saved.section : 'live';
  let period = Object.hasOwn(periods,saved?.period) ? saved.period : '1';
  let showAlerts = saved?.alerts !== false, showReports = saved?.reports !== false;
  let chart, chartKey, listKey, menuKey, last, stocks = [], started = false, onScreen = true;
  const tabs = el('nav','nt-tabs');
  tabs.setAttribute('aria-label','行情视图');
  const original = button('自选','切换到个人自选',()=>activate(false));
  const team = button('国家队','跟踪关联证券与公开持仓',()=>activate(true));
  tabs.append(original, team);
  heading.insertBefore(tabs,identity);
  const root = el('section','nt');
  root.id = 'national';
  root.setAttribute('aria-label','国家队');
  root.hidden = true;
  document.getElementById('app').append(root);
  const picker = el('select','nt-picker');
  picker.setAttribute('aria-label','选择 ETF 或自选 A 股');
  picker.addEventListener('change',()=>choose(picker.value));
  const value = el('span','');
  const change = el('span','');
  const quote = row(picker,value,change);
  quote.classList.add('nt-quote');
  const status = el('div','nt-status');
  const tools = el('div','nt-tools');
  const legend = el('div','nt-legend');
  const lane = el('div','nt-lane');
  const plot = el('div','nt-plot');
  plot.tabIndex = 0;
  plot.setAttribute('aria-label','价格、成交量与 MACD，按左右方向键查看');
  const message = el('div','nt-message');
  const info = el('div','nt-info');
  info.hidden = true;
  function inspect(items) {
    info.replaceChildren(button('×','关闭事件详情',()=>{info.hidden=true;}), ...items.map(i=>note(i.label)));
    info.hidden = false;
  }
  const fit = button('全览','缩放以查看全部数据',()=>chart?.fit());
  const pb = ['line','1','5','day'].map(p=>button(periods[p], '切换到' + periods[p], ()=>{
    if (p !== period) { period=p; request(true); }
  }));
  tools.append(...pb,fit);
  const flags = el('div','nt-flags');
  const toggleA = button('△ 异动','显示或隐藏量价信号，交易主体未知',()=>{showAlerts=!showAlerts; redraw();persist();});
  const toggleR = button('⚑ 披露','在日线上显示实名变化的公告日和盘后份额',()=>{showReports=!showReports; redraw();persist();});
  const full = button('展开图表','扩大或还原图表',()=>{
    full.textContent = root.classList.toggle('nt-large') ? '还原图表' : '展开图表';
  });
  flags.append(toggleA,toggleR,full);
  const selectTab = el('nav','nt-switch');
  const list = el('div','nt-list');
  const views = Object.entries(tabLabels).map(([key,label])=>button(label,'查看'+label,()=>{
    if (section !== key) { section=key; listKey=undefined; request(false); }
  }));
  selectTab.append(...views);
  const credit = source('TradingView Lightweight Charts™','https://www.tradingview.com/');
  credit.className = 'nt-credit';
  root.append(quote,status,tools,legend,lane,plot,message,flags,info,selectTab,list,credit);

  function state() { return {active,symbol,period,section,alerts:showAlerts,reports:showReports}; }
  function transmit() {
    if (started) post('national',{ ...state(), active, chart:onScreen && !document.hidden });
  }
  function reset() {
    chart?.dispose();
    chart = undefined;
    chartKey = undefined;
    info.hidden = true;
  }
  function request(clear) {
    if (clear) { reset(); last=undefined; plot.hidden=true; message.textContent='正在载入…'; onScreen=true; }
    pb.forEach((b,i)=>b.setAttribute('aria-pressed',String(period===['line','1','5','day'][i])));
    views.forEach((b,i)=>b.setAttribute('aria-pressed',String(section===Object.keys(tabLabels)[i])));
    transmit();
    persist();
  }
  function choose(id) {
    symbol=id;
    picker.value=id;
    if (section==='flows' && !last?.instruments.some(i=>i.id===id && i.kind==='fund')) section='owners';
    root.scrollTop=0;
    listKey = undefined;
    value.textContent=change.textContent=status.textContent='';
    list.replaceChildren();
    onScreen = true;
    request(true);
  }
  function activate(next) {
    const returning = active && !next;
    active=next;
    document.getElementById('app').classList.toggle('nt-active',active);
    root.hidden=!active;
    createGroupButton.hidden=active;
    original.setAttribute('aria-pressed', String(!active));
    team.setAttribute('aria-pressed', String(active));
    if (active) { onScreen=true; request(true); }
    else {
      reset();
      if (returning) { transmit(); persist(); onReturn(); }
    }
  }
  function redraw() {
    toggleA.setAttribute('aria-pressed',String(showAlerts));
    toggleR.setAttribute('aria-pressed',String(showReports));
    if (!last || !active) return;
    const data=last;
    const q=data.quotes[symbol];
    value.className=change.className=tone(q?.changePercent);
    value.textContent=q?.price?.toFixed(3) ?? '—';
    change.textContent=pct(q?.changePercent);
    const stale = data.quoteError || q?.stale || (data.open && q?.time && Date.now() - Date.parse(q.time.replace(' ','T')+'+08:00') > 90000);
    status.textContent = ['腾讯行情', q?.time || data.date, stale ? '报价延迟' : data.open ? '盘中' : '休市',
      period==='day' ? (data.adjusted ? '前复权' : '原始') : data.sampled ? '分时采样' : ''].filter(Boolean).join(' · ');
    const hasBars = data.bars?.length > 0;
    message.textContent = data.chartError ? (hasBars?'更新失败 · 显示缓存':'暂无图表 · 点击顶部刷新重试') :
      !hasBars ? '正在载入…' : q?.date && q.date > data.date ? '图表日期 ' + data.date : '';
    plot.hidden=lane.hidden=!hasBars;
    if (hasBars) {
      const css = getComputedStyle(document.body);
      const key=[symbol,period,data.date,data.sampled,css.fontFamily,...['stock-font','surface','up','down','foreground'].map(k=>css.getPropertyValue('--'+k))].join('|');
      if (chartKey!==key) { reset(); chart=chartView(plot,lane,legend,data,inspect); chartKey=key; }
      chart.update(data.bars,markers(data,showAlerts,showReports));
    }
    const contentKey = symbol + section + JSON.stringify(section === 'flows' ? [data.flows,data.flowError,data.flowLoading] :
      section === 'owners' ? [data.holdings,data.ownerError,data.ownerLoading] : [data.signals,data.baseline,data.date,data.loading]);
    if (listKey!==contentKey) {
      const open=new Map(Array.from(list.querySelectorAll('details'),d=>[d.dataset.key,d.open]));
      list.replaceChildren(...(section==='flows'?flows(data,choose):section==='owners'?ownership(data):alerts(data,choose)));
      for (const item of list.querySelectorAll('details')) if (open.has(item.dataset.key)) item.open=open.get(item.dataset.key);
      listKey=contentKey;
    }
  }
  window.addEventListener('message',e=>{
    const data=e.data;
    if (!active || data?.type!=='nationalData' || data.symbol!==symbol || data.period!==period || data.section!==section) return;
    const menu=[...data.instruments, ...stocks.filter(s=>s.id!=='sh601288')];
    const next=JSON.stringify(menu);
    if(menuKey!==next) {
      picker.replaceChildren(...menu.map(s=>new Option(s.code+'  '+s.name,s.id)));
      menuKey=next;
    }
    picker.value=symbol;
    last=data;
    redraw();
  });
  document.addEventListener('visibilitychange',()=>{if(active) transmit();});
  const observer = new IntersectionObserver(([entry])=>{
    if(!active || plot.hidden || !entry.boundingClientRect.height || entry.isIntersecting===onScreen) return;
    onScreen=entry.isIntersecting;
    transmit();
  },{root});
  observer.observe(plot);
  return {active:()=>active,state,sync(snapshot) {
    stocks=Object.values(snapshot.state.securities).filter(s=>s.kind==='stock' && ['sh','sz'].includes(s.market) && s.currency==='CNY');
    if (!started) {
      if (symbol!=='sh601288' && !/^(sh5|sz1)\d{5}$/.test(symbol) && !stocks.some(s=>s.id===symbol)) symbol='sh510300';
      started=true;
      activate(active);
    } else if (active) redraw();
  }};
}
