import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import * as L from '../site/logic.js';

const at = (s) => Date.parse(`${s}+08:00`);
const promo = (extra = {}) => ({
  id: 'x', cards: ['c1'], kind: 'reward', audience: 'existing', channels: ['網購'], components: [], reward_text: null,
  start_date: '2026-10-01', end_date: '2026-12-31', registration: null, ...extra,
});
const mine = new Set(['c1']);
const card = { id: 'c1', bank: 'b1', name: '現金卡', base_rates: { domestic: 1, overseas: 2, insurance: null } };
const part = (rate, needs_registration = false) => ({ rate, needs_registration });

test('活動期間以台灣時間判斷，最後一天整天有效', () => {
  assert.equal(L.promoStatus(promo(), at('2026-09-30T23:59:00')), 'upcoming');
  assert.equal(L.promoStatus(promo(), at('2026-10-01T00:00:00')), 'active');
  assert.equal(L.promoStatus(promo(), at('2026-12-31T23:59:00')), 'active');
  assert.equal(L.promoStatus(promo(), at('2027-01-01T00:00:00')), 'ended');
});

test('收合時的上限：同週期相加，不同週期或部分未載明時不硬湊', () => {
  const cap = (amount, cap_period = 'month') => ({ cap_type: 'amount', cap: amount, cap_period });
  const none = { cap_type: 'none', cap: null, cap_period: null };
  const unknown = { cap_type: 'unknown', cap: null, cap_period: null };
  assert.equal(L.capSummary([]), null);
  assert.deepEqual(L.capSummary([none]), { type: 'none' });
  assert.deepEqual(L.capSummary([none, unknown]), { type: 'unknown' });
  assert.deepEqual(L.capSummary([cap(72), cap(100)]), { type: 'amount', cap_period: 'month', count: 2, partial: false, cap: 172 });
  assert.equal(L.capSummary([none, cap(100)]).partial, true);
  assert.deepEqual(L.capSummary([cap(100), cap(100, 'quarter')]), { type: 'mixed' });
  assert.deepEqual(L.capSummary([cap(100), unknown]), { type: 'mixed' });
});

test('剩餘天數依台灣日曆日計算', () => {
  assert.equal(L.daysUntil('2026-12-31', at('2026-12-31T01:00:00')), 0);
  assert.equal(L.daysUntil('2026-12-31', at('2026-12-30T23:00:00')), 1);
});

test('登錄狀態：尚未開放、開放、截止、已登錄', () => {
  const p = promo({
    registration: { frequency: 'once', windows: [{ opens_at: '2026-12-28T10:00:00+08:00', closes_at: '2026-12-30' }] },
  });
  assert.equal(L.registrationState(p, {}, at('2026-12-28T09:59:00')).state, 'waiting');
  assert.equal(L.registrationState(p, {}, at('2026-12-28T10:00:00')).state, 'open');
  assert.equal(L.registrationState(p, {}, at('2026-12-31T00:00:00')).state, 'closed');
  assert.equal(L.registrationState(p, { x: true }, at('2026-12-31T00:00:00')).state, 'done');
});

test('錯過一次登錄後，改看下一次', () => {
  const p = promo({
    registration: {
      frequency: 'once',
      windows: [
        { opens_at: '2026-11-20', closes_at: '2026-11-30' },
        { opens_at: '2026-12-20', closes_at: '2026-12-31' },
      ],
    },
  });
  const result = L.registrationState(p, {}, at('2026-12-05T12:00:00'));
  assert.equal(result.state, 'waiting');
  assert.equal(result.window.opens_at, '2026-12-20');
});

test('分季登錄只寫截止日時，顯示當季的截止日', () => {
  const windows = ['2026-03-31', '2026-06-30', '2026-09-30'].map((closes_at) => ({ opens_at: null, closes_at }));
  const p = promo({ registration: { frequency: 'once', windows } });
  assert.equal(L.registrationState(p, {}, at('2026-02-10T12:00:00')).window.closes_at, '2026-03-31');
  assert.equal(L.registrationState(p, {}, at('2026-05-10T12:00:00')).window.closes_at, '2026-06-30');
});

test('每月、每季登錄的勾選換期後失效', () => {
  const monthly = promo({ registration: { frequency: 'month', windows: [] } });
  const quarterly = promo({ registration: { frequency: 'quarter', windows: [] } });
  assert.equal(L.registrationKey(monthly, at('2026-11-30T23:00:00')), 'x@2026-11');
  assert.equal(L.registrationKey(monthly, at('2026-12-01T00:00:00')), 'x@2026-12');
  assert.equal(L.registrationKey(quarterly, at('2026-12-01T00:00:00')), 'x@2026Q4');
});

