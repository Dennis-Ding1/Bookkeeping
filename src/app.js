import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Share } from '@capacitor/share';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';

/* ------------------------------------------------------------------ *
 * 数据模型
 *
 * records    每条是一笔支出：谁付的（payer）、金额、币种、分类、日期。
 *            金额按原币种用「分」存成整数；人民币统计时按汇率换算成加币。
 *            取现也是一笔支出（分类 cash），之后用钱包现金买东西不用再记。
 * recurring  每月固定支出规则。到了每月那一天自动生成一条记录，
 *            记录 id 由「规则 id + 月份」决定，所以不会重复生成。
 * 删除一律软删除（deleted: true），以后两部手机合并备份时不会把删掉的东西找回来。
 * ------------------------------------------------------------------ */

const STORE_KEY = 'couple-ledger-v2';
const LAST_KEY = 'couple-ledger-last';
const DEFAULT_RATE = 4.8; // 1 加币 = 4.8 人民币

const CAT_LIBRARY = [
  ['餐饮', [['meal', '吃饭', '🍜'], ['breakfast', '早餐', '🥐'], ['takeout', '外卖', '🛵'], ['grocery', '买菜', '🥬'], ['snack', '零食', '🍪'], ['drink', '饮品', '🧋'], ['coffee', '咖啡', '☕'], ['fruit', '水果', '🍎'], ['alcohol', '酒水', '🍺']]],
  ['交通', [['transport', '公交地铁', '🚇'], ['taxi', '打车', '🚕'], ['car', '加油', '⛽'], ['parking', '停车', '🅿️'], ['carcare', '养车', '🔧'], ['flight', '机票', '✈️'], ['train', '火车', '🚄']]],
  ['购物', [['shopping', '购物', '🛍️'], ['clothes', '衣服', '👕'], ['shoes', '鞋包', '👟'], ['digital', '数码', '📱'], ['furniture', '家居', '🛋️'], ['daily', '日用', '🧻'], ['beauty', '美妆', '💄']]],
  ['居住账单', [['housing', '房租', '🏠'], ['bills', '水电', '💡'], ['internet', '网费', '📶'], ['phone', '话费', '📞'], ['subscription', '会员订阅', '📺'], ['insurance', '保险', '🛡️']]],
  ['娱乐', [['fun', '娱乐', '🎬'], ['movie', '电影', '🍿'], ['game', '游戏', '🎮'], ['sport', '运动', '🏸'], ['gym', '健身', '💪'], ['travel', '旅行', '🧳'], ['hotel', '酒店', '🏨']]],
  ['人情', [['gift', '礼物', '🎁'], ['redpacket', '红包', '🧧'], ['treat', '请客', '🥂'], ['family', '家人', '👪']]],
  ['其他', [['health', '医疗', '💊'], ['pet', '宠物', '🐱'], ['study', '学习', '📚'], ['haircut', '理发', '💇'], ['express', '快递', '📦'], ['cash', '取现', '🏧'], ['other', '其他', '🔖']]],
].map(([group, items]) => ({ group, items: items.map(([id, name, icon]) => ({ id, name, icon })) }));
const LIB_MAP = new Map(CAT_LIBRARY.flatMap((g) => g.items).map((c) => [c.id, c]));
const DEFAULT_QUICK = ['meal', 'takeout', 'grocery', 'drink', 'shopping', 'daily', 'transport', 'car', 'fun', 'travel', 'bills', 'gift', 'cash', 'other'];
const FALLBACK_CAT = { id: 'other', name: '其他', icon: '🔖' };

const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const SYM = { CAD: '$', CNY: '¥' };
const COLOR = { me: '#3b7cf0', ta: '#ec5a96' };

function defaultState() {
  return {
    version: 3,
    settings: { names: { me: '我', ta: 'TA' }, rate: DEFAULT_RATE, quickCats: [...DEFAULT_QUICK], customCats: [] },
    records: [],
    recurring: [],
  };
}

const isPerson = (p) => p === 'me' || p === 'ta';
const isMoney = (r) => Number.isInteger(r.amount) && r.amount > 0 && (r.currency === 'CAD' || r.currency === 'CNY');

function validRecord(r) {
  return r && typeof r.id === 'string' && isMoney(r) && /^\d{4}-\d{2}-\d{2}$/.test(r.date || '') && isPerson(r.payer);
}

function validRule(r) {
  return r && typeof r.id === 'string' && isMoney(r) && isPerson(r.payer) && r.day >= 1 && r.day <= 31 && /^\d{4}-\d{2}$/.test(r.startMonth || '');
}

function normalize(s) {
  const d = defaultState();
  const st = s?.settings || {};
  const rate = Number(st.rate);
  return {
    version: 3,
    settings: {
      names: { ...d.settings.names, ...(st.names || {}) },
      rate: Number.isFinite(rate) && rate > 0 ? rate : DEFAULT_RATE,
      quickCats: Array.isArray(st.quickCats) ? st.quickCats.filter((x) => typeof x === 'string') : [...DEFAULT_QUICK],
      customCats: Array.isArray(st.customCats) ? st.customCats.filter((c) => c && typeof c.id === 'string' && c.name) : [],
    },
    records: Array.isArray(s?.records) ? s.records.filter(validRecord) : [],
    recurring: Array.isArray(s?.recurring) ? s.recurring.filter(validRule) : [],
  };
}

function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return normalize(JSON.parse(raw));
  } catch (e) {
    console.error('读取数据失败', e);
  }
  return defaultState();
}

let state = load();
const save = () => localStorage.setItem(STORE_KEY, JSON.stringify(state));

function loadLast() {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY)) || {};
  } catch {
    return {};
  }
}

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

const pad = (n) => String(n).padStart(2, '0');
const fmtDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => fmtDate(new Date());
const thisMonth = () => today().slice(0, 7);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const nm = (p) => esc(state.settings.names[p] || (p === 'me' ? '我' : 'TA'));
const $ = (sel) => document.querySelector(sel);

function catOf(id) {
  return LIB_MAP.get(id) || state.settings.customCats.find((c) => c.id === id) || FALLBACK_CAT;
}

