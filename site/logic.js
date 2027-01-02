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

// 不符資格的勾選跟著整個活動，不會每月、每季失效。新檔期是新的 id，會重新列出。
export const skipKey = (promo) => `skip:${promo.id}`;

// 沒興趣只影響待處理的分組，不影響登錄狀態和回饋率，因為之後仍然可以登錄。有效範圍和不符資格相同。
export const ignoreKey = (promo) => `ignore:${promo.id}`;
export const isIgnored = (promo, registered, state) =>
  registered[ignoreKey(promo)] === true && ['open', 'waiting', 'full'].includes(state);

const openedBy = (w, now) => !w.opens_at || startMs(w.opens_at) <= now;

// 還沒截止的登錄時段，先開放的在前。
const remainingWindows = (promo, now) => promo.registration.windows
  .filter((w) => !w.closes_at || now <= endMs(w.closes_at))
  .sort((a, b) => (a.opens_at ? startMs(a.opens_at) : 0) - (b.opens_at ? startMs(b.opens_at) : 0));

// 已額滿只記在目前這次開放，下次開放後自動失效，會重新列出。沒寫登錄時間的，跟著每月或每季失效。
export function fullKey(promo, now) {
  if (promo.registration.windows.length === 0) return `full:${registrationKey(promo, now)}`;
  const opened = remainingWindows(promo, now).filter((w) => openedBy(w, now));
  const current = opened.findLast((w) => w.opens_at) ?? opened[0];
  return `full:${promo.id}@${current?.opens_at ?? current?.closes_at ?? ''}`;
}

// 官網寫了登錄名額，才可能額滿。
export const canBeFull = (promo, state) => Boolean(promo.registration?.quota) && ['open', 'full'].includes(state);

// state: none 免登錄 / done 已登錄 / skipped 不符資格 / open 可登錄 / waiting 尚未開放 / full 已額滿 / closed 已截止
// window 為 null 且 state 是 open，代表官網沒寫登錄時間。
// state 是 full 時，window 是下一次開放，null 代表後面沒有已公布的開放時間。
// reopened 代表標過已額滿，現在又開放了。
export function registrationState(promo, registered, now) {
  const reg = promo.registration;
  const skipped = registered[skipKey(promo)] === true;
  if (!reg) return { state: skipped ? 'skipped' : 'none', window: null };
  if (registered[registrationKey(promo, now)]) return { state: 'done', window: null };
  const remaining = remainingWindows(promo, now);
  if (reg.windows.length > 0 && remaining.length === 0) return { state: 'closed', window: null };

  if (skipped) return { state: 'skipped', window: null };

  const window = remaining[0] ?? null;
  if (window && !openedBy(window, now)) return { state: 'waiting', window };
  if (registered[fullKey(promo, now)]) return { state: 'full', window: remaining.find((w) => !openedBy(w, now)) ?? null };
  return { state: 'open', window, reopened: Object.keys(registered).some((key) => key.startsWith(`full:${promo.id}@`)) };
}

const sum = (components) =>
  Math.round(components.reduce((total, c) => total + (c.rate ?? 0), 0) * 100) / 100;

// 標示的回饋率。無法換成百分比時回傳 null。
export function fullRate(promo) {
  if (promo.reward_text || !promo.components.some((c) => c.rate !== null)) return null;
  return sum(promo.components);
}

// 收合時顯示的上限。各段週期相同才能相加，否則只標示有分段。
export function capSummary(components) {
  const capped = components.filter((c) => c.cap_type === 'amount');
  if (capped.length === 0) {
    if (components.length === 0) return null;
    return { type: components.some((c) => c.cap_type === 'unknown') ? 'unknown' : 'none' };
  }
  const { cap_period } = capped[0];
  if (capped.some((c) => c.cap_period !== cap_period) || components.some((c) => c.cap_type === 'unknown')) return { type: 'mixed' };
  return {
    type: 'amount', cap_period, count: capped.length, partial: capped.length < components.length,
    cap: capped.reduce((total, c) => total + c.cap, 0),
  };
}

// 現在還拿得到的回饋率：錯過登錄、已額滿或不符資格時，只剩不需登錄的部分。
export function attainableRate(promo, regState) {
  const full = fullRate(promo);
  if (full === null || !['closed', 'full', 'skipped'].includes(regState)) return full;
  if (promo.components.some((c) => c.needs_registration)) {
    return sum(promo.components.filter((c) => !c.needs_registration));
  }
  return 0;
}