test('活動開始前勾選，開始後仍然有效', () => {
  const p = promo({ start_date: '2027-01-01', end_date: '2027-06-30', registration: { frequency: 'quarter', windows: [] } });
  assert.equal(L.registrationKey(p, at('2026-12-28T09:00:00')), L.registrationKey(p, at('2027-02-01T09:00:00')));
});

test('錯過登錄時只計算不需登錄的回饋', () => {
  const p = promo({ components: [part(1), part(9, true)] });
  assert.equal(L.attainableRate(p, 'open'), 10);
  assert.equal(L.attainableRate(p, 'closed'), 1);
  assert.equal(L.attainableRate(promo({ components: [part(8)] }), 'closed'), 0);
  assert.equal(L.fullRate(promo({ components: [part(0.1), part(0.2)] })), 0.3);
});

test('哩程等無法換算的回饋不參與排序', () => {
  const view = L.channelView(
    [promo({ id: 'mile', reward_text: 'NT$15＝1 哩' }), promo({ id: 'low', components: [part(2)] }),
      promo({ id: 'high', components: [part(5)] }), promo({ id: 'later', start_date: '2026-12-30', components: [part(20)] })],
    [card], '網購', {}, at('2026-12-28T09:00:00'),
  );
  assert.deepEqual(view.ranked.map((m) => m.promo.id), ['high', 'low']);
  assert.deepEqual(view.unranked.map((m) => m.promo.id), ['mile']);
  assert.deepEqual(view.upcoming.map((m) => m.promo.id), ['later']);
});

test('依通路提示還沒開始、但比現在高的優惠', () => {
  const now = at('2026-12-28T09:00:00');
  const later = (id, rate, start_date) => promo({ id, start_date, components: [part(rate)] });
  const next = (promos) => L.channelView([promo({ id: 'current', components: [part(5)] }), ...promos], [card], '網購', {}, now).next?.promo.id;
  assert.equal(next([later('low', 3, '2026-12-29'), later('same', 5, '2026-12-29')]), undefined, '沒有比現在高就不提示');
  assert.equal(next([later('high', 8, '2026-12-30'), later('higher', 10, '2026-12-31')]), 'higher');
  assert.equal(next([later('second', 8, '2026-12-31'), later('first', 8, '2026-12-30')]), 'first', '一樣高時取先開始的');
  const { upcoming } = L.channelView([later('b', 3, '2026-12-30'), later('c', 9, '2026-12-31'), later('a', 5, '2026-12-30')], [card], '網購', {}, now);
  assert.deepEqual(upcoming.map((m) => m.promo.id), ['a', 'b', 'c'], '先開始的在前，同一天再依回饋率');
});

test('沒有基本回饋的通路不參與基本回饋排名', () => {
  const excluded = { ...card, id: 'c2', base_rates: { ...card.base_rates, domestic: 3 },
    base_exclusions: [{ channel: '超商', merchants: [] }, { channel: '量販', merchants: ['全聯'] }] };
  const base = (channel) => L.channelView([], [excluded, card], channel, {}, at('2026-12-28T09:00:00')).base;
  assert.deepEqual(base('超商').map((b) => [b.card.id, b.rate]), [['c1', 1], ['c2', 0]]);
  assert.deepEqual(base('量販').map((b) => [b.card.id, b.rate, b.exceptions]), [['c2', 3, ['全聯']], ['c1', 1, []]]);
});

test('新戶與新卡優惠：卡片頁、搜尋和待處理看得到，通路比較不列', () => {
  const p = promo({ audience: 'new', title: '首刷禮', merchants: [], regions: [], payment_methods: [] });
  const now = at('2026-12-28T09:00:00');
  assert.equal(L.appliesToCard(p, card), true);
  assert.equal(L.search('首刷禮', { cards: [card], banks: [], promos: [p] }, now).promos.length, 1);
  // 官網名稱也搜尋得到，沒有名稱時不出錯。
  const named = { ...p, official_name: '一卡雙點數' };
  assert.equal(L.search('一卡雙點數', { cards: [card], banks: [], promos: [named, { ...p, official_name: null }] }, now).promos.length, 1);
  // 要登錄的和快結束的照一般優惠列出，其餘放在「新戶與新卡優惠」，每則只出現一次。
  const pending = (q, registered = {}) => Object.entries(L.pendingGroups([{ ...p, ...q }], [card], mine, registered, now))
    .flatMap(([name, items]) => items.map(() => name));
  assert.deepEqual(pending({}), ['ending']);
  assert.deepEqual(pending({ end_date: '2027-06-30' }), ['newcomer']);
  assert.deepEqual(pending({ end_date: null }), ['newcomer']);
  assert.deepEqual(pending({ kind: 'limited' }), ['newcomer']);
  assert.deepEqual(pending({ registration: { frequency: 'once', windows: [] } }), ['open']);
  assert.deepEqual(pending({ end_date: '2027-06-30' }, { [L.skipKey(p)]: true }), ['skipped']);
  assert.deepEqual(pending({ audience: 'existing', end_date: '2027-06-30' }), []);
  const view = L.channelView([p], [card], '網購', {}, now);
  assert.equal(view.ranked.length + view.unranked.length + view.upcoming.length, 0);
});

