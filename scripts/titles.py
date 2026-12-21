"""List chat titles from the DeepSeek export index for grouping analysis."""
from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "archive"
CONTROL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]")


def clean_text(value) -> str:
    return re.sub(r"\s+", " ", CONTROL_RE.sub(" ", str(value or ""))).strip()


def load(path: Path):
    with path.open("r", encoding="utf-8-sig") as handle:
        return json.load(handle)


def find_export() -> Path:
    for manifest in DATA.rglob("manifest.json"):
        try:
            data = load(manifest)
        except Exception:  # noqa: BLE001
            continue
        if str(data.get("export_format_version")) == "3":
            return manifest.parent
    raise SystemExit("export not found")


def rows() -> list[dict]:
    export = find_export()
    index = load(export / "chat_session_index.json")
    return sorted(index, key=lambda item: (str(item.get("updated_at") or ""), str(item.get("id"))))


def main() -> int:
    data = rows()
    mode = sys.argv[1] if len(sys.argv) > 1 else "--all"
    if mode == "--words":
        stop = {
            "как", "что", "для", "или", "при", "это", "мне", "меня", "мой", "моя", "мои",
            "надо", "можно", "нужно", "пожалуйста", "помоги", "помочь", "сделай", "дай",
            "почему", "зачем", "какой", "какая", "какие", "сколько", "про", "под", "над",
            "без", "есть", "нет", "все", "всё", "если", "чтобы", "будет", "быть", "его",
            "она", "они", "оно", "этот", "эта", "эти", "того", "так", "там", "тут", "где",
            "когда", "кто", "чем", "что-то", "что-нибудь", "раз", "разбор", "вопрос",
            "ответ", "текст", "список", "план", "help", "how", "the", "and", "for", "with",
            "you", "your", "can", "please", "на", "не", "по", "из", "от", "до", "за", "же",
            "ли", "бы", "то", "а", "и", "в", "с", "у", "о", "к",
        }
        counter: Counter[str] = Counter()
        for row in data:
            words = re.findall(r"[A-Za-zА-Яа-яЁё0-9][A-Za-zА-Яа-яЁё0-9+#._-]{2,}", clean_text(row.get("title")).lower())
            for word in words:
                word = word.strip("._-#")
                if len(word) < 3 or word in stop:
                    continue
                counter[word] += 1
        print("titles:", len(data), "pinned:", sum(1 for r in data if r.get("pinned")))
        for word, count in counter.most_common(100):
            print(f"{count}\t{word}")
        return 0

    if mode == "--stats":
        print("titles:", len(data), "pinned:", sum(1 for r in data if r.get("pinned")))
        return 0

    start = int(sys.argv[1]) if len(sys.argv) > 1 else 1
    end = int(sys.argv[2]) if len(sys.argv) > 2 else len(data)
    start = max(1, start)
    end = min(len(data), end)
    print(f"total={len(data)} range={start}-{end}")
    for number in range(start, end + 1):
        row = data[number - 1]
        title = clean_text(row.get("title"))
        if len(title) > 120:
            title = title[:118] + "…"
        mark = "P" if row.get("pinned") else " "
        date = str(row.get("updated_at") or "")[:10]
        print(f"{number}\t{mark}\t{date}\t{title}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