function money(cents, cur = 'CAD') {
  const s = (Math.abs(cents) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${cents < 0 ? '-' : ''}${SYM[cur]}${s}`;
}

/** 整数金额（图表、标签用） */
function moneyShort(cents) {
  const d = cents / 100;
  if (d >= 10000) return `$${(d / 1000).toFixed(d >= 100000 ? 0 : 1)}K`;
  return `$${Math.round(d).toLocaleString('zh-CN')}`;
}

/** 记录换算成加币（分） */
const cad = (r) => (r.currency === 'CNY' ? Math.round(r.amount / state.settings.rate) : r.amount);

/** 解析金额输入，支持「12.5+8」这样的加法。返回分，无效返回 null */
function parseAmount(text) {
  const t = String(text || '')
    .replace(/[，,\s]/g, '')
    .replace(/＋/g, '+')
    .replace(/。/g, '.');
  if (!t || !/^\d*\.?\d*(\+\d*\.?\d*)*$/.test(t)) return null;
  let sum = 0;
  for (const term of t.split('+')) {
    if (!term) continue;
    const v = Number(term);
    if (!Number.isFinite(v)) return null;
    sum += Math.round(v * 100);
  }
  return sum > 0 && sum < 1e11 ? sum : null;
}

function monthShift(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

function monthLabel(month, short = false) {
  if (month === 'all') return '全部';
  const [y, m] = month.split('-').map(Number);
  return y === new Date().getFullYear() || short ? `${m}月` : `${y}年${m}月`;
}

const daysInMonth = (month) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m, 0).getDate();
};

const parseDate = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};

function daysAgo(date) {
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  return Math.round((t - parseDate(date)) / 864e5);
}

function dateFromAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return fmtDate(d);
}

function dayLabel(date) {
  const dt = parseDate(date);
  const ago = daysAgo(date);
  const rel = ago === 0 ? '今天' : ago === 1 ? '昨天' : ago === 2 ? '前天' : '';
  const yr = dt.getFullYear() === new Date().getFullYear() ? '' : `${dt.getFullYear()}年`;
  const md = `${yr}${dt.getMonth() + 1}月${dt.getDate()}日 周${WEEK[dt.getDay()]}`;
  return rel ? `${rel} · ${md}` : md;
}

function firstGrapheme(s) {
  s = String(s || '').trim();
  if (!s) return '';
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    const it = new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(s)[Symbol.iterator]().next();
    return it.done ? '' : it.value.segment;
  }
  return [...s][0];
}

/* ------------------------------------------------------------------ *
 * 每月固定支出：补齐到今天为止该生成的记录
 * ------------------------------------------------------------------ */

function runRecurring() {
  const t = today();
  const cur = thisMonth();
  const ids = new Set(state.records.map((r) => r.id));
  let added = 0;
  for (const rule of state.recurring) {
    if (rule.deleted) continue;
    for (let m = rule.startMonth, guard = 0; m <= cur && guard < 240; m = monthShift(m, 1), guard++) {
      const date = `${m}-${pad(Math.min(rule.day, daysInMonth(m)))}`;
      if (date > t) break;
      const id = `rec-${rule.id}-${m}`;
      if (ids.has(id)) continue;
      const now = Date.now();
      state.records.push({
        id,
        recurringId: rule.id,
        date,
        amount: rule.amount,
        currency: rule.currency,
        payer: rule.payer,
        category: rule.category,
        note: rule.note || '',
        createdAt: now,
        updatedAt: now,
      });
      ids.add(id);
      added++;
    }
  }
  if (added) save();
  return added;
}

/* ------------------------------------------------------------------ *
 * 页面
 * ------------------------------------------------------------------ */

const PARENT = { stats: 'home', settings: 'home', cats: 'settings', recurring: 'settings' };
const ui = { page: 'home', month: thisMonth(), filter: null, draft: null, trendN: 6 };
const live = () => state.records.filter((r) => !r.deleted);
const inMonth = (r) => ui.month === 'all' || r.date.slice(0, 7) === ui.month;

function render() {
  renderTopbar();
  const pages = { home: renderHome, stats: renderStats, settings: renderSettings, cats: renderCats, recurring: renderRecurring };
  $('#view').innerHTML = pages[ui.page]();
  $('#tabbar').innerHTML =
    ui.page === 'home'
      ? `<button class="big-btn me" data-action="new" data-payer="me">${nm('me')}付了</button>
         <button class="big-btn ta" data-action="new" data-payer="ta">${nm('ta')}付了</button>`
      : '';
}

function go(page) {
  ui.page = page;
  render();
  window.scrollTo(0, 0);
}

function monthNav() {
  const isAll = ui.month === 'all';
  return `<div class="month-nav">
      <button class="icon-btn" data-action="month" data-delta="-1" ${isAll ? 'disabled' : ''} aria-label="上个月">‹</button>
      <button class="month-label" data-action="month-toggle">${monthLabel(ui.month)}</button>
      <button class="icon-btn" data-action="month" data-delta="1" ${isAll || ui.month >= thisMonth() ? 'disabled' : ''} aria-label="下个月">›</button>
    </div>`;
}

function renderTopbar() {
  const bar = $('#topbar');
  const back = `<button class="icon-btn" data-action="back" aria-label="返回">${ICON_BACK}</button>`;
  const blank = `<span class="icon-btn ghost-slot"></span>`;
  const titles = { settings: '设置', cats: '快捷分类', recurring: '每月固定支出' };
  if (ui.page === 'home') {
    bar.innerHTML = `<button class="icon-btn" data-action="go" data-page="stats" aria-label="统计">${ICON_CHART}</button>${monthNav()}<button class="icon-btn" data-action="go" data-page="settings" aria-label="设置">${ICON_GEAR}</button>`;
  } else if (ui.page === 'stats') {
    bar.innerHTML = back + monthNav() + blank;
  } else {
    bar.innerHTML = `${back}<div class="topbar-title">${titles[ui.page]}</div>${blank}`;
  }
}

const ICON_BACK = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>`;
const ICON_CHART = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/></svg>`;
const ICON_GEAR = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>`;

/* ---------- 首页 ---------- */

function renderHome() {
  const recs = live().filter(inMonth);
  const paid = { me: 0, ta: 0 };
  for (const r of recs) paid[r.payer] += cad(r);
  const total = paid.me + paid.ta;
  const pm = total ? (paid.me / total) * 100 : 50;

  const side = (p, pct) => `
    <button class="side ${p} ${ui.filter === p ? 'on' : ''} ${ui.filter && ui.filter !== p ? 'dim' : ''}" data-action="filter" data-p="${p}">
      <span class="side-name">${nm(p)}</span>
      <span class="side-amt">${money(paid[p])}</span>
      <span class="side-pct">${total ? Math.round(pct) + '%' : '—'}</span>
    </button>`;

  const summary = `
    <section class="card summary">
      <div class="total"><span>${ui.month === 'all' ? '一共' : '这个月一共'}</span><b>${money(total)}</b></div>
      <div class="sides">${side('me', pm)}${side('ta', 100 - pm)}</div>
      <div class="bar"><i class="me" style="width:${total ? pm : 50}%"></i><i class="ta" style="width:${total ? 100 - pm : 50}%"></i></div>
    </section>`;

  const rows = recs
    .filter((r) => !ui.filter || r.payer === ui.filter)
    .sort((a, b) => (a.date === b.date ? (b.createdAt || 0) - (a.createdAt || 0) : a.date < b.date ? 1 : -1));

  if (!rows.length) {
    return summary + `<div class="empty">${live().length ? '这段时间没有记录' : '点下面的按钮，记第一笔'}</div>`;
  }

  const groups = [];
  for (const r of rows) {
    const g = groups[groups.length - 1];
    if (g && g.date === r.date) g.items.push(r);
    else groups.push({ date: r.date, items: [r] });
  }

  const filterBar = ui.filter
    ? `<div class="filter-bar">只看 <b class="${ui.filter}">${nm(ui.filter)}</b> 付的 <button data-action="filter" data-p="${ui.filter}">显示全部</button></div>`
    : '';

  return (
    summary +
    filterBar +
    groups
      .map(
        (g) => `<div class="day">
        <div class="day-head"><span>${dayLabel(g.date)}</span><span>${money(g.items.reduce((a, r) => a + cad(r), 0))}</span></div>
        <div class="card list-card">${g.items.map(renderRow).join('')}</div>
      </div>`
      )
      .join('')
  );
}

function renderRow(r) {
  const c = catOf(r.category);
  const note = r.note ? `<span class="note">${esc(r.note)}</span>` : '';
  const amt =
    r.currency === 'CNY'
      ? `<span class="row-amt">${money(r.amount, 'CNY')}<small>≈ ${money(cad(r))}</small></span>`
      : `<span class="row-amt">${money(r.amount)}</span>`;
  return `<button class="row" data-action="edit" data-id="${esc(r.id)}">
    <span class="row-icon">${c.icon}</span>
    <span class="row-main"><span class="row-title">${esc(c.name)}${note}</span>${r.recurringId ? '<span class="row-sub">每月固定</span>' : ''}</span>
    <span class="who-dot ${r.payer}">${nm(r.payer)}</span>
    ${amt}
  </button>`;
}

/* ---------- 统计 ---------- */

const charts = {};

function niceMax(v) {
  if (v <= 0) return 10000;
  const e = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * e >= v) return m * e;
  return 10 * e;
}

/** 折线图：labels 是横轴，series 每条 { key, name, values(分，null 表示没有) } */
function lineChart(id, { labels, tipLabels, series, ticks }) {
  const W = 340, H = 176, L = 44, R = 14, T = 12, B = 26;
  const pw = W - L - R, ph = H - T - B;
  const n = labels.length;
  const all = series.flatMap((s) => s.values.filter((v) => v != null));
  const max = niceMax(Math.max(1, ...all));
  const x = (i) => L + (n === 1 ? pw / 2 : (i * pw) / (n - 1));
  const y = (v) => T + ph - (v / max) * ph;

  let g = '';
  for (const f of [0, 0.5, 1]) {
    const yy = y(max * f);
    g += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" class="grid"/><text x="${L - 8}" y="${yy + 4}" class="axis" text-anchor="end">${moneyShort(max * f)}</text>`;
  }
  for (const i of ticks) {
    const anchor = i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle';
    g += `<text x="${x(i)}" y="${H - 6}" class="axis" text-anchor="${anchor}">${labels[i]}</text>`;
  }
  for (const s of series) {
    const pts = s.values.map((v, i) => (v == null ? null : [x(i), y(v)])).filter(Boolean);
    if (!pts.length) continue;
    g += `<path d="${pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('')}" class="line" stroke="${COLOR[s.key]}"/>`;
    const last = pts[pts.length - 1];
    g += `<circle cx="${last[0]}" cy="${last[1]}" r="4" fill="${COLOR[s.key]}" class="dot"/>`;
  }
  charts[id] = { tipLabels, series, x, y, n, L, pw, W, T, ph };
  return `<div class="chart" id="${id}">
    <div class="legend">${series.map((s) => `<span><i style="background:${COLOR[s.key]}"></i>${nm(s.key)}</span>`).join('')}</div>
    <svg viewBox="0 0 ${W} ${H}" data-chart="${id}">${g}<g class="cursor"></g><rect x="${L - 10}" y="0" width="${pw + 20}" height="${H}" fill="transparent"/></svg>
    <div class="tip" hidden></div>
  </div>`;
}

function showTip(svg, clientX) {
  const id = svg.dataset.chart;
  const c = charts[id];
  if (!c) return;
  const rect = svg.getBoundingClientRect();
  const sx = ((clientX - rect.left) / rect.width) * c.W;
  let i = c.n === 1 ? 0 : Math.round(((sx - c.L) / c.pw) * (c.n - 1));
  i = Math.max(0, Math.min(c.n - 1, i));
  const vals = c.series.map((s) => ({ key: s.key, v: s.values[i] }));
  if (vals.every((v) => v.v == null)) return;
  const cx = c.x(i);
  svg.querySelector('.cursor').innerHTML =
    `<line x1="${cx}" x2="${cx}" y1="${c.T}" y2="${c.T + c.ph}" class="crosshair"/>` +
    vals.filter((v) => v.v != null).map((v) => `<circle cx="${cx}" cy="${c.y(v.v)}" r="4.5" fill="${COLOR[v.key]}" class="dot"/>`).join('');
  const tip = svg.parentElement.querySelector('.tip');
  tip.hidden = false;
  tip.innerHTML = `<b>${c.tipLabels[i]}</b>${vals
    .map((v) => `<span><i style="background:${COLOR[v.key]}"></i>${nm(v.key)}<em>${v.v == null ? '—' : money(v.v)}</em></span>`)
    .join('')}`;
  const pct = (cx / c.W) * 100;
  tip.style.left = pct + '%';
  tip.style.transform = pct > 55 ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)';
}