test('禮遇、限量活動和帳戶活動：不列入通路比較，要登錄的才列入待處理', () => {
  const now = at('2026-12-28T09:00:00');
  const registration = { frequency: 'once', windows: [] };
  for (const kind of ['perk', 'limited', 'account']) {
    const view = L.channelView([promo({ kind, components: [part(5)] })], [card], '網購', {}, now);
    assert.equal(view.ranked.length + view.unranked.length + view.upcoming.length, 0);
    assert.equal(Object.values(L.pendingGroups([promo({ kind })], [card], mine, {}, now)).flat().length, 0);
    assert.equal(L.pendingGroups([promo({ kind, registration })], [card], mine, {}, now).open.length, 1);
  }
  assert.equal(L.pendingGroups([promo()], [card], mine, {}, now).ending.length, 1);
  const account = promo({ kind: 'account', audience: 'new', registration });
  assert.equal(L.pendingGroups([account], [card], mine, {}, now).open.length, 1);
});

test('待處理只列訪客勾選的卡', () => {
  const p = promo({ registration: { frequency: 'once', windows: [] } });
  const at1228 = at('2026-12-28T09:00:00');
  assert.equal(L.pendingGroups([p], [card], mine, {}, at1228).open.length, 1);
  assert.equal(L.pendingGroups([p], [card], new Set(), {}, at1228).open.length, 0);
});

test('不符資格：免登錄的優惠移出快截止和通路比較，取消後恢復', () => {
  const now = at('2026-12-28T09:00:00');
  const free = promo({ components: [part(5)] });
  const text = promo({ id: 't', reward_text: '滿額禮' });
  const later = promo({ id: 'l', components: [part(9)], start_date: '2027-01-01', end_date: '2027-03-31' });
  const all = [free, text, later];
  const marks = Object.fromEntries(all.map((p) => [L.skipKey(p), true]));
  assert.equal(L.registrationState(free, {}, now).state, 'none');
  assert.equal(L.registrationState(free, marks, now).state, 'skipped');

  const pending = (registered) => {
    const g = L.pendingGroups(all, [card], mine, registered, now);
    return [g.ending.length, g.skipped.length];
  };
  assert.deepEqual(pending({}), [2, 0]);
  assert.deepEqual(pending(marks), [0, 3]);

  const channel = (registered) => {
    const v = L.channelView(all, [card], '網購', registered, now);
    return [v.ranked.length, v.unranked.length, v.upcoming.length, v.next?.promo.id, v.skipped.length];
  };
  assert.deepEqual(channel({}), [1, 1, 1, 'l', 0]);
  assert.deepEqual(channel(marks), [0, 0, 0, undefined, 3]);

  // 活動結束後不再列出。
  assert.equal(L.channelView([free], [card], '網購', marks, at('2027-01-02T09:00:00')).skipped.length, 0);
});

test('不符資格：移出尚未登錄，換期後仍有效，取消後恢復', () => {
  const now = at('2026-12-28T09:00:00');
  const p = promo({ registration: { frequency: 'month', windows: [] }, components: [part(1), part(9, true)] });
  const skipped = { [L.skipKey(p)]: true };
  const groups = L.pendingGroups([p], [card], mine, skipped, now);
  assert.deepEqual([groups.open.length, groups.done.length, groups.skipped.length], [0, 0, 1]);
  assert.equal(L.registrationState(p, skipped, at('2026-11-28T09:00:00')).state, 'skipped');
  assert.equal(L.channelView([p], [card], '網購', skipped, now).ranked[0].rate, 1);
  assert.equal(L.pendingGroups([p], [card], mine, {}, now).open.length, 1);

  const window = (opens_at, closes_at) => promo({ registration: { frequency: 'once', windows: [{ opens_at, closes_at }] } });
  assert.equal(L.registrationState(window('2026-12-30', null), skipped, now).state, 'skipped');
  assert.equal(L.registrationState(window(null, '2026-12-27'), skipped, now).state, 'closed');
});

