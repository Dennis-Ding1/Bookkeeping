import { Capacitor, registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Share } from '@capacitor/share';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { version as APP_VERSION } from '../package.json';
import * as Cloud from './cloud.js';

/** 应用内更新的原生部分（android/.../ApkUpdaterPlugin.java） */
const ApkUpdater = registerPlugin('ApkUpdater');
const LedgerWidget = registerPlugin('LedgerWidget');
const SecureStore = registerPlugin('SecureStore');

/* ------------------------------------------------------------------ *
 * 数据模型
 *
 * 两个账本：
 *   双人账本 couple   records / recurring
 *       每条是一笔支出：谁付的（payer）、金额、币种、分类、日期。
 *       默认是两个人一起用的；forOther: true 是付款人只给另一个人买的。
 *       金额照实际算；付出占比（百分比、比例条）里这种支出算两倍；
 *       三行差额是要扯平还差多少：一起用的算一半，只给对方的算全部（见 spanOf）。
 *   个人账本 mine     mine / mineRecurring
 *       每条是一笔支出或收入（kind: out / in），没有 payer。
 *
 * 现金（两个账本一样）：
 *   取现（分类 cash，withdraw: true）只记下谁取了现金，不算支出：
 *   总额、差额、统计、小组件都不算它，列表里灰着显示。双人账本里我取的现金也会出现在个人账本里。
 *   用现金买东西照常记一笔支出，勾上「现金」（cash: true），双人账本会提示最近谁取过现金。
 *   旧版本记的取现没有 withdraw 标记，当时就算作支出，现在仍然算，免得以前的月份变少。
 *
 * 双人账本里「我」付的支出，会自动出现在个人账本里（settings.syncMine）。
 * 这是视图，不是复制：双人账本里改了、删了，个人账本跟着变，不会重复。
 *
 * 金额按原币种用「分」存成整数；人民币统计时按汇率换算成加币。
 * 每月固定规则：到了每月那一天自动生成一条记录，
 * 记录 id 由「规则 id + 月份」决定，所以不会重复生成。
 * 删除一律软删除（deleted: true），以后两部手机合并备份时不会把删掉的东西找回来。
 * ------------------------------------------------------------------ */

const STORE_KEY = 'couple-ledger-v2';
const LAST_KEY = 'couple-ledger-last';
const BOOK_KEY = 'couple-ledger-book';
const DEFAULT_RATE = 4.8; // 1 加币 = 4.8 人民币

const lib = (groups) => groups.map(([group, items]) => ({ group, items: items.map(([id, name, icon]) => ({ id, name, icon })) }));

const CAT_LIBRARY = lib([
  ['餐饮', [['meal', '吃饭', '🍜'], ['breakfast', '早餐', '🥐'], ['takeout', '外卖', '🛵'], ['grocery', '买菜', '🥬'], ['snack', '零食', '🍪'], ['drink', '饮品', '🧋'], ['coffee', '咖啡', '☕'], ['fruit', '水果', '🍎'], ['alcohol', '酒水', '🍺']]],
  ['交通', [['traffic', '交通', '🚗'], ['transport', '公交地铁', '🚇'], ['taxi', '打车', '🚕'], ['car', '加油', '⛽'], ['parking', '停车', '🅿️'], ['carcare', '养车', '🔧'], ['flight', '机票', '✈️'], ['train', '火车', '🚄']]],
  ['购物', [['shopping', '购物', '🛍️'], ['clothes', '衣服', '👕'], ['shoes', '鞋包', '👟'], ['digital', '数码', '📱'], ['furniture', '家居', '🛋️'], ['daily', '日用', '🧻'], ['beauty', '美妆', '💄']]],
  ['居住账单', [['housing', '房租', '🏠'], ['bills', '水电网', '💡'], ['phone', '话费', '📞'], ['subscription', '会员订阅', '📺'], ['insurance', '保险', '🛡️']]],
  ['娱乐', [['fun', '娱乐', '🎬'], ['movie', '电影', '🍿'], ['game', '游戏', '🎮'], ['sport', '运动', '🏸'], ['gym', '健身', '💪'], ['travel', '旅行', '🧳'], ['hotel', '酒店', '🏨']]],
  ['人情', [['gift', '礼物', '🎁'], ['redpacket', '红包', '🧧'], ['treat', '请客', '🥂'], ['family', '家人', '👪'], ['donate', '捐赠', '💝']]],
  ['其他', [['health', '医疗', '💊'], ['pet', '宠物', '🐱'], ['study', '学习', '📚'], ['haircut', '理发', '💇'], ['express', '快递', '📦'], ['repair', '维修', '🛠️'], ['cash', '取现', '🏧'], ['other', '其他', '🔖']]],
]);
const INCOME_LIBRARY = lib([
  ['工作', [['salary', '工资', '💰'], ['bonus', '奖金', '🏆'], ['parttime', '兼职', '💼'], ['reimburse', '报销', '🧾']]],
  ['其他', [['invest', '理财', '📈'], ['refund', '退款', '↩️'], ['gift_in', '红包礼金', '🧧'], ['transfer_in', '转账', '💸'], ['other_in', '其他收入', '💵']]],
]);
const LIB_MAP = new Map([...CAT_LIBRARY, ...INCOME_LIBRARY].flatMap((g) => g.items).map((c) => [c.id, c]));
const DEFAULT_QUICK = ['meal', 'takeout', 'grocery', 'drink', 'shopping', 'daily', 'transport', 'car', 'fun', 'travel', 'bills', 'gift', 'cash', 'other'];
const DEFAULT_INCOME_QUICK = INCOME_LIBRARY.flatMap((g) => g.items).map((c) => c.id);
const FALLBACK_CAT = { id: 'other', name: '其他', icon: '🔖' };

const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const SYM = { CAD: '$', CNY: '¥' };
const COLOR = { me: '#3b7cf0', ta: '#ec5a96', out: '#ef7d3c', in: '#17a673', own: '#ef7d3c', shared: '#3b7cf0' };
const KIND_NAME = { out: '支出', in: '收入' };

/** 账本配色：双人账本的「我 / TA」，个人账本的「支出 / 收入」，在设置里换 */
const PALETTE = ['#3b7cf0', '#4f5bd5', '#7a5af5', '#ec5a96', '#e5484d', '#ef7d3c', '#e0a100', '#17a673', '#0e9fa0', '#8b6a4f', '#5b6478'];
const DEFAULT_COLORS = { me: '#3b7cf0', ta: '#ec5a96', out: '#ef7d3c', in: '#17a673' };
const COLOR_ROLES = [
  ['couple', '双人账本', [['me', null], ['ta', null]]],
  ['mine', '个人账本', [['out', '支出'], ['in', '收入']]],
];

function defaultState() {
  return {
    version: 4,
    settings: {
      names: { me: '我', ta: 'TA' },
      rate: DEFAULT_RATE,
      quickCats: [...DEFAULT_QUICK],
      incomeQuickCats: [...DEFAULT_INCOME_QUICK],
      customCats: [],
      syncMine: true,
      colors: { ...DEFAULT_COLORS },
    },
    records: [],
    recurring: [],
    mine: [],
    mineRecurring: [],
  };
}

const isPerson = (p) => p === 'me' || p === 'ta';
const isKind = (k) => k === 'out' || k === 'in';
const isMoney = (r) => Number.isInteger(r.amount) && r.amount > 0 && (r.currency === 'CAD' || r.currency === 'CNY');
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const isRuleBase = (r) => r && typeof r.id === 'string' && isMoney(r) && r.day >= 1 && r.day <= 31 && /^\d{4}-\d{2}$/.test(r.startMonth || '');

const validRecord = (r) => r && typeof r.id === 'string' && isMoney(r) && isDate(r.date) && isPerson(r.payer);
const validRule = (r) => isRuleBase(r) && isPerson(r.payer);
const validMine = (r) => r && typeof r.id === 'string' && isMoney(r) && isDate(r.date) && isKind(r.kind);
const validMineRule = (r) => isRuleBase(r) && isKind(r.kind);

const strList = (v, fallback) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [...fallback]);
const listOf = (v, valid) => (Array.isArray(v) ? v.filter(valid) : []);

/** 旧分类 id → 现在的 id（网费合并进了水电网） */
const CAT_ALIAS = { internet: 'bills' };
const unalias = (r) => (CAT_ALIAS[r?.category] ? { ...r, category: CAT_ALIAS[r.category] } : r);
const unaliasList = (v) => (Array.isArray(v) ? [...new Set(v.map((id) => CAT_ALIAS[id] || id))] : v);