function hideTips(except) {
  document.querySelectorAll('.chart').forEach((ch) => {
    if (ch === except) return;
    const t = ch.querySelector('.tip');
    if (t) t.hidden = true;
    const cur = ch.querySelector('.cursor');
    if (cur) cur.innerHTML = '';
  });
}

function renderStats() {
  const recs = live();
  const sumBy = (filterFn) => {
    const s = { me: 0, ta: 0 };
    for (const r of recs) if (filterFn(r)) s[r.payer] += cad(r);
    return s;
  };

  // 1. 每月趋势
  let months = [];
  if (ui.month === 'all') {
    const first = recs.reduce((m, r) => (r.date.slice(0, 7) < m ? r.date.slice(0, 7) : m), thisMonth());
    for (let m = first; m <= thisMonth(); m = monthShift(m, 1)) months.push(m);
    months = months.slice(-24);
  } else {
    for (let k = ui.trendN - 1; k >= 0; k--) months.push(monthShift(ui.month, -k));
  }
  const byMonth = months.map((m) => sumBy((r) => r.date.startsWith(m)));
  const step = months.length > 8 ? Math.ceil(months.length / 6) : 1;
  const mTicks = months.map((_, i) => i).filter((i) => i % step === 0 || i === months.length - 1);
  if (mTicks.length > 1 && mTicks[mTicks.length - 1] - mTicks[mTicks.length - 2] < step) mTicks.splice(-2, 1);
  const trend = lineChart('trend', {
    labels: months.map((m) => monthLabel(m, true)),
    tipLabels: months.map((m) => monthLabel(m)),
    series: ['me', 'ta'].map((p) => ({ key: p, values: byMonth.map((s) => s[p]) })),
    ticks: mTicks,
  });
  const trendTable = `<details class="data-table"><summary>查看数据</summary><table>
      <tr><th>月份</th><th>${nm('me')}</th><th>${nm('ta')}</th><th>合计</th></tr>
      ${months
        .map((m, i) => `<tr><td>${monthLabel(m)}</td><td>${money(byMonth[i].me)}</td><td>${money(byMonth[i].ta)}</td><td>${money(byMonth[i].me + byMonth[i].ta)}</td></tr>`)
        .reverse()
        .join('')}
    </table></details>`;
  const trendSeg =
    ui.month === 'all'
      ? ''
      : `<div class="mini-seg">${[6, 12].map((n) => `<button class="${ui.trendN === n ? 'on' : ''}" data-action="trend" data-n="${n}">${n}个月</button>`).join('')}</div>`;

  // 2. 当月累计
  const m = ui.month === 'all' ? thisMonth() : ui.month;
  const dim = daysInMonth(m);
  const lastDay = m === thisMonth() ? new Date().getDate() : dim;
  const daily = { me: Array(dim).fill(0), ta: Array(dim).fill(0) };
  for (const r of recs) if (r.date.startsWith(m)) daily[r.payer][Number(r.date.slice(8)) - 1] += cad(r);
  const cum = (arr) => {
    let s = 0;
    return arr.map((v, i) => (i < lastDay ? (s += v) : null));
  };
  const [mm] = [Number(m.slice(5))];
  const cumChart = lineChart('cum', {
    labels: Array.from({ length: dim }, (_, i) => `${i + 1}日`),
    tipLabels: Array.from({ length: dim }, (_, i) => `${mm}月${i + 1}日 累计`),
    series: ['me', 'ta'].map((p) => ({ key: p, values: cum(daily[p]) })),
    ticks: [0, 9, 19, dim - 1],
  });

  // 3. 分类
  const inPeriod = (r) => ui.month === 'all' || r.date.startsWith(ui.month);
  const cats = new Map();
  let periodTotal = 0;
  let count = 0;
  for (const r of recs) {
    if (!inPeriod(r)) continue;
    const c = cats.get(r.category) || { me: 0, ta: 0 };
    c[r.payer] += cad(r);
    cats.set(r.category, c);
    periodTotal += cad(r);
    count++;
  }
  let catRows = [...cats.entries()].map(([id, v]) => ({ c: catOf(id), ...v, t: v.me + v.ta })).sort((a, b) => b.t - a.t);
  if (catRows.length > 8) {
    const rest = catRows.slice(7).reduce((a, r) => ({ me: a.me + r.me, ta: a.ta + r.ta, t: a.t + r.t }), { me: 0, ta: 0, t: 0 });
    catRows = [...catRows.slice(0, 7), { c: { icon: '⋯', name: '其余分类' }, ...rest }];
  }
  const cmax = Math.max(1, ...catRows.map((r) => r.t));
  const catHtml = catRows.length
    ? catRows
        .map(
          (r) => `<div class="cbar">
          <div class="cbar-top"><span>${r.c.icon} ${esc(r.c.name)}</span><b>${money(r.t)}</b></div>
          <div class="cbar-track" style="width:${Math.max(2, (r.t / cmax) * 100)}%">${r.me ? `<i class="me" style="flex:${r.me}"></i>` : ''}${r.ta ? `<i class="ta" style="flex:${r.ta}"></i>` : ''}</div>
          <div class="cbar-sub">${nm('me')} ${money(r.me)} · ${nm('ta')} ${money(r.ta)}</div>
        </div>`
        )
        .join('')
    : `<div class="empty small">这段时间没有记录</div>`;

  const days = ui.month === 'all' ? null : ui.month === thisMonth() ? new Date().getDate() : dim;
  const tiles = `<section class="tiles">
      <div class="tile"><span>合计</span><b>${money(periodTotal)}</b></div>
      ${days ? `<div class="tile"><span>日均</span><b>${money(Math.round(periodTotal / days))}</b></div>` : ''}
      <div class="tile"><span>笔数</span><b>${count}</b></div>
    </section>`;

  return `${tiles}
    <section class="card"><div class="card-title">每月支出 ${trendSeg}</div>${trend}${trendTable}</section>
    <section class="card"><div class="card-title">${monthLabel(m)}累计支出</div>${cumChart}</section>
    <section class="card"><div class="card-title">分类 <span class="muted">${ui.month === 'all' ? '全部' : monthLabel(ui.month)}</span></div>
      <div class="legend">${['me', 'ta'].map((p) => `<span><i style="background:${COLOR[p]}"></i>${nm(p)}</span>`).join('')}</div>
      ${catHtml}
    </section>`;
}