test('沒興趣：移出尚未登錄，不影響回饋率，已登錄的仍列在已登錄', () => {
  const now = at('2026-12-28T09:00:00');
  const p = promo({ registration: { frequency: 'month', windows: [] }, components: [part(1), part(9, true)] });
  const ignored = { [L.ignoreKey(p)]: true };
  const count = (registered, when = now) => {
    const g = L.pendingGroups([p], [card], mine, registered, when);
    return [g.open.length, g.done.length, g.ignored.length, g.skipped.length];
  };
  assert.deepEqual(count(ignored), [0, 0, 1, 0]);
  assert.deepEqual(count({}), [1, 0, 0, 0]);
  assert.deepEqual(count({ ...ignored, [L.registrationKey(p, now)]: true }), [0, 1, 0, 0]);
  assert.deepEqual(count({ ...ignored, [L.skipKey(p)]: true }), [0, 0, 0, 1]);
  assert.equal(L.channelView([p], [card], '網購', ignored, now).ranked[0].rate, 10);

  const later = promo({ registration: { frequency: 'once', windows: [{ opens_at: '2026-12-30', closes_at: null }] } });
  const groups = L.pendingGroups([later], [card], mine, ignored, now);
  assert.deepEqual([groups.waiting.length, groups.ignored.length], [0, 1]);
});

test('分組：同組收在第一筆的位置，只留共同條件，差異留給各店', () => {
  const store = (id, extra) => promo({
    id, bank: 'b1', group: '指定商店', title: id, merchants: [id], regions: [], payment_methods: [],
    requirements: ['先綁定'], reward_usage: [], exclusions: [], ...extra,
  });
  const a = store('a');
  const b = store('b', { channels: ['餐飲'], requirements: ['先綁定', '限門市'], notes: ['官網沒寫上限'] });
  const items = [a, promo({ id: 'z', group: null }), b, store('c', { bank: 'b2' })].map((p) => ({ promo: p }));
  const ids = (groups) => groups.map((g) => g.map((i) => i.promo.id).join(''));
  assert.deepEqual(ids(L.groupPromos(items)), ['ab', 'z', 'c']);
  assert.deepEqual(ids(L.groupPromos(items, (i) => i.promo.id)), ['a', 'z', 'b', 'c']);

  const merged = L.mergeGroup([a, b]);
  assert.deepEqual([merged.title, merged.merchants, merged.channels, merged.requirements],
    ['指定商店（2 家）', ['a', 'b'], ['網購', '餐飲'], ['先綁定']]);
  assert.deepEqual(L.ownLists(b, merged).requirements, ['限門市']);
  assert.deepEqual(L.ownLists(a, merged).requirements, []);
  // 注意事項可以不寫。
  assert.deepEqual([merged.notes, L.ownLists(a, merged).notes, L.ownLists(b, merged).notes], [[], [], ['官網沒寫上限']]);
});

test('疊加說明：把 {優惠 id} 換成那則優惠，找不到時寫其他優惠', () => {
  const a = { id: 'a-1', title: '甲' };
  assert.deepEqual(L.splitRefs('可和{a-1}雙享；{b}除外', [a]), ['可和', a, '雙享；', '其他優惠', '除外']);
  assert.deepEqual(L.splitRefs('{a-1}', [a]), [a]);
  assert.deepEqual(L.splitRefs('不能併用', [a]), ['不能併用']);
  assert.deepEqual(L.splitRefs(null, [a]), []);
});

test('超過一個更新週期沒查核才算過時', () => {
  const outdated = (review_cycle, checked_at, now) => L.isOutdated({ review_cycle, checked_at }, at(now));
  assert.equal(outdated('quarter', '2026-10-03', '2027-01-03T23:59:00'), false);
  assert.equal(outdated('quarter', '2026-10-03', '2027-01-04T00:00:00'), true);
  assert.equal(outdated('month', '2027-01-31', '2027-02-28T12:00:00'), false);
  assert.equal(outdated('month', '2027-01-31', '2027-03-01T00:00:00'), true);
  assert.equal(outdated('half', '2026-06-20', '2026-12-28T09:00:00'), true);
  assert.equal(outdated('year', '2026-06-20', '2026-12-28T09:00:00'), false);
});