// 帶上訪客選的卡別。沒選就不加，當作全部都適用。已經下架的卡別略過。
export const withTiers = (cards, picks) => cards.map((card) => {
  const picked = card.tiers.filter((t) => picks[card.id]?.includes(t));
  return picked.length > 0 ? { ...card, picked } : card;
});

// 優惠寫的卡別都不是這張卡的卡別時，無法判斷，照樣列出。
export function appliesToCard(promo, card) {
  if (!promo.cards.includes(card.id)) return false;
  const limits = card.picked ? promo.tiers?.filter((t) => card.tiers.includes(t)) ?? [] : [];
  return limits.length === 0 || limits.some((t) => card.picked.includes(t));
}

// 新戶和新卡優惠：不列入通路比較，在待處理、卡片頁和搜尋結果收合顯示。
// 帳戶活動例外：持卡人也可能是帳戶新戶，照一般優惠處理。
export const isNewOnly = (promo) => promo.audience === 'new' && !isAccount(promo);

// 卡片禮遇和限量活動不參與回饋比較，在卡片頁和搜尋結果收合顯示。
export const isReward = (promo) => promo.kind === 'reward';

// 有銀行帳戶就能參加，不必持有卡片。
export const isAccount = (promo) => promo.kind === 'account';

const byKey = (key) => (a, b) => key(a) - key(b);

export function pendingGroups(promos, cards, mine, registered, now) {
  const myCards = cards.filter((c) => mine.has(c.id));
  const items = promos
    .filter((p) => promoStatus(p, now) !== 'ended' && myCards.some((c) => appliesToCard(p, c)))
    .map((promo) => ({ promo, reg: registrationState(promo, registered, now) }));
  const ignored = ({ promo, reg }) => isIgnored(promo, registered, reg.state);
  const inState = (state) => items.filter((i) => i.reg.state === state && !ignored(i));
  const endsAt = ({ promo }) => (promo.end_date ? endMs(promo.end_date) : Infinity);
  const closesAt = ({ promo, reg }) => endMs(reg.window?.closes_at ?? promo.end_date ?? '9999-12-31');

  const endsSoon = ({ promo }) => isReward(promo) && promo.end_date && daysUntil(promo.end_date, now) <= SOON_DAYS;

  return {
    // 額滿後重新開放的排最前面，名額可能很快又用完。
    open: inState('open').sort(byKey(closesAt)).sort(byKey((i) => (i.reg.reopened ? 0 : 1))),
    waiting: [...inState('waiting'), ...inState('full').filter((i) => i.reg.window)].sort(byKey((i) => startMs(i.reg.window.opens_at))),
    full: inState('full').filter((i) => !i.reg.window).sort(byKey(endsAt)),
    ending: inState('none').filter(endsSoon).sort(byKey(endsAt)),
    // 免登錄的新戶與新卡優惠，還沒快結束的也列出，剛辦卡的人才不會錯過。
    newcomer: inState('none').filter((i) => isNewOnly(i.promo) && !endsSoon(i)).sort(byKey(endsAt)),
    done: inState('done').sort(byKey(endsAt)),
    ignored: items.filter(ignored).sort(byKey(endsAt)),
    skipped: inState('skipped').sort(byKey(endsAt)),
  };
}

// 條件裡用 ` 框起來的是優惠碼或推薦代碼。拆成文字和 { code } 交錯的陣列。
// {MM} 換成當月的兩位數月份，活動還沒開始時用開始的那個月。
export function splitCodes(text, promo, now) {
  const at = promo.start_date ? Math.max(now, startMs(promo.start_date)) : now;
  return text.split('`')
    .map((part, i) => (i % 2 === 0 ? part : { code: part.replace('{MM}', twDate(at).slice(5, 7)) }))
    .filter((part) => part !== '');
}

export const needsCode = (promo) => promo.requirements.some((text) => text.includes('`'));

// 「優惠說明」「不適用」「疊加」和「注意事項」用 {優惠 id} 指名另一則優惠。拆成文字和優惠交錯的陣列，找不到時寫「其他優惠」。
export function splitRefs(text, promos) {
  return (text ?? '').split(/\{([^{}]+)\}/)
    .map((part, i) => (i % 2 === 0 ? part : promos.find((p) => p.id === part) ?? '其他優惠'))
    .filter((part) => part !== '');
}

// ---- 分組 ----

// 每家店要各自登錄、其他內容相同的優惠，資料各一筆，畫面收成一張卡。
// 收在同一組第一筆的位置。key 用來再細分，例如依通路只收回饋率相同的。
export function groupPromos(items, key = () => null) {
  const groups = new Map();
  items.forEach((item, i) => {
    const { bank, group } = item.promo;
    const id = group ? JSON.stringify([bank, group, key(item)]) : i;
    if (groups.has(id)) groups.get(id).push(item);
    else groups.set(id, [item]);
  });
  return [...groups.values()];
}