/* ---------- 设置 ---------- */

function renderSettings() {
  const n = state.settings.names;
  const rules = state.recurring.filter((r) => !r.deleted).length;
  return `
    <section class="card">
      <div class="card-title">称呼</div>
      <label class="field-row"><span>我</span><input data-setting="name-me" maxlength="6" value="${esc(n.me)}" placeholder="我" /></label>
      <label class="field-row"><span>对方</span><input data-setting="name-ta" maxlength="6" value="${esc(n.ta)}" placeholder="TA" /></label>
    </section>
    <section class="card link-card">
      <button class="link-row" data-action="go" data-page="cats"><span>快捷分类</span><em>${state.settings.quickCats.length} 个</em>›</button>
      <button class="link-row" data-action="go" data-page="recurring"><span>每月固定支出</span><em>${rules ? rules + ' 项' : '未设置'}</em>›</button>
    </section>
    <section class="card">
      <div class="card-title">汇率</div>
      <label class="field-row"><span>1 加币 =</span><input data-setting="rate" inputmode="decimal" value="${state.settings.rate}" /><em>人民币</em></label>
      <div class="hint">人民币记录按这个汇率换算成加币统计。改了之后所有人民币记录都会重新换算。</div>
    </section>
    <section class="card">
      <div class="card-title">备份 <span class="muted">共 ${live().length} 条，只存在这台手机上</span></div>
      <div class="btn-row">
        <button class="secondary" data-action="export">导出备份</button>
        <button class="secondary" data-action="import">导入备份</button>
      </div>
      <div class="hint">卸载 App 会清空数据，建议偶尔导出一份发到微信。导入会和现有记录合并，不会覆盖。</div>
    </section>
    <button class="text-danger" data-action="wipe">清空所有数据</button>
    <div class="version">我们的账本 v1.2</div>`;
}

