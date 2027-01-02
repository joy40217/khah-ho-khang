"""檢查 data/ 符合 schema，並確認 schema 真的會擋下錯誤資料。"""
import copy
import json
import re
import unittest
from pathlib import Path
from urllib.parse import urlsplit

from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parent.parent


def read(path):
    return json.loads((ROOT / path).read_text(encoding="utf-8"))


SCHEMA = read("schema/promo.schema.json")
VALIDATOR = Draft202012Validator(SCHEMA, format_checker=FormatChecker())
CARDS_SCHEMA = read("schema/cards.schema.json")
CARDS_VALIDATOR = Draft202012Validator(CARDS_SCHEMA, format_checker=FormatChecker())
PART = {"label": "加碼", "rate": 5, "cap_type": "amount", "cap": 300, "cap_period": "month", "needs_registration": False}
RANGE = {**PART, "rate": None, "rate_text": "1%–20%"}
REGISTRATION = {"frequency": "once", "windows": [], "quota": None, "method": None, "url": None}
PROMO = {
    "id": "x-2026q4-a", "bank": "x", "cards": ["x-card"], "tiers": None, "group": None, "title": "測試", "official_name": None, "source_url": "https://example.com/",
    "kind": "reward", "audience": "existing", "reward_unit": "現金", "components": [PART], "reward_text": None, "is_max_rate": False,
    "channels": ["網購"], "merchants": [], "regions": [], "payment_methods": [], "requirements": [], "reward_usage": [], "min_spend": None,
    "quota": None, "exclusions": [], "stacking": None, "start_date": "2026-10-01", "end_date": "2026-12-31",
    "registration": None, "evidence": {}, "updated_at": "2026-12-28T03:12:00+08:00",
}

GROUP_SAME = [
    "cards", "tiers", "official_name", "source_url", "kind", "audience", "reward_unit", "components", "reward_text",
    "is_max_rate", "min_spend", "min_spend_type", "min_spend_from", "min_spend_currency", "quota", "stacking", "start_date", "end_date", "registration",
]

# 銀行限制連結時，source_url 只能放這些主辦方的活動網頁，和 app.js 的 EVENT_SITES 相同。
EVENT_HOSTS = {"web-tw-pay.line.me", "www.shopback.com.tw", "www.npcgas.com.tw"}
BANK = {"id": "x", "name": "測試銀行", "link_note": None}
CARD = {
    "id": "x-card", "bank": "x", "name": "測試卡", "tiers": ["御璽卡", "晶緻卡"], "reward_unit": "現金",
    "base_rates": {"domestic": 1, "overseas": None, "insurance": 0}, "base_text": None, "base_end_date": "2026-12-31", "base_exclusions": [], "annual_fee": 0, "supplementary_fee": None, "fee_waiver": None,
    "review_urls": ["https://example.com/"], "review_cycle": "quarter", "checked_at": "2026-12-28",
}


def info(bank=None, card=None, **changes):
    return {
        "updated_at": "2026-12-28T03:12:00+08:00",
        "banks": [{**BANK, **(bank or {})}], "cards": [{**CARD, **(card or {})}], **changes,
    }


