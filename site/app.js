import {
  SOON_DAYS, appliesToCard, attainableRate, calendarEvents, calendarFile, channelView, daysUntil, diffRows, findUpdates, fullRate, groupPromos,
  ignoreKey, isAccount, isIgnored, isNewOnly, isOutdated, isReward, markSeen, mergeChanges, mergeGroup, ownLists, pendingGroups, promoStatus, registrationKey, registrationState, search, seenCard, skipKey, takeSnapshots, twDate, withTiers,
} from './logic.js';

// 本機從 repo 根目錄開 /site/；部署時 data/ 會放在網站根目錄底下。
const DATA = location.pathname.includes('/site/') ? '../data/' : 'data/';
const REGISTERED_KEY = 'khah-ho-khang.registered';
const MINE_KEY = 'khah-ho-khang.my-cards';
const TIERS_KEY = 'khah-ho-khang.my-tiers';
const SEEN_KEY = 'khah-ho-khang.seen';
const SNAPSHOT_KEY = 'khah-ho-khang.snapshots'; // 看過的優惠內容，用來列出「這次更新」
const NEW_CARDS_LIMIT = 3; // 新收錄的卡片超過這個數量就收合
const REPORT_URL = 'https://github.com/joy40217/khah-ho-khang/issues/new';
// entry 編號對應 Google 表單的題目，重建題目時要一起改，取得方式見 docs/google-form.md。
const GOOGLE_FORM = {
  url: 'https://docs.google.com/forms/d/e/1FAIpQLSduU6EEIW3ba7LxkwC1U5Yzy25U1veMVhl4FybulHn-yS1aBQ/viewform',
  type: 'entry.617288867',
  target: 'entry.272634273',
};
const BASE_LIMIT = 5;
const TABS = [['pending', '待處理'], ['channel', '依通路'], ['cards', '依卡片']];
const PERIOD = { month: '每月', quarter: '每季', statement: '每期帳單', campaign: '活動期間' };
const KIND = { perk: '卡片禮遇', limited: '限量活動', account: '帳戶活動' };
const AUDIENCE = { existing: '既有卡友', new: '新戶或新卡', payroll: '薪轉戶' };
const FREQUENCY = { month: '每月登錄', quarter: '每季登錄' };

const app = document.getElementById('app');
const searchInput = document.getElementById('search');
const searchStatus = document.getElementById('search-status');
// pinned：進入「依卡片」時已勾選的卡。勾選當下不重新排序，畫面才不會跳動。
const ui = { tab: 'pending', channel: null, onlyMine: true, open: new Set(), pinned: new Set() };
const db = { cards: [], banks: [], channels: [], promos: [], demoNow: null };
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

function setRegistered(keys, value) {
  registered = { ...load(REGISTERED_KEY, registered) };
  for (const key of keys) {
    if (value) registered[key] = true;
    else delete registered[key];
  }
  save(REGISTERED_KEY, registered);
  render();
}

// 略過已經下架的卡片，否則「只看我的卡」會變成空白。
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

// 帶上卡別的資料，用在只跟「我的卡」有關的判斷。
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
  ui.pinned = new Set(mine);
  searchInput.value = '';
  render();
}

function showError(message) {
  const el = document.getElementById('errors');
  el.textContent = message;
  el.hidden = false;
}

const money = (n) => `NT$${n.toLocaleString('en-US')}`;

function dateText(s) {
  const [y, m, d] = twDate(Date.parse(s.length === 10 ? `${s}T00:00:00+08:00` : s)).split('-').map(Number);
  const day = y === Number(twDate(now()).slice(0, 4)) ? `${m}/${d}` : `${y}/${m}/${d}`;
  return s.length === 10 ? day : `${day} ${new Date(Date.parse(s) + 8 * 36e5).toISOString().slice(11, 16)}`;
}