function renderCats() {
  const quick = state.settings.quickCats;
  const customs = state.settings.customCats.filter((c) => !c.hidden);
  const chip = (c, removable) =>
    `<button class="cat-chip ${quick.includes(c.id) ? 'on' : ''}" data-action="toggle-quick" data-id="${esc(c.id)}">${c.icon} ${esc(c.name)}${removable ? '' : ''}</button>`;
  const groups = [...CAT_LIBRARY, ...(customs.length ? [{ group: '自定义', items: customs, custom: true }] : [])];
  return `
    <section class="card">
      <div class="card-title">快捷栏 <span class="muted">记账时直接显示，按添加顺序排列</span></div>
      <div class="quick-preview">${
        quick.length ? quick.map((id) => catOf(id)).map((c) => `<span>${c.icon}<small>${esc(c.name)}</small></span>`).join('') : '<em>还没有选，点下面的分类加入</em>'
      }</div>
    </section>
    <section class="card">
      <div class="card-title">分类库 <span class="muted">点一下加入或移出快捷栏</span></div>
      ${groups
        .map(
          (g) => `<div class="lib-group"><div class="lib-title">${g.group}${g.custom ? '<span class="muted">（长按删除）</span>' : ''}</div><div class="lib-items">${g.items
            .map((c) => chip(c, g.custom))
            .join('')}</div></div>`
        )
        .join('')}
    </section>
    <section class="card">
      <div class="card-title">添加自定义分类</div>
      <div class="custom-add">
        <input id="cc-icon" class="cc-icon" maxlength="8" placeholder="😀" />
        <input id="cc-name" class="cc-name" maxlength="6" placeholder="名称，比如：猫粮" />
        <button class="primary small" data-action="add-custom">添加</button>
      </div>
      <div class="hint">图标可以用手机输入法里的任意表情。新分类会自动加入快捷栏。</div>
    </section>`;
}

function renderRecurring() {
  const rules = state.recurring.filter((r) => !r.deleted);
  const list = rules.length
    ? `<section class="card list-card">${rules
        .map((r) => {
          const c = catOf(r.category);
          return `<button class="row" data-action="edit-rule" data-id="${esc(r.id)}">
            <span class="row-icon">${c.icon}</span>
            <span class="row-main"><span class="row-title">${esc(r.note || c.name)}</span><span class="row-sub">每月 ${r.day} 号</span></span>
            <span class="who-dot ${r.payer}">${nm(r.payer)}</span>
            <span class="row-amt">${money(r.amount, r.currency)}</span>
          </button>`;
        })
        .join('')}</section>`
    : `<div class="empty">还没有每月固定支出</div>`;
  return `${list}
    <button class="primary block" data-action="new-rule">＋ 添加每月固定支出</button>
    <div class="hint center">比如网费、房租、会员。到了每月那一天，打开 App 时会自动记上一笔。<br/>已经自动记上的账可以像普通记录一样修改或删除。</div>`;
}

/* ------------------------------------------------------------------ *
 * 记一笔 / 固定支出 编辑弹层
 * ------------------------------------------------------------------ */

function openEditor(payer, rec) {
  const base = { mode: 'record', libOpen: false, calOpen: false };
  if (rec) {
    ui.draft = { ...base, ...rec, amountText: String(rec.amount / 100), isNew: false };
  } else {
    const last = loadLast();
    const quick = state.settings.quickCats;
    const cat = quick.includes(last.category) ? last.category : quick[0] || 'other';
    ui.draft = { ...base, isNew: true, payer, currency: 'CAD', amountText: '', date: today(), note: '', category: cat };
  }
  ui.draft.stripDays = Math.max(60, daysAgo(ui.draft.date) + 14);
  ui.draft.calMonth = ui.draft.date.slice(0, 7);
  renderSheet(true);
}

function openRuleEditor(rule) {
  const base = { mode: 'rule', libOpen: false };
  if (rule) {
    ui.draft = { ...base, ...rule, amountText: String(rule.amount / 100), isNew: false };
  } else {
    ui.draft = { ...base, isNew: true, payer: 'me', currency: 'CAD', amountText: '', note: '', category: 'internet', day: new Date().getDate(), startNext: false };
  }
  renderSheet(true);
}

function seg(action, options, value) {
  return `<div class="seg">${options.map(([v, label]) => `<button class="${v === value ? 'on' : ''}" data-action="${action}" data-v="${v}">${label}</button>`).join('')}</div>`;
}