test('只提醒我的卡有哪些更新，標為已讀後不再出現', () => {
  const now = at('2026-12-28T09:00:00');
  const other = { ...card, id: 'c2' };
  const a = promo({ id: 'a', updated_at: '1' });
  const b = promo({ id: 'b', updated_at: '1', cards: ['c2'] });
  const none = { newCards: [], cards: [], promos: [] };
  const before = { promos: [a, b], cards: [card, other] };
  assert.deepEqual(L.findUpdates(before, mine, null, now), none);
  let seen = L.markSeen(before, null, none);

  const after = {
    promos: [{ ...a, updated_at: '2' }, { ...b, updated_at: '2' }, promo({ id: 'c', updated_at: '2' }),
      promo({ id: 'new', updated_at: '2', audience: 'new' }), promo({ id: 'old', updated_at: '2', end_date: '2026-12-01' })],
    cards: [{ ...card, annual_fee: 100 }, other],
  };
  const found = L.findUpdates(after, mine, seen, now);
  assert.deepEqual(found.promos.map(({ promo: p, isNew }) => [p.id, isNew]), [['a', false], ['c', true]]);
  assert.deepEqual(found.cards.map((c) => c.id), ['c1']);

  seen = L.markSeen(after, seen, found);
  assert.deepEqual(L.findUpdates(after, mine, seen, now), found, '沒有標為已讀就繼續提醒');
  assert.equal(L.findUpdates(after, new Set(['c2']), seen, now).promos.length, 0, '後來才勾選的卡不算更新');
  assert.deepEqual(L.findUpdates(after, mine, L.markSeen(after, seen, none), now), none);
});

test('新收錄的卡片：第一次使用不提示，標為已讀或勾選後不再提示', () => {
  const now = at('2026-12-28T09:00:00');
  const none = { newCards: [], cards: [], promos: [] };
  const added = { ...card, id: 'c2' };
  const after = { promos: [promo({ id: 'n', cards: ['c2'] })], cards: [card, added] };
  assert.deepEqual(L.findUpdates(after, mine, null, now), none);
  const seen = L.markSeen({ promos: [], cards: [card] }, null, none);
  const found = L.findUpdates(after, mine, seen, now);
  assert.deepEqual(found, { ...none, newCards: [added] });
  const unread = L.markSeen(after, seen, found);
  assert.deepEqual(L.findUpdates(after, mine, unread, now), found, '沒有標為已讀就繼續提醒');
  assert.deepEqual(L.findUpdates(after, new Set(['c1', 'c2']), unread, now), none, '勾選後不再提示，也不把它的優惠當成更新');
  const selectedSeen = L.markSeen(after, unread, L.findUpdates(after, new Set(['c1', 'c2']), unread, now));
  assert.deepEqual(L.findUpdates(after, mine, selectedSeen, now).newCards, [], '取消勾選後仍不會重新提示');
  assert.deepEqual(L.findUpdates(after, mine, L.markSeen(after, unread, none), now), none);
});

test('有銀行讀取失敗時，不會把原有優惠當成新的', () => {
  const now = at('2026-12-28T09:00:00');
  const all = { promos: [promo({ updated_at: '1' })], cards: [card] };
  const none = { newCards: [], cards: [], promos: [] };
  const seen = L.markSeen({ promos: [], cards: [card] }, L.markSeen(all, null, none), none, true);
  assert.deepEqual(L.findUpdates(all, mine, seen, now), none);
});

test('行事曆：只列還沒到的登錄時間，並轉成正確的時區', () => {
  const p = promo({
    title: '加碼, 測試；'.repeat(8),
    registration: {
      frequency: 'quarter',
      windows: [
        { opens_at: '2026-12-21T10:00:00+08:00', closes_at: '2026-12-31' },
        { opens_at: '2027-03-17T10:00:00+08:00', closes_at: '2027-03-31' },
      ],
    },
  });
  const now = at('2026-12-28T09:00:00');
  assert.deepEqual(L.calendarEvents(p, now).map((e) => e.type), ['close', 'open', 'close']);
  assert.deepEqual(L.calendarEvents(promo(), now), []);
  const file = L.calendarFile(p, '測試卡', now);
  assert.ok(file.includes('DTSTART:20270317T020000Z'));
  assert.ok(file.includes('DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101'));
  assert.ok(file.split('\r\n').every((line) => new TextEncoder().encode(line).length <= 75));
  assert.ok(file.replaceAll('\r\n ', '').includes('加碼\\, 測試'));
  assert.equal(new Set(file.match(/UID:.+/g)).size, 3);
  // 12/31 截止；3/17 10:00 開放（前一天 9 點和 10 分鐘前）；3/31 截止。
  const triggers = (text) => text.match(/TRIGGER:.+(?=\r)/g).map((t) => t.slice(8));
  assert.deepEqual(triggers(file), ['-PT900M', '-PT1500M', '-PT10M', '-PT900M']);
  const dateOnly = promo({ registration: { frequency: 'once', windows: [{ opens_at: '2027-01-05', closes_at: null }] } });
  assert.deepEqual(triggers(L.calendarFile(dateOnly, '測試卡', now)), ['-PT900M', 'PT540M']);
  assert.deepEqual(triggers(L.calendarFile(dateOnly, '測試卡', at('2027-01-04T12:00:00'))), ['PT540M'], '已經過了的提醒不列');
});