function periodText({ start_date: start, end_date: end }) {
  if (!start && !end) return '活動期間未載明';
  if (!end) return `${dateText(start)} 起・結束日未載明`;
  return start ? `${dateText(start)}–${dateText(end)}` : `至 ${dateText(end)}・開始日未載明`;
}

function daysText(s) {
  const days = daysUntil(s, now());
  if (days === 0) return '今天';
  return days === 1 ? '明天' : `剩 ${days} 天`;
}

const bankName = (id) => db.banks.find((b) => b.id === id)?.name ?? id;
const linkNote = (id) => db.banks.find((b) => b.id === id)?.link_note ?? null;
const cardName = (card) => `${bankName(card.bank)} ${card.name}`;
const myCards = () => myDb().cards.filter((c) => mine.has(c.id));
// 卡別加上國際組織，訪客看卡面標誌就能對照。訪客瀏覽器裡的舊內容可能已經有加，不重複。
const TIER_BRANDS = [['御璽', 'VISA'], ['鈦金', 'Mastercard'], ['晶緻', 'JCB']];
function tierName(tier) {
  const brand = TIER_BRANDS.find(([name]) => tier.includes(name))?.[1];
  return brand && !tier.includes('（') ? `${tier}（${brand}）` : tier;
}
const isMine = (promo) => myCards().some((c) => appliesToCard(promo, c));

// ---- 優惠卡片 ----

// 記住展開狀態，勾選後重畫時才不會收合。內容少，展開時不用重畫；內容多的用 fold。
function keepOpen(key, props, ...children) {
  return h('details', {
    ...props,
    open: ui.open.has(key),
    ontoggle: (e) => {
      if (e.target.open) ui.open.add(key);
      else ui.open.delete(key);
    },
  }, ...children);
}

