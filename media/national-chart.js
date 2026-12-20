import { CandlestickSeries, ColorType, HistogramSeries, LineSeries, createChart } from 'lightweight-charts';
import { macd } from '../src/history';

const stamp = (date, clock) => Date.parse(date + 'T' + (clock || '00:00') + ':00+08:00') / 1000;
const clock = (t, daily) => new Date((t + 28800) * 1000).toISOString().slice(daily ? 5 : 11, daily ? 10 : 16);
const fmt = (n, digits = 3) => Number.isFinite(n) ? n.toFixed(digits) : '—';

// Keep event glyphs in their own lane, aligned with the time scale without covering any bars.
export function chartView(plot, lane, legend, data, inspect) {
  const daily = data.period === 'day';
  const line = !daily && (data.period === 'line' || data.sampled);
  const css = getComputedStyle(document.body);
  const color = name => css.getPropertyValue('--' + name).trim();
  const up = color('up'), down = color('down'), muted = color('muted'), fg = color('foreground');
  const grid = 'rgba(135,135,135,0.15)';
  const fontSize = Math.min(14, Math.max(9, parseInt(color('stock-font')) || 9));
  const formatTime = time => clock(time, daily);
  const chart = createChart(plot, {
    autoSize: true,
    layout: { background: { type: ColorType.Solid, color: color('surface') }, textColor: muted,
      fontFamily: css.fontFamily, fontSize, attributionLogo: false, panes: { enableResize: false, separatorColor: grid } },
    grid: { vertLines: { color: grid }, horzLines: { color: grid } },
    rightPriceScale: { borderVisible: false },
    timeScale: { timeVisible: !daily, secondsVisible: false, tickMarkFormatter: formatTime,
      rightOffset: 2, minBarSpacing: .3, borderVisible: false },
    localization: { locale: 'zh-CN', timeFormatter: formatTime },
    handleScroll: { mouseWheel: false, vertTouchDrag: false },
    handleScale: { mouseWheel: true },
  });
  const base = { priceLineVisible: false, lastValueVisible: false };
  const price = chart.addSeries(line ? LineSeries : CandlestickSeries, {
    ...base, upColor: color('surface'), downColor: down, borderUpColor: up, borderDownColor: down,
    wickUpColor: up, wickDownColor: down, lineWidth: 1, color: fg,
    priceFormat: { type: 'price', precision: 3, minMove: 0.001 },
  });
  const vol = chart.addSeries(HistogramSeries, { ...base, priceFormat: { type: 'volume' } }, 1);
  const macdFormat = { ...base, priceFormat: { type: 'price', precision: 3, minMove: 0.001 } };
  const hist = chart.addSeries(HistogramSeries, macdFormat, 2);
  const dif = chart.addSeries(LineSeries, { ...macdFormat, color: fg, lineWidth: 1 }, 2);
  const dea = chart.addSeries(LineSeries, { ...macdFormat, color: '#ba935d', lineWidth: 1 }, 2);
  chart.panes().forEach((pane,i) => pane.setStretchFactor([3.1, 1, 1.35][i]));
  const scale = chart.timeScale();
  let rows = [], indicators = [], events = [], selected, key, frame, previousMarks;
  function read() {
    const i = selected == null ? -1 : rows.findIndex(r => r.time === selected);
    const index = i < 0 ? rows.length - 1 : i;
    const b = rows[index], m = indicators[index];
    if (!b) return;
    const value = line ? '价 ' + fmt(b.close) : '开 ' + fmt(b.open) + ' 高 ' + fmt(b.high) + ' 低 ' + fmt(b.low) + ' 收 ' + fmt(b.close);
    legend.textContent = (daily ? b.date : formatTime(b.time)) + '  ' + value + '\n量 ' +
      window.stockCompactNumber(b.volume, '手') + '   MACD ' + fmt(m.histogram) + '   DIF ' + fmt(m.dif) + '   DEA ' + fmt(m.signal);
  }
  function redraw() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const marks = [];
      for (const item of events) {
        const mark = stamp(item.date, daily ? null : item.time);
        const target = daily ? rows.find(row => row.time === mark) :
          rows.find(row => row.time >= mark && row.time - mark < (data.period === '5' ? 301 : 1));
        if (!target) continue;
        const x = scale.timeToCoordinate(target.time);
        if (x == null || x < 0 || x > scale.width()) continue;
        const pos = Math.max(7, Math.min(scale.width() - 7, Math.round(x)));
        let group = marks.find(g => Math.abs(g.x - pos) < 13);
        if (!group) marks.push(group = { x: pos, list: [] });
        group.list.push(item);
      }
      const markKey = JSON.stringify(marks);
      if (markKey === previousMarks) return;
      previousMarks = markKey;
      lane.replaceChildren(...marks.map(({ x, list }) => {
        const btn = document.createElement('button');
        const focus = list.find(e => e.symbol === '⚑') || list.find(e => e.symbol === '◇') || list[0];
        btn.type = 'button';
        btn.style.left = x + 'px';
        btn.className = 'nt-mark ' + focus.tone;
        btn.textContent = focus.symbol + (list.length > 1 ? '⁺' : '');
        btn.title = list.map(item => item.label).join('\n');
        btn.setAttribute('aria-label', btn.title);
        btn.addEventListener('click', () => inspect(list));
        return btn;
      }));
    });
  }
  chart.subscribeCrosshairMove(e => { selected = e.time; read(); });
  scale.subscribeVisibleLogicalRangeChange(redraw);
  const resize = new ResizeObserver(redraw);
  resize.observe(plot);
  function navigate(e) {
    if (!rows.length || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const i = rows.findIndex(b => b.time === selected);
    const row = rows[Math.max(0, Math.min(rows.length - 1, (i < 0 ? rows.length - 1 : i) + (e.key === 'ArrowLeft' ? -1 : 1)))];
    chart.setCrosshairPosition(row.close, row.time, price);
    selected = row.time;
    read();
  }
  plot.addEventListener('keydown', navigate);
  return {
    update(bars, markers) {
      events = markers;
      const signature = JSON.stringify(bars);
      if (signature !== key) {
        const initial = !rows.length;
        key = signature;
        rows = bars.map(b => ({ ...b, time: stamp(daily ? b.date : data.date, b.time) }));
        indicators = macd(rows);
        price.setData(rows.map(({time, open, high, low, close}) => line ?
          {time, value: close} : {time, open, high, low, close}));
        vol.setData(rows.map(b => b.volume == null ? {time:b.time} :
          {time:b.time, value:b.volume, color:b.close >= b.open ? up : down}));
        hist.setData(rows.map(({time}, i) => ({time, value: indicators[i].histogram, color: indicators[i].histogram >= 0 ? up : down})));
        dif.setData(rows.map(({time}, i) => ({time, value:indicators[i].dif})));
        dea.setData(rows.map(({time}, i) => ({time, value:indicators[i].signal})));
        if (initial) {
          if (line) scale.fitContent();
          else scale.setVisibleLogicalRange({from: Math.max(0, rows.length - Math.max(18, Math.floor((plot.clientWidth - 45) / 5))), to: rows.length + 1});
        }
        read();
      }
      redraw();
    },
    fit() { scale.fitContent(); redraw(); },
    dispose() {
      resize.disconnect();
      plot.removeEventListener('keydown', navigate);
      chart.remove();
      cancelAnimationFrame(frame);
      lane.replaceChildren();
      legend.replaceChildren();
    },
  };
}