function catGrid(d) {
  if (d.libOpen) {
    const customs = state.settings.customCats.filter((c) => !c.hidden);
    const groups = [...CAT_LIBRARY, ...(customs.length ? [{ group: '自定义', items: customs }] : [])];
    return `<div class="lib-panel">
      <div class="lib-head"><span>全部分类</span><button data-action="lib-toggle">收起</button></div>
      ${groups
        .map(
          (g) => `<div class="lib-title">${g.group}</div><div class="cats">${g.items
            .map((c) => `<button class="${c.id === d.category ? 'on' : ''}" data-action="cat" data-id="${esc(c.id)}"><span>${c.icon}</span>${esc(c.name)}</button>`)
            .join('')}</div>`
        )
        .join('')}
    </div>`;
  }
  const ids = [...state.settings.quickCats];
  if (!ids.includes(d.category)) ids.unshift(d.category);
  return `<div class="cats">${ids
    .map((id) => catOf(id))
    .map((c) => `<button class="${c.id === d.category ? 'on' : ''}" data-action="cat" data-id="${esc(c.id)}"><span>${c.icon}</span>${esc(c.name)}</button>`)
    .join('')}<button data-action="lib-toggle" class="more"><span>⋯</span>更多</button></div>`;
}

/* 日期：可以左右滑的日期条（往左滑无限加载更早的日子）+ 日历 */

function stripInner(d) {
  let html = '';
  for (let i = d.stripDays; i >= 0; i--) {
    const ds = dateFromAgo(i);
    const dt = parseDate(ds);
    const top = i === 0 ? '今天' : i === 1 ? '昨天' : `周${WEEK[dt.getDay()]}`;
    const mon = dt.getDate() === 1 || i === d.stripDays ? `${dt.getMonth() + 1}月` : '';
    html += `<button class="pill ${ds === d.date ? 'on' : ''}" data-action="pick-date" data-date="${ds}"><small>${top}</small><b>${dt.getDate()}</b><em>${mon}</em></button>`;
  }
  return html;
}

function calendarHtml(d) {
  const m = d.calMonth;
  const [y, mo] = m.split('-').map(Number);
  const offset = (new Date(y, mo - 1, 1).getDay() + 6) % 7;
  const dim = daysInMonth(m);
  const t = today();
  let cells = '<span></span>'.repeat(offset);
  for (let i = 1; i <= dim; i++) {
    const ds = `${m}-${pad(i)}`;
    cells += `<button class="${ds === d.date ? 'on' : ''} ${ds === t ? 'today' : ''}" data-action="pick-date" data-date="${ds}" ${ds > t ? 'disabled' : ''}>${i}</button>`;
  }
  return `<div class="cal">
    <div class="cal-head">
      <button class="icon-btn" data-action="cal-month" data-delta="-1">‹</button>
      <b>${y}年${mo}月</b>
      <button class="icon-btn" data-action="cal-month" data-delta="1" ${m >= thisMonth() ? 'disabled' : ''}>›</button>
    </div>
    <div class="cal-grid wk">${['一', '二', '三', '四', '五', '六', '日'].map((w) => `<span>${w}</span>`).join('')}</div>
    <div class="cal-grid">${cells}</div>
  </div>`;
}

function dateBlock(d) {
  return `<div class="date-block" id="date-block">
    <div class="date-head">
      <span class="date-label">${dayLabel(d.date)}</span>
      <button class="cal-btn ${d.calOpen ? 'on' : ''}" data-action="cal-toggle">${d.calOpen ? '收起日历' : '📅 日历'}</button>
    </div>
    ${d.calOpen ? calendarHtml(d) : `<div class="strip" id="strip">${stripInner(d)}</div>`}
  </div>`;
}

function ruleHint(d) {
  const t = new Date().getDate();
  if (d.day > 28) return `没有 ${d.day} 号的月份，记在月底那天。`;
  if (!d.isNew) return '修改只影响以后自动记的账。';
  if (d.startNext) return `从下个月 ${d.day} 号开始自动记。`;
  return d.day <= t ? `本月 ${d.day} 号已经过了，保存后会马上补记本月这一笔。` : `本月 ${d.day} 号到了就会自动记。`;
}

function ruleBlock(d) {
  let pills = '';
  for (let i = 1; i <= 31; i++) pills += `<button class="pill ${i === d.day ? 'on' : ''}" data-action="pick-day" data-day="${i}"><small>每月</small><b>${i}</b><em>号</em></button>`;
  return `<div class="date-block" id="rule-block">
    <div class="date-head"><span class="date-label">每月 ${d.day} 号自动记</span></div>
    <div class="strip" id="strip">${pills}</div>
    ${d.isNew ? seg('start', [['0', '从本月开始'], ['1', '从下个月开始']], d.startNext ? '1' : '0') : ''}
    <div class="hint" id="rule-hint">${ruleHint(d)}</div>
  </div>`;
}

function centerStrip() {
  const s = $('#strip');
  if (!s) return;
  const on = s.querySelector('.on');
  s.scrollLeft = on ? on.offsetLeft - s.clientWidth / 2 + on.offsetWidth / 2 : s.scrollWidth;
}

function renderSheet(animate = false) {
  const root = $('#sheet-root');
  const d = ui.draft;
  if (!d) {
    root.innerHTML = '';
    document.body.classList.remove('sheet-open');
    return;
  }
  const isRule = d.mode === 'rule';
  root.innerHTML = `
    <div class="sheet-backdrop" data-action="close"></div>
    <div class="sheet ${animate ? 'animate' : ''}" role="dialog">
      <div class="sheet-head">
        <div class="payer-switch">
          <button class="${d.payer === 'me' ? 'on me' : ''}" data-action="payer" data-p="me">${nm('me')}</button>
          <button class="${d.payer === 'ta' ? 'on ta' : ''}" data-action="payer" data-p="ta">${nm('ta')}</button>
        </div>
        <span class="sheet-title">${isRule ? '每月固定付' : '付了'}</span>
        <button class="icon-btn" data-action="close" aria-label="关闭">✕</button>
      </div>
      <div class="sheet-body">
        <div class="amount">
          <button class="cur" data-action="currency">${SYM[d.currency]}<small>${d.currency === 'CAD' ? '加币' : '人民币'}</small></button>
          <input id="f-amount" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${esc(d.amountText)}" />
        </div>
        <div class="conv" id="conv">${convText()}</div>
        <div id="cat-area">${catGrid(d)}</div>
        ${isRule ? ruleBlock(d) : dateBlock(d)}
        <input id="f-note" class="note-input" maxlength="40" placeholder="${isRule ? '名称，比如：网费' : '备注（可不填）'}" value="${esc(d.note)}" />
      </div>
      <div class="sheet-actions">
        ${d.isNew ? '' : `<button class="danger" data-action="${isRule ? 'delete-rule' : 'delete'}">${isRule ? '停止' : '删除'}</button>`}
        <button class="primary ${d.payer}" data-action="save">保存</button>
      </div>
    </div>`;
  document.body.classList.add('sheet-open');
  centerStrip();
  if (animate && d.isNew) setTimeout(() => $('#f-amount')?.focus(), 250);
}