test('離線會用到的檔案都存在', () => {
  const site = new URL('../site/', import.meta.url);
  const shell = fs.readFileSync(new URL('sw.js', site), 'utf8').match(/const SHELL = \[(.+)\]/)[1];
  const icons = JSON.parse(fs.readFileSync(new URL('manifest.webmanifest', site))).icons.map((i) => i.src);
  for (const path of [...shell.matchAll(/'(.+?)'/g)].map((m) => m[1]).concat(icons)) {
    assert.ok(fs.existsSync(new URL(path, site)), path);
  }
});

test('搜尋卡片、銀行與優惠', () => {
  const db = {
    cards: [card], banks: [{ id: 'b1', name: '台灣 A 銀行' }],
    promos: [promo({ title: '外送加碼', merchants: ['甲外送'], regions: [], payment_methods: [] })],
  };
  const find = (q) => {
    const r = L.search(q, db, at('2026-12-28T09:00:00'));
    return [r.cards.length, r.promos.length];
  };
  assert.deepEqual(find('臺灣'), [1, 0]);
  assert.deepEqual(find('甲外送'), [0, 1]);
  assert.deepEqual(find('ａ 現金'), [1, 0]);
  assert.deepEqual(find('台灣 外送'), [0, 1]);
  assert.deepEqual(find('不存在'), [0, 0]);
  assert.deepEqual(find('  '), [0, 0]);
});

test('搜尋別名：任一種說法都找得到，打到一半也可以', () => {
  const db = {
    cards: [card], banks: [{ id: 'b1', name: '中國信託' }], promos: [promo({ title: '甲', merchants: ['星巴克'], regions: [], payment_methods: [] })],
    aliases: [['中國信託', '中信', 'CTBC'], ['星巴克', 'Starbucks']],
  };
  const find = (q) => {
    const r = L.search(q, db, at('2026-12-28T09:00:00'));
    return [r.cards.length, r.promos.length];
  };
  assert.deepEqual(find('中信'), [1, 0]);
  assert.deepEqual(find('ctbc 現金'), [1, 0]);
  assert.deepEqual(find('starb'), [0, 1]);
  assert.deepEqual(find('中信 STARBUCKS'), [0, 1]);
  assert.deepEqual(find('s'), [0, 0]);
  assert.deepEqual(find('中信 麥當勞'), [0, 0]);
});

test('搜尋別名檔：每組至少兩種說法，同一個說法不重複', () => {
  const groups = JSON.parse(fs.readFileSync(new URL('../data/aliases.json', import.meta.url)));
  for (const names of groups) assert.ok(names.length >= 2 && names.every((n) => typeof n === 'string' && n.trim().length >= 2), String(names));
  const all = groups.flat().map((n) => n.toLowerCase());
  assert.equal(new Set(all).size, all.length);
});

test('資料檔的銀行、卡片、通路、id 都對得起來', () => {
  const read = (path) => JSON.parse(fs.readFileSync(new URL(`../data/${path}`, import.meta.url)));
  const { banks, cards } = read('cards.json');
  const channels = read('channels.json');
  const ids = new Set();
  for (const bank of banks) {
    for (const p of read(`promos/${bank.id}.json`)) {
      assert.equal(p.bank, bank.id);
      assert.ok(!ids.has(p.id), `重複的 id：${p.id}`);
      ids.add(p.id);
      for (const id of p.cards) assert.ok(cards.some((c) => c.id === id && c.bank === bank.id), `${p.id} 的卡片 ${id}`);
      for (const c of p.channels) assert.ok(channels.includes(c), `${p.id} 的通路 ${c}`);
      assert.ok(!p.start_date || !p.end_date || p.end_date >= p.start_date, `${p.id} 的日期`);
    }
  }
});

test('記住我的卡看過的內容，還沒看過的更新保留舊內容', () => {
  const now = at('2026-12-28T09:00:00');
  const none = { newCards: [], cards: [], promos: [] };
  const a = promo({ id: 'a', updated_at: '1', quota: '100 名' });
  const b = promo({ id: 'b', updated_at: '1', cards: ['c2'] });
  const before = { promos: [a, b], cards: [card, { ...card, id: 'c2' }] };
  const seen = L.markSeen(before, null, none);
  const old = L.takeSnapshots(before, mine, seen, {});
  assert.deepEqual(Object.keys(old), ['a'], '只記我的卡');

  const after = { ...before, promos: [{ ...a, updated_at: '2', quota: '200 名' }, b] };
  const unread = L.markSeen(after, seen, L.findUpdates(after, mine, seen, now));
  assert.equal(L.takeSnapshots(after, mine, unread, old).a.quota, '100 名');
  assert.equal(L.takeSnapshots(after, mine, L.markSeen(after, unread, none), old).a.quota, '200 名', '標為已讀後記成新內容');
  assert.deepEqual(L.takeSnapshots(after, mine, unread, {}), {}, '沒有舊內容就不記，避免把新內容當成舊的');

  const failed = { ...before, promos: [] };
  assert.deepEqual(L.takeSnapshots(failed, mine, seen, old, true), old, '讀取失敗時保留');
  assert.deepEqual(L.takeSnapshots(failed, mine, seen, old), {}, '已下架的清掉');
});

