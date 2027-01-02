import {
  SOON_DAYS, appliesToCard, attainableRate, calendarEvents, calendarFile, canBeFull, capSummary, channelView, daysUntil, diffRows, findUpdates, fullKey, fullRate, groupPromos,
  ignoreKey, isAccount, isIgnored, isNewOnly, isOutdated, isReward, markSeen, mergeChanges, mergeGroup, needsCode, ownLists, pendingGroups, promoStatus, registrationKey, registrationState, search, seenCard, skipKey, splitCodes, splitRefs, takeSnapshots, twDate, withTiers,
} from './logic.js';

// 本機從 repo 根目錄開 /site/；部署時 data/ 會放在網站根目錄底下。
const DATA = location.pathname.includes('/site/') ? '../data/' : 'data/';
const REGISTERED_KEY = 'khah-ho-khang.registered';
const MINE_KEY = 'khah-ho-khang.my-cards';
const TIERS_KEY = 'khah-ho-khang.my-tiers';
const SEEN_KEY = 'khah-ho-khang.seen';
const SNAPSHOT_KEY = 'khah-ho-khang.snapshots'; // 看過的優惠內容，用來列出「這次更新」
const CHANNEL_KEY = 'khah-ho-khang.channel';
const HINT_KEY = 'khah-ho-khang.hint'; // 看過「⋯」的說明
const NEW_CARDS_LIMIT = 3; // 新收錄的卡片超過這個數量就收合
const REPORT_URL = 'https://github.com/joy40217/khah-ho-khang/issues/new';
// entry 編號對應 Google 表單的題目，重建題目時要一起改，取得方式見 docs/google-form.md。
const GOOGLE_FORM = {
  url: 'https://docs.google.com/forms/d/e/1FAIpQLSduU6EEIW3ba7LxkwC1U5Yzy25U1veMVhl4FybulHn-yS1aBQ/viewform',
  type: 'entry.617288867',
  target: 'entry.272634273',
};
const BASE_LIMIT = 5;
const STUB_LENGTH = 9; // 回饋文字超過這個長度就不放進左邊的票根
const QUOTA_LENGTH = 20; // 名額文字超過這個長度就只放在細節
const TABS = [['pending', '待處理'], ['channel', '依通路'], ['cards', '依卡片']];
const PERIOD = { transaction: '單筆', month: '每月', quarter: '每季', statement: '每期帳單', campaign: '活動期間' };
const KIND = { perk: '卡片禮遇', limited: '限量活動', account: '帳戶活動' };
const AUDIENCE = { existing: '既有卡友', new: '新戶或新卡', payroll: '薪轉戶' };
const FREQUENCY = { month: '每月登錄', quarter: '每季登錄' };

const app = document.getElementById('app');
const searchInput = document.getElementById('search');
const searchStatus = document.getElementById('search-status');
// pinned：進入「依卡片」時已勾選的卡。勾選當下不重新排序，畫面才不會跳動。
// picking：「待處理」顯示快速選卡，按下完成才離開，勾第一張時不會馬上跳走。
const ui = { tab: 'pending', picking: false, channel: null, onlyMine: true, open: new Set(), pinned: new Set() };
const db = { cards: [], banks: [], channels: [], aliases: [], promos: [], demoNow: null };
let registered = load(REGISTERED_KEY, {});
let mine = new Set();
let tiers = load(TIERS_KEY, {}); // { 卡片 id: [選了哪些卡別] }
let seen = null;
let snapshots = {};
let incomplete = false;

const now = () => db.demoNow ?? Date.now();

// ---- 小工具 ----

// 文字一律以 textContent 放入，資料內容不會被當成 HTML。
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

function link(url, text, label) {
  if (!/^https?:\/\//.test(url ?? '')) return null;
  return h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `${text}：${label}（另開視窗）` }, text);
}

function sourceLink(promo, note) {
  const text = note ? promo.source_url && EVENT_SITES[new URL(promo.source_url).host] : '官網公告';
  return text ? link(promo.source_url, text, promo.title) : null;
}

function load(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function save(key, value, quiet = false) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    if (!quiet) showError('瀏覽器不允許儲存資料，重新整理後勾選會消失。');
  }
}

// from 是按下的勾選框或按鈕，重畫後讓它所在的優惠留在畫面上。
function setRegistered(promos, key, value, from) {
  const card = from.closest('.promo');
  const before = [from, card].map((el) => el.getBoundingClientRect().top);
  const index = sameScope(card).indexOf(card);
  registered = { ...load(REGISTERED_KEY, registered) };
  for (const promo of promos) {
    if (value) registered[key(promo)] = true;
    else delete registered[key(promo)];
  }
  save(REGISTERED_KEY, registered);
  render();
  keepInView(card, index, from.dataset.focus, before, promos);
}

// 列在同一區的優惠卡片。
const sameScope = (card) => [...document.querySelectorAll('.promo')].filter((el) => el.dataset.scope === card.dataset.scope);

function keepInView(card, index, focus, [fromTop, cardTop], moved) {
  const { key, ids } = card.dataset;
  const shown = sameScope(card);
  const same = shown.find((el) => el.dataset.key === key);
  if (same) {
    // 按的那一列還在就固定那一列，不在就固定整張卡。
    const row = same.querySelector(`[data-focus="${CSS.escape(focus)}"]`);
    window.scrollBy(0, row ? row.getBoundingClientRect().top - fromTop : same.getBoundingClientRect().top - cardTop);
    // 勾選的那一家移走後，鍵盤焦點回到「逐家勾選」。
    if (document.activeElement === document.body) same.querySelector('.detail summary')?.focus({ preventScroll: true });
    return;
  }
  // 整組只剩一家時會變成另一張卡，把它移到畫面中間並標示。
  const left = ids.split(' ').find((id) => !moved.some((p) => p.id === id));
  const rest = left && shown.find((el) => el.dataset.ids.split(' ').includes(left));
  if (rest) {
    showItems([rest], rest.querySelector('.act-end input, .dots'));
    return;
  }
  // 整張都移走時不捲動，接著處理下一則。這一區沒有其他優惠時，鍵盤焦點回到切換列。
  if (document.activeElement !== document.body) return;
  const next = shown[Math.min(index, shown.length - 1)]?.querySelector('.act-end input, .dots, .more');
  (next ?? document.querySelector('.tabs [aria-pressed="true"]'))?.focus({ preventScroll: true });
}

// 略過已經下架的卡片，否則「只看擁有的卡」會變成空白。
const loadMine = (fallback = []) =>
  new Set(load(MINE_KEY, fallback).filter((id) => db.cards.some((c) => c.id === id)));

function setMine(id, value) {
  mine = loadMine([...mine]);
  if (value) mine.add(id);
  else mine.delete(id);
  save(MINE_KEY, [...mine]);
  // 勾選過就算看過，之後取消勾選也不會再提示新收錄。
  if (value) rememberSeen(currentUpdates());
  render();
}

function setTier(card, tier, value) {
  const picked = new Set(load(TIERS_KEY, tiers)[card.id]);
  if (value) picked.add(tier);
  else picked.delete(tier);
  tiers = { ...load(TIERS_KEY, tiers), [card.id]: card.tiers.filter((t) => picked.has(t)) };
  save(TIERS_KEY, tiers);
  // 只補上新選卡別的內容，不標為已讀，選錯再選回來時更新提示才不會消失。
  snapshots = { ...snapshots, ...takeSnapshots(myDb(), mine, seen, snapshots, incomplete) };
  save(SNAPSHOT_KEY, snapshots, true);
  render();
}

// 帶上卡別的資料，用在只跟「擁有的卡」有關的判斷。
const myDb = () => ({ promos: db.promos, cards: withTiers(db.cards, tiers) });
const currentUpdates = () => findUpdates(myDb(), mine, seen, now());

// 沒有未讀更新的項目記成目前的版本，之後才勾選的卡片不會把舊優惠當成更新。
function rememberSeen(updates) {
  seen = markSeen(db, seen, updates, incomplete);
  snapshots = takeSnapshots(myDb(), mine, seen, snapshots, incomplete);
  save(SNAPSHOT_KEY, snapshots, true);
  save(SEEN_KEY, seen, true);
}

// 兩種提示各自標為已讀，不影響另一種。
function dismissNewCards() {
  rememberSeen({ ...currentUpdates(), newCards: [] });
  ui.open.delete('new-cards');
  render();
}