function rerenderDate() {
  $('#date-block').outerHTML = dateBlock(ui.draft);
  centerStrip();
}

function convText() {
  const d = ui.draft;
  if (d.currency !== 'CNY') return '';
  const a = parseAmount(d.amountText);
  return `按 1 : ${state.settings.rate} 换算${a ? ` ≈ ${money(Math.round(a / state.settings.rate))}` : ''}`;
}

function closeSheet() {
  ui.draft = null;
  renderSheet();
}

function saveDraft() {
  const d = ui.draft;
  const amount = parseAmount(d.amountText);
  if (!amount) {
    toast('请输入金额');
    $('#f-amount')?.focus();
    return;
  }
  const now = Date.now();
  const common = { amount, currency: d.currency, payer: d.payer, category: d.category, note: (d.note || '').trim(), updatedAt: now };

  if (d.mode === 'rule') {
    const rule = {
      id: d.id || uid(),
      ...common,
      day: d.day,
      startMonth: d.startMonth || (d.startNext ? monthShift(thisMonth(), 1) : thisMonth()),
      createdAt: d.createdAt || now,
    };
    const i = state.recurring.findIndex((r) => r.id === rule.id);
    if (i >= 0) state.recurring[i] = rule;
    else state.recurring.push(rule);
    save();
    const added = runRecurring();
    closeSheet();
    render();
    toast(added ? `已保存，补记了 ${added} 笔` : '已保存');
    return;
  }

  const rec = { ...(d.isNew ? {} : state.records.find((r) => r.id === d.id)), id: d.id || uid(), ...common, date: d.date, createdAt: d.createdAt || now };
  const i = state.records.findIndex((r) => r.id === rec.id);
  if (i >= 0) state.records[i] = rec;
  else state.records.push(rec);
  save();
  if (d.isNew && d.category !== 'cash') localStorage.setItem(LAST_KEY, JSON.stringify({ category: d.category }));
  if (ui.month !== 'all' && rec.date.slice(0, 7) !== ui.month) ui.month = rec.date.slice(0, 7);
  closeSheet();
  if (ui.page !== 'home') ui.page = 'home';
  render();
  toast(d.isNew ? '记好了' : '已更新');
}

function softDelete(list, id) {
  const r = list.find((x) => x.id === id);
  if (r) {
    r.deleted = true;
    r.updatedAt = Date.now();
    save();
  }
}

/* ------------------------------------------------------------------ *
 * 备份
 * ------------------------------------------------------------------ */

async function exportData() {
  const json = JSON.stringify({ app: 'couple-ledger', exportedAt: new Date().toISOString(), ...state }, null, 1);
  const fname = `couple-ledger-${today()}.json`;
  try {
    if (Capacitor.isNativePlatform()) {
      const res = await Filesystem.writeFile({ path: fname, data: json, directory: Directory.Cache, encoding: Encoding.UTF8 });
      await Share.share({ title: '账本备份', dialogTitle: '把备份发到…', files: [res.uri] });
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      a.download = fname;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
  } catch (e) {
    if (!/cancel/i.test(String(e?.message || e))) toast('导出失败：' + (e?.message || e));
  }
}

function mergeById(local, incoming) {
  const byId = new Map(local.map((r) => [r.id, r]));
  let changed = 0;
  for (const r of incoming) {
    const cur = byId.get(r.id);
    if (!cur || (r.updatedAt || 0) > (cur.updatedAt || 0)) {
      byId.set(r.id, r);
      changed++;
    }
  }
  return [[...byId.values()], changed];
}

function mergeImport(text) {
  let incoming;
  try {
    incoming = normalize(JSON.parse(text));
  } catch {
    toast('文件格式不对');
    return;
  }
  const [records, n] = mergeById(state.records, incoming.records);
  const [recurring] = mergeById(state.recurring, incoming.recurring);
  const [customCats] = mergeById(state.settings.customCats, incoming.settings.customCats);
  state.records = records;
  state.recurring = recurring;
  state.settings.customCats = customCats;
  save();
  runRecurring();
  render();
  toast(`导入完成：新增或更新 ${n} 条`);
}

/* ------------------------------------------------------------------ *
 * 事件
 * ------------------------------------------------------------------ */

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

function back() {
  if (ui.draft) closeSheet();
  else if (PARENT[ui.page]) go(PARENT[ui.page]);
  else if (Capacitor.isNativePlatform()) App.minimizeApp();
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const d = ui.draft;

  switch (el.dataset.action) {
    case 'go':
      go(el.dataset.page);
      break;
    case 'back':
      back();
      break;
    case 'month':
      ui.month = monthShift(ui.month, Number(el.dataset.delta));
      render();
      break;
    case 'month-toggle':
      ui.month = ui.month === 'all' ? thisMonth() : 'all';
      render();
      break;
    case 'filter':
      ui.filter = ui.filter === el.dataset.p ? null : el.dataset.p;
      render();
      break;
    case 'trend':
      ui.trendN = Number(el.dataset.n);
      render();
      break;
    case 'new':
      openEditor(el.dataset.payer);
      break;
    case 'edit': {
      const r = state.records.find((x) => x.id === el.dataset.id);
      if (r) openEditor(r.payer, r);
      break;
    }
    case 'new-rule':
      openRuleEditor();
      break;
    case 'edit-rule': {
      const r = state.recurring.find((x) => x.id === el.dataset.id);
      if (r) openRuleEditor(r);
      break;
    }

    /* 弹层内 */
    case 'payer':
      d.payer = el.dataset.p;
      el.parentElement.querySelectorAll('button').forEach((b) => (b.className = b === el ? `on ${d.payer}` : ''));
      $('.sheet-actions .primary').className = `primary ${d.payer}`;
      break;
    case 'currency':
      d.currency = d.currency === 'CAD' ? 'CNY' : 'CAD';
      el.innerHTML = `${SYM[d.currency]}<small>${d.currency === 'CAD' ? '加币' : '人民币'}</small>`;
      $('#conv').textContent = convText();
      break;
    case 'cat':
      d.category = el.dataset.id;
      if (d.libOpen) {
        d.libOpen = false;
        $('#cat-area').innerHTML = catGrid(d);
      } else {
        el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === el));
      }
      break;
    case 'lib-toggle':
      d.libOpen = !d.libOpen;
      $('#cat-area').innerHTML = catGrid(d);
      break;
    case 'pick-date':
      d.date = el.dataset.date;
      if (d.calOpen) {
        d.calOpen = false;
        d.stripDays = Math.max(d.stripDays, daysAgo(d.date) + 14);
        rerenderDate();
      } else {
        el.parentElement.querySelectorAll('.pill').forEach((b) => b.classList.toggle('on', b === el));
        $('#date-block .date-label').textContent = dayLabel(d.date);
      }
      break;
    case 'cal-toggle':
      d.calOpen = !d.calOpen;
      d.calMonth = d.date.slice(0, 7);
      rerenderDate();
      break;
    case 'cal-month':
      d.calMonth = monthShift(d.calMonth, Number(el.dataset.delta));
      rerenderDate();
      break;
    case 'pick-day':
      d.day = Number(el.dataset.day);
      el.parentElement.querySelectorAll('.pill').forEach((b) => b.classList.toggle('on', b === el));
      $('#rule-block .date-label').textContent = `每月 ${d.day} 号自动记`;
      $('#rule-hint').textContent = ruleHint(d);
      break;
    case 'start':
      d.startNext = el.dataset.v === '1';
      el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === el));
      $('#rule-hint').textContent = ruleHint(d);
      break;
    case 'close':
      closeSheet();
      break;
    case 'save':
      saveDraft();
      break;
    case 'delete':
      if (!confirm('删除这条记录？')) break;
      softDelete(state.records, d.id);
      closeSheet();
      render();
      toast('已删除');
      break;
    case 'delete-rule':
      if (!confirm('停止这项每月固定支出？已经记上的账不会删除。')) break;
      softDelete(state.recurring, d.id);
      closeSheet();
      render();
      toast('已停止');
      break;

    /* 分类管理 */
    case 'toggle-quick': {
      const q = state.settings.quickCats;
      const id = el.dataset.id;
      const i = q.indexOf(id);
      if (i >= 0) q.splice(i, 1);
      else q.push(id);
      save();
      render();
      break;
    }
    case 'add-custom': {
      const icon = firstGrapheme($('#cc-icon').value) || '🏷️';
      const name = $('#cc-name').value.trim();
      if (!name) {
        toast('请填写分类名称');
        break;
      }
      const id = 'c-' + uid();
      state.settings.customCats.push({ id, name, icon, updatedAt: Date.now() });
      state.settings.quickCats.push(id);
      save();
      render();
      toast('已添加');
      break;
    }

    /* 设置 */
    case 'export':
      exportData();
      break;
    case 'import':
      $('#import-file').click();
      break;
    case 'wipe':
      if (confirm('清空所有记录和设置？建议先导出备份。') && confirm('再确认一次：清空后无法恢复。')) {
        state = defaultState();
        save();
        go('home');
        toast('已清空');
      }
      break;
  }
});