const SHARED_LISTS = ['regions', 'payment_methods', 'requirements', 'reward_usage', 'exclusions', 'notes'];
const listOf = (promo, field) => promo[field] ?? [];

// 整組的內容：商店和通路全部列出，條件等清單只留每家店都有的。
export function mergeGroup(promos) {
  const all = (field) => [...new Set(promos.flatMap((p) => p[field]))];
  const shared = (field) => listOf(promos[0], field).filter((v) => promos.every((p) => listOf(p, field).includes(v)));
  return {
    ...promos[0],
    title: `${promos[0].group}（${promos.length} 家）`,
    channels: all('channels'),
    merchants: all('merchants'),
    ...Object.fromEntries(SHARED_LISTS.map((field) => [field, shared(field)])),
  };
}

// 這家店和整組不同的地方。
export const ownLists = (promo, merged) =>
  Object.fromEntries(SHARED_LISTS.map((field) => [field, listOf(promo, field).filter((v) => !merged[field].includes(v))]));

const BASE_KIND = { 海外: 'overseas', 保費: 'insurance' };

export function channelView(promos, cards, channel, registered, now) {
  const found = promos
    .filter((p) => isReward(p) && !isNewOnly(p) && p.channels.includes(channel) && cards.some((c) => appliesToCard(p, c)))
    .map((promo) => {
      const reg = registrationState(promo, registered, now);
      return { promo, reg, status: promoStatus(promo, now), rate: attainableRate(promo, reg.state) };
    });
  // 不符資格就拿不到的另外收合，不參與比較。還有免登錄回饋的，照剩下的比較。
  const isSkipped = (m) => m.reg.state === 'skipped' && !(m.rate > 0);
  const matches = found.filter((m) => !isSkipped(m));
  const kind = BASE_KIND[channel] ?? 'domestic';
  const base = cards
    .map((card) => {
      const exclusion = card.base_exclusions?.find((e) => e.channel === channel);
      const excluded = exclusion !== undefined && exclusion.merchants.length === 0;
      return {
        card, excluded, exceptions: exclusion?.merchants ?? [],
        rate: excluded ? 0 : card.base_rates[kind], text: card.base_text ?? null,
      };
    })
    .sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));

  const ranked = matches
    .filter((m) => m.status === 'active' && m.rate !== null)
    .sort((a, b) => b.rate - a.rate);
  const upcoming = matches
    .filter((m) => m.status === 'upcoming')
    // 先開始的在前，同一天開始的再依回饋率由高到低。
    .sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1))
    .sort(byKey((m) => startMs(m.promo.start_date)));
  const current = Math.max(ranked[0]?.rate ?? 0, base[0]?.rate ?? 0);
  return {
    ranked,
    unranked: matches.filter((m) => m.status === 'active' && m.rate === null),
    upcoming,
    // 還沒開始、但比現在都高的優惠，取最高的一則；一樣高時取先開始的。
    next: upcoming.filter((m) => m.rate > current).sort((a, b) => b.rate - a.rate)[0] ?? null,
    skipped: found.filter((m) => isSkipped(m) && m.status !== 'ended'),
    base,
  };
}

// ---- 卡片更新 ----

// 記下每張卡片和每則優惠的版本，下次開啟時比對，就知道哪些有更新。
const cardKey = (card) => `card:${card.id}`;
// 附卡年費和基本回饋期限是後來補上的欄位，沒有放進來，否則所有訪客都會看到更新提示。
const cardVersion = (c) => JSON.stringify([c.reward_unit, c.base_rates, c.base_text, c.base_exclusions, c.annual_fee, c.fee_waiver]);

// seen 為 null 代表第一次使用，全部當作看過。
// 已結束和限新戶的優惠不提醒。
export function findUpdates({ promos, cards }, mine, seen, now) {
  if (!seen) return { newCards: [], cards: [], promos: [] };
  const myCards = cards.filter((c) => mine.has(c.id));
  return {
    // 網站新收錄的卡片。已勾選的不用再提示。
    newCards: cards.filter((c) => !(cardKey(c) in seen) && !mine.has(c.id)),
    cards: myCards.filter((c) => cardKey(c) in seen && seen[cardKey(c)] !== cardVersion(c)),
    promos: promos
      .filter((p) => seen[p.id] !== p.updated_at && !isNewOnly(p) && promoStatus(p, now) !== 'ended'
        && myCards.some((c) => appliesToCard(p, c)))
      .map((promo) => ({ promo, isNew: !(promo.id in seen) })),
  };
}

