"""檢查 issue 表單的格式，以及網頁、README 和 Google 表單文件有沒有對上。"""
import re
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
FORMS = ROOT / ".github/ISSUE_TEMPLATE"
TYPES = {"markdown", "input", "textarea", "dropdown", "checkboxes"}


def text(path):
    return (ROOT / path).read_text(encoding="utf-8")


def load():
    return {p.name: yaml.safe_load(p.read_text(encoding="utf-8")) for p in FORMS.glob("*.yml") if p.name != "config.yml"}


def fields(form):
    return [f for f in form["body"] if f["type"] != "markdown"]


class IssueFormTest(unittest.TestCase):
    def test_structure(self):
        forms = load()
        self.assertEqual(set(forms), {"new-card.yml", "update-promo.yml", "report-error.yml"})
        for name, form in forms.items():
            with self.subTest(name):
                self.assertGreater(len(form["name"]), 3)
                self.assertTrue(form["description"] and form["labels"])
                self.assertLessEqual({f["type"] for f in form["body"]}, TYPES)
                ids = [f["id"] for f in fields(form)]
                labels = [f["attributes"]["label"] for f in fields(form)]
                self.assertEqual(len(ids), len(set(ids)))
                self.assertEqual(len(labels), len(set(labels)))
                for field in fields(form):
                    self.assertRegex(field["id"], r"^[A-Za-z0-9_-]+$")
                    options = field["attributes"].get("options", [])
                    if field["type"] == "dropdown":
                        self.assertTrue(options and all(isinstance(o, str) for o in options))
                        self.assertEqual(len(options), len(set(options)))

    def test_required_everywhere(self):
        for name, form in load().items():
            with self.subTest(name):
                by_id = {f["id"]: f for f in fields(form)}
                self.assertTrue(by_id["url"]["validations"]["required"])
                self.assertTrue(all(o["required"] for o in by_id["confirm"]["attributes"]["options"]))
                self.assertIn("個人資料", form["body"][0]["attributes"]["value"])

    def test_report_link_matches_form(self):
        block = re.search(r"new URLSearchParams\(\{(.*?)\}\);", text("site/app.js"), re.S).group(1)
        ids = {f["id"] for f in fields(load()["report-error.yml"])}
        self.assertIn("template: 'report-error.yml'", block)
        for key in ("target", "promo_id"):
            self.assertIn(key, block)
            self.assertIn(key, ids)

    def test_readme_links(self):
        self.assertEqual(set(re.findall(r"template=([\w.-]+)", text("README.md"))), set(load()))

    def test_google_form_matches(self):
        sections = re.split(r"^## ", text("docs/google-form.md"), flags=re.M)
        for form in load().values():
            section = next(s for s in sections if s.split("\n")[0].endswith(f"：{form['name']}"))
            rows = {r.split("|")[1].strip(): r for r in section.splitlines() if r.startswith("|")}
            for field in fields(form):
                if field["id"] == "promo_id":  # 只由網站自動帶入
                    continue
                label = field["attributes"]["label"]
                with self.subTest(form=form["name"], field=label):
                    self.assertIn(label, rows)
                    if field["type"] == "dropdown":
                        self.assertIn("、".join(field["attributes"]["options"]), rows[label])
                    required = field.get("validations", {}).get("required", field["type"] == "checkboxes")
                    self.assertEqual(rows[label].split("|")[3].strip(), "是" if required else "否")


if __name__ == "__main__":
    unittest.main()