test('看過的卡片內容可以還原，沒有紀錄時是 null', () => {
  const none = { newCards: [], cards: [], promos: [] };
  const seen = L.markSeen({ promos: [], cards: [{ ...card, annual_fee: 1800 }] }, null, none);
  assert.equal(L.seenCard(card, seen).annual_fee, 1800);
  assert.equal(L.seenCard(card, {}), null);
});

test('只列出有變動的項目', () => {
  const before = [['上限', '100 點'], ['條件', ['甲', '乙']], ['名額', null], ['期間', '不變']];
  const after = [['上限', '200 點'], ['條件', ['乙', '丙', '丁']], ['名額', '50 名'], ['期間', '不變']];
  assert.deepEqual(L.diffRows(before, after), [
    { label: '上限', removed: ['100 點'], added: ['200 點'] },
    { label: '條件', removed: ['甲'], added: ['丙', '丁'] },
    { label: '名額', removed: [], added: ['50 名'] },
  ]);
  assert.deepEqual(L.diffRows(before, before), []);
});

test('同一組的店合併相同的變動', () => {
  const same = { label: '上限', removed: ['1'], added: ['2'] };
  const own = { label: '條件', removed: [], added: ['儲值也算'] };
  assert.deepEqual(L.mergeChanges([{ name: '甲', changes: [same, own] }, { name: '乙', changes: [same] }]), [
    { ...same, names: [] }, { ...own, names: ['甲'] },
  ]);
  const added = (...items) => ({ label: '條件', removed: [], added: items });
  assert.deepEqual(L.mergeChanges([{ name: '甲', changes: [added('共同', '儲值')] }, { name: '乙', changes: [added('共同')] }]), [
    { ...added('共同'), names: [] }, { ...added('儲值'), names: ['甲'] },
  ]);
  assert.deepEqual(L.mergeChanges([{ name: '甲', changes: [added('丙', '丁')] }]), [{ ...added('丙', '丁'), names: [] }]);
});

test('有選卡別時只列適用的優惠，沒選就全部列出', () => {
  const cards = [{ ...card, tiers: ['御璽卡', '鈦金卡', '晶緻卡'] }];
  const now = at('2026-12-20T12:00:00');
  const registration = { frequency: 'once', windows: [] };
  const promos = [
    promo({ id: 'all', tiers: null, registration }), promo({ id: 'visa', tiers: ['御璽卡'], registration }),
    promo({ id: 'jcb', tiers: ['晶緻卡'], registration }), promo({ id: 'unknown', tiers: ['世界卡'], registration }),
  ];
  const ids = (picks) => L.pendingGroups(promos, L.withTiers(cards, picks), mine, {}, now).open.map((i) => i.promo.id);
  assert.deepEqual(ids({}), ['all', 'visa', 'jcb', 'unknown']);
  assert.deepEqual(ids({ c1: [] }), ['all', 'visa', 'jcb', 'unknown']);
  assert.deepEqual(ids({ c1: ['御璽卡'] }), ['all', 'visa', 'unknown']);
  assert.deepEqual(ids({ c1: ['御璽卡', '晶緻卡'] }), ['all', 'visa', 'jcb', 'unknown']);
  assert.deepEqual(ids({ c1: ['已下架的卡別'] }), ['all', 'visa', 'jcb', 'unknown']);
  const updates = L.findUpdates({ promos, cards: L.withTiers(cards, { c1: ['晶緻卡'] }) }, mine, { all: '舊', visa: '舊', jcb: '舊', unknown: '舊' }, now);
  assert.deepEqual(updates.promos.map((u) => u.promo.id), ['all', 'jcb', 'unknown']);
});

