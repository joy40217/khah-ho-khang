"""檢查哪些卡片該列入每週查核提醒。"""
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import review_due as R  # noqa: E402

D = date.fromisoformat
BANK = {"id": "x", "name": "測試銀行", "link_note": None}


def card(checked_at, cycle="year", **extra):
    return {"id": "c", "bank": "x", "name": "測試卡", "review_urls": ["https://example.com/"], "review_cycle": cycle, "checked_at": checked_at, "base_end_date": None, **extra}


def promo(end_date, cards=("c",)):
    return {"title": "測試優惠", "cards": list(cards), "end_date": end_date}


class ReviewDueTest(unittest.TestCase):
    def test_period_start(self):
        for today, cycle, expected in [
            ("2026-12-28", "month", "2026-12-01"), ("2026-12-28", "quarter", "2026-10-01"),
            ("2026-12-28", "half", "2026-07-01"), ("2026-06-30", "half", "2026-01-01"),
            ("2027-01-01", "quarter", "2027-01-01"), ("2026-12-28", "year", "2026-01-01"),
        ]:
            with self.subTest(today=today, cycle=cycle):
                self.assertEqual(R.period_start(D(today), cycle), D(expected))

    def test_new_period(self):
        self.assertTrue(R.due_reasons(card("2026-12-31", "quarter"), [], D("2027-01-01")))
        self.assertFalse(R.due_reasons(card("2027-01-01", "quarter"), [], D("2027-03-31")))

    def test_promo_ending(self):
        def due(checked, today, item=promo("2026-12-31")):
            return bool(R.due_reasons(card(checked), [item], D(today)))
        self.assertFalse(due("2026-12-01", "2026-12-23"))
        self.assertTrue(due("2026-12-01", "2026-12-24"))
        self.assertTrue(due("2026-12-23", "2026-12-31"))
        self.assertFalse(due("2026-12-24", "2026-12-31"))
        self.assertFalse(due("2026-12-01", "2026-12-31", promo(None)))
        self.assertFalse(due("2026-12-01", "2026-12-31", promo("2026-12-31", ["other"])))

    def test_base_reward_ending(self):
        item = card("2026-12-01", base_end_date="2026-12-31")
        self.assertEqual(R.due_reasons(item, [], D("2026-12-23")), [])
        self.assertEqual(R.due_reasons(item, [], D("2026-12-24")), ["基本回饋 2026-12-31 結束"])
        self.assertIn("基本回饋 2026-12-31 已結束", R.due_reasons(item, [], D("2027-01-04")))
        self.assertEqual(R.due_reasons(card("2026-12-24", base_end_date="2026-12-31"), [], D("2026-12-28")), [])

    def test_ended_promo_keeps_reminding(self):
        reasons = R.due_reasons(card("2026-06-01"), [promo("2026-06-30")], D("2026-07-20"))
        self.assertEqual(len(reasons), 1)
        self.assertIn("已結束", reasons[0])

    def test_body(self):
        data = {"banks": [BANK], "cards": [card("2026-06-20", "half")]}
        count, body = R.build(data, [], [], D("2026-12-28"))
        self.assertEqual(count, 1)
        for text in ("測試銀行 測試卡", "2026-06-20", "https://example.com/", "Google 表單"):
            self.assertIn(text, body)
        limited = {"banks": [{**BANK, "link_note": "限制"}], "cards": [card("2026-06-20", "half", review_urls=[])]}
        body = R.build(limited, [], [], D("2026-12-28"))[1]
        self.assertIn("限制連結", body)
        self.assertNotIn("http", body)

    def test_nothing_due(self):
        count, body = R.build({"banks": [BANK], "cards": [card("2026-12-28")]}, [], [], D("2026-12-28"))
        self.assertEqual(count, 0)
        self.assertIn("目前沒有需要查核的卡片", body)

    def test_one_broken_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "x.json").write_text("{壞掉", encoding="utf-8")
            (folder / "y.json").write_text('[{"id": "ok"}]', encoding="utf-8")
            banks = [BANK, {"id": "y", "name": "Y"}, {"id": "z", "name": "Z"}]
            promos, failed = R.read_promos(banks, folder)
        self.assertEqual(promos, [{"id": "ok"}])
        self.assertEqual(failed, ["測試銀行", "Z"])
        self.assertEqual(R.build({"banks": [BANK], "cards": []}, promos, failed, D("2026-12-28"))[0], 2)


if __name__ == "__main__":
    unittest.main()