// 除了還沒看過的更新，其他都記成目前的版本。
// 有銀行讀取失敗時要保留舊紀錄（keepMissing），否則下次會誤報成新優惠。
export function markSeen({ promos, cards }, seen, updates, keepMissing = false) {
  const next = keepMissing ? { ...seen } : {};
  for (const card of cards) next[cardKey(card)] = cardVersion(card);
  for (const promo of promos) next[promo.id] = promo.updated_at;
  for (const id of [...[...updates.newCards, ...updates.cards].map(cardKey), ...updates.promos.map(({ promo }) => promo.id)]) {
    if (seen && id in seen) next[id] = seen[id];
    else delete next[id];
  }
  return next;
}

// 「這次更新」會比對的欄位。
const SNAPSHOT_FIELDS = [
  'title', 'kind', 'audience', 'tiers', 'reward_unit', 'reward_text', 'components', 'is_max_rate', 'channels', 'merchants', 'regions',
  'payment_methods', 'requirements', 'reward_usage', 'min_spend', 'min_spend_type', 'min_spend_from', 'min_spend_currency', 'quota', 'exclusions', 'stacking', 'notes', 'start_date', 'end_date', 'registration',
];

// 記下我的卡片上每則優惠看過的內容。還沒看過的更新保留舊內容，才能列出差異。
// 要在 markSeen 之後用新的 seen 呼叫。keepMissing 的意思和 markSeen 相同。
export function takeSnapshots({ promos, cards }, mine, seen, old, keepMissing = false) {
  const next = {};
  if (keepMissing) {
    const loaded = new Set(promos.map((p) => p.id));
    for (const [id, content] of Object.entries(old)) if (!loaded.has(id)) next[id] = content;
  }
  const myCards = cards.filter((c) => mine.has(c.id));
  for (const p of promos) {
    if (isNewOnly(p) || !myCards.some((c) => appliesToCard(p, c))) continue;
    if (seen[p.id] === p.updated_at) next[p.id] = Object.fromEntries(SNAPSHOT_FIELDS.map((field) => [field, p[field]]));
    else if (old[p.id]) next[p.id] = old[p.id];
  }
  return next;
}

// 卡片看過的舊內容，順序和 cardVersion 相同。
export function seenCard(card, seen) {
  try {
    const [reward_unit, base_rates, base_text, base_exclusions, annual_fee, fee_waiver] = JSON.parse(seen[cardKey(card)]);
    return { reward_unit, base_rates, base_text, base_exclusions, annual_fee, fee_waiver };
  } catch {
    return null;
  }
}

// 比對兩份 [項目名稱, 內容]，只留有變動的。內容可以是文字、清單或 null。
export function diffRows(before, after) {
  const list = (value) => [value ?? []].flat();
  const old = new Map(before);
  return after.map(([label, value]) => ({
    label,
    removed: list(old.get(label)).filter((v) => !list(value).includes(v)),
    added: list(value).filter((v) => !list(old.get(label)).includes(v)),
  })).filter(({ removed, added }) => removed.length + added.length > 0);
}

// 同一組的店把相同的變動合併。names 為空代表每家店都一樣。
// items：[{ name, changes }]
export function mergeChanges(items) {
  // 一項換一項的不拆開，其他逐項比較，每家店都有的才能合併。
  const split = ({ label, removed, added }) => (removed.length === 1 && added.length === 1
    ? [{ label, removed, added }]
    : [...removed.map((v) => ({ label, removed: [v], added: [] })), ...added.map((v) => ({ label, removed: [], added: [v] }))]);
  const merged = new Map();
  for (const { name, changes } of items) {
    for (const change of changes.flatMap(split)) {
      const key = JSON.stringify(change);
      if (!merged.has(key)) merged.set(key, { ...change, names: [] });
      merged.get(key).names.push(name);
    }
  }
  // 同樣幾家店、同一個欄位的新增或移除再合併。
  const joined = new Map();
  for (const c of merged.values()) {
    const names = c.names.length === items.length ? [] : c.names;
    const pair = c.removed.length === c.added.length;
    const key = JSON.stringify([c.label, names, pair ? [c.removed, c.added] : c.added.length]);
    const same = joined.get(key);
    if (same) {
      same.removed.push(...c.removed);
      same.added.push(...c.added);
    } else joined.set(key, { ...c, removed: [...c.removed], added: [...c.added], names });
  }
  return [...joined.values()];
}

// ---- 行事曆 ----