test('條件裡的優惠碼可以拆出來，每月更換的用台灣時間的月份', () => {
  const at = (s) => Date.parse(s);
  const promo = { start_date: '2027-02-01' };
  const month = (s, p = promo) => L.splitCodes('輸入 `ABC{MM}`', p, at(s))[1].code;
  assert.deepEqual(L.splitCodes('輸入 `ABC27`，限訂房', promo, at('2027-03-01T00:00:00+08:00')), ['輸入 ', { code: 'ABC27' }, '，限訂房']);
  assert.deepEqual(L.splitCodes('限訂房', promo, at('2027-03-01T00:00:00+08:00')), ['限訂房']);
  assert.equal(month('2027-02-28T23:59:59+08:00'), 'ABC02');
  assert.equal(month('2027-03-01T00:00:00+08:00'), 'ABC03');
  // 還沒開始的活動用開始那個月。
  assert.equal(month('2027-01-05T00:00:00+08:00'), 'ABC02');
  assert.equal(month('2027-12-31T23:00:00+08:00', { start_date: null }), 'ABC12');
  assert.equal(L.needsCode({ requirements: ['限訂房', '輸入 `ABC27`'] }), true);
  assert.equal(L.needsCode({ requirements: ['限訂房'] }), false);
});

test('已額滿：等下次開放，開放後自動回到可登錄並排最前面', () => {
  const windows = ['2026-10-02', '2026-11-02', '2026-12-02'].map((d) => ({ opens_at: `${d}T12:00:00+08:00`, closes_at: null }));
  const p = promo({ registration: { frequency: 'quarter', quota: '每月 8,000 名', windows }, components: [part(1), part(4, true)] });
  const marked = at('2026-10-02T12:30:00');
  const full = { [L.fullKey(p, marked)]: true };
  const state = (registered, s) => L.registrationState(p, registered, at(s));
  assert.equal(state({}, '2026-10-02T12:30:00').state, 'open');
  assert.equal(state(full, '2026-10-02T12:30:00').state, 'full');
  assert.equal(state(full, '2026-11-02T11:59:00').window.opens_at, windows[1].opens_at);
  assert.deepEqual([state(full, '2026-11-02T12:00:00').state, state(full, '2026-11-02T12:00:00').reopened], ['open', true]);
  assert.equal(state({}, '2026-11-02T12:00:00').reopened, false);
  assert.equal(state({ ...full, [L.registrationKey(p, marked)]: true }, '2026-10-03T00:00:00').state, 'done');
  assert.equal(state({ ...full, [L.skipKey(p)]: true }, '2026-10-03T00:00:00').state, 'skipped');

  const groups = (registered, s) => {
    const g = L.pendingGroups([promo({ id: 'other', end_date: '2026-12-01', registration: { frequency: 'once', windows: [] } }), p], [card], mine, registered, at(s));
    return Object.fromEntries(['open', 'waiting', 'full', 'ignored'].map((key) => [key, g[key].map((i) => i.promo.id)]));
  };
  assert.deepEqual(groups(full, '2026-10-03T00:00:00'), { open: ['other'], waiting: ['x'], full: [], ignored: [] });
  assert.deepEqual(groups(full, '2026-11-02T12:00:00').open, ['x', 'other']);
  assert.deepEqual(groups({ ...full, [L.ignoreKey(p)]: true }, '2026-10-03T00:00:00').ignored, ['x']);

  // 後面沒有已公布的開放時間。
  const last = { [L.fullKey(p, at('2026-12-05T09:00:00'))]: true };
  assert.equal(state(last, '2026-12-05T09:00:00').window, null);
  assert.deepEqual(groups(last, '2026-12-05T09:00:00').full, ['x']);

  const rate = (registered) => L.channelView([p], [card], '網購', registered, at('2026-10-03T00:00:00')).ranked[0].rate;
  assert.deepEqual([rate({}), rate(full)], [5, 1]);
});

test('已額滿：沒寫登錄時間的每月失效，只寫截止日的換期失效，沒寫名額的不能標', () => {
  const monthly = promo({ registration: { frequency: 'month', quota: '5,000 名', windows: [] } });
  const full = { [L.fullKey(monthly, at('2026-11-05T09:00:00'))]: true };
  assert.equal(L.registrationState(monthly, full, at('2026-11-30T23:00:00')).state, 'full');
  assert.equal(L.registrationState(monthly, full, at('2026-12-01T00:00:00')).state, 'open');

  const closing = promo({ registration: { frequency: 'once', quota: '5,000 名', windows: ['2026-10-31', '2026-12-31'].map((closes_at) => ({ opens_at: null, closes_at })) } });
  const october = { [L.fullKey(closing, at('2026-10-05T09:00:00'))]: true };
  assert.equal(L.registrationState(closing, october, at('2026-10-31T23:00:00')).state, 'full');
  assert.equal(L.registrationState(closing, october, at('2026-11-01T00:00:00')).state, 'open');

  assert.equal(L.canBeFull(monthly, 'open'), true);
  assert.equal(L.canBeFull(monthly, 'waiting'), false);
  assert.equal(L.canBeFull(promo({ registration: { frequency: 'once', quota: null, windows: [] } }), 'open'), false);
  assert.equal(L.canBeFull(promo(), 'none'), false);
});
