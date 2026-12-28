// 不碰畫面的判斷邏輯：日期（台灣時間）、登錄狀態、回饋率排序。

const DAY = 864e5;
const TW_OFFSET = 8 * 36e5;
export const SOON_DAYS = 7;

export const twDate = (ms) => new Date(ms + TW_OFFSET).toISOString().slice(0, 10);

const isDateOnly = (s) => s.length === 10;
const startMs = (s) => Date.parse(isDateOnly(s) ? `${s}T00:00:00+08:00` : s);
const endMs = (s) => Date.parse(isDateOnly(s) ? `${s}T23:59:59+08:00` : s);

// 以台灣的日曆日計算還有幾天，今天是 0。
export const daysUntil = (s, now) =>
  Math.round((Date.parse(twDate(startMs(s))) - Date.parse(twDate(now))) / DAY);

export function promoStatus(promo, now) {
  if (promo.end_date && now > endMs(promo.end_date)) return 'ended';
  if (promo.start_date && now < startMs(promo.start_date)) return 'upcoming';
  return 'active';
}

const CYCLE_MONTHS = { month: 1, quarter: 3, half: 6, year: 12 };

// 距離上次查核超過一個更新週期，資料就可能不是最新。
// 例如每季查核、10/3 查過，到隔年 1/3 為止都算有效。月底沒有對應的日期時，用該月最後一天。
export function isOutdated(card, now) {
  const [y, m, d] = card.checked_at.split('-').map(Number);
  const month = m - 1 + CYCLE_MONTHS[card.review_cycle];
  const lastDay = new Date(Date.UTC(y, month + 1, 0)).getUTCDate();
  const due = new Date(Date.UTC(y, month, Math.min(d, lastDay))).toISOString().slice(0, 10);
  return twDate(now) > due;
}

// 每月、每季都要重新登錄的活動，換期後勾選會自動失效。
// 活動還沒開始時，算在活動開始的那一期。
export function registrationKey(promo, now) {
  const frequency = promo.registration?.frequency;
  const at = promo.start_date ? Math.max(now, startMs(promo.start_date)) : now;
  const [year, month] = twDate(at).split('-');
  if (frequency === 'month') return `${promo.id}@${year}-${month}`;
  if (frequency === 'quarter') return `${promo.id}@${year}Q${Math.ceil(Number(month) / 3)}`;
  return promo.id;
}

// state: none 免登錄 / done 已登錄 / open 可登錄 / waiting 尚未開放 / closed 已截止
// window 為 null 且 state 是 open，代表官網沒寫登錄時間。
export function registrationState(promo, registered, now) {
  const reg = promo.registration;
  if (!reg) return { state: 'none', window: null };
  if (registered[registrationKey(promo, now)]) return { state: 'done', window: null };
  if (reg.windows.length === 0) return { state: 'open', window: null };

  const remaining = reg.windows
    .filter((w) => !w.closes_at || now <= endMs(w.closes_at))
    .sort((a, b) => (a.opens_at ? startMs(a.opens_at) : 0) - (b.opens_at ? startMs(b.opens_at) : 0));
  if (remaining.length === 0) return { state: 'closed', window: null };

  const window = remaining[0];
  const waiting = window.opens_at && now < startMs(window.opens_at);
  return { state: waiting ? 'waiting' : 'open', window };
}

const sum = (components) =>
  Math.round(components.reduce((total, c) => total + (c.rate ?? 0), 0) * 100) / 100;

// 標示的回饋率。無法換成百分比時回傳 null。
export function fullRate(promo) {
  if (promo.reward_text || !promo.components.some((c) => c.rate !== null)) return null;
  return sum(promo.components);
}

// 現在還拿得到的回饋率：錯過登錄時，只剩不需登錄的部分。
export function attainableRate(promo, regState) {
  const full = fullRate(promo);
  if (full === null || regState !== 'closed') return full;
  if (promo.components.some((c) => c.needs_registration)) {
    return sum(promo.components.filter((c) => !c.needs_registration));
  }
  return 0;
}