// 還沒到的登錄開放時間和截止日。
export function calendarEvents(promo, now) {
  return (promo.registration?.windows ?? []).flatMap(({ opens_at: opens, closes_at: closes }) => [
    opens && startMs(opens) > now && { type: 'open', at: opens },
    closes && endMs(closes) >= now && { type: 'close', at: closes },
  ].filter(Boolean));
}

const icsText = (s) => s.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');
const icsTime = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');

// 行事曆格式規定每行最多 75 bytes，中文一個字佔 3 bytes。
function icsFold(line) {
  const size = (s) => new TextEncoder().encode(s).length;
  const lines = [''];
  for (const char of line) {
    if (size(lines.at(-1) + char) > 74) lines.push(' ');
    lines[lines.length - 1] += char;
  }
  return lines.join('\r\n');
}

// 開放登錄和截止都在前一天 9 點提醒。開放登錄另外在開放前 10 分鐘再提醒一次，只有日期的改為當天 9 點。
export function calendarFile(promo, cardNames, now) {
  const events = calendarEvents(promo, now).flatMap(({ type, at }) => {
    const label = type === 'open' ? '開放登錄' : '登錄截止';
    const day = (ms) => twDate(ms).replaceAll('-', '');
    const allDay = type === 'close' || isDateOnly(at);
    const start = startMs(at);
    const nine = Date.parse(`${twDate(start)}T09:00:00+08:00`);
    const alarms = [nine - DAY, type === 'open' && (allDay ? nine : start - 6e5)].filter((ms) => ms && ms > now);
    const trigger = (ms) => `${ms < start ? '-' : ''}PT${Math.abs(ms - start) / 6e4}M`;
    const time = !isDateOnly(at) ? `（${new Date(start + TW_OFFSET).toISOString().slice(11, 16)}）` : '';
    return [
      'BEGIN:VEVENT',
      `UID:${promo.id}-${type}-${at.replace(/\D/g, '')}@khah-ho-khang`,
      `DTSTAMP:${icsTime(now)}`,
      ...(allDay
        ? [`DTSTART;VALUE=DATE:${day(start)}`, `DTEND;VALUE=DATE:${day(start + DAY)}`, 'TRANSP:TRANSPARENT']
        : [`DTSTART:${icsTime(start)}`, `DTEND:${icsTime(start + 6e5)}`]),
      `SUMMARY:${icsText(`${label}${allDay ? time : ''}：${promo.title}`)}`,
      `DESCRIPTION:${icsText(`${cardNames}\n時間可能變動，請以銀行官網公告為準。`)}`,
      ...alarms.flatMap((ms) => [
        'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(`${label}：${promo.title}`)}`, `TRIGGER:${trigger(ms)}`, 'END:VALARM',
      ]),
      'END:VEVENT',
    ];
  });
  return `${['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//khah-ho-khang//ZH', ...events, 'END:VCALENDAR'].map(icsFold).join('\r\n')}\r\n`;
}

// ---- 搜尋 ----

const normalize = (s) => s.normalize('NFKC').toLowerCase().replaceAll('臺', '台');

// 關鍵字的所有說法。打到一半也算，例如「starb」會找星巴克；只打一個字時不比對別名，避免結果太雜。
function wordings(term, aliases) {
  const groups = term.length < 2 ? [] : aliases.map((names) => names.map(normalize)).filter((names) => names.some((n) => n.startsWith(term)));
  return [term, ...groups.flat()];
}

// 以空白分隔多個關鍵字，全部符合才算。aliases 是同一個名稱的不同說法，每組一列。
// 只符合銀行或卡片名稱時列出卡片就好，不把該卡的優惠全部重複列一次。
export function search(query, { cards, banks, promos, aliases = [] }, now) {
  const terms = normalize(query).split(/\s+/).filter(Boolean).map((t) => wordings(t, aliases));
  if (terms.length === 0) return { cards: [], promos: [] };
  const has = (text, words) => words.some((w) => text.includes(w));
  const all = (text) => terms.every((words) => has(text, words));
  const names = new Map(cards.map((c) => [
    c.id, normalize(`${banks.find((b) => b.id === c.bank)?.name ?? ''} ${c.name}`),
  ]));

  return {
    cards: cards.filter((c) => all(names.get(c.id))),
    promos: promos.filter((p) => {
      const applicable = cards.filter((c) => appliesToCard(p, c));
      if (applicable.length === 0 || promoStatus(p, now) === 'ended') return false;
      const own = normalize([p.title, p.official_name ?? '', ...p.channels, ...p.merchants, ...p.regions, ...p.payment_methods].join(' '));
      return terms.some((words) => has(own, words))
        && all(`${own} ${applicable.map((c) => names.get(c.id)).join(' ')}`);
    }),
  };
}