// 只帶入公開的優惠名稱和 id，不帶訪客的勾選紀錄。
function openReport(promo, cards, count) {
  // 參數名稱對應 report-error.yml 的欄位 id。
  const target = `${cards.map(cardName).join('、')}｜${promo.title}`;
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

function downloadCalendar(promo, cards) {
  const file = new Blob([calendarFile(promo, cards.map(cardName).join('、'), now())], { type: 'text/calendar;charset=utf-8' });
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
    ['條件', p.requirements],
    ['最低消費', p.min_spend !== null ? money(p.min_spend) : null],
    ['回饋用法', p.reward_usage],
    ['排除項目', p.exclusions],
    ['疊加', p.stacking],
    ['回饋名額', p.quota],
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

function capText(part, unit) {
  if (part.cap_type === 'none') return '無上限';
  if (part.cap_type !== 'amount') return '上限未載明';
  const amount = unit === '現金' ? money(part.cap) : `${part.cap.toLocaleString('en-US')} ${unit}`;
  return `${PERIOD[part.cap_period] ?? ''}上限 ${amount}`;
}

const partRate = (part) => part.rate_text ?? (part.rate === null ? '未載明' : `${part.rate}%`);
const partText = (part, unit) =>
  `${partRate(part)} ${part.label}・${capText(part, unit)}${part.needs_registration ? '・需登錄' : ''}`;

function registrationText(promo, { state, window }) {
  const soon = (s) => daysUntil(s, now()) <= SOON_DAYS;
  switch (state) {
    case 'none': return { text: '免登錄' };
    case 'done': return { text: '已完成登錄', tone: 'done' };
    case 'skipped': return { text: '不符資格' };
    case 'closed': return { text: '登錄已截止' };
    case 'waiting':
      return { text: `${dateText(window.opens_at)} 開放登錄・${daysText(window.opens_at).replace('剩', '還有')}`, tone: soon(window.opens_at) && 'urgent' };
    default:
      if (!window?.closes_at) return { text: '需登錄・登錄截止日未載明', tone: promo.end_date && soon(promo.end_date) && 'urgent' };
      return { text: `登錄截止 ${dateText(window.closes_at)}・${daysText(window.closes_at)}`, tone: soon(window.closes_at) && 'urgent' };
  }
}

function facts(rows) {
  const shown = rows.filter(([, value]) => value);
  if (shown.length === 0) return null;
  return h('dl', { class: 'facts' }, shown.map(([name, value]) => [h('dt', {}, name), h('dd', {}, value)]));
}

// 短的用頓號連成一行，長的改成列點。
function lines(items = []) {
  const text = items.join('、');
  if (items.length < 2 || text.length <= 30) return text;
  return h('ul', { class: 'points' }, items.map((item) => h('li', {}, item)));
}

// 回饋率依商家而定時，商店名稱後面寫的是合計，要說明清楚。
const merchantText = ({ components, merchants }) => (merchants.length > 0 && components.some((c) => c.rate_text)
  ? [h('div', { class: 'muted' }, '數字是合計回饋率'), merchants.join('、')]
  : merchants.join('、'));

function tick(text, promo, key, checked, onchange) {
  return h('label', { class: 'check' },
    h('input', {
      type: 'checkbox', checked, 'data-focus': key, 'aria-label': `${text}：${promo.title}`,
      onchange: (e) => onchange(e.target.checked),
    }), text);
}

const doneTick = (promo, reg) => tick('我已登錄', promo, `reg:${promo.id}`, reg.state === 'done',
  (value) => setRegistered([registrationKey(promo, now())], value));

const canRegister = (reg) => ['open', 'waiting'].includes(reg.state);

// 一組裡每家店各自的條件和勾選，收合在整組的卡片裡。
function memberList(promo, states, groupReg) {
  const ticks = promo.registration && isMine(promo);
  const rows = states.map(({ promo: member, reg }) => {
    const own = ownLists(member, promo);
    const details = facts([
      ['限制', [...own.regions, ...own.payment_methods.map((m) => `限 ${m}`)].join('、')],
      ['條件', lines(own.requirements)],
      ['回饋用法', lines(own.reward_usage)],
      ['不適用', lines(own.exclusions)],
    ]);
    if (!ticks && !details) return null;
    const ignored = isIgnored(member, registered, reg.state);
    const text = registrationText(member, reg);
    return h('div', { class: 'member' },
      h('div', { class: 'member-head' },
        h('b', {}, member.merchants.join('、') || member.title),
        ticks && h('div', { class: 'checks' },
          canRegister(reg) && tick('我沒興趣', member, `ignore:${member.id}`, ignored,
            (value) => setRegistered([ignoreKey(member)], value)),
          !ignored && ['open', 'done'].includes(reg.state) && doneTick(member, reg))),
      reg.state !== groupReg.state && reg.state !== 'done' && h('div', { class: `status ${text.tone || ''}` }, text.text),
      details);
  }).filter(Boolean);
  if (rows.length === 0) return null;
  const ignored = states.every(({ promo: p, reg }) => isIgnored(p, registered, reg.state));
  return fold(`members:${promo.bank}:${promo.group}:${groupReg.state}:${ignored}`,
    ticks ? `逐家勾選（${rows.length} 家）` : '個別商店的條件', () => rows);
}

// 一組算一則，和畫面上的卡片數一致。
const countPromos = (promos) => groupPromos(promos.map((promo) => ({ promo }))).length;

// 同一組的優惠收成一張卡，只剩一筆時照一般優惠顯示。
function promoCards(items, options = () => ({}), key) {
  const groups = groupPromos(items, key);
  return groups.map((group, i) => {
    const promos = group.map((item) => item.promo);
    const own = options(group[0], i, groups.length);
    return promos.length > 1 ? promoCard(mergeGroup(promos), { ...own, members: promos }) : promoCard(promos[0], own);
  });
}

function promoCard(promo, { cards, badge, flag, members, showChanges } = {}) {
  const states = (members ?? [promo]).map((p) => ({ promo: p, reg: registrationState(p, registered, now()) }));
  // 組內勾選不一致時，整組顯示還沒勾選的狀態，個別狀態寫在每家店。
  const reg = states.every((s) => s.reg.state === states[0].reg.state) ? states[0].reg : registrationState(promo, {}, now());
  const regText = registrationText(promo, reg);
  const shownCards = (cards ?? myCards()).filter((c) => appliesToCard(promo, c));
  const rate = fullRate(promo);
  const reduced = attainableRate(promo, reg.state) !== rate;
  const upcoming = promoStatus(promo, now()) === 'upcoming';
  const outdated = shownCards.some((c) => isOutdated(c, now()));
  const note = linkNote(promo.bank);
  const ticks = promo.registration && isMine(promo);
  const ignorable = ticks ? states.filter((s) => canRegister(s.reg)) : [];
  const ignored = ignorable.length > 0 && ignorable.every((s) => isIgnored(s.promo, registered, s.reg.state));
  const skippable = ticks && !ignored ? states.filter((s) => canRegister(s.reg) || s.reg.state === 'skipped') : [];
  const checkbox = ticks && !members && !ignored && ['open', 'done'].includes(reg.state);
  const whole = members ? '整組' : '我';
  // 整組的卡片用組名，勾選後組內第一家換人也不受影響。
  const cardKey = members ? `${promo.bank}:${promo.group}` : promo.id;
  const limitsKey = `limits:${cardKey}`;
  const missed = reg.state === 'skipped' ? '你不符合登錄資格' : '已錯過登錄';
  const showQuota = promo.kind === 'limited' || isAccount(promo);

  const limits = [
    ...promo.regions,
    ...promo.payment_methods.map((m) => `限 ${m}`),
  ];

  return h('article', { class: 'promo' },
    h('div', { class: 'promo-top' },
      h('div', {},
        flag && h('p', { class: 'flag' }, flag),
        h('div', { class: 'card-name' }, shownCards.map(cardName).join('、')),
        h('h3', {}, promo.title),
        promo.official_name && h('p', { class: 'official-name muted' }, `官網名稱：${promo.official_name}`)),
      h('div', { class: `rate${rate === null ? ' text' : ''}` },
        promo.is_max_rate && rate !== null && h('small', {}, '最高'),
        h('strong', {}, promo.reward_text ?? (rate === null ? '未載明' : `${rate}%`)),
        promo.reward_unit !== '現金' && rate !== null && h('small', {}, promo.reward_unit))),

    showChanges && changesBox(promoChanges(members ?? [promo])),

    promo.components.length > 0 && h('ul', { class: 'parts' }, promo.components.map((part) =>
      h('li', {}, h('b', {}, partRate(part)),
        ` ${part.label}・${capText(part, promo.reward_unit)}${part.needs_registration ? '・需登錄' : ''}`))),

    reduced && h('p', { class: 'notice' },
      attainableRate(promo, reg.state) > 0
        ? `${missed}，目前只能拿到 ${attainableRate(promo, reg.state)}%。`
        : `${missed}，拿不到這項回饋。`),

    h('ul', { class: 'chips' },
      badge && h('li', { class: 'mark' }, badge),
      outdated && h('li', { class: 'warn' }, '可能不是最新'),
      upcoming && h('li', { class: 'mark' }, `${dateText(promo.start_date)} 開始`),
      KIND[promo.kind] && h('li', { class: 'mark' }, KIND[promo.kind]),
      promo.audience === 'new' && h('li', { class: 'mark' }, isAccount(promo) ? '限帳戶新戶' : '限新戶或新卡'),
      promo.audience === 'payroll' && h('li', { class: 'mark' }, '限薪轉戶'),
      h('li', {}, periodText(promo)),
      !isAccount(promo) && promo.channels.map((c) => h('li', {}, c)),
      limits.map((c) => h('li', {}, c)),
      promo.tiers?.map((t) => h('li', {}, `限${tierName(t)}`))),

    facts([
      ['指定商店', merchantText(promo)],
      ['條件', lines(promo.requirements)],
      ['最低消費', promo.min_spend !== null && money(promo.min_spend)],
      ['回饋用法', lines(promo.reward_usage)],
      ['名額', showQuota && promo.quota],
    ]),

    (promo.exclusions.length > 0 || promo.stacking || (promo.quota && !showQuota)) && keepOpen(limitsKey, {},
      h('summary', { 'data-focus': limitsKey }, '排除項目與其他限制'),
      facts([
        ['不適用', lines(promo.exclusions)],
        ['疊加', promo.stacking],
        ['回饋名額', !showQuota && promo.quota],
      ])),

    note && h('p', { class: 'muted' }, note),

    members && memberList(promo, states, reg),

    h('div', { class: 'promo-foot' },
      h('div', { class: 'links' },
        h('span', { class: `status ${regText.tone || ''}` },
          [regText.text, FREQUENCY[promo.registration?.frequency], promo.registration?.quota && `名額 ${promo.registration.quota}`,
            promo.registration?.method].filter(Boolean).join('・')),
        !note && reg.state === 'open' && link(promo.registration.url, '前往登錄', promo.title),
        !note && link(promo.source_url, '官網公告', promo.title),
        ['open', 'waiting'].includes(reg.state) && calendarEvents(promo, now()).length > 0 && h('button', {
          type: 'button', class: 'text-button', 'data-focus': `ics:${promo.id}`,
          'aria-label': `加入行事曆：${promo.title}`, onclick: () => downloadCalendar(members ? { ...promo, id: `${promo.id}-group` } : promo, shownCards),
        }, '加入行事曆')),
      h('div', { class: 'foot-end' }, (checkbox || skippable.length > 0 || ignorable.length > 0) && h('div', { class: 'checks' },
        skippable.length > 0 && tick(`${whole}不符資格`, promo, `skip:${promo.id}`,
          skippable.every((s) => s.reg.state === 'skipped'),
          (value) => setRegistered(skippable.map((s) => skipKey(s.promo)), value)),
        ignorable.length > 0 && tick(`${whole}沒興趣`, promo, `ignore:${promo.id}`, ignored,
          (value) => setRegistered(ignorable.map((s) => ignoreKey(s.promo)), value)),
        checkbox && doneTick(promo, reg)),
      h('button', {
        type: 'button', class: 'report-button', 'data-focus': `report:${cardKey}`, 'aria-haspopup': 'dialog',
        'aria-label': `回報錯誤：${promo.title}`, onclick: () => openReport(promo, shownCards, states.length),
      }, '回報錯誤'))));
}

// ---- 三種檢視 ----

function group(title, items, note) {
  return h('section', { class: 'group' }, h('h2', {}, title), note && h('p', { class: 'muted' }, note), items);
}

function newCardsBox({ newCards }) {
  if (newCards.length === 0) return null;
  const title = `新收錄 ${newCards.length} 張卡`;
  const list = () => h('ul', { class: 'new-cards' }, newCards.map((c) => h('li', {}, h('span', {}, cardName(c)),
    h('label', { class: 'check' },
      h('input', {
        type: 'checkbox', checked: false, 'data-focus': `new-mine:${c.id}`, 'aria-label': `我有這張卡：${cardName(c)}`,
        onchange: (e) => setMine(c.id, e.target.checked),
      }), '我有這張卡'))));
  return h('section', { class: 'updates' },
    newCards.length > NEW_CARDS_LIMIT ? fold('new-cards', title, list) : [h('h2', {}, title), list()],
    h('div', { class: 'buttons' },
      h('button', { type: 'button', 'data-focus': 'new-cards-read', onclick: dismissNewCards }, '標為已讀')));
}

function updatesBox(updates) {
  const count = updates.cards.length + groupPromos(updates.promos, ({ isNew }) => isNew).length;
  if (count === 0) return null;
  return h('section', { class: 'updates' },
    fold('updates', `你的卡有 ${count} 項更新`, () => [
      updates.cards.map(cardUpdate),
      promoCards(updates.promos, ({ isNew }) => ({ flag: isNew ? '新優惠' : '內容有更新', showChanges: !isNew }), ({ isNew }) => isNew),
    ]),
    h('div', { class: 'buttons' },
      h('button', { type: 'button', 'data-focus': 'updates-read', onclick: dismissUpdates }, '全部標為已讀')));
}

function pendingPage(groups) {
  if (mine.size === 0) {
    return h('div', { class: 'empty' },
      h('p', {}, '先選擇你有的卡，這裡會列出需要登錄和快截止的優惠。'),
      h('div', { class: 'buttons' },
        h('button', { type: 'button', onclick: () => openTab('cards') }, '選擇我的卡')));
  }
  const cards = (items) => promoCards(items);
  return h('div', { class: 'view' },
    group(`現在可以登錄（${groups.open.length}）`,
      groups.open.length > 0 ? cards(groups.open) : h('p', { class: 'empty' }, '目前沒有要登錄的優惠')),
    groups.waiting.length > 0 && group(`即將開放登錄（${groups.waiting.length}）`, cards(groups.waiting)),
    groups.ending.length > 0 && group(`${SOON_DAYS} 天內結束（${groups.ending.length}）`, cards(groups.ending), '這些優惠免登錄，記得在結束前使用。'),
    groups.done.length > 0 && group(`已登錄（${groups.done.length}）`, cards(groups.done)),
    groups.ignored.length > 0 && h('section', { class: 'group' },
      fold('ignored', `沒興趣（${groups.ignored.length}）`, () => cards(groups.ignored))),
    groups.skipped.length > 0 && h('section', { class: 'group' },
      fold('skipped', `不符資格（${groups.skipped.length}）`, () => cards(groups.skipped))));
}

function channelLead(best, base, cards) {
  if (best && best.rate > 0 && best.rate >= (base?.rate ?? 0)) {
    const card = cards.find((c) => appliesToCard(best.promo, c));
    const notes = [
      best.reg.state === 'open' && '要先登錄',
      best.reg.state === 'waiting' && '登錄尚未開放',
      best.promo.tiers && `限${best.promo.tiers.map(tierName).join('、')}`,
      best.promo.merchants.length > 0 && '限指定商店',
      best.promo.payment_methods.length > 0 && '限指定付款方式',
      best.promo.min_spend !== null && '有最低消費',
      best.promo.requirements.length > 0 && '須符合條件',
      isOutdated(card, now()) && '資料可能不是最新',
    ].filter(Boolean);
    return `「${ui.channel}」目前最高是 ${cardName(card)}，${best.rate}%${notes.length ? `（${notes.join('、')}）` : ''}。`;
  }
  if (base?.rate) return `「${ui.channel}」目前以 ${cardName(base.card)} 的基本回饋 ${base.rate}% 最高${base.exceptions.length ? `（${base.exceptions.join('、')}沒有回饋）` : ''}。`;
  if (base?.excluded) return `「${ui.channel}」目前沒有可以比較的回饋率，列出的卡片也沒有基本回饋。`;
  return `「${ui.channel}」目前沒有可以比較的回饋率。`;
}

function channelPage() {
  const cards = ui.onlyMine && mine.size > 0 ? myCards() : db.cards;
  const view = channelView(db.promos, cards, ui.channel, registered, now());
  const show = (items, badgeFirst) => promoCards(items, (m, i, count) =>
    ({ cards, badge: badgeFirst && i === 0 && m.rate > 0 && count > 1 && '這個通路回饋最高' }), (m) => m.rate);

  return h('div', { class: 'view' },
    h('section', { class: 'group' },
      h('div', { class: 'buttons', role: 'group', 'aria-label': '消費通路' }, db.channels.map((c) =>
        h('button', {
          type: 'button', 'aria-pressed': String(c === ui.channel), 'data-focus': `channel:${c}`,
          onclick: () => { ui.channel = c; render(); },
        }, c))),
      mine.size > 0 && h('label', { class: 'check' },
        h('input', {
          type: 'checkbox', checked: ui.onlyMine, 'data-focus': 'only-mine',
          onchange: (e) => { ui.onlyMine = e.target.checked; render(); },
        }), '只看我的卡'),
      h('p', { class: 'lead' }, channelLead(view.ranked[0], view.base[0], cards)),
      show(view.ranked, true)),
    view.unranked.length > 0 && group('無法直接比較', show(view.unranked), '哩程或滿額禮，沒有換算成回饋率。'),
    view.upcoming.length > 0 && group('即將開始', show(view.upcoming)),
    group('沒有優惠時的基本回饋', h('ul', { class: 'base-list' }, view.base.slice(0, BASE_LIMIT).map((item) =>
      h('li', {}, h('span', {}, cardName(item.card)), h('span', {}, baseRateText(item))))),
    view.base.length > BASE_LIMIT && `只列出最高的 ${BASE_LIMIT} 張。`));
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

// 可收合的區塊。展開時才產生內容，卡片變多也不會拖慢畫面。
function fold(key, label, content) {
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
  open && h('div', { class: 'group' }, content()));
}

// 消費回饋直接列出，禮遇、限量活動、帳戶活動、新戶與新卡優惠依序收合在後面。
// 帳戶活動不必持有卡片，就算限新戶也放在自己那一區。
function promoList(promos, options, key) {
  const forNew = promos.filter(isNewOnly);
  const cards = (items) => promoCards(items.map((promo) => ({ promo })), () => options);
  const others = promos.filter((p) => !isNewOnly(p));
  return [
    ...cards(others.filter(isReward)),
    ...Object.entries(KIND).map(([kind, name]) => {
      const items = others.filter((p) => p.kind === kind);
      return items.length > 0 && fold(`${key}:${kind}`, `${name}（${items.length}）`, () => cards(items));
    }),
    forNew.length > 0 && fold(`${key}:new`, `新戶與新卡優惠（${forNew.length}）`, () => cards(forNew)),
  ];
}

function tierPicker(card) {
  if (!mine.has(card.id) || card.tiers.length === 0) return null;
  const picked = tiers[card.id] ?? [];
  return h('fieldset', { class: 'tiers' },
    h('legend', {}, '我的卡別', h('span', { class: 'muted' }, '可複選，沒選就全部列出')),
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
      h('h3', {}, cardName(card)),
      h('label', { class: 'check' },
        h('input', {
          type: 'checkbox', checked: mine.has(card.id), 'data-focus': `mine:${card.id}`,
          'aria-label': `我有這張卡：${cardName(card)}`,
          onchange: (e) => setMine(card.id, e.target.checked),
        }), '我有這張卡')),
    tierPicker(card),
    h('ul', { class: 'chips' },
      h('li', {}, `最後查核 ${dateText(card.checked_at)}`),
      isOutdated(card, now()) && h('li', { class: 'warn' }, '可能不是最新')),
    fold(card.id, `${countPromos(promos)} 則優惠與卡片資料`, () => [
      facts([
        ['基本回饋', baseText(card)],
        ['沒有基本回饋', noBaseText(card)],
        ['正卡年費', card.annual_fee === null ? '未載明' : money(card.annual_fee)],
        ['附卡年費', card.supplementary_fee ?? '未載明'],
        ['免年費', card.fee_waiver ?? '未載明'],
      ]),
      promoList(promos.filter((p) => !others.includes(p)), { cards: [card] }, card.id),
      others.length > 0 && fold(`${card.id}:other-tiers`, `其他卡別的優惠（${countPromos(others)}）`,
        () => promoCards(others.map((promo) => ({ promo })), () => ({ cards: [card] }))),
    ]));
}

function cardsPage() {
  const pinned = db.cards.filter((c) => ui.pinned.has(c.id));
  const others = db.cards.filter((c) => !ui.pinned.has(c.id));
  return h('div', { class: 'view' },
    pinned.length > 0 && group('我的卡', pinned.map(cardItem)),
    db.banks.map((bank) => {
      const cards = others.filter((c) => c.bank === bank.id);
      return cards.length > 0 && group(bank.name, cards.map(cardItem));
    }));
}

function searchPage(query) {
  const found = search(query, db, now());
  searchStatus.textContent = `找到 ${found.cards.length} 張卡片、${found.promos.length} 則優惠`;
  if (found.cards.length + found.promos.length === 0) {
    return h('p', { class: 'empty' }, `找不到「${query}」，換個關鍵字試試。`);
  }
  return h('div', { class: 'view' },
    found.cards.length > 0 && group('卡片', found.cards.map(cardItem)),
    found.promos.length > 0 && group('優惠', promoList(found.promos, { cards: db.cards }, 'search')));
}

function render() {
  const focus = document.activeElement?.dataset?.focus;
  const query = searchInput.value.trim();
  const groups = pendingGroups(db.promos, myDb().cards, mine, registered, now());
  const active = db.promos.filter((p) => isMine(p) && !isNewOnly(p) && promoStatus(p, now()) === 'active');
  const closingSoon = groups.open.filter(({ promo, reg }) => {
    const closes = reg.window?.closes_at ?? promo.end_date;
    return closes && daysUntil(closes, now()) <= SOON_DAYS;
  });

  const stat = (name, value, urgent) =>
    h('div', {}, h('dt', {}, name), h('dd', { class: urgent && value > 0 && 'urgent' }, String(value)));

  const updates = currentUpdates();
  const pages = { pending: () => pendingPage(groups), channel: channelPage, cards: cardsPage };
  if (!query) searchStatus.textContent = '';
  app.replaceChildren(...[
    mine.size > 0 && !query && ui.tab === 'pending' && h('dl', { class: 'summary' },
      stat('尚未登錄', groups.open.length, true),
      stat(`${SOON_DAYS} 天內截止`, closingSoon.length + groups.ending.length),
      stat('進行中優惠', countPromos(active))),
    !query && newCardsBox(updates),
    !query && updatesBox(updates),
    h('nav', { class: 'buttons tabs', 'aria-label': '檢視方式' }, TABS.map(([key, label]) =>
      h('button', {
        type: 'button', 'aria-pressed': String(!query && key === ui.tab), 'data-focus': `tab:${key}`,
        onclick: () => openTab(key),
      }, label))),
    query ? searchPage(query) : pages[ui.tab](),
  ].filter(Boolean));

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
    const [info, channels] = await Promise.all([getJson('cards.json'), getJson('channels.json')]);
    Object.assign(db, { cards: info.cards, banks: info.banks, channels });
    ui.channel = channels[0];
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

const showOffline = () => { document.getElementById('offline').hidden = navigator.onLine; };
window.addEventListener('online', showOffline);
window.addEventListener('offline', showOffline);
showOffline();

// 沒有網路時也能開啟。失敗不影響網頁使用。
navigator.serviceWorker?.register('sw.js').catch((error) => console.warn(error));

start();

// 往下捲超過一個畫面才顯示。
const toTop = document.getElementById('to-top');
const showToTop = () => { toTop.hidden = window.scrollY < window.innerHeight; };
window.addEventListener('scroll', showToTop, { passive: true });
toTop.addEventListener('click', () => {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // 按鍵隨後會隱藏，先把焦點移到標題，鍵盤操作才不會中斷。
  document.querySelector('h1').focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' });
});
showToTop();