export const appliesToCard = (promo, card) => promo.cards.includes(card.id);

// 新戶和新卡優惠：不列入待處理和通路比較，在卡片頁和搜尋結果收合顯示。
export const isNewOnly = (promo) => promo.audience === 'new';

// 卡片禮遇和限量活動不參與回饋比較，在卡片頁和搜尋結果收合顯示。
export const isReward = (promo) => promo.kind === 'reward';

const byKey = (key) => (a, b) => key(a) - key(b);

export function pendingGroups(promos, cards, mine, registered, now) {
  const myCards = cards.filter((c) => mine.has(c.id));
  const items = promos
    .filter((p) => promoStatus(p, now) !== 'ended' && !isNewOnly(p) && myCards.some((c) => appliesToCard(p, c)))
    .map((promo) => ({ promo, reg: registrationState(promo, registered, now) }));
  const inState = (state) => items.filter((i) => i.reg.state === state);
  const endsAt = ({ promo }) => (promo.end_date ? endMs(promo.end_date) : Infinity);
  const closesAt = ({ promo, reg }) => endMs(reg.window?.closes_at ?? promo.end_date ?? '9999-12-31');

  return {
    open: inState('open').sort(byKey(closesAt)),
    waiting: inState('waiting').sort(byKey((i) => startMs(i.reg.window.opens_at))),
    ending: inState('none')
      .filter(({ promo }) => isReward(promo) && promo.end_date && daysUntil(promo.end_date, now) <= SOON_DAYS)
      .sort(byKey(endsAt)),
    done: inState('done').sort(byKey(endsAt)),
  };
}

const BASE_KIND = { 海外: 'overseas', 保費: 'insurance' };

export function channelView(promos, cards, channel, registered, now) {
  const matches = promos
    .filter((p) => isReward(p) && !isNewOnly(p) && p.channels.includes(channel) && cards.some((c) => appliesToCard(p, c)))
    .map((promo) => {
      const reg = registrationState(promo, registered, now);
      return { promo, reg, status: promoStatus(promo, now), rate: attainableRate(promo, reg.state) };
    });
  const kind = BASE_KIND[channel] ?? 'domestic';
  const base = cards
    .map((card) => ({ card, rate: card.base_rates[kind], text: card.base_text ?? null }))
    .sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));

  return {
    ranked: matches
      .filter((m) => m.status === 'active' && m.rate !== null)
      .sort((a, b) => b.rate - a.rate),
    unranked: matches.filter((m) => m.status === 'active' && m.rate === null),
    upcoming: matches
      .filter((m) => m.status === 'upcoming')
      .sort(byKey((m) => startMs(m.promo.start_date))),
    base,
  };
}

// ---- 搜尋 ----

const normalize = (s) => s.normalize('NFKC').toLowerCase().replaceAll('臺', '台');

// 以空白分隔多個關鍵字，全部符合才算。
// 只符合銀行或卡片名稱時列出卡片就好，不把該卡的優惠全部重複列一次。
export function search(query, { cards, banks, promos }, now) {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return { cards: [], promos: [] };
  const all = (text) => terms.every((t) => text.includes(t));
  const names = new Map(cards.map((c) => [
    c.id, normalize(`${banks.find((b) => b.id === c.bank)?.name ?? ''} ${c.name}`),
  ]));

  return {
    cards: cards.filter((c) => all(names.get(c.id))),
    promos: promos.filter((p) => {
      const applicable = cards.filter((c) => appliesToCard(p, c));
      if (applicable.length === 0 || promoStatus(p, now) === 'ended') return false;
      const own = normalize([p.title, ...p.channels, ...p.merchants, ...p.regions, ...p.payment_methods].join(' '));
      return terms.some((t) => own.includes(t))
        && all(`${own} ${applicable.map((c) => names.get(c.id)).join(' ')}`);
    }),
  };
}