function dismissUpdates() {
  rememberSeen({ ...currentUpdates(), cards: [], promos: [] });
  ui.open.delete('updates');
  render();
}

function openTab(key) {
  ui.tab = key;
  ui.picking = false;
  ui.pinned = new Set(mine);
  searchInput.value = '';
  render();
  // 切換列固定在上方，捲到下面時切換，要回到新內容的開頭。
  const tabs = document.querySelector('.tabs');
  const start = tabs.nextElementSibling.getBoundingClientRect().top + window.scrollY - tabs.offsetHeight - 20;
  if (window.scrollY > start) window.scrollTo(0, start);
}

function showError(message) {
  const el = document.getElementById('errors');
  el.textContent = message;
  el.hidden = false;
}

const money = (n) => `NT$${n.toLocaleString('en-US')}`;
const CURRENCY = { JPY: '日圓' };
const SPEND_TYPE = { single: '單筆', total: '累積' };

// 例如「單筆 NT$1,000」「累積 NT$3,000」。官網沒寫怎麼算時寫「滿 NT$1,000」，有多個門檻時加上「起」。
function minSpendText(p) {
  if (p.min_spend === null) return null;
  const amount = p.min_spend_currency ? `${p.min_spend.toLocaleString('en-US')} ${CURRENCY[p.min_spend_currency]}` : money(p.min_spend);
  return `${SPEND_TYPE[p.min_spend_type] ?? '滿'} ${amount}${p.min_spend_from ? ' 起' : ''}`;
}

function dateText(s) {
  const [y, m, d] = twDate(Date.parse(s.length === 10 ? `${s}T00:00:00+08:00` : s)).split('-').map(Number);
  const day = y === Number(twDate(now()).slice(0, 4)) ? `${m}/${d}` : `${y}/${m}/${d}`;
  return s.length === 10 ? day : `${day} ${new Date(Date.parse(s) + 8 * 36e5).toISOString().slice(11, 16)}`;
}

function periodText({ start_date: start, end_date: end }) {
  if (!start && !end) return '活動期間未載明';
  if (!end) return `${dateText(start)} 起・結束日未載明`;
  if (!start) return `至 ${dateText(end)}・開始日未載明`;
  // 跨年的活動兩邊都寫年份，只有一邊寫會看不出在哪一年結束。
  const text = start.slice(0, 4) === end.slice(0, 4) ? dateText : (s) => s.split('-').map(Number).join('/');
  return `${text(start)}–${text(end)}`;
}

function daysText(s) {
  const days = daysUntil(s, now());
  if (days === 0) return '今天';
  return days === 1 ? '明天' : `剩 ${days} 天`;
}

const bankName = (id) => db.banks.find((b) => b.id === id)?.name ?? id;
// 銀行限制連結時，只有這些主辦方自己的活動網頁可以放連結。增加前先看對方的網站條款，測試裡的 EVENT_HOSTS 也要一起改。
const EVENT_SITES = { 'web-tw-pay.line.me': 'LINE Pay 活動網頁', 'www.shopback.com.tw': 'ShopBack 專區', 'www.npcgas.com.tw': '全國加油站活動網頁' };
const linkNote = (id) => db.banks.find((b) => b.id === id)?.link_note ?? null;
const cardName = (card) => `${bankName(card.bank)} ${card.name}`;
// 同一則優惠的卡片都屬於同一家銀行，銀行名稱只寫一次。
const cardNames = (cards) => cards.map((c, i) => (i === 0 ? cardName(c) : c.name)).join('、');
// 用銀行代表色畫的小卡片，顏色寫在 style.css。
const cardIcon = (bank) => h('span', { class: 'card-icon', 'data-bank': bank, 'aria-hidden': 'true' });
const myCards = () => myDb().cards.filter((c) => mine.has(c.id));
// 卡別加上國際組織，訪客看卡面標誌就能對照。訪客瀏覽器裡的舊內容可能已經有加，不重複。
const TIER_BRANDS = [['御璽', 'VISA'], ['鈦金', 'Mastercard'], ['晶緻', 'JCB']];
function tierName(tier) {
  const brand = TIER_BRANDS.find(([name]) => tier.includes(name))?.[1];
  return brand && !tier.includes('（') ? `${tier}（${brand}）` : tier;
}
const isMine = (promo) => myCards().some((c) => appliesToCard(promo, c));

// ---- 優惠卡片 ----

// 只帶入公開的優惠名稱和 id，不帶訪客的勾選紀錄。
function openReport(promo, cards, count) {
  // 參數名稱對應 report-error.yml 的欄位 id。
  const target = `${cardNames(cards)}｜${promo.title}`;
  const id = count > 1 ? `${promo.id} 等 ${count} 筆` : promo.id;
  const params = new URLSearchParams({
    template: 'report-error.yml', title: `[回報錯誤] ${target}`, target, promo_id: id,
  });
  const formParams = new URLSearchParams([
    ['usp', 'pp_url'], [GOOGLE_FORM.type, '回報錯誤'], [GOOGLE_FORM.target, `${target}（編號 ${id}）`],
  ]);
  const choice = (url, text, note) => {
    const item = link(url, text, promo.title);
    item.append(h('span', { class: 'muted' }, note));
    item.addEventListener('click', () => dialog.close());
    return item;
  };
  // 放在 body，重畫 app 時不受影響。關閉後焦點會自動回到原本的按鈕。
  const dialog = h('dialog', {
    class: 'report', 'aria-labelledby': 'report-title',
    onclick: (e) => { if (e.target === dialog) dialog.close(); },
    onclose: () => dialog.remove(),
  },
  h('div', { class: 'report-body' },
    h('h2', { id: 'report-title' }, '回報錯誤'),
    h('p', { class: 'muted' }, target),
    choice(`${REPORT_URL}?${params}`, '用 GitHub 回報', '需要 GitHub 帳號'),
    choice(`${GOOGLE_FORM.url}?${formParams}`, '匿名回報（Google 表單）', '不用登入，但處理較慢'),
    h('button', { type: 'button', class: 'report-close', onclick: () => dialog.close() }, '取消')));
  document.body.append(dialog);
  dialog.showModal();
}

// 只有文字，用在比對更新和計算長度。
const refPlain = (text) => splitRefs(text, db.promos).map((part) => (part.title ? `「${part.title}」` : part)).join('');

// 優惠說明、不適用、疊加和注意事項裡指名的優惠可以點開來看。已經結束的只寫名稱。
function refText(text) {
  return splitRefs(text, db.promos).map((part) => {
    if (!part.title) return part;
    if (promoStatus(part, now()) === 'ended') return `「${part.title}」`;
    // 用連結而不用按鈕，標題太長時才能跟著文字換行。
    return h('a', {
      href: '#', class: 'ref', role: 'button', 'aria-haspopup': 'dialog',
      onclick: (e) => {
        e.preventDefault();
        openPeek(part);
      },
      onkeydown: (e) => {
        if (e.key !== ' ') return;
        e.preventDefault();
        openPeek(part);
      },
    }, part.title);
  });
}

// 在原本的位置上打開另一則優惠，關閉後不用重新找剛才看到哪裡。只供查看，勾選要到原本的清單。
let peek = null;
function openPeek(promo) {
  const close = () => peek.close();
  const body = h('div', { class: 'peek-body' },
    h('h2', { id: 'peek-title', tabindex: '-1' }, '相關優惠'),
    promoCard(promo, { cards: db.cards, peek: true }),
    h('button', { type: 'button', class: 'peek-close', onclick: close }, '關閉'));
  if (!peek) {
    const dialog = h('dialog', {
      class: 'peek', 'aria-labelledby': 'peek-title',
      onclick: (e) => { if (e.target === dialog) close(); },
      onclose: () => {
        dialog.remove();
        peek = null;
      },
    });
    peek = dialog;
    document.body.append(dialog);
  }
  // 從這裡再點另一則時，直接換內容，不會越疊越多層。
  peek.replaceChildren(body);
  if (!peek.open) peek.showModal();
  peek.scrollTop = 0;
  body.firstChild.focus({ preventScroll: true });
}

const codeName = (promo) => (promo.requirements.some((text) => text.includes('推薦代碼')) ? '推薦代碼' : '優惠碼');
const codePlain = (promo) => (text) => splitCodes(text, promo, now()).map((part) => part.code ?? part).join('');

