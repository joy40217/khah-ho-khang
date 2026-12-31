"""列出該對照官網查核的卡片，產生提醒 issue 的內文。只讀 data/，不連線到銀行網站。

用法：python scripts/review_due.py [--output 檔案] [--today YYYY-MM-DD] [--skip-demo]
有 --output 時把內文寫進檔案，畫面只印出需要處理的項目數。
"""
import argparse
import json
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TAIWAN = timezone(timedelta(hours=8))
CYCLES = {"month": (1, "每月"), "quarter": (3, "每季"), "half": (6, "每半年"), "year": (12, "每年")}
BEFORE_END = timedelta(days=7)


def period_start(today, cycle):
    """目前這一期的第一天，例如每季的 11/20 是 10/1。"""
    months = CYCLES[cycle][0]
    return date(today.year, (today.month - 1) // months * months + 1, 1)


def due_reasons(card, promos, today):
    checked = date.fromisoformat(card["checked_at"])
    reasons = []

    def ending(name, end_date):
        if not end_date:
            return
        end = date.fromisoformat(end_date)
        # 已經結束但還沒查的也要列，否則錯過一次就不會再提醒。
        if checked < end - BEFORE_END <= today:
            reasons.append(f"{name} {end_date} {'已結束' if end < today else '結束'}")

    if checked < period_start(today, card["review_cycle"]):
        reasons.append(f"{CYCLES[card['review_cycle']][1]}查核一次，這一期還沒查")
    ending("基本回饋", card["base_end_date"])
    for promo in promos:
        if card["id"] in promo["cards"]:
            ending(f"「{promo['title']}」", promo["end_date"])
    return reasons


def read_promos(banks, folder):
    """一家銀行的檔案讀不到時，記下來並繼續處理其他家。"""
    promos, failed = [], []
    for bank in banks:
        try:
            promos += json.loads((folder / f"{bank['id']}.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            failed.append(bank["name"])
    return promos, failed


def build(data, promos, failed, today):
    """回傳（項目數, issue 內文）。"""
    banks = {b["id"]: b for b in data["banks"]}
    due = [(card, reasons) for card in data["cards"] if (reasons := due_reasons(card, promos, today))]
    lines = [f"更新日期：{today}（台灣時間）。這個 issue 由程式每週更新，請不要直接編輯內文。", ""]
    if data.get("demo"):
        lines += ["> 目前是虛構的示範資料，這份清單只供測試。", ""]
    if failed:
        lines += ["## 讀不到的優惠檔", "", *(f"- {name}" for name in failed), ""]
    lines += [f"## 需要查核的卡片（{len(due)} 張）", ""]
    if not due:
        lines += ["目前沒有需要查核的卡片。", ""]
    for card, reasons in due:
        bank = banks[card["bank"]]
        lines += [f"### {bank['name']} {card['name']}", "", f"- 最後查核：{card['checked_at']}"]
        lines += [f"- 原因：{reason}" for reason in reasons]
        lines += [f"- 官網：{url}" for url in card["review_urls"]]
        if bank["link_note"]:
            lines.append("- 官網：這家銀行限制連結，請自行到官網查看")
        lines.append("")
    lines += [
        "## 其他", "",
        "- 查看 Google 表單的「回覆」分頁，有沒有新的提案", "",
        "## 查完之後", "",
        "- 內容有變動：更新優惠資料和 `checked_at`。",
        "- 內容沒變：只更新 `checked_at`。",
        "- 官網還沒公布下一期：先不要更新 `checked_at`，下週會繼續提醒。",
        "- 全部處理完就關閉這個 issue。之後有需要查核的卡片時，會再開新的。",
    ]
    return len(due) + len(failed), "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path)
    parser.add_argument("--today", type=date.fromisoformat)
    parser.add_argument("--skip-demo", action="store_true", help="示範資料時不產生清單，只印出 skip")
    args = parser.parse_args()
    data = json.loads((ROOT / "data/cards.json").read_text(encoding="utf-8"))
    if args.skip_demo and data.get("demo"):
        print("skip")
        return
    now = datetime.fromisoformat(data["demo_now"]) if data.get("demo") else datetime.now(TAIWAN)
    today = args.today or now.astimezone(TAIWAN).date()
    count, body = build(data, *read_promos(data["banks"], ROOT / "data/promos"), today)
    if args.output:
        args.output.write_text(body, encoding="utf-8")
        print(count)
    else:
        sys.stdout.reconfigure(encoding="utf-8")
        print(body, end="")


if __name__ == "__main__":
    main()