function normalize(s) {
  const d = defaultState();
  const st = s?.settings || {};
  const rate = Number(st.rate);
  return {
    version: 4,
    settings: {
      names: { ...d.settings.names, ...(st.names || {}) },
      rate: Number.isFinite(rate) && rate > 0 ? rate : DEFAULT_RATE,
      quickCats: strList(unaliasList(st.quickCats), DEFAULT_QUICK),
      incomeQuickCats: strList(st.incomeQuickCats, DEFAULT_INCOME_QUICK),
      customCats: listOf(st.customCats, (c) => c && typeof c.id === 'string' && c.name),
      syncMine: st.syncMine !== false,
      colors: Object.fromEntries(Object.entries(DEFAULT_COLORS).map(([k, v]) => [k, /^#[0-9a-f]{6}$/i.test(st.colors?.[k] || '') ? st.colors[k] : v])),
    },
    records: listOf(s?.records, validRecord).map(unalias),
    recurring: listOf(s?.recurring, validRule).map(unalias),
    mine: listOf(s?.mine, validMine).map(unalias),
    mineRecurring: listOf(s?.mineRecurring, validMineRule).map(unalias),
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
const save = () => {
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
  pushWidget();
  markCloudDirty();
};

const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** 浅色底：主色和白色按 12% 混合 */
const soft = (h) => '#' + hexRgb(h).map((c) => Math.round(255 - (255 - c) * 0.12).toString(16).padStart(2, '0')).join('');

function applyTheme() {
  const c = state.settings.colors;
  const root = document.documentElement.style;
  for (const k of ['me', 'ta', 'out', 'in']) {
    COLOR[k] = c[k];
    root.setProperty(`--${k}`, c[k]);
    root.setProperty(`--${k}-soft`, soft(c[k]));
    root.setProperty(`--${k}-rgb`, hexRgb(c[k]).join(','));
  }
  COLOR.own = c.out;
  COLOR.shared = c.me;
}

/** 每个账本的记录和每月固定规则 */
const BOOK = {
  couple: { records: () => state.records, rules: () => state.recurring },
  mine: { records: () => state.mine, rules: () => state.mineRecurring },
};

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

/** 图表图例、提示里的系列名 */
function seriesName(key) {
  if (isPerson(key)) return nm(key);
  return { out: '支出', in: '收入', own: '自己记的', shared: '双人账本' }[key] || key;
}

/* 分类：支出（out）和收入（in）各有一套分类库、快捷栏 */
const libraryOf = (kind) => (kind === 'in' ? INCOME_LIBRARY : CAT_LIBRARY);
const quickOf = (kind) => (kind === 'in' ? state.settings.incomeQuickCats : state.settings.quickCats);
const customsOf = (kind) => state.settings.customCats.filter((c) => !c.hidden && (c.kind === 'in') === (kind === 'in'));
const catKindOf = (id) => (INCOME_LIBRARY.some((g) => g.items.some((c) => c.id === id)) || state.settings.customCats.some((c) => c.id === id && c.kind === 'in') ? 'in' : 'out');

function catOf(id) {
  return LIB_MAP.get(id) || state.settings.customCats.find((c) => c.id === id) || FALLBACK_CAT;
}

function money(cents, cur = 'CAD') {
  const s = (Math.abs(cents) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${cents < 0 ? '-' : ''}${SYM[cur]}${s}`;
}
const signed = (cents) => (cents > 0 ? '+' : '') + money(cents);

/** 整数金额（图表、标签用） */
function moneyShort(cents) {
  const d = cents / 100;
  if (d >= 10000) return `$${(d / 1000).toFixed(d >= 100000 ? 0 : 1)}K`;
  return `$${Math.round(d).toLocaleString('zh-CN')}`;
}

/** 记录换算成加币（分） */
const cad = (r) => (r.currency === 'CNY' ? Math.round(r.amount / state.settings.rate) : r.amount);

/** 取现只是记一下，不算钱；所有求和都跳过它 */
const isWithdraw = (r) => r.withdraw === true;
const counted = (r) => !r.deleted && !isWithdraw(r);

/** 两人占比里的分量：只给对方买的算两倍，一起用的算一倍（金额本身照实际算） */
const shareOf = (r) => cad(r) * (r.forOther ? 2 : 1);

/**
 * 保存时的标记。分类是取现 → 记为取现（不算钱）；
 * 只有一种例外：本来就是旧版本记的取现（当时算了支出），改金额日期也保持原样。
 * 现金付只对支出有意义，取现本身不用勾。
 * 只给对方（forOther）只在双人账本：付款人给另一个人买的，另一个人自己用。
 */
function recFlags(d, orig) {
  const legacy = orig && orig.category === 'cash' && !isWithdraw(orig);
  const withdraw = d.category === 'cash' && draftKind(d) === 'out' && !legacy;
  const cash = !!d.cash && d.category !== 'cash' && draftKind(d) === 'out';
  const forOther = !!d.forOther && d.book === 'couple' && d.category !== 'cash';
  return { withdraw, cash, forOther };
}

/** 去掉值为 false 的标记，记录里只留 withdraw / cash / forOther: true */
function withFlags(rec, flags) {
  for (const [k, v] of Object.entries(flags)) {
    if (v) rec[k] = true;
    else delete rec[k];
  }
  return rec;
}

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
 * 每月固定：补齐到今天为止该生成的记录（两个账本都补）
 * ------------------------------------------------------------------ */

function fillRules(book) {
  const records = BOOK[book].records();
  const t = today();
  const cur = thisMonth();
  const ids = new Set(records.map((r) => r.id));
  let added = 0;
  for (const rule of BOOK[book].rules()) {
    if (rule.deleted) continue;
    for (let m = rule.startMonth, guard = 0; m <= cur && guard < 240; m = monthShift(m, 1), guard++) {
      const date = `${m}-${pad(Math.min(rule.day, daysInMonth(m)))}`;
      if (date > t) break;
      const id = `rec-${rule.id}-${m}`;
      if (ids.has(id)) continue;
      const now = Date.now();
      records.push({
        id,
        recurringId: rule.id,
        date,
        amount: rule.amount,
        currency: rule.currency,
        ...(book === 'mine' ? { kind: rule.kind } : { payer: rule.payer }),
        category: rule.category,
        note: rule.note || '',
        ...(isWithdraw(rule) ? { withdraw: true } : {}),
        ...(rule.forOther ? { forOther: true } : {}),
        createdAt: now,
        updatedAt: now,
      });
      ids.add(id);
      added++;
    }
  }
  return added;
}

function runRecurring() {
  const added = fillRules('couple') + fillRules('mine');
  if (added) save();
  return added;
}

/* ------------------------------------------------------------------ *
 * 页面
 * ------------------------------------------------------------------ */

const PARENT = { stats: 'home', settings: 'home', cats: 'settings', recurring: 'settings' };
const ui = {
  page: 'home',
  book: localStorage.getItem(BOOK_KEY) === 'mine' ? 'mine' : 'couple',
  month: thisMonth(),
  filter: null,
  draft: null,
  picker: null, // 首页选月份的弹层：{ year }
  // 统计页自己的时间段，和首页月份无关
  stat: { unit: 'month', month: thisMonth(), year: today().slice(0, 4), kind: 'out', sel: null, openCat: null },
  catKind: 'out',
  ruleBook: 'couple',
};
const live = () => state.records.filter((r) => !r.deleted);
const inMonth = (r) => ui.month === 'all' || r.date.slice(0, 7) === ui.month;

/** 个人账本看到的全部记录：自己记的 + 双人账本里我付的（我取的现金也带过来，和双人一样不算钱） */
function mineView() {
  const own = state.mine.filter((r) => !r.deleted);
  if (!state.settings.syncMine) return own;
  const shared = state.records.filter((r) => !r.deleted && r.payer === 'me').map((r) => ({ ...r, kind: 'out', fromCouple: true }));
  return own.concat(shared);
}

function render() {
  renderTopbar();
  const pages = { home: renderHome, stats: renderStats, settings: renderSettings, cats: renderCats, recurring: renderRecurring };
  $('#view').innerHTML = pages[ui.page]();
  let bar = '';
  if (ui.page === 'home') {
    bar =
      ui.book === 'mine'
        ? `<button class="big-btn out" data-action="new" data-book="mine" data-who="out">记支出</button>
           <button class="big-btn in" data-action="new" data-book="mine" data-who="in">记收入</button>`
        : `<button class="big-btn me" data-action="new" data-book="couple" data-who="me">${nm('me')}付</button>
           <button class="big-btn ta" data-action="new" data-book="couple" data-who="ta">${nm('ta')}付</button>`;
  }
  $('#tabbar').innerHTML = bar;
  centerStrip('period-strip');
  if (ui.page === 'stats' && ui.stat.sel != null) applyBarSel();
}

function go(page) {
  if (page === 'recurring' && ui.page !== 'recurring') ui.ruleBook = ui.book;
  if (page === 'cats' && ui.page !== 'cats') ui.catKind = 'out';
  ui.page = page;
  render();
  window.scrollTo(0, 0);
}

/** 首页顶部的月份：点一下弹出选月份 */
function monthTitle() {
  const label = ui.month === 'all' ? '全部记录' : monthLabel(ui.month);
  return `<button class="month-label" data-action="picker">${label}${ICON_DOWN}</button>`;
}

/* 选月份弹层：上面一排年份，下面 12 个月，每格写着那个月花了多少，颜色越深花得越多 */
function pickerHtml() {
  const recs = (ui.book === 'mine' ? mineView().filter((r) => r.kind === 'out') : live()).filter(counted);
  const first = firstMonthOf(bookRecs()).slice(0, 4);
  const y = ui.picker.year;
  const sums = Array(12).fill(0);
  for (const r of recs) if (r.date.startsWith(y)) sums[Number(r.date.slice(5, 7)) - 1] += cad(r);
  const max = Math.max(1, ...sums);
  const rgb = hexRgb(ui.book === 'mine' ? COLOR.out : COLOR.me).join(',');
  let years = '';
  for (let i = Number(first); i <= Number(thisYear()); i++) {
    years += `<button class="pill wide ${String(i) === y ? 'on' : ''}" data-action="pick-year" data-v="${i}"><small>${String(i) === thisYear() ? '今年' : '&nbsp;'}</small><b>${i}</b><em>年</em></button>`;
  }
  let cells = '';
  for (let i = 0; i < 12; i++) {
    const m = `${y}-${pad(i + 1)}`;
    const future = m > thisMonth();
    const bg = sums[i] ? `background:rgba(${rgb},${(0.08 + 0.3 * (sums[i] / max)).toFixed(2)})` : '';
    cells += `<button class="mcell ${m === ui.month ? 'on' : ''} ${m === thisMonth() ? 'now' : ''}" data-action="pick-month" data-v="${m}" ${future ? 'disabled' : ''} style="${bg}">
      <b>${i + 1}月</b><small>${sums[i] ? moneyShort(sums[i]) : future ? '' : '—'}</small></button>`;
  }
  return `<div class="sheet-head"><span class="sheet-title">选择月份</span><button class="icon-btn" data-action="close" aria-label="关闭">✕</button></div>
    <div class="sheet-body">
      <div class="strip year-strip" id="year-strip">${years}</div>
      <div class="month-grid">${cells}</div>
    </div>
    <div class="sheet-actions">
      <button class="secondary" data-action="pick-month" data-v="all">全部记录</button>
      <button class="primary" data-action="pick-month" data-v="${thisMonth()}">回到本月</button>
    </div>`;
}

function bookSwitch() {
  return `<div class="book-switch">${[
    ['mine', '个人'],
    ['couple', '双人'],
  ]
    .map(([b, label]) => `<button class="${ui.book === b ? 'on ' + b : ''}" data-action="book" data-b="${b}">${label}</button>`)
    .join('')}</div>`;
}

function renderTopbar() {
  const bar = $('#topbar');
  const back = `<button class="icon-btn" data-action="back" aria-label="返回">${ICON_BACK}</button>`;
  const blank = `<span class="icon-btn ghost-slot"></span>`;
  const titles = { stats: '统计', settings: '设置', cats: '快捷分类', recurring: '每月固定' };
  if (ui.page === 'home') {
    bar.innerHTML = `<button class="icon-btn" data-action="go" data-page="stats" aria-label="统计">${ICON_CHART}</button>${monthTitle()}<button class="icon-btn" data-action="go" data-page="settings" aria-label="设置">${ICON_GEAR}${upd.status === 'available' ? '<i class="dot"></i>' : ''}</button>`;
  } else {
    bar.innerHTML = `${back}<div class="topbar-title">${titles[ui.page]}</div>${blank}`;
  }
}

const ICON_DOWN = `<svg class="caret" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>`;
const ICON_BACK = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>`;
const ICON_CHART = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/></svg>`;
const ICON_GEAR = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>`;

/* ---------- 首页 ---------- */

const byNewest = (a, b) => (a.date === b.date ? (b.createdAt || 0) - (a.createdAt || 0) : a.date < b.date ? 1 : -1);

function dayGroups(rows) {
  const groups = [];
  for (const r of rows.sort(byNewest)) {
    const g = groups[groups.length - 1];
    if (g && g.date === r.date) g.items.push(r);
    else groups.push({ date: r.date, items: [r] });
  }
  return groups;
}

/** 列表翻到底：继续往前看上个月 */
function moreMonth() {
  if (ui.month === 'all') return '';
  const prev = monthShift(ui.month, -1);
  if (prev < firstMonthOf(bookRecs())) return '';
  return `<button class="more-month" data-action="month" data-delta="-1">继续看 ${monthLabel(prev)} ›</button>`;
}

function renderHome() {
  return bookSwitch() + (ui.book === 'mine' ? renderMineHome() : renderCoupleHome());
}

/**
 * 差额，三行：本月、上月累计（上月 + 本月）、全部累计（到本月为止）。
 * 金额是要扯平还差多少：一起用的两人各一半，只给对方的全算对方的。
 *   我付一起用的 S：我多出 S/2；我付只给 TA 的 X：我多出 X。TA 付的反过来。
 *   也就是（我的付出分量 − TA 的付出分量）÷ 2，分量和首页百分比是同一个（shareOf）。
 * 每行一条从中线往外长的条：我多出往左（我的颜色），TA 多出往右。
 * 长度 = 差额 ÷ 全是一个人付时的差额：两人付出一样长度是 0，全是一个人付的才顶到头。
 */
/** 这几个月里要扯平我还多出多少（负数是 TA 多出）；from 为空就从头算 */
function gapOf(from, to) {
  return spanOf(from, to)[0];
}

/** [差额, 差额最多能到多少（全是一个人付的时候）] */
function spanOf(from, to) {
  let d = 0;
  let t = 0;
  for (const r of state.records) {
    if (!counted(r)) continue;
    const m = r.date.slice(0, 7);
    if ((!from || m >= from) && m <= to) {
      d += r.payer === 'me' ? shareOf(r) : -shareOf(r);
      t += shareOf(r);
    }
  }
  return [Math.sign(d) * Math.round(Math.abs(d) / 2), t / 2];
}

function gapHtml() {
  const recs = live();
  const end = ui.month === 'all' ? '9999-12' : ui.month;
  const prev = monthShift(end, -1);
  const rows =
    ui.month === 'all'
      ? [['全部累计', ...spanOf(null, end)]]
      : [
          ['本月', ...spanOf(end, end)],
          ['上月累计', ...spanOf(prev, end)],
          ['全部累计', ...spanOf(null, end)],
        ];
  if (rows.every(([, g]) => !g) && !recs.length) return '';
  return `<div class="gaps">${rows
    .map(([label, g, total]) => {
      const who = g > 0 ? 'me' : 'ta';
      const w = total ? (Math.abs(g) / total) * 50 : 0;
      return `<div class="gap-row">
        <span class="gap-label">${label}</span>
        <span class="gap-track"><i class="${who}" style="${g > 0 ? 'right' : 'left'}:50%;width:${g ? Math.max(1.5, w) : 0}%"></i></span>
        <span class="gap-amt ${g ? who : ''}">${money(Math.abs(g))}</span>
      </div>`;
    })
    .join('')}</div>`;
}

function renderCoupleHome() {
  const recs = live().filter(inMonth);
  // 金额照实际付的算；百分比和比例条是付出占比，只给对方买的算两倍
  const paid = { me: 0, ta: 0 };
  const share = { me: 0, ta: 0 };
  for (const r of recs) {
    if (!counted(r)) continue;
    paid[r.payer] += cad(r);
    share[r.payer] += shareOf(r);
  }
  const total = paid.me + paid.ta;
  const pm = total ? (share.me / (share.me + share.ta)) * 100 : 50;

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
      ${gapHtml()}
    </section>`;

  const rows = recs.filter((r) => !ui.filter || r.payer === ui.filter);
  if (!rows.length) return summary + `<div class="empty">${live().length ? '这段时间没有记录' : '还没有记录'}</div>` + moreMonth();

  const filterBar = ui.filter
    ? `<div class="filter-bar">只看 <b class="${ui.filter}">${nm(ui.filter)}</b> 付的 <button data-action="filter" data-p="${ui.filter}">显示全部</button></div>`
    : '';

  return (
    summary +
    filterBar +
    dayGroups(rows)
      .map(
        (g) => `<div class="day">
        <div class="day-head"><span>${dayLabel(g.date)}</span><span>${money(g.items.reduce((a, r) => a + (counted(r) ? cad(r) : 0), 0))}</span></div>
        <div class="card list-card">${g.items.map(renderRow).join('')}</div>
      </div>`
      )
      .join('') +
    moreMonth()
  );
}

function renderMineHome() {
  const all = mineView();
  const recs = all.filter(inMonth);
  const sum = { out: 0, in: 0 };
  const cnt = { out: 0, in: 0 };
  let shared = 0;
  for (const r of recs) {
    if (!counted(r)) continue;
    sum[r.kind] += cad(r);
    cnt[r.kind]++;
    if (r.fromCouple) shared += cad(r);
  }
  const net = sum.in - sum.out;
  const both = sum.out + sum.in;
  const po = both ? (sum.out / both) * 100 : 50;

  const side = (k) => `
    <button class="side ${k} ${ui.filter === k ? 'on' : ''} ${ui.filter && ui.filter !== k ? 'dim' : ''}" data-action="filter" data-p="${k}">
      <span class="side-name">${KIND_NAME[k]}</span>
      <span class="side-amt">${money(sum[k])}</span>
      <span class="side-pct">${k === 'out' && shared ? `含双人 ${money(shared)}` : cnt[k] ? `${cnt[k]} 笔` : '—'}</span>
    </button>`;

  const summary = `
    <section class="card summary">
      <div class="total"><span>${ui.month === 'all' ? '结余' : '这个月结余'}</span><b class="${net > 0 ? 'pos' : net < 0 ? 'neg' : ''}">${signed(net)}</b></div>
      <div class="sides">${side('out')}${side('in')}</div>
      <div class="bar"><i class="out" style="width:${po}%"></i><i class="in" style="width:${100 - po}%"></i></div>
    </section>`;

  const rows = recs.filter((r) => !ui.filter || r.kind === ui.filter);
  if (!rows.length) return summary + `<div class="empty">${all.length ? '这段时间没有记录' : '还没有记录'}</div>` + moreMonth();

  const filterBar = ui.filter
    ? `<div class="filter-bar">只看 <b class="${ui.filter}">${KIND_NAME[ui.filter]}</b> <button data-action="filter" data-p="${ui.filter}">显示全部</button></div>`
    : '';

  const dayTotal = (items) => {
    let o = 0;
    let i = 0;
    for (const r of items) if (counted(r)) r.kind === 'in' ? (i += cad(r)) : (o += cad(r));
    return [i ? `<em class="in">+${money(i)}</em>` : '', o || !i ? money(o) : ''].filter(Boolean).join(' · ');
  };

  return (
    summary +
    filterBar +
    dayGroups(rows)
      .map(
        (g) => `<div class="day">
        <div class="day-head"><span>${dayLabel(g.date)}</span><span>${dayTotal(g.items)}</span></div>
        <div class="card list-card">${g.items.map(renderRow).join('')}</div>
      </div>`
      )
      .join('') +
    moreMonth()
  );
}

function amtHtml(r) {
  const plus = r.kind === 'in' ? '+' : '';
  const cls = r.kind === 'in' ? 'row-amt in' : 'row-amt';
  return r.currency === 'CNY'
    ? `<span class="${cls}">${plus}${money(r.amount, 'CNY')}<small>≈ ${money(cad(r))}</small></span>`
    : `<span class="${cls}">${plus}${money(r.amount)}</span>`;
}

/** 明细一行。个人账本里来自双人账本的记录打上「双人」标签，点开编辑的是双人账本那条 */
function renderRow(r) {
  const c = catOf(r.category);
  const note = r.note ? `<span class="note">${esc(r.note)}</span>` : '';
  const inMine = ui.book === 'mine';
  const book = inMine && !r.fromCouple ? 'mine' : 'couple';
  const tag = inMine ? (r.fromCouple ? '<span class="who-dot shared">双人</span>' : '') : `<span class="who-dot ${r.payer}">${nm(r.payer)}</span>`;
  const subs = [r.recurringId && '每月固定', r.cash && '💵 现金', r.forOther && isPerson(r.payer) && `只给${nm(otherOf(r.payer))}`].filter(Boolean);
  return `<button class="row ${isWithdraw(r) ? 'withdraw' : ''}" data-action="edit" data-book="${book}" data-id="${esc(r.id)}">
    <span class="row-icon">${c.icon}</span>
    <span class="row-main"><span class="row-title">${esc(c.name)}${note}</span>${subs.length ? `<span class="row-sub">${subs.join(' · ')}</span>` : ''}</span>
    ${tag}
    ${amtHtml(r)}
  </button>`;
}

/* ---------- 统计 ----------
 *
 * 和首页的月份无关，有自己的时间段：
 *   [月 | 年] 切换 → 下面一排可以左右滑的月份 / 年份，点一下选中
 *   柱状图：按月看是每天一根柱子，按年看是每月一根柱子；虚线是日均 / 月均
 *   在图上按住左右滑，顶部数字变成那一天 / 那个月的金额（触屏友好，不用小按钮）
 *   分类排行：点一个分类展开这段时间里的明细
 */

function niceMax(v) {
  if (v <= 0) return 10000;
  const e = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * e >= v) return m * e;
  return 10 * e;
}

const legend = (keys) => `<div class="legend">${keys.map((k) => `<span><i style="background:${COLOR[k]}"></i>${seriesName(k)}</span>`).join('')}</div>`;

const thisYear = () => today().slice(0, 4);
const firstMonthOf = (recs) => recs.reduce((m, r) => (r.date.slice(0, 7) < m ? r.date.slice(0, 7) : m), thisMonth());
/** 当前账本的全部记录（个人账本含收入），用来决定时间段能往前翻到哪 */
const bookRecs = () => (ui.book === 'mine' ? mineView() : live());

let statData = null; // 最近一次统计页的计算结果，图表选中时用

function periodStrip() {
  const s = ui.stat;
  const recs = bookRecs();
  const first = firstMonthOf(recs);
  const has = new Set(recs.map((r) => r.date.slice(0, 7)));
  const hasYear = new Set(recs.map((r) => r.date.slice(0, 4)));
  let pills = '';
  if (s.unit === 'year') {
    for (let y = Number(first.slice(0, 4)); y <= Number(thisYear()); y++) {
      pills += `<button class="pill wide ${String(y) === s.year ? 'on' : ''} ${hasYear.has(String(y)) ? '' : 'none'}" data-action="stat-period" data-v="${y}"><small>${String(y) === thisYear() ? '今年' : '&nbsp;'}</small><b>${y}</b><em>年</em></button>`;
    }
  } else {
    for (let m = first; m <= thisMonth(); m = monthShift(m, 1)) {
      const mo = Number(m.slice(5));
      const top = m === thisMonth() ? '本月' : mo === 1 || m === first ? m.slice(0, 4) : '&nbsp;';
      pills += `<button class="pill ${m === s.month ? 'on' : ''} ${has.has(m) ? '' : 'none'}" data-action="stat-period" data-v="${m}"><small>${top}</small><b>${mo}</b><em>月</em></button>`;
    }
  }
  return `<div class="strip period-strip" id="period-strip">${pills}</div>`;
}

/** 当前时间段切成柱子：按月每天一根，按年每月一根 */
function statBuckets() {
  const s = ui.stat;
  if (s.unit === 'year') {
    const y = s.year;
    const elapsed = y < thisYear() ? 12 : y === thisYear() ? new Date().getMonth() + 1 : 0;
    const ongoing = y === thisYear();
    return {
      n: 12,
      elapsed,
      unitName: '月均',
      title: `${y}年`,
      // 今年还没过完：和去年同期（1 月到这个月）比
      prevName: ongoing ? '去年同期' : '去年',
      inPeriod: (r) => r.date.startsWith(y),
      inPrev: (r) => r.date.startsWith(String(Number(y) - 1)) && (!ongoing || Number(r.date.slice(5, 7)) <= elapsed),
      idx: (r) => Number(r.date.slice(5, 7)) - 1,
      label: (i) => `${y}年${i + 1}月`,
      tick: (i) => (i % 2 === 0 ? `${i + 1}月` : ''),
    };
  }
  const m = s.month;
  const dim = daysInMonth(m);
  const elapsed = m < thisMonth() ? dim : m === thisMonth() ? new Date().getDate() : 0;
  const prev = monthShift(m, -1);
  const ongoing = m === thisMonth();
  return {
    n: dim,
    elapsed,
    unitName: '日均',
    title: monthLabel(m),
    // 本月还没过完：和上月同期（1 号到今天这个日子）比
    prevName: ongoing ? '上月同期' : '上月',
    inPeriod: (r) => r.date.startsWith(m),
    inPrev: (r) => r.date.startsWith(prev) && (!ongoing || Number(r.date.slice(8)) <= elapsed),
    idx: (r) => Number(r.date.slice(8)) - 1,
    label: (i) => dayLabel(`${m}-${pad(i + 1)}`).replace(/^.* · /, ''),
    tick: (i) => ([0, 7, 14, 21, 28].includes(i) ? `${i + 1}日` : ''),
  };
}

function barChart(vals, keys, b, avg) {
  const W = 340, H = 168, L = 40, R = 6, T = 10, B = 22;
  const pw = W - L - R, ph = H - T - B;
  const totals = vals.map((v) => keys.reduce((a, k) => a + v[k], 0));
  const max = niceMax(Math.max(1, ...totals));
  const slot = pw / b.n;
  const bw = Math.max(3, slot * 0.64);
  const y = (v) => T + ph - (v / max) * ph;

  let g = '';
  for (const f of [0, 0.5, 1]) {
    const yy = y(max * f);
    g += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" class="grid"/><text x="${L - 6}" y="${yy + 4}" class="axis" text-anchor="end">${moneyShort(max * f)}</text>`;
  }
  for (let i = 0; i < b.n; i++) {
    const x = L + i * slot + (slot - bw) / 2;
    let base = T + ph;
    let rects = '';
    for (const k of keys) {
      const v = vals[i][k];
      if (!v) continue;
      const h = Math.max(1.5, (v / max) * ph);
      base -= h;
      rects += `<rect x="${x.toFixed(1)}" y="${base.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(2.5, bw / 3).toFixed(1)}" fill="${COLOR[k]}"/>`;
    }
    if (i >= b.elapsed) rects = `<rect x="${x.toFixed(1)}" y="${T + ph - 1.5}" width="${bw.toFixed(1)}" height="1.5" class="future"/>`;
    const t = b.tick(i);
    const tx = L + i * slot + slot / 2;
    g += `<g class="bar-g" data-i="${i}">${rects}</g>${t ? `<text x="${tx.toFixed(1)}" y="${H - 6}" class="axis" text-anchor="middle">${t}</text>` : ''}`;
  }
  if (avg > 0) {
    const ay = y(avg);
    g += `<line x1="${L}" x2="${W - R}" y1="${ay}" y2="${ay}" class="avg"/><text x="${W - R}" y="${ay - 4}" class="axis avg-t" text-anchor="end">${b.unitName}</text>`;
  }
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" data-bars="1" data-l="${L}" data-pw="${pw}" data-w="${W}" data-n="${b.n}">${g}<rect x="${L}" y="0" width="${pw}" height="${H}" fill="transparent"/></svg></div>`;
}

function trendHtml(diff, prev, prevName, kind) {
  if (!prev) return '';
  const pct = Math.round((diff / prev) * 100);
  if (!pct) return `比${prevName}持平`;
  const good = kind === 'in' ? pct > 0 : pct < 0;
  return `比${prevName} <b class="${good ? 'good' : 'bad'}">${pct > 0 ? '↑' : '↓'}${Math.abs(pct)}%</b>`;
}

/** 图表上面的大数字：没选中时是整段时间的合计，选中柱子时是那一天 / 那个月 */
function statHeadHtml() {
  const d = statData;
  const s = ui.stat;
  const mine = ui.book === 'mine';
  const kindName = mine ? KIND_NAME[s.kind] : '支出';
  const split = (v) =>
    `<div class="sh-split">${d.keys
      .map((k) => `<span><i style="background:${COLOR[k]}"></i>${seriesName(k)} ${money(v[k])}</span>`)
      .join('')}</div>`;

  if (s.sel != null) {
    const i = s.sel;
    const v = d.vals[i];
    const drill = s.unit === 'year' && d.counts[i] ? `<button class="sh-drill" data-action="drill" data-i="${i}">看这个月 ›</button>` : '';
    return `<div class="sh-label">${d.b.label(i)} · ${kindName}</div>
      <div class="sh-value">${money(d.totals[i])}</div>
      <div class="sh-sub">${d.counts[i] ? `${d.counts[i]} 笔` : '没有记录'}${drill}</div>
      ${!mine ? split(v) : ''}`;
  }
  const avgTxt = d.b.elapsed ? `${d.b.unitName} ${money(Math.round(d.avg))}` : '';
  const trend = trendHtml(d.total - d.prevTotal, d.prevTotal, d.b.prevName, mine ? s.kind : 'out');
  const sub = [avgTxt, trend].filter(Boolean).join(' · ');
  const balance = mine
    ? `<div class="sh-split"><span>收入 <b class="in">${money(d.both.in)}</b></span><span>支出 <b>${money(d.both.out)}</b></span><span>结余 <b class="${d.both.in - d.both.out < 0 ? 'neg' : ''}">${signed(d.both.in - d.both.out)}</b></span></div>`
    : split(d.sum);
  return `<div class="sh-label">${d.b.title}${kindName}</div>
    <div class="sh-value">${money(d.total)}</div>
    <div class="sh-sub">${sub || '&nbsp;'}</div>
    ${balance}`;
}

/**
 * 折线图（按年看：每个月一个点）。和柱状图共用触摸选中：横向位置对应同样的格子。
 * 只有一条线时下面铺一层淡色，看起来更清楚。
 */
let lineGeo = null;
function lineChart(vals, keys, b, avg) {
  const W = 340, H = 168, L = 40, R = 6, T = 14, B = 22;
  const pw = W - L - R, ph = H - T - B;
  const slot = pw / b.n;
  const shown = (i) => i < b.elapsed;
  const max = niceMax(Math.max(1, ...vals.flatMap((v, i) => (shown(i) ? keys.map((k) => v[k]) : []))));
  const x = (i) => L + (i + 0.5) * slot;
  const y = (v) => T + ph - (v / max) * ph;
  lineGeo = { x, y, T, ph, vals, keys, shown };

  let g = '<defs>' + keys.map((k) => `<linearGradient id="fill-${k}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${COLOR[k]}" stop-opacity="${keys.length > 1 ? 0.12 : 0.22}"/><stop offset="1" stop-color="${COLOR[k]}" stop-opacity="0"/></linearGradient>`).join('') + '</defs>';
  for (const f of [0, 0.5, 1]) {
    const yy = y(max * f);
    g += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" class="grid"/><text x="${L - 6}" y="${yy + 4}" class="axis" text-anchor="end">${moneyShort(max * f)}</text>`;
  }
  for (let i = 0; i < b.n; i++) {
    const t = b.tick(i);
    if (t) g += `<text x="${x(i).toFixed(1)}" y="${H - 6}" class="axis" text-anchor="middle">${t}</text>`;
  }
  if (avg > 0) {
    const ay = y(avg);
    g += `<line x1="${L}" x2="${W - R}" y1="${ay}" y2="${ay}" class="avg"/><text x="${W - R}" y="${ay - 4}" class="axis avg-t" text-anchor="end">${b.unitName}</text>`;
  }
  const idx = vals.map((_, i) => i).filter(shown);
  for (const k of keys) {
    if (!idx.length) break;
    const pts = idx.map((i) => [x(i), y(vals[i][k])]);
    const line = pts.map((pt, j) => (j ? 'L' : 'M') + pt[0].toFixed(1) + ' ' + pt[1].toFixed(1)).join('');
    g += `<path d="${line}L${pts[pts.length - 1][0].toFixed(1)} ${T + ph}L${pts[0][0].toFixed(1)} ${T + ph}Z" fill="url(#fill-${k})"/>`;
    g += `<path d="${line}" class="line" stroke="${COLOR[k]}"/>`;
    g += pts.map((pt) => `<circle cx="${pt[0].toFixed(1)}" cy="${pt[1].toFixed(1)}" r="2.6" fill="${COLOR[k]}" class="pt"/>`).join('');
  }
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" data-bars="1" data-mode="line" data-l="${L}" data-pw="${pw}" data-w="${W}" data-n="${b.n}">${g}<g class="cursor"></g><rect x="${L}" y="0" width="${pw}" height="${H}" fill="transparent"/></svg></div>`;
}

function applyBarSel() {
  const svg = document.querySelector('svg[data-bars]');
  const sel = ui.stat.sel;
  if (svg && svg.dataset.mode === 'line') {
    const g = lineGeo;
    svg.querySelector('.cursor').innerHTML =
      sel == null
        ? ''
        : `<line x1="${g.x(sel)}" x2="${g.x(sel)}" y1="${g.T}" y2="${g.T + g.ph}" class="crosshair"/>` +
          (g.shown(sel) ? g.keys.map((k) => `<circle cx="${g.x(sel)}" cy="${g.y(g.vals[sel][k])}" r="5" fill="${COLOR[k]}" class="dot"/>`).join('') : '');
  } else if (svg) {
    svg.classList.toggle('has-sel', sel != null);
    svg.querySelectorAll('.bar-g').forEach((g) => g.classList.toggle('sel', Number(g.dataset.i) === sel));
  }
  const head = $('#stat-head');
  if (head) head.innerHTML = statHeadHtml();
}

function barIndexAt(svg, clientX) {
  const rect = svg.getBoundingClientRect();
  const sx = ((clientX - rect.left) / rect.width) * Number(svg.dataset.w);
  const n = Number(svg.dataset.n);
  const i = Math.floor(((sx - Number(svg.dataset.l)) / Number(svg.dataset.pw)) * n);
  return Math.max(0, Math.min(n - 1, i));
}

function renderStats() {
  const s = ui.stat;
  const mine = ui.book === 'mine';
  // 时间段不能早于这个账本的第一条记录
  const first = firstMonthOf(bookRecs());
  if (s.month < first) s.month = first;
  if (s.year < first.slice(0, 4)) s.year = first.slice(0, 4);

  const all = bookRecs().filter(counted);
  const recs = mine ? all.filter((r) => r.kind === s.kind) : all;
  const keys = mine ? [s.kind] : ['me', 'ta'];
  const keyOf = mine ? (r) => r.kind : (r) => r.payer;
  const b = statBuckets();
  const zero = () => Object.fromEntries(keys.map((k) => [k, 0]));
  const vals = Array.from({ length: b.n }, zero);
  const counts = Array(b.n).fill(0);
  const sum = zero();
  let total = 0;
  let prevTotal = 0;
  const period = [];
  for (const r of recs) {
    if (b.inPrev(r)) prevTotal += cad(r);
    if (!b.inPeriod(r)) continue;
    const i = b.idx(r);
    vals[i][keyOf(r)] += cad(r);
    counts[i]++;
    sum[keyOf(r)] += cad(r);
    total += cad(r);
    period.push(r);
  }
  const both = { out: 0, in: 0 };
  if (mine) for (const r of all) if (b.inPeriod(r)) both[r.kind] += cad(r);
  const avg = b.elapsed ? total / b.elapsed : 0;
  if (s.sel != null && s.sel >= b.n) s.sel = null;
  statData = { vals, counts, keys, b, sum, total, prevTotal, avg, both, totals: vals.map((v) => keys.reduce((a, k) => a + v[k], 0)) };

  // 分类排行
  const catKeys = mine ? [s.kind] : ['me', 'ta'];
  const catKeyOf = mine ? (r) => r.kind : (r) => r.payer;
  const cats = new Map();
  for (const r of period) {
    const c = cats.get(r.category) || { ...Object.fromEntries(catKeys.map((k) => [k, 0])), n: 0, list: [] };
    c[catKeyOf(r)] += cad(r);
    c.n++;
    c.list.push(r);
    cats.set(r.category, c);
  }
  const catRows = [...cats.entries()].map(([id, v]) => ({ id, c: catOf(id), ...v, t: catKeys.reduce((a, k) => a + v[k], 0) })).sort((a, b2) => b2.t - a.t);
  const cmax = Math.max(1, ...catRows.map((r) => r.t));
  const catHtml = catRows.length
    ? catRows
        .map((r) => {
          const parts = catKeys.filter((k) => r[k]);
          const sub = parts.length > 1 ? parts.map((k) => `${seriesName(k)} ${money(r[k])}`).join(' · ') : `${r.n} 笔`;
          const open = s.openCat === r.id;
          return `<button class="crow ${open ? 'open' : ''}" data-action="open-cat" data-id="${esc(r.id)}">
            <span class="row-icon">${r.c.icon}</span>
            <span class="crow-main">
              <span class="crow-top"><span>${esc(r.c.name)}<em>${total ? ((r.t / total) * 100).toFixed(r.t / total < 0.1 ? 1 : 0) : 0}%</em></span><b>${money(r.t)}</b></span>
              <span class="cbar-track" style="width:${Math.max(2, (r.t / cmax) * 100)}%">${parts.map((k) => `<i style="flex:${r[k]};background:${COLOR[k]}"></i>`).join('')}</span>
              <span class="cbar-sub">${sub}<span class="chev">${open ? '收起' : '明细'}</span></span>
            </span>
          </button>
          ${open ? `<div class="crow-list">${r.list.sort((a, b2) => cad(b2) - cad(a) || byNewest(a, b2)).map(renderRow).join('')}</div>` : ''}`;
        })
        .join('')
    : `<div class="empty small">这段时间没有${mine ? KIND_NAME[s.kind] : '记录'}</div>`;
  const catLegend = catKeys.length > 1 && catRows.some((r) => catKeys.filter((k) => r[k]).length > 1) ? legend(catKeys) : '';

  return `${bookSwitch()}
    ${seg('stat-unit', [['month', '按月'], ['year', '按年']], s.unit, 'page-seg')}
    ${periodStrip()}
    <section class="card stat-card">
      ${mine ? `<div class="mini-seg stat-kind">${['out', 'in'].map((k) => `<button class="${s.kind === k ? 'on' : ''}" data-action="stat-kind" data-v="${k}">${KIND_NAME[k]}</button>`).join('')}</div>` : ''}
      <div class="stat-head" id="stat-head">${statHeadHtml()}</div>
      ${s.unit === 'year' ? lineChart(vals, keys, b, avg) : barChart(vals, keys, b, avg)}
    </section>
    <section class="card"><div class="card-title">分类排行 <span class="muted">${period.length} 笔</span></div>
      ${catLegend}
      ${catHtml}
    </section>`;
}

/* ---------- 设置 ---------- */

function renderSettings() {
  const n = state.settings.names;
  const rules = state.recurring.filter((r) => !r.deleted).length + state.mineRecurring.filter((r) => !r.deleted).length;
  const total = live().length + state.mine.filter((r) => !r.deleted).length;
  return `
    <section class="card">
      <div class="card-title">称呼</div>
      <label class="field-row"><span>我</span><input data-setting="name-me" maxlength="6" value="${esc(n.me)}" placeholder="我" /></label>
      <label class="field-row"><span>对方</span><input data-setting="name-ta" maxlength="6" value="${esc(n.ta)}" placeholder="TA" /></label>
    </section>
    <section class="card link-card">
      <button class="link-row" data-action="go" data-page="cats"><span>快捷分类</span><em>${state.settings.quickCats.length + state.settings.incomeQuickCats.length} 个</em>›</button>
      <button class="link-row" data-action="go" data-page="recurring"><span>每月固定</span><em>${rules ? rules + ' 项' : '未设置'}</em>›</button>
    </section>
    <section class="card">
      <label class="switch-row">
        <span>双人账本里「${nm('me')}付」的，自动算进个人账本</span>
        <input type="checkbox" data-setting="sync-mine" ${state.settings.syncMine ? 'checked' : ''} /><i></i>
      </label>
    </section>
    <section class="card">
      <div class="card-title">主题色</div>
      ${COLOR_ROLES.map(
        ([, title, roles]) => `<div class="color-group"><div class="lib-title">${title}</div>${roles
          .map(
            ([k, label]) => `<div class="color-row"><span class="color-name" style="color:${COLOR[k]}">${label || esc(state.settings.names[k])}</span><div class="swatches">${PALETTE.map(
              (c) => `<button class="swatch ${c === state.settings.colors[k] ? 'on' : ''}" style="--c:${c}" data-action="color" data-k="${k}" data-v="${c}"></button>`
            ).join('')}</div></div>`
          )
          .join('')}</div>`
      ).join('')}
    </section>
    <section class="card">
      <div class="card-title">汇率</div>
      <label class="field-row"><span>1 加币 =</span><input data-setting="rate" inputmode="decimal" value="${state.settings.rate}" /><em>人民币</em></label>
    </section>
    <section class="card">
      <div class="card-title">备份 <span class="muted">共 ${total} 条</span></div>
      <div class="btn-row">
        <button class="secondary" data-action="export">导出备份</button>
        <button class="secondary" data-action="import">导入备份</button>
      </div>
    </section>
    ${cloudCard()}
    ${updateCard()}
    <button class="text-danger" data-action="wipe">清空所有数据</button>
    <div class="version">记账 v${APP_VERSION}</div>`;
}

function seg(action, options, value, cls = '') {
  return `<div class="seg ${cls}">${options.map(([v, label]) => `<button class="${v === value ? 'on' : ''}" data-action="${action}" data-v="${v}">${label}</button>`).join('')}</div>`;
}

function renderCats() {
  const kind = ui.catKind;
  const quick = quickOf(kind);
  const customs = customsOf(kind);
  const chip = (c) =>
    `<button class="cat-chip ${quick.includes(c.id) ? 'on' : ''}" data-action="toggle-quick" data-id="${esc(c.id)}">${c.icon} ${esc(c.name)}${
      c.id.startsWith('c-') ? `<span class="chip-x" data-action="del-custom" data-id="${esc(c.id)}" aria-label="删除">×</span>` : ''
    }</button>`;
  const groups = [...libraryOf(kind), ...(customs.length ? [{ group: '自定义', items: customs, custom: true }] : [])];
  return `
    ${seg('cat-kind', [['out', '支出分类'], ['in', '收入分类']], kind, 'page-seg')}
    <section class="card">
      <div class="card-title">快捷栏</div>
      <div class="quick-preview">${
        quick.length ? quick.map((id) => `<span data-qid="${esc(id)}">${catOf(id).icon}<small>${esc(catOf(id).name)}</small></span>`).join('') : '<em>还没有选，点下面的分类加入</em>'
      }</div>
    </section>
    <section class="card">
      <div class="card-title">分类库</div>
      ${groups
        .map(
          (g) => `<div class="lib-group"><div class="lib-title">${g.group}</div><div class="lib-items">${g.items
            .map(chip)
            .join('')}</div></div>`
        )
        .join('')}
    </section>
    <section class="card">
      <div class="card-title">添加自定义${KIND_NAME[kind]}分类</div>
      <div class="custom-add">
        <input id="cc-icon" class="cc-icon" maxlength="8" placeholder="😀" />
        <input id="cc-name" class="cc-name" maxlength="6" placeholder="${kind === 'in' ? '名称，比如：房租收入' : '名称，比如：猫粮'}" />
        <button class="primary small" data-action="add-custom">添加</button>
      </div>
    </section>`;
}

function renderRecurring() {
  const book = ui.ruleBook;
  const rules = BOOK[book].rules().filter((r) => !r.deleted);
  const list = rules.length
    ? `<section class="card list-card">${rules
        .map((r) => {
          const c = catOf(r.category);
          const tag = book === 'couple' ? `<span class="who-dot ${r.payer}">${nm(r.payer)}</span>` : '';
          return `<button class="row" data-action="edit-rule" data-book="${book}" data-id="${esc(r.id)}">
            <span class="row-icon">${c.icon}</span>
            <span class="row-main"><span class="row-title">${esc(r.note || c.name)}</span><span class="row-sub">每月 ${r.day} 号</span></span>
            ${tag}
            <span class="row-amt ${r.kind === 'in' ? 'in' : ''}">${r.kind === 'in' ? '+' : ''}${money(r.amount, r.currency)}</span>
          </button>`;
        })
        .join('')}</section>`
    : `<div class="empty">还没有每月固定${book === 'mine' ? '收支' : '支出'}</div>`;
  return `${seg('rule-book', [['mine', '个人账本'], ['couple', '双人账本']], book, 'page-seg')}
    ${list}
    <button class="primary block" data-action="new-rule">＋ 添加每月固定${book === 'mine' ? '收支' : '支出'}</button>`;
}

/* ------------------------------------------------------------------ *
 * 记一笔 / 每月固定 编辑弹层
 *
 * draft.book  'couple'（用 payer）或 'mine'（用 kind）
 * draft.mode  'record' 或 'rule'
 * ------------------------------------------------------------------ */

const draftKind = (d) => (d.book === 'mine' ? d.kind : 'out');
const accentOf = (d) => (d.book === 'mine' ? d.kind : d.payer);

function defaultCat(kind) {
  const last = loadLast();
  const quick = quickOf(kind);
  const lastCat = kind === 'in' ? last.inCategory : last.category;
  return quick.includes(lastCat) ? lastCat : quick[0] || (kind === 'in' ? 'other_in' : 'other');
}

/* 备注记忆：从以前所有记录里找写过的备注
 *   没在输入时：显示这个分类里常用的备注（用过 2 次以上），点一下直接填上
 *   输入时：显示包含输入内容的以前的备注（开头就对上的排前面，这个分类常用的排前面）
 */
let noteIndex = new Map();

function buildNoteIndex() {
  noteIndex = new Map();
  const add = (r) => {
    const text = (r.note || '').trim();
    if (!text || r.deleted) return;
    let e = noteIndex.get(text);
    if (!e) noteIndex.set(text, (e = { text, n: 0, last: '', cats: new Map() }));
    e.n++;
    if (r.date > e.last) e.last = r.date;
    e.cats.set(r.category, (e.cats.get(r.category) || 0) + 1);
  };
  state.records.forEach(add);
  state.mine.forEach(add);
}

const newerFirst = (a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : 0);

function frequentNotes(cat) {
  return [...noteIndex.values()]
    .map((e) => ({ ...e, c: e.cats.get(cat) || 0 }))
    .filter((e) => e.c >= 2)
    .sort((a, b) => b.c - a.c || newerFirst(a, b))
    .slice(0, 10)
    .map((e) => e.text);
}

function matchingNotes(q, cat) {
  const ql = q.toLowerCase();
  const out = [];
  for (const e of noteIndex.values()) {
    const tl = e.text.toLowerCase();
    const pos = tl.indexOf(ql);
    if (pos < 0 || tl === ql) continue;
    out.push({ ...e, score: (pos === 0 ? 1e6 : 0) + (e.cats.get(cat) || 0) * 100 + e.n });
  }
  return out
    .sort((a, b) => b.score - a.score || newerFirst(a, b))
    .slice(0, 8)
    .map((e) => e.text);
}

function noteSugsHtml(d) {
  const q = (d.note || '').trim();
  const freq = frequentNotes(d.category);
  if (!q || freq.includes(q)) {
    return freq.map((t) => `<button class="sug ${t === q ? 'on' : ''}" data-action="note-pick" data-v="${esc(t)}">${esc(t)}</button>`).join('');
  }
  return matchingNotes(q, d.category)
    .map((t) => {
      const i = t.toLowerCase().indexOf(q.toLowerCase());
      const html = esc(t.slice(0, i)) + `<b>${esc(t.slice(i, i + q.length))}</b>` + esc(t.slice(i + q.length));
      return `<button class="sug match" data-action="note-pick" data-v="${esc(t)}">${html}</button>`;
    })
    .join('');
}

function refreshSugs() {
  const el = $('#note-sugs');
  if (el && ui.draft) {
    el.innerHTML = noteSugsHtml(ui.draft);
    el.scrollLeft = 0;
  }
}

/** who：双人账本是付款人 me / ta，个人账本是 out / in */
function openEditor(book, who, rec) {
  const base = { mode: 'record', book, libOpen: false, calOpen: false };
  if (rec) {
    ui.draft = { ...base, ...rec, amountText: String(rec.amount / 100), isNew: false };
  } else {
    const kind = book === 'mine' ? who : 'out';
    const owner = book === 'mine' ? { kind: who } : { payer: who };
    ui.draft = { ...base, isNew: true, ...owner, currency: 'CAD', amountText: '', date: today(), note: '', category: defaultCat(kind), cash: false };
  }
  ui.draft.stripDays = Math.max(60, daysAgo(ui.draft.date) + 14);
  ui.draft.calMonth = ui.draft.date.slice(0, 7);
  buildNoteIndex();
  renderSheet(true);
}

function openRuleEditor(book, rule) {
  const base = { mode: 'rule', book, libOpen: false };
  if (rule) {
    ui.draft = { ...base, ...rule, amountText: String(rule.amount / 100), isNew: false };
  } else {
    const owner = book === 'mine' ? { kind: 'out', category: 'housing' } : { payer: 'me', category: 'bills' };
    ui.draft = { ...base, isNew: true, ...owner, currency: 'CAD', amountText: '', note: '', day: new Date().getDate(), startNext: false };
  }
  buildNoteIndex();
  renderSheet(true);
}

function catGrid(d) {
  const kind = draftKind(d);
  if (d.libOpen) {
    const customs = customsOf(kind);
    const groups = [...libraryOf(kind), ...(customs.length ? [{ group: '自定义', items: customs }] : [])];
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
  const ids = [...quickOf(kind)];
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
  // 每个月都画满 6 行，日历高度不变，左右箭头一直在同一个位置
  cells += '<span></span>'.repeat(42 - offset - dim);
  // 点标题：日历原地换成年份格子 → 月份格子，快速跳到很久以前
  if (d.calPick) return calPickHtml(d, y, mo);
  return `<div class="cal">
    <div class="cal-head">
      <button class="icon-btn" data-action="cal-month" data-delta="-1">‹</button>
      <button class="cal-title" data-action="cal-pick" data-v="year">${y}年${mo}月<i></i></button>
      <button class="icon-btn" data-action="cal-month" data-delta="1" ${m >= thisMonth() ? 'disabled' : ''}>›</button>
    </div>
    <div class="cal-grid wk">${['一', '二', '三', '四', '五', '六', '日'].map((w) => `<span>${w}</span>`).join('')}</div>
    <div class="cal-grid">${cells}</div>
  </div>`;
}

/** 年份 / 月份格子，和日历一样高 */
function calPickHtml(d, y, mo) {
  const [ty, tm] = thisMonth().split('-').map(Number);
  const sel = d.date.slice(0, 7);
  let cells = '';
  let title;
  if (d.calPick === 'year') {
    // 一页 12 年，最后一格是今年所在那页的末尾；‹ › 翻页
    const end = d.calYearEnd ?? ty;
    title = `${end - 11} – ${end}`;
    for (let i = end - 11; i <= end; i++) {
      cells += `<button class="${i === y ? 'on' : ''} ${i === ty ? 'today' : ''}" data-action="cal-year" data-v="${i}" ${i > ty ? 'disabled' : ''}>${i}</button>`;
    }
    return `<div class="cal pick">
      <div class="cal-head">
        <button class="icon-btn" data-action="cal-years" data-delta="-12">‹</button>
        <button class="cal-title" data-action="cal-pick" data-v="">${title}<i class="up"></i></button>
        <button class="icon-btn" data-action="cal-years" data-delta="12" ${end >= ty ? 'disabled' : ''}>›</button>
      </div>
      <div class="pick-grid">${cells}</div>
    </div>`;
  }
  for (let i = 1; i <= 12; i++) {
    const m = `${y}-${pad(i)}`;
    cells += `<button class="${m === sel ? 'on' : ''} ${m === thisMonth() ? 'today' : ''}" data-action="cal-mon" data-v="${i}" ${y === ty && i > tm ? 'disabled' : ''}>${i}月</button>`;
  }
  return `<div class="cal pick">
    <div class="cal-head">
      <span class="icon-btn"></span>
      <button class="cal-title" data-action="cal-pick" data-v="year">${y}年<i class="up"></i></button>
      <span class="icon-btn"></span>
    </div>
    <div class="pick-grid">${cells}</div>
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

function ruleBlock(d) {
  let pills = '';
  for (let i = 1; i <= 31; i++) pills += `<button class="pill ${i === d.day ? 'on' : ''}" data-action="pick-day" data-day="${i}"><small>每月</small><b>${i}</b><em>号</em></button>`;
  return `<div class="date-block" id="rule-block">
    <div class="date-head"><span class="date-label">每月 ${d.day} 号自动记</span></div>
    <div class="strip" id="strip">${pills}</div>
    ${d.isNew ? seg('start', [['0', '从本月开始'], ['1', '从下个月开始']], d.startNext ? '1' : '0') : ''}
  </div>`;
}

function centerStrip(id = 'strip') {
  const s = document.getElementById(id);
  if (!s) return;
  const on = s.querySelector('.on');
  s.scrollLeft = on ? on.offsetLeft - s.clientWidth / 2 + on.offsetWidth / 2 : s.scrollWidth;
}

/* 现金：支出可以勾「现金」，双人账本顺便列出最近谁取过现金，免得忘了钱是谁的 */

const CASH_LOOKBACK = 92; // 只提示 3 个月内的取现
const shortDate = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8))}`;
/** 取现都是整数，提示里不带 .00 */
const wholeMoney = (cents, cur) => (cents % 100 ? money(cents, cur) : `${SYM[cur]}${(cents / 100).toLocaleString('zh-CN')}`);

/** 双人账本里每人最近一次取现（旧版本记的也算），新的在前 */
function recentWithdrawals() {
  const since = dateFromAgo(CASH_LOOKBACK);
  const last = {};
  for (const r of live()) {
    if (r.category !== 'cash' || r.date < since) continue;
    const cur = last[r.payer];
    if (!cur || byNewest(r, cur) < 0) last[r.payer] = r;
  }
  return Object.values(last).sort(byNewest);
}

const canCash = (d) => draftKind(d) === 'out' && d.category !== 'cash' && d.mode !== 'rule';

/** 金额那一行右边的现金按钮，和左边的币种按钮对称 */
function cashBtn(d) {
  if (!canCash(d)) return '';
  return `<button class="cash-btn ${d.cash ? 'on' : ''}" data-action="cash"><span>💵</span><small>现金</small></button>`;
}

/** 勾了现金：金额下面那行小字列出最近取现，点一下换付款人 */
function cashHint(d) {
  if (!canCash(d) || !d.cash || d.book !== 'couple') return '';
  const ws = recentWithdrawals();
  if (!ws.length) return '';
  return `最近取现${ws
    .map((r) => `<button class="wd ${r.payer === d.payer ? 'on ' + r.payer : ''}" data-action="cash-who" data-v="${r.payer}">${nm(r.payer)} ${shortDate(r.date)} ${wholeMoney(r.amount, r.currency)}</button>`)
    .join('')}`;
}

/** 双人账本顶上「我 / TA 付」后面的「只给 TA / 只给我」：给另一个人买的，占比里算两倍 */
const otherOf = (p) => (p === 'me' ? 'ta' : 'me');
function forBtn(d) {
  if (d.book !== 'couple' || d.category === 'cash') return '';
  const o = otherOf(d.payer);
  return `<button class="for-btn ${d.forOther ? 'on ' + o : ''}" data-action="for-other">只给${nm(o)}</button>`;
}

/** 付款人、分类、现金变了以后，重画现金按钮、最近取现和「只给对方」 */
function refreshFlags() {
  const d = ui.draft;
  if (!d || !$('#cash-slot')) return;
  $('#cash-slot').innerHTML = cashBtn(d);
  $('#cash-hint').innerHTML = cashHint(d);
  $('#for-slot').innerHTML = forBtn(d);
}

/** 弹层顶上的 我 / TA（支出 / 收入）切换和保存按钮换成 v 的颜色 */
function paintWho(v) {
  document.querySelectorAll('.payer-switch button').forEach((b) => (b.className = b.dataset.v === v ? `on ${v}` : ''));
  $('.sheet-actions .primary').className = `primary ${v}`;
}

function whoSwitch(d) {
  const opts = d.book === 'mine' ? ['out', 'in'].map((k) => [k, KIND_NAME[k]]) : ['me', 'ta'].map((p) => [p, nm(p)]);
  const cur = accentOf(d);
  return `<div class="payer-switch">${opts.map(([v, label]) => `<button class="${v === cur ? 'on ' + v : ''}" data-action="who" data-v="${v}">${label}</button>`).join('')}</div>`;
}

function sheetTitle(d) {
  if (d.book === 'mine') return d.mode === 'rule' ? '每月固定' : d.isNew ? '记一笔' : '修改';
  return d.mode === 'rule' ? '每月固定付' : '付';
}

function renderSheet(animate = false) {
  const root = $('#sheet-root');
  const d = ui.draft;
  if (!d && ui.picker) {
    root.innerHTML = `<div class="sheet-backdrop" data-action="close"></div><div class="sheet ${animate ? 'animate' : ''}" role="dialog">${pickerHtml()}</div>`;
    document.body.classList.add('sheet-open');
    centerStrip('year-strip');
    return;
  }
  if (!d) {
    root.innerHTML = '';
    document.body.classList.remove('sheet-open');
    return;
  }
  const isRule = d.mode === 'rule';
  const notePh = isRule ? (draftKind(d) === 'in' ? '名称，比如：工资' : '名称，比如：网费') : '备注';
  root.innerHTML = `
    <div class="sheet-backdrop" data-action="close"></div>
    <div class="sheet ${animate ? 'animate' : ''}" role="dialog">
      <div class="sheet-head">
        ${whoSwitch(d)}
        <span class="sheet-title">${sheetTitle(d)}</span>
        <span id="for-slot">${forBtn(d)}</span>
        ${!d.isNew && !isRule && d.book === 'mine' && d.kind === 'out' ? '<button class="head-link" data-action="to-couple">同步到双人</button>' : ''}
        <button class="icon-btn" data-action="close" aria-label="关闭">✕</button>
      </div>
      <div class="sheet-body">
        <div class="amount">
          <button class="cur" data-action="currency">${SYM[d.currency]}<small>${d.currency === 'CAD' ? '加币' : '人民币'}</small></button>
          <input id="f-amount" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${esc(d.amountText)}" />
          <span id="cash-slot">${cashBtn(d)}</span>
        </div>
        <div class="conv"><span id="conv">${convText()}</span><span class="cash-hint" id="cash-hint">${cashHint(d)}</span></div>
        <div id="cat-area">${catGrid(d)}</div>
        ${isRule ? ruleBlock(d) : dateBlock(d)}
        <div class="note-sugs" id="note-sugs">${noteSugsHtml(d)}</div>
        <input id="f-note" class="note-input" maxlength="40" autocomplete="off" placeholder="${notePh}" value="${esc(d.note)}" />
      </div>
      <div class="sheet-actions">
        ${d.isNew ? '' : `<button class="danger" data-action="${isRule ? 'delete-rule' : 'delete'}">${isRule ? '停止' : '删除'}</button>`}
        <button class="primary ${accentOf(d)}" data-action="save">保存</button>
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
  ui.picker = null;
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
  const owner = d.book === 'mine' ? { kind: d.kind } : { payer: d.payer };
  const common = { amount, currency: d.currency, ...owner, category: d.category, note: (d.note || '').trim(), updatedAt: now };

  if (d.mode === 'rule') {
    const rules = BOOK[d.book].rules();
    const rule = {
      id: d.id || uid(),
      ...common,
      day: d.day,
      startMonth: d.startMonth || (d.startNext ? monthShift(thisMonth(), 1) : thisMonth()),
      createdAt: d.createdAt || now,
    };
    withFlags(rule, recFlags(d, rules.find((r) => r.id === rule.id)));
    const i = rules.findIndex((r) => r.id === rule.id);
    if (i >= 0) rules[i] = rule;
    else rules.push(rule);
    save();
    const added = runRecurring();
    closeSheet();
    render();
    toast(added ? `已保存，补记了 ${added} 笔` : '已保存');
    return;
  }

  const list = BOOK[d.book].records();
  const orig = d.isNew ? null : list.find((r) => r.id === d.id);
  const rec = withFlags({ ...orig, id: d.id || uid(), ...common, date: d.date, createdAt: d.createdAt || now }, recFlags(d, orig));
  const i = list.findIndex((r) => r.id === rec.id);
  if (i >= 0) list[i] = rec;
  else list.push(rec);
  save();
  if (d.isNew && d.category !== 'cash') {
    const last = loadLast();
    last[draftKind(d) === 'in' ? 'inCategory' : 'category'] = d.category;
    localStorage.setItem(LAST_KEY, JSON.stringify(last));
  }
  if (ui.page === 'home' && ui.month !== 'all' && rec.date.slice(0, 7) !== ui.month) ui.month = rec.date.slice(0, 7);
  closeSheet();
  render();
  toast(d.isNew ? '记好了' : '已更新');
}

/** 个人账本的一笔支出同步到双人账本，记为「我付」。
 *  个人账本本来就会显示双人账本里我付的（设置里开着时），这时把个人这笔移过去，免得算两次；
 *  关着时就复制一份过去，个人这笔保留。 */
function syncToCouple() {
  const d = ui.draft;
  const amount = parseAmount(d.amountText);
  if (!amount) {
    toast('请输入金额');
    $('#f-amount')?.focus();
    return;
  }
  const move = state.settings.syncMine;
  if (!confirm(move ? '把这笔移到双人账本，记为「我付」？个人账本里仍然会算这笔。' : '复制一份到双人账本，记为「我付」？')) return;
  const now = Date.now();
  const fields = { amount, currency: d.currency, category: d.category, note: (d.note || '').trim(), date: d.date };
  const r = state.mine.find((x) => x.id === d.id);
  const flags = recFlags(d, r);
  state.records.push(withFlags({ id: uid(), ...fields, payer: 'me', createdAt: now, updatedAt: now }, flags));
  if (r) withFlags(Object.assign(r, move ? { deleted: true } : fields, { updatedAt: now }), move ? {} : flags);
  save();
  closeSheet();
  render();
  toast(move ? '已移到双人账本' : '已同步到双人账本');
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

function mergeImport(text, silent = false) {
  let incoming;
  try {
    incoming = normalize(JSON.parse(text));
  } catch {
    toast('文件格式不对');
    return;
  }
  const changed = {};
  for (const key of ['records', 'recurring', 'mine', 'mineRecurring']) {
    const [list, n] = mergeById(state[key], incoming[key]);
    state[key] = list;
    changed[key] = n;
  }
  const [customCats] = mergeById(state.settings.customCats, incoming.settings.customCats);
  state.settings.customCats = customCats;
  save();
  runRecurring();
  render();
  if (!silent) toast(changedText(changed) ? `导入完成：新增或更新 ${changedText(changed)}` : '导入完成：没有新记录');
  return changed;
}

function changedText(changed) {
  const parts = [];
  if (changed.mine) parts.push(`个人 ${changed.mine} 条`);
  if (changed.records) parts.push(`双人 ${changed.records} 条`);
  return parts.join('、');
}

/* ------------------------------------------------------------------ *
 * 云端备份（加密后存进自己的 GitHub 私有仓库，见 cloud.js）
 *
 * 开启后完全自动：改了账 20 秒后、App 切到后台时、每天第一次打开时备份。
 * 备份前先看云端是不是被别的手机写过（换了新手机），是就先合并进来再写，不会覆盖掉。
 * token 和密钥放在手机的系统加密存储里（SecureStorePlugin），不放在页面数据里。
 * ------------------------------------------------------------------ */

const CLOUD_KEY = 'couple-ledger-cloud';
const cloud = (() => {
  try {
    return JSON.parse(localStorage.getItem(CLOUD_KEY)) || {};
  } catch {
    return {};
  }
})();
let cloudBusy = false;
let cloudForm = {};
let cloudTimer;

function saveCloudMeta() {
  const { repo, lastAt, lastHash, lastSha, dirty, error } = cloud;
  localStorage.setItem(CLOUD_KEY, JSON.stringify({ repo, lastAt, lastHash, lastSha, dirty, error }));
}

/** 加密存储：手机上用系统 Keystore；电脑预览里只是放在 localStorage */
const secret = {
  async get(key) {
    if (Capacitor.isNativePlatform()) return (await SecureStore.get({ key })).value ?? null;
    return localStorage.getItem('dev-secure-' + key);
  },
  async set(key, value) {
    if (Capacitor.isNativePlatform()) await SecureStore.set({ key, value });
    else localStorage.setItem('dev-secure-' + key, value);
  },
  async remove(key) {
    if (Capacitor.isNativePlatform()) await SecureStore.remove({ key });
    else localStorage.removeItem('dev-secure-' + key);
  },
};

async function cloudSecret() {
  try {
    return JSON.parse(await secret.get('cloud'));
  } catch {
    return null;
  }
}

function markCloudDirty() {
  if (!cloud.repo) return;
  cloud.dirty = true;
  saveCloudMeta();
  clearTimeout(cloudTimer);
  cloudTimer = setTimeout(() => backupNow(), 20000);
}

const isEmptyLedger = () => !['records', 'recurring', 'mine', 'mineRecurring'].some((k) => state[k].some((r) => !r.deleted));

/** 把云端的数据并进来：本机还是空的（新手机）就连设置一起用云端的，否则按记录合并 */
function applyBackup(text) {
  if (isEmptyLedger()) {
    state = normalize(JSON.parse(text));
    save();
    applyTheme();
    runRecurring();
    render();
    return { mine: state.mine.length, records: state.records.length };
  }
  return mergeImport(text, true);
}

function stampText(ms) {
  const d = new Date(ms);
  const day = fmtDate(d);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (day === today()) return `今天 ${hm}`;
  if (day === fmtDate(new Date(Date.now() - 864e5))) return `昨天 ${hm}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

async function backupNow(manual = false, retry = 1) {
  if (!cloud.repo || cloudBusy) return;
  clearTimeout(cloudTimer);
  const sec = await cloudSecret();
  if (!sec) {
    cloud.error = '这台手机上的云端备份设置丢了，请关闭后重新开启';
    saveCloudMeta();
    refreshCloudUi();
    return;
  }
  cloudBusy = true;
  refreshCloudUi();
  let msg = '';
  try {
    const remote = await Cloud.readBackup(sec.token, cloud.repo);
    if (remote && remote.sha !== cloud.lastSha) applyBackup(await Cloud.decrypt(remote.text, sec.key));
    const hash = await Cloud.sha256(JSON.stringify(state));
    if (remote && remote.sha === cloud.lastSha && hash === cloud.lastHash) {
      msg = '云端已经是最新的';
    } else {
      const text = await Cloud.encrypt(JSON.stringify({ app: 'couple-ledger', exportedAt: new Date().toISOString(), ...state }), sec.key, sec.salt);
      cloud.lastSha = await Cloud.writeBackup(sec.token, cloud.repo, text, remote?.sha, `备份 ${today()} ${stampText(Date.now()).slice(-5)}`);
      cloud.lastHash = hash;
      msg = '已备份到云端';
    }
    Object.assign(cloud, { lastAt: Date.now(), dirty: false, error: '' });
  } catch (e) {
    // 同时有别的手机在写：重新读一次再写
    if ((e.status === 409 || e.status === 422) && retry > 0) {
      cloudBusy = false;
      return backupNow(manual, retry - 1);
    }
    cloud.error = e.code === 'bad-key' ? '云端的备份是用别的密码加密的' : e.message;
    msg = '备份失败：' + cloud.error;
  } finally {
    cloudBusy = false;
    saveCloudMeta();
    refreshCloudUi();
  }
  if (manual) toast(msg);
}

async function enableCloud() {
  const repo = (cloudForm.repo || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '');
  const token = (cloudForm.token || '').trim();
  const pw = cloudForm.pw || '';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return toast('仓库填「用户名/仓库名」');
  if (!token) return toast('请填 token');
  if (pw.length < 6) return toast('备份密码至少 6 位');
  cloudBusy = true;
  cloud.error = '';
  refreshCloudUi();
  try {
    const info = await Cloud.getRepo(token, repo);
    if (!info.private) throw new Error('这个仓库是公开的，备份只能放在私有仓库');
    const remote = await Cloud.readBackup(token, repo);
    const salt = remote ? Cloud.fileSalt(remote.text) : Cloud.newSalt();
    const key = await Cloud.deriveKey(pw, salt);
    const restored = remote ? applyBackup(await Cloud.decrypt(remote.text, key)) : null;
    await secret.set('cloud', JSON.stringify({ token, key, salt }));
    Object.assign(cloud, { repo, lastSha: remote?.sha || null, lastHash: null, lastAt: null, dirty: true, error: '' });
    cloudForm = {};
    cloudBusy = false;
    saveCloudMeta();
    toast(restored && changedText(restored) ? `已从云端恢复 ${changedText(restored)}，云端备份已开启` : '云端备份已开启');
    await backupNow();
  } catch (e) {
    cloud.error = e.code === 'bad-key' ? '密码和云端已有的备份对不上' : e.message;
  } finally {
    cloudBusy = false;
    refreshCloudUi();
  }
}

async function restoreCloud() {
  const sec = await cloudSecret();
  if (!sec || cloudBusy) return;
  cloudBusy = true;
  refreshCloudUi();
  try {
    const remote = await Cloud.readBackup(sec.token, cloud.repo);
    if (!remote) toast('云端还没有备份');
    else {
      const changed = applyBackup(await Cloud.decrypt(remote.text, sec.key));
      toast(changedText(changed) ? `已从云端恢复 ${changedText(changed)}` : '本机已经包含云端的全部记录');
    }
  } catch (e) {
    toast('恢复失败：' + (e.code === 'bad-key' ? '云端的备份是用别的密码加密的' : e.message));
  } finally {
    cloudBusy = false;
    refreshCloudUi();
  }
}

async function disableCloud() {
  if (!confirm('关闭云端备份？云端已有的备份不会删除。')) return;
  clearTimeout(cloudTimer);
  await secret.remove('cloud');
  for (const k of Object.keys(cloud)) delete cloud[k];
  localStorage.removeItem(CLOUD_KEY);
  refreshCloudUi();
}

/** 打开 App、切回前台、切到后台时：有没备份的改动，或者一天没备份了，就备份一次 */
function cloudTick() {
  if (cloud.repo && (cloud.dirty || !cloud.lastAt || Date.now() - cloud.lastAt > 864e5)) backupNow();
}

function refreshCloudUi() {
  if (ui.page !== 'settings') return;
  const card = $('#cloud-card');
  if (card) card.outerHTML = cloudCard();
}

function cloudCard() {
  if (!cloud.repo) {
    const f = cloudForm;
    const input = (id, label, type, ph) =>
      `<label class="field-row"><span>${label}</span><input id="cl-${id}" type="${type}" placeholder="${ph}" value="${esc(f[id] || '')}" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>`;
    return `<section class="card" id="cloud-card">
      <div class="card-title">云端备份</div>
      ${input('repo', '仓库', 'text', '用户名/仓库名（私有）')}
      ${input('token', 'Token', 'password', 'github_pat_…')}
      ${input('pw', '密码', 'password', '换手机恢复时要用，请记牢')}
      ${cloud.error ? `<div class="cl-err">${esc(cloud.error)}</div>` : ''}
      <button class="primary block" data-action="cloud-on" ${cloudBusy ? 'disabled' : ''}>${cloudBusy ? '正在连接…' : '开启云端备份'}</button>
    </section>`;
  }
  const status = cloudBusy
    ? '正在备份…'
    : cloud.error
      ? `<span class="cl-err">备份失败：${esc(cloud.error)}</span>`
      : cloud.lastAt
        ? `已备份 · ${stampText(cloud.lastAt)}`
        : '还没有备份';
  return `<section class="card" id="cloud-card">
    <div class="card-title">云端备份 <span class="muted">${esc(cloud.repo)}</span></div>
    <div class="upd-line">${status}</div>
    <div class="btn-row">
      <button class="secondary" data-action="cloud-backup" ${cloudBusy ? 'disabled' : ''}>立即备份</button>
      <button class="secondary" data-action="cloud-restore" ${cloudBusy ? 'disabled' : ''}>从云端恢复</button>
    </div>
    <button class="text-link" data-action="cloud-off">关闭云端备份</button>
  </section>`;
}

/* ------------------------------------------------------------------ *
 * 应用内更新
 *
 * 新版本发在 GitHub Release 上（tag 形如 v1.5.0，附件里放 .apk）。
 * 只在设置里点「检查更新」时去问 GitHub 最新版本（不自动检查）；
 * 比当前新就显示更新说明和「下载并安装」，在 App 里下载，下完打开系统安装界面。
 * ------------------------------------------------------------------ */

const REPO = 'Dennis-Ding1/Bookkeeping';
const upd = { status: 'idle', latest: null, done: 0, total: 0, error: '' };

/** 比较版本号 "1.10.0" > "1.9.2" */
function cmpVersion(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;

function refreshUpdateUi() {
  if (ui.page === 'settings') {
    const card = $('#update-card');
    if (card) card.outerHTML = updateCard();
  }
  if (ui.page === 'home' && !ui.draft) renderTopbar();
}

async function checkUpdate(manual = false) {
  if (upd.status === 'checking' || upd.status === 'downloading') return;
  upd.status = 'checking';
  refreshUpdateUi();
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
    if (res.status === 404) {
      upd.status = 'latest';
    } else if (!res.ok) {
      throw new Error(res.status === 403 ? '检查太频繁，过一会儿再试' : `HTTP ${res.status}`);
    } else {
      const rel = await res.json();
      const version = String(rel.tag_name || '').replace(/^v/i, '');
      const apk = (rel.assets || []).find((a) => /\.apk$/i.test(a.name));
      if (apk && cmpVersion(version, APP_VERSION) > 0) {
        upd.status = 'available';
        upd.latest = { version, notes: rel.body || '', url: apk.browser_download_url, size: apk.size, page: rel.html_url };
      } else {
        upd.status = 'latest';
      }
    }
  } catch (e) {
    upd.status = 'error';
    upd.error = e?.message || String(e);
  }
  refreshUpdateUi();
  if (manual && upd.status === 'latest') toast('已经是最新版本');
}

async function installUpdate() {
  const l = upd.latest;
  if (!l) return;
  if (!Capacitor.isNativePlatform()) {
    window.open(l.url, '_blank'); // 浏览器里预览时：直接下载
    return;
  }
  upd.status = 'downloading';
  upd.done = 0;
  upd.total = l.size || 0;
  refreshUpdateUi();
  try {
    const { status } = await ApkUpdater.install({ url: l.url });
    upd.status = status === 'needPermission' ? 'permission' : 'available';
    if (status === 'installing') toast('在弹出的界面点「更新」，数据不会丢');
  } catch (e) {
    upd.status = 'available';
    toast(e?.message || '下载失败');
  }
  refreshUpdateUi();
}

if (Capacitor.isNativePlatform()) {
  ApkUpdater.addListener('progress', ({ done, total }) => {
    upd.done = done;
    if (total > 0) upd.total = total;
    const bar = $('#upd-bar');
    const txt = $('#upd-pct');
    const pct = upd.total ? Math.min(100, Math.round((done / upd.total) * 100)) : 0;
    if (bar) bar.style.width = pct + '%';
    if (txt) txt.textContent = `下载中 ${pct}% · ${mb(done)}${upd.total ? ' / ' + mb(upd.total) : ''}`;
  });
}

function updateCard() {
  const l = upd.latest;
  let body;
  switch (upd.status) {
    case 'checking':
      body = `<div class="upd-line">正在检查…</div>`;
      break;
    case 'available':
      body = `<div class="upd-line"><b class="new">发现新版本 v${esc(l.version)}</b></div>
        ${l.notes ? `<div class="upd-notes">${esc(l.notes)}</div>` : ''}
        <button class="primary block" data-action="install-update">下载并安装 · ${mb(l.size || 0)}</button>`;
      break;
    case 'downloading': {
      const pct = upd.total ? Math.round((upd.done / upd.total) * 100) : 0;
      body = `<div class="upd-line" id="upd-pct">下载中 ${pct}%</div><div class="upd-track"><i id="upd-bar" style="width:${pct}%"></i></div>`;
      break;
    }
    case 'permission':
      body = `<div class="upd-line"><b class="new">v${esc(l.version)} 已下载，允许安装应用后点安装</b></div>
        <button class="primary block" data-action="install-update">安装</button>`;
      break;
    case 'error':
      body = `<div class="upd-line">检查失败：${esc(upd.error)}</div><button class="secondary block" data-action="check-update">重试</button>`;
      break;
    default:
      body = `${upd.status === 'latest' ? '<div class="upd-line">已经是最新版本</div>' : ''}
        <button class="secondary block" data-action="check-update">检查更新</button>`;
  }
  return `<section class="card" id="update-card"><div class="card-title">版本更新 <span class="muted">当前 v${APP_VERSION}</span></div>${body}</section>`;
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
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

function back() {
  if (ui.draft || ui.picker) closeSheet();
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
    case 'book':
      if (ui.book !== el.dataset.b) {
        ui.book = el.dataset.b;
        ui.filter = null;
        ui.stat.sel = ui.stat.openCat = null;
        localStorage.setItem(BOOK_KEY, ui.book);
        render();
      }
      break;
    case 'month':
      ui.month = monthShift(ui.month, Number(el.dataset.delta));
      render();
      window.scrollTo(0, 0);
      break;
    case 'picker':
      ui.picker = { year: ui.month === 'all' ? thisYear() : ui.month.slice(0, 4) };
      renderSheet(true);
      break;
    case 'pick-year':
      ui.picker.year = el.dataset.v;
      renderSheet();
      break;
    case 'pick-month':
      ui.month = el.dataset.v;
      closeSheet();
      render();
      window.scrollTo(0, 0);
      break;
    case 'filter':
      ui.filter = ui.filter === el.dataset.p ? null : el.dataset.p;
      render();
      break;
    case 'stat-unit':
      ui.stat.unit = el.dataset.v;
      ui.stat.sel = ui.stat.openCat = null;
      render();
      break;
    case 'stat-period':
      if (ui.stat.unit === 'year') ui.stat.year = el.dataset.v;
      else ui.stat.month = el.dataset.v;
      ui.stat.sel = ui.stat.openCat = null;
      render();
      break;
    case 'stat-kind':
      ui.stat.kind = el.dataset.v;
      ui.stat.sel = ui.stat.openCat = null;
      render();
      break;
    case 'open-cat':
      ui.stat.openCat = ui.stat.openCat === el.dataset.id ? null : el.dataset.id;
      render();
      break;
    case 'drill': // 按年看时，从某个月跳到按月看
      ui.stat.unit = 'month';
      ui.stat.month = `${ui.stat.year}-${pad(Number(el.dataset.i) + 1)}`;
      ui.stat.sel = ui.stat.openCat = null;
      render();
      break;
    case 'cat-kind':
      ui.catKind = el.dataset.v;
      render();
      break;
    case 'rule-book':
      ui.ruleBook = el.dataset.v;
      render();
      break;
    case 'new':
      openEditor(el.dataset.book, el.dataset.who);
      break;
    case 'edit': {
      const book = el.dataset.book;
      const r = BOOK[book].records().find((x) => x.id === el.dataset.id);
      if (r) openEditor(book, null, r);
      break;
    }
    case 'new-rule':
      openRuleEditor(ui.ruleBook);
      break;
    case 'edit-rule': {
      const book = el.dataset.book;
      const r = BOOK[book].rules().find((x) => x.id === el.dataset.id);
      if (r) openRuleEditor(book, r);
      break;
    }

    /* 弹层内 */
    case 'who': {
      const v = el.dataset.v;
      if (d.book === 'mine') {
        const switched = d.kind !== v;
        d.kind = v;
        // 支出和收入的分类不通用，切换时换成对应的默认分类
        if (switched && catKindOf(d.category) !== v) {
          d.category = defaultCat(v);
          d.libOpen = false;
          $('#cat-area').innerHTML = catGrid(d);
        }
        if (d.mode === 'rule') $('#f-note').placeholder = v === 'in' ? '名称，比如：工资' : '名称，比如：网费';
      } else {
        d.payer = v;
      }
      paintWho(v);
      refreshFlags();
      refreshSugs();
      break;
    }
    case 'cash': {
      d.cash = !d.cash;
      // 勾上现金：付款人换成最近取现的人，不对的话点提示里的另一个人或上面的 我 / TA
      const w = d.cash && d.book === 'couple' ? recentWithdrawals()[0] : null;
      if (w && w.payer !== d.payer) {
        d.payer = w.payer;
        paintWho(w.payer);
      }
      refreshFlags();
      break;
    }
    case 'for-other':
      d.forOther = !d.forOther;
      refreshFlags();
      break;
    case 'cash-who':
      d.payer = el.dataset.v;
      paintWho(d.payer);
      refreshFlags();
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
      refreshFlags();
      refreshSugs();
      break;
    case 'note-pick':
      d.note = el.dataset.v;
      $('#f-note').value = d.note;
      refreshSugs();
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
      d.calPick = null;
      d.calMonth = d.date.slice(0, 7);
      rerenderDate();
      break;
    case 'cal-month':
      d.calMonth = monthShift(d.calMonth, Number(el.dataset.delta));
      rerenderDate();
      break;
    case 'cal-pick': // 标题：日历 → 年份；年份页再点标题回到日历
      d.calPick = el.dataset.v || null;
      d.calYearEnd = null;
      rerenderDate();
      break;
    case 'cal-years':
      d.calYearEnd = (d.calYearEnd ?? Number(thisMonth().slice(0, 4))) + Number(el.dataset.delta);
      rerenderDate();
      break;
    case 'cal-year': {
      const y = el.dataset.v;
      d.calMonth = `${y}-${d.calMonth.slice(5)}`;
      if (d.calMonth > thisMonth()) d.calMonth = thisMonth();
      d.calPick = 'month';
      rerenderDate();
      break;
    }
    case 'cal-mon':
      d.calMonth = `${d.calMonth.slice(0, 4)}-${pad(Number(el.dataset.v))}`;
      d.calPick = null;
      rerenderDate();
      break;
    case 'pick-day':
      d.day = Number(el.dataset.day);
      el.parentElement.querySelectorAll('.pill').forEach((b) => b.classList.toggle('on', b === el));
      $('#rule-block .date-label').textContent = `每月 ${d.day} 号自动记`;
      break;
    case 'start':
      d.startNext = el.dataset.v === '1';
      el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === el));
      break;
    case 'close':
      closeSheet();
      break;
    case 'save':
      saveDraft();
      break;
    case 'delete':
      if (!confirm(d.book === 'couple' && ui.book === 'mine' ? '这是双人账本里的记录，删除后两个账本里都没有了。删除？' : '删除这条记录？')) break;
      softDelete(BOOK[d.book].records(), d.id);
      closeSheet();
      render();
      toast('已删除');
      break;
    case 'to-couple':
      syncToCouple();
      break;
    case 'delete-rule':
      if (!confirm('停止这项每月固定？已经记上的账不会删除。')) break;
      softDelete(BOOK[d.book].rules(), d.id);
      closeSheet();
      render();
      toast('已停止');
      break;

    /* 分类管理 */
    case 'toggle-quick': {
      const q = quickOf(ui.catKind);
      const id = el.dataset.id;
      const i = q.indexOf(id);
      if (i >= 0) q.splice(i, 1);
      else q.push(id);
      save();
      render();
      break;
    }
    case 'del-custom': {
      const c = state.settings.customCats.find((x) => x.id === el.dataset.id);
      if (c && confirm(`删除分类「${c.name}」？已经记的账不受影响。`)) {
        c.hidden = true;
        c.updatedAt = Date.now();
        state.settings.quickCats = state.settings.quickCats.filter((x) => x !== c.id);
        state.settings.incomeQuickCats = state.settings.incomeQuickCats.filter((x) => x !== c.id);
        save();
        render();
      }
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
      state.settings.customCats.push({ id, name, icon, ...(ui.catKind === 'in' ? { kind: 'in' } : {}), updatedAt: Date.now() });
      quickOf(ui.catKind).push(id);
      save();
      render();
      toast('已添加');
      break;
    }

    /* 设置 */
    case 'color':
      state.settings.colors[el.dataset.k] = el.dataset.v;
      save();
      applyTheme();
      render();
      break;
    case 'cloud-on':
      enableCloud();
      break;
    case 'cloud-backup':
      backupNow(true);
      break;
    case 'cloud-restore':
      restoreCloud();
      break;
    case 'cloud-off':
      disableCloud();
      break;
    case 'check-update':
      checkUpdate(true);
      break;
    case 'install-update':
      installUpdate();
      break;
    case 'export':
      exportData();
      break;
    case 'import':
      $('#import-file').click();
      break;
    case 'wipe':
      if (confirm('清空两个账本的所有记录和设置？建议先导出备份。') && confirm('再确认一次：清空后无法恢复。')) {
        state = defaultState();
        save();
        go('home');
        toast('已清空');
      }
      break;
  }
});

let barDrag = false;
document.addEventListener('pointerdown', (e) => {
  // 图表：按下选中柱子，再点同一根取消
  const svg = e.target.closest('svg[data-bars]');
  if (svg) {
    const i = barIndexAt(svg, e.clientX);
    ui.stat.sel = ui.stat.sel === i ? null : i;
    barDrag = true;
    applyBarSel();
  }
});
['pointerup', 'pointercancel', 'pointerleave'].forEach((t) =>
  document.addEventListener(t, () => {
    barDrag = false;
  })
);
document.addEventListener('pointermove', (e) => {
  if (!barDrag) return;
  const svg = document.querySelector('svg[data-bars]');
  if (!svg) return;
  const i = barIndexAt(svg, e.clientX);
  if (i !== ui.stat.sel) {
    ui.stat.sel = i;
    applyBarSel();
  }
});

/* 快捷栏拖动排序：按住一个分类拖到别的位置，松手保存 */
let qDrag = null;
function qDragPlace(e) {
  const el = qDrag.el;
  el.style.transform = 'none';
  const r = el.getBoundingClientRect();
  el.style.transform = `translate(${e.clientX - qDrag.offX - r.left}px, ${e.clientY - qDrag.offY - r.top}px) scale(1.12)`;
}
document.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.quick-preview [data-qid]');
  if (!el) return;
  const r = el.getBoundingClientRect();
  qDrag = { el, x: e.clientX, y: e.clientY, offX: e.clientX - r.left, offY: e.clientY - r.top, active: false };
});
document.addEventListener('pointermove', (e) => {
  if (!qDrag) return;
  if (!qDrag.active) {
    if (Math.hypot(e.clientX - qDrag.x, e.clientY - qDrag.y) < 5) return;
    qDrag.active = true;
    qDrag.el.classList.add('dragging');
    qDrag.el.parentElement.classList.add('sorting');
    navigator.vibrate?.(10);
  }
  const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.quick-preview [data-qid]');
  if (over && over !== qDrag.el) {
    const box = over.parentElement;
    const items = [...box.children];
    box.insertBefore(qDrag.el, items.indexOf(qDrag.el) < items.indexOf(over) ? over.nextSibling : over);
  }
  qDragPlace(e);
});
['pointerup', 'pointercancel'].forEach((t) =>
  document.addEventListener(t, () => {
    if (!qDrag) return;
    const { el, active } = qDrag;
    qDrag = null;
    if (!active) return;
    const box = el.parentElement;
    el.classList.remove('dragging');
    el.style.transform = '';
    box.classList.remove('sorting');
    const q = quickOf(ui.catKind);
    q.splice(0, q.length, ...[...box.children].map((x) => x.dataset.qid));
    save();
  })
);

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
  if (t.id?.startsWith('cl-')) cloudForm[t.id.slice(3)] = t.value;
  const d = ui.draft;
  if (!d) return;
  if (t.id === 'f-amount') {
    d.amountText = t.value;
    $('#conv').textContent = convText();
  } else if (t.id === 'f-note') {
    d.note = t.value;
    refreshSugs();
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
  } else if (s === 'sync-mine') {
    state.settings.syncMine = t.checked;
    save();
    toast(t.checked ? '双人账本里我付的会算进个人账本' : '个人账本不再包含双人账本的支出');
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

/* ---------- 桌面小组件 ---------- */
/** 本月汇总交给原生的小组件（金额是分，已换算成加币）。
 *  couple：me / ta 实际付的；gap / prevGap / allGap 和首页三行差额一样；
 *  shareMe / shareTa 是占比用的付出分量（只给对方的算两倍） */
function widgetData() {
  const m = thisMonth();
  const inMonth = (r) => counted(r) && r.date.startsWith(m);
  const mine = { out: 0, in: 0 };
  for (const r of mineView()) if (inMonth(r)) mine[r.kind === 'in' ? 'in' : 'out'] += cad(r);
  const couple = { me: 0, ta: 0, shareMe: 0, shareTa: 0, gap: gapOf(m, m), prevGap: gapOf(monthShift(m, -1), m), allGap: gapOf(null, m) };
  for (const r of state.records) {
    if (!inMonth(r)) continue;
    const ta = r.payer === 'ta';
    couple[ta ? 'ta' : 'me'] += cad(r);
    couple[ta ? 'shareTa' : 'shareMe'] += shareOf(r);
  }
  return { month: m, mine, couple, names: { me: state.settings.names.me || '我', ta: state.settings.names.ta || 'TA' }, colors: { ...state.settings.colors } };
}
let widgetTimer;
function pushWidget() {
  if (!Capacitor.isNativePlatform()) return;
  clearTimeout(widgetTimer);
  widgetTimer = setTimeout(() => LedgerWidget.update(widgetData()).catch(() => {}), 300);
}

/** 从小组件点进来：com.coupleledger.app://open?book=mine 或 ://new?book=couple&who=me
 *  不用 new URL()：旧版安卓 WebView 解析不出这种自定义链接的 host（new / open） */
function openFromWidget(url) {
  const m = /^com\.coupleledger\.app:\/\/(\w+)\/?\?(.*)$/.exec(url || '');
  if (!m) return;
  const q = new URLSearchParams(m[2]);
  const book = q.get('book');
  if (!BOOK[book]) return;
  if (ui.draft || ui.picker) closeSheet();
  ui.page = 'home';
  ui.book = book;
  ui.month = thisMonth();
  ui.filter = null;
  localStorage.setItem(BOOK_KEY, book);
  runRecurring();
  render();
  window.scrollTo(0, 0);
  const who = q.get('who');
  if (m[1] === 'new' && ['me', 'ta', 'out', 'in'].includes(who)) {
    openEditor(book, who);
    // 和在 App 里点「记账」一样：光标到金额，弹出键盘（不是用户点出来的，键盘要原生帮忙弹）
    setTimeout(() => {
      $('#f-amount')?.focus();
      if (Capacitor.isNativePlatform()) LedgerWidget.showKeyboard().catch(() => {});
    }, 320);
  }
}

/** 取走小组件留下的动作（取一次就清掉，不会重复打开） */
function takeWidgetAction() {
  if (!Capacitor.isNativePlatform()) return;
  LedgerWidget.take()
    .then((r) => r?.url && openFromWidget(r.url))
    .catch(() => {});
}
if (typeof __DEV__ !== 'undefined' && __DEV__) window.__openFromWidget = openFromWidget;

function refreshRecurring() {
  if (runRecurring()) render();
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    refreshRecurring();
    takeWidgetAction();
  }
  cloudTick();
});

if (Capacitor.isNativePlatform()) {
  App.addListener('backButton', back);
  App.addListener('resume', () => {
    refreshRecurring();
    takeWidgetAction();
  });
  LedgerWidget.addListener('action', takeWidgetAction);
  App.addListener('pause', cloudTick);
}

applyTheme();
runRecurring();
render();
pushWidget();
takeWidgetAction();
cloudTick();

// 只在电脑上 npm run dev 预览时：自动合并 shark-import.json（打包时 __DEV__ 是 false，这段会被去掉）
if (typeof __DEV__ !== 'undefined' && __DEV__) {
  fetch('/__dev/shark-import.json')
    .then((r) => (r.ok ? r.text() : null))
    .then((t) => t && mergeImport(t, true))
    .catch(() => {});
}