// 长按自定义分类删除
let pressTimer;
document.addEventListener('pointerdown', (e) => {
  const chip = e.target.closest('.cat-chip');
  if (chip && chip.dataset.id.startsWith('c-')) {
    pressTimer = setTimeout(() => {
      const c = state.settings.customCats.find((x) => x.id === chip.dataset.id);
      if (c && confirm(`删除自定义分类「${c.name}」？已经记的账不受影响。`)) {
        c.hidden = true;
        c.updatedAt = Date.now();
        state.settings.quickCats = state.settings.quickCats.filter((x) => x !== c.id);
        save();
        render();
      }
    }, 600);
  }
  // 图表：按下显示数值
  const svg = e.target.closest('svg[data-chart]');
  hideTips(svg?.parentElement);
  if (svg) showTip(svg, e.clientX);
});
['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => document.addEventListener(t, () => clearTimeout(pressTimer)));
document.addEventListener('contextmenu', (e) => {
  if (e.target.closest('.cat-chip')) e.preventDefault();
});
document.addEventListener('pointermove', (e) => {
  const svg = e.target.closest('svg[data-chart]');
  if (svg) showTip(svg, e.clientX);
});

// 日期条滑到最左边时，继续往前加载
document.addEventListener(
  'scroll',
  (e) => {
    const s = e.target;
    if (!(s instanceof Element) || s.id !== 'strip' || !ui.draft || ui.draft.mode !== 'record') return;
    if (s.scrollLeft < 120 && ui.draft.stripDays < 3650) {
      const oldW = s.scrollWidth;
      ui.draft.stripDays += 60;
      s.innerHTML = stripInner(ui.draft);
      s.scrollLeft += s.scrollWidth - oldW;
    }
  },
  true
);

document.addEventListener('input', (e) => {
  const t = e.target;
  const d = ui.draft;
  if (!d) return;
  if (t.id === 'f-amount') {
    d.amountText = t.value;
    $('#conv').textContent = convText();
  } else if (t.id === 'f-note') {
    d.note = t.value;
  }
});

document.addEventListener('change', (e) => {
  const t = e.target;
  const s = t.dataset.setting;
  if (s === 'name-me' || s === 'name-ta') {
    const key = s === 'name-me' ? 'me' : 'ta';
    state.settings.names[key] = t.value.trim() || (key === 'me' ? '我' : 'TA');
    save();
    toast('已保存');
  } else if (s === 'rate') {
    const v = Number(t.value.replace(/[，,]/g, '.'));
    if (Number.isFinite(v) && v > 0) {
      state.settings.rate = v;
      save();
      toast('汇率已更新');
    } else {
      t.value = state.settings.rate;
      toast('汇率要是大于 0 的数字');
    }
  } else if (t.id === 'import-file' && t.files?.[0]) {
    t.files[0].text().then(mergeImport);
    t.value = '';
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && ui.draft && (e.target.id === 'f-amount' || e.target.id === 'f-note')) {
    e.preventDefault();
    e.target.blur();
  }
  if (e.key === 'Escape') back();
});

function refreshRecurring() {
  if (runRecurring()) render();
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshRecurring();
});

if (Capacitor.isNativePlatform()) {
  App.addListener('backButton', back);
  App.addListener('resume', refreshRecurring);
}

runRecurring();
render();