def consistency_errors(data, promos):
    """schema 看不出來的規則：連結限制、查核日期、銀行與卡片的對應。"""
    found = []
    banks = {b["id"]: b for b in data["banks"]}
    for kind in ("banks", "cards"):
        ids = [x["id"] for x in data[kind]]
        found += [f"重複的 id：{i}" for i in sorted({i for i in ids if ids.count(i) > 1})]
    for card in data["cards"]:
        bank = banks.get(card["bank"])
        if bank is None:
            found.append(f"{card['id']}：找不到銀行 {card['bank']}")
        elif bank["link_note"] and card["review_urls"]:
            found.append(f"{card['id']}：銀行限制連結，review_urls 要留空")
        elif not bank["link_note"] and not card["review_urls"]:
            found.append(f"{card['id']}：缺少 review_urls")
        if card["checked_at"] > data["updated_at"][:10]:
            found.append(f"{card['id']}：checked_at 晚於 updated_at")
    for promo in promos:
        limited = banks.get(promo["bank"], BANK)["link_note"]
        event = urlsplit(promo["source_url"] or "").hostname in EVENT_HOSTS
        if limited and (promo["source_url"] and not event or (promo["registration"] or {}).get("url")):
            found.append(f"{promo['id']}：銀行限制連結，不可放網址")
        if not limited and not promo["source_url"]:
            found.append(f"{promo['id']}：缺少 source_url")
        # 多張卡共用的優惠會列出不屬於自己的卡別，只檢查名稱有沒有出現在任何卡片，避免打錯字。
        shared = len(promo["cards"]) > 1
        known = {t for c in data["cards"] if shared or c["id"] in promo["cards"] for t in c["tiers"]}
        if not set(promo["tiers"] or []) <= known:
            found.append(f"{promo['id']}：卡片沒有這個卡別")
    # 優惠說明、不適用、疊加和注意事項裡的 {優惠 id} 會變成可以點開的優惠，要指向同一家銀行的另一則優惠，並且有共同適用的卡片。
    by_id = {p["id"]: p for p in promos}
    for promo in promos:
        for ref in re.findall(r"\{(.*?)\}", " ".join([promo["stacking"] or "", *promo["reward_usage"], *promo["exclusions"], *promo.get("notes", [])])):
            other = by_id.get(ref)
            if other is None or other is promo or other["bank"] != promo["bank"] or not set(other["cards"]) & set(promo["cards"]):
                found.append(f"{promo['id']}：指名的優惠不正確 {ref}")
    # 同組的優惠在畫面上共用一張卡，這些欄位不同就不能放在一起。
    groups = {}
    for promo in promos:
        if promo["group"]:
            groups.setdefault((promo["bank"], promo["group"]), []).append(promo)
    for (_, name), members in groups.items():
        if len(members) < 2:
            found.append(f"{name}：只有一筆，不需要分組")
        for field in GROUP_SAME:
            if any(m.get(field) != members[0].get(field) for m in members):
                found.append(f"{name}：同組的 {field} 不一致")
    return found


def errors(**changes):
    return [e.message for e in VALIDATOR.iter_errors([{**copy.deepcopy(PROMO), **changes}])]


