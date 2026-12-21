"""Group DeepSeek chat titles into generic folders/projects and write reports.

The keyword rules are generic and contain no archive-specific overrides.
Reports are written to exports/ (git-ignored) and include chat titles, so they
stay local and must not be committed.
"""
from __future__ import annotations

import json
import re
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "archive"
OUT = ROOT / "exports"
CONTROL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]")
MD_SPECIAL = re.compile(r"([\\`*_{}\[\]()#+\-.!|>])")


def clean_title(value) -> str:
    return re.sub(r"\s+", " ", CONTROL_RE.sub(" ", str(value or ""))).strip()


def md_escape(text: str) -> str:
    return MD_SPECIAL.sub(r"\\\1", text)

GROUPS = [
    ("coding", "Вайбкодинг и программирование"),
    ("study", "Обучение | аспирантура"),
    ("hr", "HR и поиск работы"),
    ("community", "Комьюнити-менеджмент"),
    ("health", "Здоровье"),
    ("marketing", "Маркетинг, продажи и контент"),
    ("relationships", "Отношения и психология"),
    ("legal", "Право и договоры"),
    ("life", "Быт, покупки и досуг"),
    ("other", "Разное / без группы"),
]
NAMES = dict(GROUPS)


def load(path: Path):
    with path.open("r", encoding="utf-8-sig") as handle:
        return json.load(handle)


def find_export() -> Path:
    for manifest in DATA.rglob("manifest.json"):
        try:
            if str(load(manifest).get("export_format_version")) == "3":
                return manifest.parent
        except Exception:  # noqa: BLE001
            pass
    raise SystemExit("DeepSeek export v3 not found")


def rows() -> list[dict]:
    index = load(find_export() / "chat_session_index.json")
    return sorted(index, key=lambda item: (str(item.get("updated_at") or ""), str(item.get("id"))))


RULES: list[tuple[str, str]] = [
    ("legal", r"договор|юрист|правов|закон|суд|гпх|самозанят|нпд|\bип\b|нэп|кэп|эдо|завещан|фас\b|акт[ыов]|налог|лиценз|претенз|подрядчик|исков|судебн|делопроизвод|маркировк\w* реклам"),
    ("community", r"сообществ|комьюнити|community|клуб|участник|мероприят|фестивал|ивент|event|нетворкинг|продюсер|гильди|куратор|амбассадор|вовлеч|модерац|адмиссия|random coffee|мастер-?майнд|коллаборац|награжд"),
    ("hr", r"hh(\.ru)?\b|вакан|резюме|работодател|поиск\w* работы|трудоустр|отклик|собеседован|зарплат|\bhr\b|hr-|hrb|кадровик|соискател|найм|наём|карьер|мрот|персонал|рекрут|рынок труда"),
    ("relationships", r"отношен|свидан|знакомств|комплимент|флирт|семь[яиюе]|психолог|психик|манипуляц|эмоци|любов|ревност|конфликт|агресс|архетип|выгоран|тревож|одиночеств|дружб"),
    ("health", r"здоров|медицин|врач|офтальмолог|стоматолог|зуб|питан|нутрици|ожирен|похуд|мышц|спорт|трениров|фитнес|кож|шампун|аллерг|таблет|лекарств|болезн|витамин|бессонниц|беремен|рецепт|диет|калори|давлен|сердц|кариес|дыхани|гормон|иммун"),
    ("marketing", r"маркетинг|продаж|реклам|продвижен|воронк|лид|клиент|оффер|утп|бренд|контент|копирайт|слоган|рилс|reels|threads|instagram|соцсет|smm|seo|семантическ|аудитори|трафик|ретаргет|\butm\b|лендинг|рассылк|аутрич|прогрев|презентац|коммерческ|ценност|позиционирован|кликбейт|монетизац|партн[её]рств|crm|возражени|публикац|медиа"),
    ("study", r"аспирантур|поступлен|отсрочк|\bвкр\b|диссертац|лекци|научн|исследован|методолог|теори[яи]|математик|дроб|уравнен|матриц|информаци|экономик|стипенд|университет|школ|урок|экзамен|\bегэ\b|зач[её]т|диплом|образован|академическ|уч[её]б|учеб|наук|физик|хими|кислот|биолог|симбиоз|астроном|истори|географ|язык|грамматик|перевод|професси|профориентац|викторин|блиц-?вопрос|задач[аи]"),
    ("coding", r"\bapi\b|скрипт|\bкод\b|python|sql|sqlite|json|csv|tsv|таблиц|excel|google sheets|apps script|формул|парсер|парсинг|\bбот\b|telegram bot|html|github|vscode|pylance|telethon|openrouter|deepseek|claude|opencode|\bkilo\b|proxy|прокси|vpn|proxifier|dns|cloudflare|windows|android|chrome|браузер|ноутбук|\busb\b|клавиатур|файл|pdf|word|markdown|notion|дашборд|график|корреляц|извлечен|преобразован|транскрибац|голосовое в текст|лог[иов]|настройк|установк|конфиг|промпт|баг|ошибка|версия|сборка"),
    ("life", r"быт|покупк|выбор.*(подушк|ноутбук|шампун|подар)|обои|уборк|кальян|отзыв|подарок|кафе|ресторан|отдых|путешеств|фильм|кино|музык|песн|сериал|игр[аыу]|fifa|покер|скидк|привилег|кредит|ипотек|банк|финанс|сбп|возврат средств|цен[аыу]|бюджет|недвижим|аренд|досуг|шутк|анекдот|мем"),
]


def classify(title: str) -> str:
    text = title.lower()
    for key, pattern in RULES:
        if re.search(pattern, text):
            return key
    return "other"


def main() -> int:
    data = rows()
    assigned: dict[str, list[tuple[int, dict]]] = defaultdict(list)
    for number, row in enumerate(data, 1):
        title = clean_title(row.get("title"))
        assigned[classify(title)].append((number, row))
    if "--show" in sys.argv:
        position = sys.argv.index("--show")
        if position + 1 >= len(sys.argv):
            print("usage: group_chats.py [--write | --show <group> | --show-other]", file=sys.stderr)
            return 2
        key = sys.argv[position + 1]
        for number, row in assigned.get(key, []):
            print(f"{number}\t{clean_title(row.get('title'))}")
        return 0
    if "--write" in sys.argv:
        OUT.mkdir(parents=True, exist_ok=True)
        payload = []
        lines = ["# Группировка чатов DeepSeek", ""]
        for key, name in GROUPS:
            items = assigned.get(key, [])
            lines.append(f"## {name} — {len(items)}")
            lines.append("")
            for number, row in items:
                title = clean_title(row.get("title"))
                mark = " [P]" if row.get("pinned") else ""
                lines.append(f"- {md_escape(title)}{mark}  `#{number}`")
                payload.append({"n": number, "id": row.get("id"), "title": title, "pinned": bool(row.get("pinned")), "group": key, "group_name": name})
            lines.append("")
        (OUT / "chat-groups.md").write_text("\n".join(lines), encoding="utf-8")
        (OUT / "chat-groups.json").write_text(json.dumps({"groups": [{"key": k, "name": n} for k, n in GROUPS], "chats": payload}, ensure_ascii=False, indent=2), encoding="utf-8")
    print("total", sum(len(v) for v in assigned.values()))
    for key, name in GROUPS:
        items = assigned.get(key, [])
        if key == "other" and "--show-other" in sys.argv:
            for number, row in items:
                print(f"{number}\t{clean_title(row.get('title'))}")
        else:
            print(f"{key:14s} {len(items):4d}  {name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