// 點優惠碼就複製。瀏覽器不允許時改為選取文字，讓訪客自己複製。
// 不用按鈕元件，才能和前後的文字對齊，也才選取得到。
const codeText = (promo) => (text) => splitCodes(text, promo, now()).map((part) => {
  if (!part.code) return part;
  const status = h('span', { class: 'copied', role: 'status' });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(part.code);
      status.textContent = '已複製';
    } catch {
      window.getSelection().selectAllChildren(code);
      status.textContent = '請手動複製';
    }
    setTimeout(() => { status.textContent = ''; }, 2000);
  };
  const code = h('code', {
    role: 'button', tabindex: '0', title: '點一下複製', 'aria-label': `複製${codeName(promo)} ${part.code}`,
    onclick: copy,
    onkeydown: (e) => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault();
      copy();
    },
  }, part.code);
  return h('span', { class: 'code' }, code, status);
});

function downloadCalendar(promo, cards) {
  const file = new Blob([calendarFile(promo, cardNames(cards), now())], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(file);
  h('a', { href: url, download: `${promo.id}.ics` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// 用畫面上的文字比對，訪客看到的才會和卡片內容一致。
function promoRows(p) {
  const reg = p.registration;
  const rate = fullRate(p);
  return [
    ['標題', p.title],
    ['類型', KIND[p.kind] ?? '消費回饋'],
    ['對象', AUDIENCE[p.audience]],
    ['適用卡別', p.tiers?.map(tierName)],
    ['回饋', p.reward_text ?? (rate === null ? '未載明' : `${p.is_max_rate ? '最高 ' : ''}${rate}% ${p.reward_unit}`)],
    ['回饋組成', p.components.map((part) => partText(part, p.reward_unit))],
    ['活動期間', periodText(p)],
    ['通路', p.channels],
    ['指定商店', p.merchants],
    ['地區', p.regions],
    ['付款方式', p.payment_methods],
    ['條件', p.requirements.map(codePlain(p))],
    ['最低消費', minSpendText(p)],
    ['優惠說明', p.reward_usage.map(refPlain)],
    ['排除項目', p.exclusions.map(refPlain)],
    ['疊加', refPlain(p.stacking)],
    ['回饋名額', p.quota],
    ['注意事項', p.notes?.map(refPlain)],
    ['登錄', reg ? FREQUENCY[reg.frequency] ?? '需登錄' : '免登錄'],
    ['登錄時間', reg?.windows.map(({ opens_at: opens, closes_at: closes }) =>
      [opens && `${dateText(opens)} 開放`, closes && `${dateText(closes)} 截止`].filter(Boolean).join('、'))],
    ['登錄名額', reg?.quota],
    ['登錄方式', reg?.method],
  ];
}

const cardRows = (card) => [
  ['基本回饋', baseText(card)],
  ['回饋單位', card.reward_unit],
  ['沒有基本回饋', noBaseText(card)],
  ['正卡年費', card.annual_fee === null ? '未載明' : money(card.annual_fee)],
  ['免年費', card.fee_waiver ?? '未載明'],
];

// 一項換一項寫成「舊 → 新」，其他分成新增和移除。
function changesBox(changes) {
  if (changes.length === 0) return null;
  const old = (text) => [h('span', { class: 'sr-only' }, '原本是'), h('del', {}, text)];
  const line = (names, ...content) => h('li', {}, names.length > 0 && h('b', {}, `${names.join('、')}：`), ...content);
  // 短的寫在同一行，長的一項一行。
  const rows = (items) => (items.join('').length > 40 ? items : [items.join('、')]);
  return h('div', { class: 'changes' }, h('b', {}, '這次更新'),
    h('ul', { class: 'points' }, changes.map(({ label, removed, added, names }) =>
      (removed.length === 1 && added.length === 1
        ? line(names, `${label}：`, old(removed[0]), ' → ', added[0])
        : [
          removed.length > 0 && rows(removed).map((text) => line(names, `移除${label}：`, h('del', {}, text))),
          added.length > 0 && rows(added).map((text) => line(names, `新增${label}：`, text)),
        ]))));
}

// 沒有舊內容可以比對時不顯示，例如第一次使用這個功能。
const promoChanges = (promos) => mergeChanges(promos.filter((p) => snapshots[p.id]).map((p) => ({
  name: p.merchants.join('、') || p.title,
  changes: diffRows(promoRows(snapshots[p.id]), promoRows(p)),
})));

function cardUpdate(card) {
  const old = seenCard(card, seen);
  const changes = old ? diffRows(cardRows(old), cardRows(card)).map((c) => ({ ...c, names: [] })) : [];
  return h('div', { class: 'card-update' }, h('b', {}, cardName(card)),
    changesBox(changes) ?? h('p', {}, '基本回饋或年費有變動，請到「依卡片」查看。'));
}

const capAmount = (cap, unit) => (unit === '現金' ? money(cap) : `${cap.toLocaleString('en-US')} ${unit}`);

function capText(part, unit) {
  if (part.cap_type === 'none') return '無上限';
  if (part.cap_type !== 'amount') return '上限未載明';
  return `${PERIOD[part.cap_period] ?? ''}上限 ${capAmount(part.cap, unit)}`;
}

const partRate = (part) => part.rate_text ?? (part.rate === null ? '未載明' : `${part.rate}%`);
const partText = (part, unit) =>
  `${partRate(part)} ${part.label}・${capText(part, unit)}${part.needs_registration ? '・需登錄' : ''}`;

function registrationText(promo, { state, window, reopened }) {
  const soon = (s) => daysUntil(s, now()) <= SOON_DAYS;
  switch (state) {
    case 'none': return { text: '免登錄' };
    case 'done': return { text: '已完成登錄', tone: 'done' };
    case 'skipped': return { text: '不符資格' };
    case 'closed': return { text: '登錄已截止' };
    case 'full':
      if (!window) return { text: '已額滿・下次開放時間未公布' };
      return { text: `已額滿・${dateText(window.opens_at)} 再開放登錄・${daysText(window.opens_at).replace('剩', '還有')}`, tone: soon(window.opens_at) && 'urgent' };
    case 'waiting':
      return { text: `${dateText(window.opens_at)} 開放登錄・${daysText(window.opens_at).replace('剩', '還有')}`, tone: soon(window.opens_at) && 'urgent' };
    default:
      if (!window?.closes_at) return { text: `${reopened ? '重新開放登錄' : '需登錄'}・登錄截止日未載明`, tone: promo.end_date && soon(promo.end_date) && 'urgent' };
      return { text: `${reopened ? '重新開放登錄・' : ''}登錄截止 ${dateText(window.closes_at)}・${daysText(window.closes_at)}`, tone: soon(window.closes_at) && 'urgent' };
  }
}

function facts(rows) {
  const shown = rows.filter(([, value]) => value);
  if (shown.length === 0) return null;
  return h('dl', { class: 'facts' }, shown.map(([name, value]) => [h('dt', {}, name), h('dd', {}, value)]));
}

// 短的用頓號連成一行，長的改成列點。plain 是純文字，用來算長度；rich 是畫面上的內容，可以有連結。
function lines(items = [], plain = (text) => text, rich = plain) {
  if (items.length === 0) return null;
  if (items.length < 2 || items.map(plain).join('、').length <= 30) {
    return h('span', {}, items.map((item, i) => [i > 0 && '、', rich(item)]));
  }
  return h('ul', { class: 'points' }, items.map((item) => h('li', {}, rich(item))));
}
const requirementLines = (promo, items = promo.requirements) => lines(items, codePlain(promo), codeText(promo));
const noteLines = (notes) => lines(notes, refPlain, refText);

// 回饋率依商家而定時，商店名稱後面寫的是合計，要說明清楚。
const merchantText = ({ components, merchants }) => (merchants.length > 0 && components.some((c) => c.rate_text)
  ? [h('div', { class: 'muted' }, '數字是合計回饋率'), merchants.join('、')]
  : merchants.join('、'));

function tick(text, promo, key, checked, onchange) {
  return h('label', { class: 'check' },
    h('input', {
      type: 'checkbox', checked, 'data-focus': key, 'aria-label': `${text}：${promo.title}`,
      onchange: (e) => onchange(e.target.checked, e.target),
    }), text);
}

const doneTick = (promo, reg) => tick('已登錄', promo, `reg:${promo.id}`, reg.state === 'done',
  (value, from) => setRegistered([promo], (p) => registrationKey(p, now()), value, from));

// 標記時算在現在這次開放；取消時要清掉畫面上看到的那一次，網頁開著跨過開放時間也不會清錯。
const fullMark = (value) => (promo) => fullKey(promo, value ? now() : drawnAt);

const canRegister = (reg) => ['open', 'waiting', 'full'].includes(reg.state);

// 全站共用一個選單，放在 body 才不會被優惠卡片的邊緣切掉。
const menu = h('div', { class: 'menu', role: 'group', hidden: true });
let menuButton = null;
let hintSeen = load(HINT_KEY, false);
document.body.append(menu);

function closeMenu(refocus) {
  if (menu.hidden) return;
  menu.hidden = true;
  menuButton.setAttribute('aria-expanded', 'false');
  if (refocus) menuButton.focus({ preventScroll: true });
}

// 第一次使用時，在第一則有「⋯」的優惠底下說明用途。按「知道了」或打開過選單就不再出現。
function showHint() {
  if (hintSeen) return;
  document.querySelector('.view > .group > .promo .dots')?.closest('.promo').after(
    h('div', { class: 'hint', role: 'note' },
      h('p', {}, '已額滿、不符資格或沒興趣？按「⋯」就能移開。'),
      h('button', {
        type: 'button', 'data-focus': 'hint',
        onclick: () => {
          const { focus } = document.querySelector('.hint').previousElementSibling.querySelector('.dots').dataset;
          forgetHint();
          document.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
        },
      }, '知道了')));
}

function forgetHint() {
  hintSeen = true;
  save(HINT_KEY, true, true);
  document.querySelector('.hint')?.remove();
}

function toggleMenu(button, label, choices) {
  forgetHint();
  const same = !menu.hidden && menuButton === button;
  closeMenu(same);
  if (same) return;
  menuButton = button;
  button.setAttribute('aria-expanded', 'true');
  menu.setAttribute('aria-label', label);
  menu.replaceChildren(...choices.map(({ text, pick }) => h('button', {
    type: 'button',
    onclick: () => {
      closeMenu(true);
      pick(button);
    },
  }, text)));
  menu.hidden = false;
  // 靠右對齊按鈕，下方放不下時改放上方。
  const at = button.getBoundingClientRect();
  const below = at.bottom + menu.offsetHeight + 8 <= window.innerHeight;
  menu.style.top = `${window.scrollY + (below ? at.bottom : at.top - menu.offsetHeight)}px`;
  menu.style.left = `${window.scrollX + at.right - menu.offsetWidth}px`;
  menu.firstChild.focus({ preventScroll: true });
}

document.addEventListener('pointerdown', (e) => {
  if (!menu.contains(e.target) && !menuButton?.contains(e.target)) closeMenu(false);
});
window.addEventListener('resize', () => closeMenu(false));
menu.addEventListener('keydown', (e) => {
  // 按 Tab 時先回到按鈕，再移到下一個項目。
  if (e.key === 'Escape' || e.key === 'Tab') closeMenu(true);
});

// 一組裡每家店各自的條件和勾選，收合在整組的卡片裡。
function memberList(promo, states, groupReg, detailKey) {
  const ticks = promo.registration && isMine(promo);
  const rows = states.map(({ promo: member, reg }) => {
    const own = ownLists(member, promo);
    const details = facts([
      ['限制', [...own.regions, ...own.payment_methods.map((m) => `限 ${m}`)].join('、')],
      ['條件', requirementLines(member, own.requirements)],
      ['優惠說明', noteLines(own.reward_usage)],
      ['不適用', noteLines(own.exclusions)],
      ['注意事項', noteLines(own.notes)],
    ]);
    if (!ticks && !details) return null;
    const ignored = isIgnored(member, registered, reg.state);
    const text = registrationText(member, reg);
    return h('div', { class: 'member' },
      h('div', { class: 'member-head' },
        h('b', {}, member.merchants.join('、') || member.title),
        ticks && h('div', { class: 'checks' },
          canRegister(reg) && tick('沒興趣', member, `ignore:${member.id}`, ignored,
            (value, from) => setRegistered([member], ignoreKey, value, from)),
          !ignored && canBeFull(member, reg.state) && tick('已額滿', member, `full:${member.id}`, reg.state === 'full',
            (value, from) => setRegistered([member], fullMark(value), value, from)),
          !ignored && ['open', 'done'].includes(reg.state) && doneTick(member, reg))),
      (reg.state !== groupReg.state || (reg.reopened && !groupReg.reopened)) && reg.state !== 'done' && h('div', { class: `status ${text.tone || ''}` }, text.text),
      details);
  }).filter(Boolean);
  if (rows.length === 0) return null;
  const name = ticks ? '逐家勾選' : '個別商店的條件';
  return fold(`members:${detailKey}`, ticks ? `${name}（${rows.length} 家）` : name, () => rows, name);
}

// 一組算一則，和畫面上的卡片數一致。
const countItems = (items) => groupPromos(items).length;
// 快結束的在前，沒寫結束日的在最後。
const byEnd = (a, b) => (a.end_date ?? '9999').localeCompare(b.end_date ?? '9999');
const countPromos = (promos) => countItems(promos.map((promo) => ({ promo })));

// 同一組的優惠收成一張卡，只剩一筆時照一般優惠顯示。
function promoCards(items, options = () => ({}), key) {
  const groups = groupPromos(items, key);
  return groups.map((group, i) => {
    const promos = group.map((item) => item.promo);
    const own = options(group[0], i, groups.length);
    return promos.length > 1 ? promoCard(mergeGroup(promos), { ...own, members: promos }) : promoCard(promos[0], own);
  });
}

// 收合時也要看得到的限制，看錯會白刷的都放這裡，其餘放在細節。
function keyFacts(promo, cards, { outdated, badge, kind }) {
  const cap = capSummary(promo.components);
  const unit = promo.reward_unit === 'LINE POINTS' ? '點' : promo.reward_unit;
  // 只列這張卡（或訪客選的）卡別，全部適用的卡別寫在細節。
  const own = promo.tiers?.filter((t) => cards.some((c) => (c.picked ?? c.tiers).includes(t))) ?? [];
  const tierNames = own.length > 0 ? own : promo.tiers ?? [];
  return [
    badge && [badge, 'mark'],
    outdated && ['可能不是最新', 'reminder'],
    kind && [kind, 'mark'],
    promo.audience === 'new' && [isAccount(promo) ? '限帳戶新戶' : '限新戶或新卡', 'mark'],
    promo.audience === 'payroll' && ['限薪轉戶', 'mark'],
    promoStatus(promo, now()) === 'upcoming' && [`${dateText(promo.start_date)} 開始`, 'mark'],
    cap?.type === 'amount' && [`${PERIOD[cap.cap_period] ?? ''}${cap.partial ? '加碼' : ''}上限${cap.count > 1 ? '合計' : ''} ${capAmount(cap.cap, unit)}`],
    cap?.type === 'mixed' && ['各段上限不同'],
    cap?.type === 'unknown' && ['上限未載明'],
    cap?.type === 'none' && ['無上限'],
    promo.min_spend !== null && [minSpendText(promo)],
    needsCode(promo) && [`要輸入${codeName(promo)}`],
    tierNames.length > 0 && [`限${tierNames.length > 1 ? tierNames.join('、') : tierName(tierNames[0])}`],
    promo.regions.length > 0 && [promo.regions.length > 2 ? '限指定地區' : `限${promo.regions.join('、')}`],
    promo.payment_methods.length > 0 && [promo.payment_methods.length > 2 ? '限指定付款方式' : `限${/^\w/.test(promo.payment_methods[0]) ? ' ' : ''}${promo.payment_methods.join('、')}`],
    promo.quota && promo.quota.length <= QUOTA_LENGTH && (promo.kind === 'limited' || isAccount(promo)) && [`名額 ${promo.quota}`],
    promo.end_date
      ? [`到 ${dateText(promo.end_date)}`, daysUntil(promo.end_date, now()) <= SOON_DAYS && 'urgent']
      : ['結束日未載明'],
    !promo.registration && ['免登錄'],
  ].filter(Boolean);
}

function promoCard(promo, { cards, inCard, badge, flag, place, members, showChanges, peek: peeking } = {}) {
  const states = (members ?? [promo]).map((p) => ({ promo: p, reg: registrationState(p, registered, now()) }));
  // 組內勾選不一致時，整組顯示還沒勾選的狀態，個別狀態寫在每家店。
  const reg = states.every((s) => s.reg.state === states[0].reg.state)
    ? { ...states[0].reg, reopened: states.every((s) => s.reg.reopened) } : registrationState(promo, {}, now());
  const regText = registrationText(promo, reg);
  const shownCards = (cards ?? myCards()).filter((c) => appliesToCard(promo, c));
  const rate = fullRate(promo);
  const attainable = attainableRate(promo, reg.state);
  const outdated = shownCards.some((c) => isOutdated(c, now()));
  const note = linkNote(promo.bank);
  const own = isMine(promo) && !peeking;
  const ticks = promo.registration && own;
  const ignorable = ticks ? states.filter((s) => canRegister(s.reg)) : [];
  const ignored = ignorable.length > 0 && ignorable.every((s) => isIgnored(s.promo, registered, s.reg.state));
  // 已經標過的，就算後來取消勾選卡片也能復原。
  const skippable = ignored ? [] : states.filter((s) => s.reg.state === 'skipped' || (own && (s.reg.state === 'none' || canRegister(s.reg))));
  // 整組一起標時，略過個別標過沒興趣的店家。
  const wanted = ticks ? states.filter((s) => !isIgnored(s.promo, registered, s.reg.state)) : [];
  // 標過已額滿的也不算，才不會被改成已登錄。單則優惠用旁邊的勾選框。
  const registrable = members ? wanted.filter((s) => ['open', 'done'].includes(s.reg.state)) : [];
  const limited = wanted.filter((s) => canBeFull(s.promo, s.reg.state));
  const allFull = limited.every((s) => s.reg.state === 'full');
  const checkbox = ticks && !members && !ignored && ['open', 'done'].includes(reg.state);
  const whole = members ? '皆' : '';
  // 放在「已登錄」旁邊的「⋯」選單，已經選過的改成取消。
  const choice = (name, items, key, chosen) => items.length > 0 && {
    text: `${chosen ? '取消' : ''}${whole}${name}`,
    pick: (from) => setRegistered(items.map((s) => s.promo), key, !chosen, from),
  };
  const choices = [
    choice('已登錄', registrable, (p) => registrationKey(p, now()), registrable.every((s) => s.reg.state === 'done')),
    choice('已額滿', limited, fullMark(!allFull), allFull),
    choice('不符資格', skippable, skipKey, skippable.every((s) => s.reg.state === 'skipped')),
    choice('沒興趣', ignorable, ignoreKey, ignored),
  ].filter(Boolean);
  // 整組的卡片用組名，勾選後組內第一家換人也不受影響。
  const cardKey = members ? `${promo.bank}:${promo.group}` : promo.id;
  // 同一則優惠或同一組可能同時出現在不同地方，各自展開。
  const scope = ['detail', flag, place, inCard && cards[0].id].filter(Boolean).join(':');
  const detailKey = `${scope}:${cardKey}`;
  const open = ui.open.has(detailKey);
  const missed = { skipped: '你不符合登錄資格，', full: '' }[reg.state] ?? '已錯過登錄，';
  // 回饋文字太長時，票根改寫類型，完整文字放在標題下方。
  const text = promo.reward_text ?? (rate === null ? '未載明' : null);
  const long = text !== null && text.length > STUB_LENGTH;
  const stub = long ? KIND[promo.kind] ?? '回饋' : text;
  const toggle = () => {
    if (open) ui.open.delete(detailKey);
    else ui.open.add(detailKey);
    render();
  };

  return h('article', { class: 'promo', 'data-key': detailKey, 'data-scope': scope, 'data-ids': states.map((s) => s.promo.id).join(' ') },
    h('div', { class: 'promo-main' },
      flag && h('p', { class: 'flag' }, flag),
      // 列在單一卡片底下時，不用重複卡名。
      !inCard && h('p', { class: 'card-name' }, cardIcon(promo.bank), cardNames(shownCards)),
      h('h3', {}, promo.title),
      long && h('p', { class: 'reward' }, text),
      members && h('p', { class: 'shops' }, promo.merchants.join('、')),
      h('ul', { class: 'keys' }, keyFacts(promo, shownCards, { outdated, badge, kind: !long && KIND[promo.kind] })
        .map(([fact, tone]) => h('li', { class: tone }, fact))),
      (promo.registration || reg.state === 'skipped') && h('p', { class: `status ${regText.tone || (reg.state === 'open' ? 'todo' : '')}` }, regText.text),
      promo.registration && attainable !== rate && h('p', { class: 'notice' },
        attainable > 0
          ? `${missed}目前只能拿到 ${attainable}%。`
          : `${missed}${reg.state === 'full' ? '目前' : ''}拿不到這項回饋。`)),
    h('div', { class: `rate${stub === null ? '' : ' text'}` },
      stub !== null ? h('strong', {}, stub) : [
        promo.is_max_rate && h('small', {}, '最高'),
        h('strong', { class: String(rate).length > 3 && 'wide' }, String(rate), h('span', {}, '%')),
        h('small', {}, promo.reward_unit)]),

    showChanges && changesBox(promoChanges(members ?? [promo])),

    !peeking && h('div', { class: 'promo-act' },
      h('button', {
        type: 'button', class: 'more', 'aria-expanded': String(open), 'data-focus': detailKey, onclick: toggle,
      }, open ? '收起' : `看細節${members && ticks ? '、逐家勾選' : ''}`,
      !open && promo.requirements.length > 0 && h('span', { class: 'muted' }, `${promo.requirements.length} 項條件`),
      h('span', { class: 'sr-only' }, `：${promo.title}`)),
      (checkbox || choices.length > 0) && h('div', { class: 'act-end' },
        checkbox && doneTick(promo, reg),
        choices.length > 0 && h('button', {
          type: 'button', class: 'dots', 'data-focus': `menu:${detailKey}`, title: choices.map((c) => c.text).join('、'),
          'aria-label': `其他選項：${promo.title}`, 'aria-expanded': 'false',
          onclick: (e) => toggleMenu(e.currentTarget, promo.title, choices),
        }))),

    (open || peeking) && promoDetail());

  // 展開後才產生。
  function promoDetail() {
    return h('div', { class: 'detail' },
      promo.components.length > 0 && h('ul', { class: 'parts' }, promo.components.map((part) =>
        h('li', {}, h('b', {}, partRate(part)),
          h('span', {}, part.label, h('small', {}, `${capText(part, promo.reward_unit)}${part.needs_registration ? '・需登錄' : ''}`))))),

      facts([
        ['官網名稱', promo.official_name],
        ['期間', periodText(promo)],
        ['適用卡別', promo.tiers?.map(tierName).join('、')],
        ['通路', !isAccount(promo) && promo.channels.join('、')],
        ['地區', promo.regions.join('、')],
        ['付款方式', promo.payment_methods.join('、')],
        ['指定商店', merchantText(promo)],
        ['條件', requirementLines(promo)],
        ['最低消費', minSpendText(promo)],
        ['登錄', promo.registration && [FREQUENCY[promo.registration.frequency],
          promo.registration.quota && `名額 ${promo.registration.quota}`, promo.registration.method].filter(Boolean).join('・')],
        ['優惠說明', noteLines(promo.reward_usage)],
        ['不適用', noteLines(promo.exclusions)],
        ['疊加', promo.stacking && h('span', {}, refText(promo.stacking))],
        [promo.kind === 'limited' || isAccount(promo) ? '名額' : '回饋名額', promo.quota],
        ['注意事項', noteLines(promo.notes)],
      ]),

      members && memberList(promo, states, reg, detailKey),

      note && h('p', { class: 'muted' }, note),

      h('div', { class: 'promo-foot' },
        h('div', { class: 'links' },
          !note && reg.state === 'open' && link(promo.registration.url, '前往登錄', promo.title),
          sourceLink(promo, note),
          canRegister(reg) && calendarEvents(promo, now()).length > 0 && h('button', {
            type: 'button', class: 'text-button', 'data-focus': `ics:${detailKey}`,
            'aria-label': `加入行事曆：${promo.title}`, onclick: () => downloadCalendar(members ? { ...promo, id: `${promo.id}-group` } : promo, shownCards),
          }, '加入行事曆')),
        h('button', {
          type: 'button', class: 'report-button', 'data-focus': `report:${detailKey}`, 'aria-haspopup': 'dialog',
          'aria-label': `回報錯誤：${promo.title}`, onclick: () => openReport(promo, shownCards, states.length),
        }, '回報錯誤')),

      !peeking && closeButton(detailKey, detailKey, '收起', promo.title));
  }
}

// ---- 三種檢視 ----

function group(title, items, note, id) {
  return h('section', { class: 'group', id }, h('h2', {}, title), note && h('p', { class: 'muted' }, note), items);
}

function newCardsBox({ newCards }) {
  if (newCards.length === 0) return null;
  const title = `新收錄 ${newCards.length} 張卡`;
  const list = () => h('ul', { class: 'new-cards' }, newCards.map((c) => h('li', {}, h('span', {}, cardName(c)),
    h('label', { class: 'check' },
      h('input', {
        type: 'checkbox', checked: false, 'data-focus': `new-mine:${c.id}`, 'aria-label': `有這張卡：${cardName(c)}`,
        onchange: (e) => setMine(c.id, e.target.checked),
      }), '有這張卡'))));
  return h('section', { class: 'updates new-box' },
    newCards.length > NEW_CARDS_LIMIT ? fold('new-cards', title, list, '新收錄的卡片') : [h('h2', {}, title), list()],
    h('div', { class: 'buttons' },
      h('button', { type: 'button', 'data-focus': 'new-cards-read', onclick: dismissNewCards }, '標為已讀')));
}

function updatesBox(updates) {
  const count = updates.cards.length + groupPromos(updates.promos, ({ isNew }) => isNew).length;
  if (count === 0) return null;
  return h('section', { class: 'updates' },
    fold('updates', ['你的卡有 ', h('b', { class: 'count' }, String(count)), ' 項更新'], () => [
      updates.cards.map(cardUpdate),
      promoCards(updates.promos, ({ isNew }) => ({ flag: isNew ? '新優惠' : '內容有更新', showChanges: !isNew }), ({ isNew }) => isNew),
    ], '更新'),
    h('div', { class: 'buttons' },
      h('button', { type: 'button', 'data-focus': 'updates-read', onclick: dismissUpdates }, '全部標為已讀')));
}

// 進出快速選卡時整頁換掉，回到最上方並把焦點放在「待處理」。
function togglePicker(picking) {
  openTab('pending');
  if (picking) {
    ui.picking = true;
    render();
  }
  window.scrollTo(0, 0);
  document.querySelector('[data-focus="tab:pending"]').focus({ preventScroll: true });
}

// 快速選卡：依銀行列出全部卡片，只有名稱和卡別，一次勾完。
function pickerPage() {
  return h('div', { class: 'picker' },
    h('div', {}, h('h2', {}, '你有哪些卡？'),
      h('p', { class: 'muted' }, '勾選後，這裡會列出需要登錄和快截止的優惠。勾選只存在這台裝置，之後隨時可以改。')),
    db.banks.map((bank) => h('fieldset', { class: 'picker-bank' },
      h('legend', {}, h('span', { class: 'card-title' }, cardIcon(bank.id), bank.name)),
      db.cards.filter((c) => c.bank === bank.id).map((card) => h('div', { class: 'picker-card' },
        h('label', { class: 'check' },
          h('input', {
            type: 'checkbox', checked: mine.has(card.id), 'data-focus': `pick:${card.id}`,
            onchange: (e) => setMine(card.id, e.target.checked),
          }), card.name),
        tierPicker(card))))),
    h('div', { class: 'picker-done' },
      h('button', { type: 'button', disabled: mine.size === 0, 'data-focus': 'picker-done', onclick: () => togglePicker(false) },
        mine.size === 0 ? '先勾選你有的卡' : `完成，看我的優惠（${mine.size} 張）`)));
}

function pendingPage(groups) {
  if (ui.picking) return pickerPage();
  const section = (key, title, items, note) => items.length > 0
    && group(`${title}（${countItems(items)}）`, promoCards(items, () => ({ place: key })), note, `pending-${key}`);
  const folded = (key, title, items) => items.length > 0 && h('section', { class: 'group' },
    fold(key, `${title}（${countItems(items)}）`, () => promoCards(items, () => ({ place: key })), title));
  return h('div', { class: 'view' },
    section('open', '現在可以登錄', groups.open) || group('現在可以登錄（0）', h('p', { class: 'empty' }, '目前沒有要登錄的優惠')),
    section('waiting', '即將開放登錄', groups.waiting),
    section('ending', `${SOON_DAYS} 天內結束`, groups.ending, '這些優惠免登錄，記得在結束前使用。'),
    groups.newcomer.length > 0 && h('section', { class: 'group' },
      fold('newcomer', `新戶與新卡優惠（${countItems(groups.newcomer)}）`, () => [
        h('p', { class: 'muted' }, '這些優惠免登錄，剛辦卡的人達成條件就有。不適用的可以按「⋯」選「不符資格」。'),
        promoCards(groups.newcomer, () => ({ place: 'newcomer' })),
      ], '新戶與新卡優惠')),
    section('done', '已登錄', groups.done),
    folded('full', '已額滿', groups.full),
    folded('ignored', '沒興趣', groups.ignored),
    folded('skipped', '不符資格', groups.skipped));
}

// 例如「永豐銀行 保倍卡，5%（要先登錄、限指定商店）」。
function leadText({ promo, reg, rate }, cards) {
  const card = cards.find((c) => appliesToCard(promo, c));
  const abroad = promo.regions.filter((r) => r !== '台灣');
  const notes = [
    reg.state === 'open' && '要先登錄',
    reg.state === 'waiting' && '登錄尚未開放',
    promo.tiers && `限${promo.tiers.length > 1 ? promo.tiers.join('、') : tierName(promo.tiers[0])}`,
    abroad.length > 0 && (abroad.length > 2 ? '限指定地區' : `限${abroad.join('、')}`),
    promo.merchants.length > 0 && '限指定商店',
    promo.payment_methods.length > 0 && '限指定付款方式',
    promo.min_spend !== null && '有最低消費',
    needsCode(promo) && `要輸入${codeName(promo)}`,
    promo.requirements.length > 0 && '須符合條件',
    isOutdated(card, now()) && '資料可能不是最新',
  ].filter(Boolean);
  return `${cardName(card)}，${rate}%${notes.length ? `（${notes.join('、')}）` : ''}`;
}

function channelLead(best, base, cards) {
  if (best && best.rate > 0 && best.rate >= (base?.rate ?? 0)) return `「${ui.channel}」目前最高是 ${leadText(best, cards)}。`;
  if (base?.rate) return `「${ui.channel}」目前以 ${cardName(base.card)} 的基本回饋 ${base.rate}% 最高${base.exceptions.length ? `（${base.exceptions.join('、')}沒有回饋）` : ''}。`;
  if (base?.excluded) return `「${ui.channel}」目前沒有可以比較的回饋率，列出的卡片也沒有基本回饋。`;
  return `「${ui.channel}」目前沒有可以比較的回饋率。`;
}

function channelPage() {
  const cards = ui.onlyMine && mine.size > 0 ? myCards() : db.cards;
  const view = channelView(db.promos, cards, ui.channel, registered, now());
  const show = (items, key) => promoCards(items, (m, i, count) =>
    ({ cards, place: `${key}:${m.rate}`, badge: key === 'ranked' && i === 0 && m.rate > 0 && count > 1 && '這個通路回饋最高' }), (m) => m.rate);

  return h('div', { class: 'view' },
    h('section', { class: 'group' },
      h('div', { class: 'buttons', role: 'group', 'aria-label': '消費通路' }, db.channels.map((c) =>
        h('button', {
          type: 'button', 'aria-pressed': String(c === ui.channel), 'data-focus': `channel:${c}`,
          onclick: () => {
            ui.channel = c;
            save(CHANNEL_KEY, c, true);
            render();
          },
        }, c))),
      mine.size > 0 && h('label', { class: 'check' },
        h('input', {
          type: 'checkbox', checked: ui.onlyMine, 'data-focus': 'only-mine',
          onchange: (e) => { ui.onlyMine = e.target.checked; render(); },
        }), '只看擁有的卡'),
      h('p', { class: 'lead' }, channelLead(view.ranked[0], view.base[0], cards)),
      view.next && h('p', { class: 'lead' }, `${dateText(view.next.promo.start_date)} 起最高是 ${leadText(view.next, cards)}。`),
      show(view.ranked, 'ranked')),
    view.unranked.length > 0 && group('無法直接比較', show(view.unranked, 'unranked'), '哩程或滿額禮，沒有換算成回饋率。'),
    view.upcoming.length > 0 && group('即將開始', show(view.upcoming, 'upcoming')),
    group('沒有優惠時的基本回饋', h('ul', { class: 'base-list' }, view.base.slice(0, BASE_LIMIT).map((item) =>
      h('li', {}, h('span', {}, cardName(item.card)), h('span', {}, baseRateText(item))))),
    view.base.length > BASE_LIMIT && `只列出最高的 ${BASE_LIMIT} 張。`),
    view.skipped.length > 0 && h('section', { class: 'group' },
      fold('channel:skipped', `不符資格（${countItems(view.skipped)}）`, () => show(view.skipped, 'skipped'), '不符資格')));
}

function baseRateText({ card, rate, text, excluded, exceptions }) {
  if (excluded) return '沒有回饋';
  const base = rate === null ? text ?? '未載明' : `${rate}% ${card.reward_unit}`;
  return exceptions.length > 0 ? `${base}（${exceptions.join('、')}沒有回饋）` : base;
}

function baseText(card) {
  if (card.base_text) return card.base_text;
  const { domestic, overseas, insurance } = card.base_rates;
  const show = (n) => (n === null ? '未載明' : `${n}%`);
  return `國內 ${show(domestic)}、海外 ${show(overseas)}、保費 ${show(insurance)}`;
}

const noBaseText = (card) => card.base_exclusions
  ?.map((e) => (e.merchants.length > 0 ? e.merchants.join('、') : e.channel)).join('、') || null;

// 捲到第一個項目並短暫標示全部項目，靠近頁首或頁尾、捲不到定位時也看得出在哪裡。
function showItems(items, focus, block = 'center') {
  focus?.focus({ preventScroll: true });
  items[0].scrollIntoView({ block });
  for (const item of items) {
    // 連續點兩次時重新播放標示。
    item.classList.remove('returned');
    void item.offsetWidth;
    item.classList.add('returned');
  }
}

// 放在展開內容的最下面，看完不用往上滑就能收合，收合後回到開頭。
function closeButton(key, headKey, text, title) {
  return h('button', {
    type: 'button', class: 'more close', 'aria-expanded': 'true', 'data-focus': `close:${key}`,
    onclick: () => {
      ui.open.delete(key);
      render();
      const head = document.querySelector(`[data-focus="${CSS.escape(headKey)}"]`);
      // 優惠和卡片回到整張，其他區塊回到展開的那一行。
      const whole = head.matches('.promo-act > *, .card-item > details > *');
      showItems([whole ? head.closest('.promo, .card-item') : head], head);
    },
  }, text, title && h('span', { class: 'sr-only' }, `：${title}`));
}

// 可收合的區塊。展開時才產生內容，卡片變多也不會拖慢畫面。name 用在最下面的「收起…」。
function fold(key, label, content, name) {
  const open = ui.open.has(key);
  return h('details', {
    open,
    ontoggle: (e) => {
      if (e.target.open === ui.open.has(key)) return;
      if (e.target.open) ui.open.add(key);
      else ui.open.delete(key);
      render();
    },
  },
  h('summary', { 'data-focus': `open:${key}` }, label),
  open && h('div', { class: 'group' }, content(), closeButton(key, `open:${key}`, `收起${/^\w/.test(name) ? ' ' : ''}${name}`)));
}

const isSkipped = (promo) => registrationState(promo, registered, now()).state === 'skipped';

// 消費回饋直接列出，禮遇、限量活動、帳戶活動、新戶與新卡優惠、不符資格依序收合在後面。
// 帳戶活動不必持有卡片，就算限新戶也放在自己那一區。
function promoList(promos, options, key) {
  const skipped = promos.filter(isSkipped);
  const forNew = promos.filter((p) => isNewOnly(p) && !isSkipped(p));
  const cards = (items, place) => promoCards(items.map((promo) => ({ promo })), () => ({ ...options, place }));
  const others = promos.filter((p) => !isNewOnly(p) && !isSkipped(p));
  return [
    ...cards(others.filter(isReward)),
    ...Object.entries(KIND).map(([kind, name]) => {
      const items = others.filter((p) => p.kind === kind);
      return items.length > 0 && fold(`${key}:${kind}`, `${name}（${countPromos(items)}）`, () => cards(items), name);
    }),
    forNew.length > 0 && fold(`${key}:new`, `新戶與新卡優惠（${countPromos(forNew)}）`, () => cards(forNew), '新戶與新卡優惠'),
    skipped.length > 0 && fold(`${key}:skipped`, `不符資格（${countPromos(skipped)}）`, () => cards(skipped, 'skipped'), '不符資格'),
  ];
}

function tierPicker(card) {
  if (!mine.has(card.id) || card.tiers.length < 2) return null;
  const picked = tiers[card.id] ?? [];
  return h('fieldset', { class: 'tiers' },
    h('legend', {}, '擁有的卡別', h('span', { class: 'muted' }, '可複選，沒選就全部列出')),
    h('div', { class: 'checks' }, card.tiers.map((t) => h('label', { class: 'check' },
      h('input', {
        type: 'checkbox', checked: picked.includes(t), 'data-focus': `tier:${card.id}:${t}`,
        onchange: (e) => setTier(card, t, e.target.checked),
      }), tierName(t)))));
}

function cardItem(card) {
  const promos = db.promos.filter((p) => appliesToCard(p, card) && promoStatus(p, now()) !== 'ended');
  // 有選卡別時，其他卡別的優惠收合在最後。
  const [own] = mine.has(card.id) ? withTiers([card], tiers) : [card];
  const others = promos.filter((p) => !appliesToCard(p, own));
  return h('article', { class: 'card-item' },
    h('div', { class: 'card-head' },
      h('div', { class: 'card-id' },
        h('h3', { class: 'card-title' }, cardIcon(card.bank), cardName(card)),
        h('ul', { class: 'chips' },
          h('li', {}, `最後查核 ${dateText(card.checked_at)}`),
          isOutdated(card, now()) && h('li', { class: 'warn' }, '可能不是最新'))),
      h('label', { class: 'check' },
        h('input', {
          type: 'checkbox', checked: mine.has(card.id), 'data-focus': `mine:${card.id}`,
          'aria-label': `有這張卡：${cardName(card)}`,
          onchange: (e) => setMine(card.id, e.target.checked),
        }), '有這張卡')),
    tierPicker(card),
    fold(card.id, `${countPromos(promos)} 則優惠與卡片資料`, () => [
      facts([
        ['基本回饋', baseText(card)],
        ['基本回饋期限', card.base_end_date ? `到 ${dateText(card.base_end_date)}` : '未載明'],
        ['沒有基本回饋', noBaseText(card)],
        ['正卡年費', card.annual_fee === null ? '未載明' : money(card.annual_fee)],
        ['附卡年費', card.supplementary_fee ?? '未載明'],
        ['免年費', card.fee_waiver ?? '未載明'],
      ]),
      promoList(promos.filter((p) => !others.includes(p)), { cards: [card], inCard: true }, card.id),
      others.length > 0 && fold(`${card.id}:other-tiers`, `其他卡別的優惠（${countPromos(others)}）`,
        () => promoCards(others.map((promo) => ({ promo })), () => ({ cards: [card], inCard: true })), '其他卡別的優惠'),
    ], card.name));
}

function cardsPage() {
  const pinned = db.cards.filter((c) => ui.pinned.has(c.id));
  const others = db.cards.filter((c) => !ui.pinned.has(c.id));
  return h('div', { class: 'view' },
    h('div', { class: 'buttons' },
      h('button', { type: 'button', 'data-focus': 'quick-pick', onclick: () => togglePicker(true) }, '快速選卡')),
    pinned.length > 0 && group('擁有的卡', pinned.map(cardItem)),
    db.banks.map((bank) => {
      const cards = others.filter((c) => c.bank === bank.id);
      return cards.length > 0 && group(bank.name, cards.map(cardItem));
    }));
}

// 從「進行中優惠」的數字打開，列出擁有的卡所有進行中的優惠，包含不用登錄的。
function activePage(promos) {
  const back = () => {
    openTab('pending');
    window.scrollTo(0, 0);
    document.querySelector('[data-focus="stat:進行中優惠"]')?.focus({ preventScroll: true });
  };
  return h('div', { class: 'view' },
    h('div', { class: 'buttons' }, h('button', { type: 'button', 'data-focus': 'active-back', onclick: back }, '回到待處理')),
    group(`進行中優惠（${countPromos(promos)}）`, promoList([...promos].sort(byEnd), {}, 'active'), '快結束的排在前面。'));
}

function searchPage(query) {
  const found = search(query, db, now());
  searchStatus.textContent = `找到 ${found.cards.length} 張卡片、${found.promos.length} 則優惠`;
  if (found.cards.length + found.promos.length === 0) {
    return h('p', { class: 'empty' }, `找不到「${query}」，換個關鍵字試試。`);
  }
  // 訪客有的卡排在前面。有選卡別時，其他卡別的優惠算在「其他卡片」。
  const ownCards = found.cards.filter((c) => mine.has(c.id));
  const own = found.promos.filter(isMine);
  const others = found.promos.filter((p) => !isMine(p));
  const section = (title, promos, key) => promos.length > 0 && group(title, promoList(promos, { cards: db.cards }, key));
  return h('div', { class: 'view' },
    found.cards.length > 0 && group('卡片', [...ownCards, ...found.cards.filter((c) => !mine.has(c.id))].map(cardItem)),
    section('我的優惠', own, 'search:mine'),
    section(own.length > 0 ? '其他卡片的優惠' : '優惠', others, 'search'));
}

// 登錄多半在整點開放，換了小時就要重畫。
const hourOf = (ms) => Math.floor(ms / 36e5);
let drawnAt = null;

function render() {
  drawnAt = now();
  const focus = document.activeElement?.dataset?.focus;
  const query = searchInput.value.trim();
  if (mine.size === 0) ui.picking = true;
  const picking = ui.picking && !query && ui.tab === 'pending';
  const groups = pendingGroups(db.promos, myDb().cards, mine, registered, now());
  const active = db.promos.filter((p) => isMine(p) && !isSkipped(p) && promoStatus(p, now()) === 'active');
  const closingSoon = groups.open.filter(({ promo, reg }) => {
    const closes = reg.window?.closes_at ?? promo.end_date;
    return closes && daysUntil(closes, now()) <= SOON_DAYS;
  });

  // 點了跳到 target 的優惠，或執行 open。
  const stat = (name, value, { target, open, urgent }) => {
    const content = [h('span', {}, name), h('b', { class: urgent && value > 0 && 'urgent' }, String(value))];
    if (value === 0) return h('div', {}, content);
    return h('button', {
      type: 'button', 'data-focus': `stat:${name}`,
      onclick: open ?? (() => {
        const items = [...document.querySelectorAll(target)];
        showItems(items, items[0].querySelector('.more'), 'start');
      }),
    }, content);
  };

  const updates = currentUpdates();
  const pages = { pending: () => pendingPage(groups), channel: channelPage, cards: cardsPage, active: () => activePage(active) };
  if (!query) searchStatus.textContent = '';
  const summary = !picking && !query && ui.tab === 'pending';
  const boxes = !query && !picking && ui.tab !== 'active';
  // 統計數字會疊在頁首下緣，頁首要多留空間。
  document.body.classList.toggle('has-summary', summary);
  document.body.classList.toggle('is-picking', picking);
  app.replaceChildren(...[
    summary && h('div', { class: 'summary' },
      stat('尚未登錄', countItems(groups.open), { target: '#pending-open .promo', urgent: true }),
      // 還沒登錄的優惠裡，快截止的狀態文字會標成 urgent。
      stat(`${SOON_DAYS} 天內截止`, countItems(closingSoon) + countItems(groups.ending),
        { target: '#pending-open .promo:has(.status.urgent), #pending-ending .promo' }),
      stat('進行中優惠', countPromos(active), {
        open: () => {
          openTab('active');
          window.scrollTo(0, 0);
          document.querySelector('[data-focus="active-back"]').focus({ preventScroll: true });
        },
      })),
    boxes && newCardsBox(updates),
    boxes && updatesBox(updates),
    h('nav', { class: 'buttons tabs', 'aria-label': '檢視方式' }, TABS.map(([key, label]) =>
      h('button', {
        type: 'button', 'aria-pressed': String(!query && key === (ui.tab === 'active' ? 'pending' : ui.tab)), 'data-focus': `tab:${key}`,
        onclick: () => openTab(key),
      }, label))),
    query ? searchPage(query) : pages[ui.tab](),
  ].filter(Boolean));

  if (!query && ui.tab === 'pending') showHint();

  // 重畫後把鍵盤焦點放回原本的按鈕或勾選框。
  if (focus) document.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
}

// ---- 載入 ----

async function getJson(path) {
  const res = await fetch(DATA + path, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

async function start() {
  try {
    // 別名讀取失敗時，仍可用畫面上的名稱搜尋。
    const [info, channels, aliases] = await Promise.all([
      getJson('cards.json'), getJson('channels.json'), getJson('aliases.json').catch(() => [])]);
    Object.assign(db, { cards: info.cards, banks: info.banks, channels, aliases });
    const lastChannel = load(CHANNEL_KEY, null);
    ui.channel = channels.includes(lastChannel) ? lastChannel : channels[0];
    mine = loadMine();
    ui.pinned = new Set(mine);

    // 一家銀行讀取失敗時，其他家照常顯示。
    const results = await Promise.allSettled(info.banks.map((b) => getJson(`promos/${b.id}.json`)));
    const failed = info.banks.filter((_, i) => results[i].status === 'rejected');
    db.promos = results.flatMap((r) => r.value ?? []);
    if (failed.length > 0) showError(`讀不到 ${failed.map((b) => b.name).join('、')} 的優惠，以下內容不完整。`);

    incomplete = failed.length > 0;
    seen = load(SEEN_KEY, null);
    snapshots = load(SNAPSHOT_KEY, {});
    rememberSeen(currentUpdates());

    if (info.demo) {
      db.demoNow = Date.parse(info.demo_now);
      const el = document.getElementById('demo');
      el.textContent = `示範資料：銀行、卡片與優惠皆為虛構，並固定以 ${twDate(db.demoNow).replaceAll('-', '/')} 為今天。`;
      el.hidden = false;
    }
    document.getElementById('updated').textContent =
      `最後更新 ${twDate(Date.parse(info.updated_at)).replaceAll('-', '/')}・收錄 ${db.cards.length} 張卡`;
    render();
    searchInput.addEventListener('input', render);
    document.getElementById('search-clear').addEventListener('click', () => {
      searchInput.value = '';
      render();
      searchInput.focus();
    });
  } catch (error) {
    console.error(error);
    app.replaceChildren(h('p', { class: 'empty' }, '讀不到優惠資料，請稍後重新整理。'));
  }
}

window.addEventListener('storage', (e) => {
  if (![REGISTERED_KEY, MINE_KEY, TIERS_KEY, SEEN_KEY].includes(e.key)) return;
  registered = load(REGISTERED_KEY, {});
  mine = loadMine();
  tiers = load(TIERS_KEY, {});
  seen = load(SEEN_KEY, null);
  snapshots = load(SNAPSHOT_KEY, {});
  render();
});

// 手機上的網頁常留在背景，過一陣子再打開時重畫，日期、登錄狀態和每月更換的優惠碼才會正確。
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && drawnAt && hourOf(drawnAt) !== hourOf(now())) render();
});

const showOffline = () => { document.getElementById('offline').hidden = navigator.onLine; };
window.addEventListener('online', showOffline);
window.addEventListener('offline', showOffline);
showOffline();

// 沒有網路時也能開啟。失敗不影響網頁使用。
navigator.serviceWorker?.register('sw.js').catch((error) => console.warn(error));

start();

// 往下捲超過半個畫面就顯示，這時頁首和搜尋已經捲出畫面。
const toTop = document.getElementById('to-top');
const showToTop = () => { toTop.hidden = window.scrollY < window.innerHeight / 2; };
window.addEventListener('scroll', showToTop, { passive: true });
toTop.addEventListener('click', () => {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // 按鍵隨後會隱藏，先把焦點移到標題，鍵盤操作才不會中斷。
  document.querySelector('h1').focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' });
});
showToTop();