class SchemaTest(unittest.TestCase):
    def test_schema_is_valid(self):
        Draft202012Validator.check_schema(SCHEMA)
        Draft202012Validator.check_schema(CARDS_SCHEMA)

    def test_data_files(self):
        files = sorted((ROOT / "data/promos").glob("*.json"))
        self.assertTrue(files)
        for path in files:
            found = [f"{e.json_path}: {e.message}" for e in VALIDATOR.iter_errors(json.loads(path.read_text(encoding="utf-8")))]
            self.assertEqual(found, [], path.name)

    def test_cards_file(self):
        data = read("data/cards.json")
        found = [f"{e.json_path}: {e.message}" for e in CARDS_VALIDATOR.iter_errors(data)]
        self.assertEqual(found, [])
        promos = [p for b in data["banks"] for p in read(f"data/promos/{b['id']}.json")]
        self.assertEqual(consistency_errors(data, promos), [])

    def test_cards_accepts(self):
        for name, data in {"基準": info(), "示範資料": info(demo=True, demo_now="2026-12-28T09:00:00+08:00")}.items():
            with self.subTest(name):
                self.assertEqual([e.message for e in CARDS_VALIDATOR.iter_errors(data)], [])

    def test_cards_rejects(self):
        cases = {
            "沒有這種更新頻率": info(card={"review_cycle": "weekly"}),
            "沒有最後查核日": info(card={"checked_at": None}),
            "查核日不存在": info(card={"checked_at": "2026-02-30"}),
            "查核頁不是網址": info(card={"review_urls": ["官網"]}),
            "多出未定義的欄位": info(card={"owner": "x"}),
            "沒有基本回饋的通路不在固定詞彙": info(card={"base_exclusions": [{"channel": "便利商店", "merchants": []}]}),
            "附卡年費是數字": info(card={"supplementary_fee": 1500}),
            "卡別重複": info(card={"tiers": ["御璽卡", "御璽卡"]}),
            "年費是文字": info(card={"annual_fee": "免年費"}),
            "連結說明是空字串": info(bank={"link_note": ""}),
            "示範資料缺固定日期": info(demo=True),
        }
        for name, data in cases.items():
            with self.subTest(name):
                self.assertFalse(CARDS_VALIDATOR.is_valid(data))
        for key in CARD:
            with self.subTest(f"缺少 {key}"):
                data = info()
                del data["cards"][0][key]
                self.assertFalse(CARDS_VALIDATOR.is_valid(data))

    def test_consistency(self):
        limited = {"link_note": "此銀行限制連結，請自行到官網查詢。"}
        no_link = {**PROMO, "source_url": None}
        with_register = {**no_link, "registration": {**REGISTRATION, "url": "https://example.com/"}}
        grouped = {**PROMO, "group": "指定商店"}
        other = {**CARD, "id": "x-other", "tiers": []}
        shared = {**PROMO, "cards": ["x-card", "x-other"], "tiers": ["御璽卡"]}
        ok = [(info(), [{**PROMO, "tiers": ["御璽卡"]}]), (info(cards=[CARD, other]), [shared]), (info(), [grouped, {**grouped, "merchants": ["甲"], "requirements": ["限門市"]}]), (info(), [PROMO]), (info(), [PROMO, {**PROMO, "id": "x-2", "stacking": "可和{%s}雙享" % PROMO["id"]}]), (info(limited, {"review_urls": []}), [no_link]), (info(limited, {"review_urls": []}), [{**PROMO, "source_url": "https://web-tw-pay.line.me/cms/event/x"}])]
        bad = {
            "限制連結卻有官網連結": (info(limited, {"review_urls": []}), [PROMO]),
            "限制連結卻有假冒的活動連結": (info(limited, {"review_urls": []}), [{**PROMO, "source_url": "https://web-tw-pay.line.me.example.com/"}]),
            "限制連結卻有登錄連結": (info(limited, {"review_urls": []}), [with_register]),
            "限制連結卻有查核頁": (info(limited), []),
            "可放連結卻沒有官網連結": (info(), [no_link]),
            "可放連結卻沒有查核頁": (info(card={"review_urls": []}), []),
            "查核日在未來": (info(card={"checked_at": "2026-12-29"}), []),
            "同組回饋不同": (info(), [grouped, {**grouped, "components": [{**PART, "rate": 3}]}]),
            "同組只有一筆": (info(), [grouped]),
            "卡片沒有這個卡別": (info(), [{**PROMO, "tiers": ["御璽卡", "鈦金卡"]}]),
            "共用優惠的卡別名稱不存在": (info(cards=[CARD, other]), [{**shared, "tiers": ["鈦金卡"]}]),
            "疊加指名的優惠不存在": (info(), [{**PROMO, "stacking": "可和{x-none}雙享"}]),
            "注意事項指名的優惠不存在": (info(), [{**PROMO, "notes": ["改看{x-none}"]}]),
            "疊加指名自己": (info(), [{**PROMO, "stacking": "可和{%s}雙享" % PROMO["id"]}]),
            "銀行不存在": (info(card={"bank": "y"}), []),
            "卡片重複": (info(cards=[CARD, CARD]), []),
        }
        for data, promos in ok:
            self.assertEqual(consistency_errors(data, promos), [])
        for name, (data, promos) in bad.items():
            with self.subTest(name):
                self.assertEqual(len(consistency_errors(data, promos)), 1)

    def test_event_hosts_match(self):
        sites = re.search(r"EVENT_SITES = \{(.*?)\}", (ROOT / "site/app.js").read_text(encoding="utf-8"))[1]
        self.assertEqual(set(re.findall(r"'([^']+)':", sites)), EVENT_HOSTS)

    def test_channels_match(self):
        enum = SCHEMA["$defs"]["promo"]["properties"]["channels"]["items"]["enum"]
        self.assertEqual(enum, read("data/channels.json"))
        card = read("schema/cards.schema.json")["$defs"]["card"]["properties"]
        self.assertEqual(card["base_exclusions"]["items"]["properties"]["channel"]["enum"], enum)

    def test_accepts(self):
        cases = {
            "基準": {},
            "銀行限制連結": {"source_url": None},
            "日期未載明": {"start_date": None, "end_date": None},
            "只有文字回饋": {"components": [], "reward_text": "NT$15＝1 哩"},
            "上限未載明": {"components": [{**PART, "cap_type": "unknown", "cap": None, "cap_period": None}]},
            "單筆上限": {"components": [{**PART, "cap_period": "transaction"}]},
            "單筆最低消費": {"min_spend": 500, "min_spend_type": "single"},
            "外幣累積最低消費": {"min_spend": 15000, "min_spend_type": "total", "min_spend_currency": "JPY"},
            "有多個門檻": {"min_spend": 500, "min_spend_type": "total", "min_spend_from": True},
            "最低消費沒寫怎麼算": {"min_spend": 500, "min_spend_type": None},
            "優惠碼": {"requirements": ["輸入優惠碼 `ABC27`", "輸入 `想開租格上` 或 `ABC{MM}`，限訂房"]},
            "有注意事項": {"notes": ["上限是每筆還是每月，官網沒寫"]},
            "回饋率只有範圍": {"components": [PART, RANGE], "reward_text": "合計 6%–25%"},
            "登錄頻率與時間未載明": {"registration": {**REGISTRATION, "frequency": None}},
            "原文短句": {"evidence": {"end_date": "活動至 12/31 止"}},
        }
        for name, changes in cases.items():
            with self.subTest(name):
                self.assertEqual(errors(**changes), [])

    def test_rejects(self):
        cases = {
            "多出未定義的欄位": {"note": "x"},
            "有最低消費卻沒寫怎麼算": {"min_spend": 500},
            "沒有最低消費卻寫怎麼算": {"min_spend_type": "single"},
            "沒有最低消費卻寫有多個門檻": {"min_spend_from": True},
            "沒有最低消費卻寫幣別": {"min_spend_currency": "JPY"},
            "優惠碼有空白": {"requirements": ["輸入 `ABC 27`"]},
            "優惠碼的月份寫法不對": {"requirements": ["輸入 `ABC{XX}`"]},
            "優惠碼只框了一邊": {"requirements": ["輸入 `ABC27"]},
            "通路不在固定詞彙": {"channels": ["網路購物"]},
            "沒有這種優惠類型": {"kind": "gift"},
            "沒有通路": {"channels": []},
            "沒有任何回饋": {"components": []},
            "日期不存在": {"end_date": "2026-02-30"},
            "日期格式不對": {"end_date": "2026/12/31"},
            "時區不是台灣": {"updated_at": "2026-12-28T03:12:00Z"},
            "有上限卻沒寫金額": {"components": [{**PART, "cap": None}]},
            "無上限卻有金額": {"components": [{**PART, "cap_type": "none"}]},
            "回饋率是文字": {"components": [{**PART, "rate": "5%"}]},
            "寫了範圍又填數字": {"components": [{**RANGE, "rate": 5}], "reward_text": "合計 6%–25%"},
            "只有範圍卻沒寫合計": {"components": [PART, RANGE]},
            "需登錄卻沒有登錄資訊": {"components": [{**PART, "needs_registration": True}]},
            "登錄時段兩端都空白": {"registration": {**REGISTRATION, "windows": [{"opens_at": None, "closes_at": None}]}},
            "原文太長": {"evidence": {"end_date": "字" * 61}},
            "連結不是網址": {"source_url": "javascript:alert(1)"},
        }
        for name, changes in cases.items():
            with self.subTest(name):
                self.assertNotEqual(errors(**changes), [])

    def test_rejects_missing_field(self):
        for key in PROMO:
            with self.subTest(key):
                promo = {k: v for k, v in PROMO.items() if k != key}
                self.assertFalse(VALIDATOR.is_valid([promo]))


if __name__ == "__main__":
    unittest.main()
