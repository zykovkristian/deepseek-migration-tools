"""Survey local chat exports without printing message content.

Prints only structural metadata: folder/file counts, sizes, JSON schema shapes,
field types, lengths and a few safe enum values (role/type/phase).
"""
from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "archive"
MAX_LINES = 220
SAFE_ENUM_KEYS = {
    "role", "type", "phase", "status", "chat_type", "sub_chat_type",
    "finish_reason", "content_type", "request_type", "response_type",
}
SAFE_VALUE_KEYS = {
    "export_format_version", "format_version", "schema_version", "version",
    "chat_count", "conversation_count", "message_count", "count",
}


def human_size(n: int) -> str:
    value = float(n)
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024 or unit == "GB":
            return f"{value:.1f}{unit}"
        value /= 1024
    return f"{value:.1f}GB"


def fmt_key(key: str) -> str:
    key = str(key)
    if len(key) > 40 or any(ch.isspace() for ch in key):
        return f"<key len={len(key)}>"
    return key


class Schema:
    def __init__(self, title: str, limit: int = MAX_LINES):
        self.title = title
        self.limit = limit
        self.lines: list[str] = []
        self.seen: set[str] = set()

    def add(self, line: str) -> None:
        if line not in self.seen and len(self.lines) < self.limit:
            self.seen.add(line)
            self.lines.append(line)

    def walk(self, obj, path: str = "root", depth: int = 0, max_depth: int = 7) -> None:
        if len(self.lines) >= self.limit:
            return
        if depth > max_depth:
            self.add(f"{path}: ... (max depth)")
            return
        if obj is None:
            self.add(f"{path}: null")
            return
        if isinstance(obj, bool):
            self.add(f"{path}: bool")
            return
        if isinstance(obj, (int, float)):
            self.add(f"{path}: {type(obj).__name__}")
            return
        if isinstance(obj, str):
            self.add(f"{path}: str len={len(obj)}")
            return
        if isinstance(obj, dict):
            keys = list(obj.keys())
            if len(keys) > 34:
                self.add(f"{path}: dict(map-like) keys={len(keys)}")
                for key in keys[:20]:
                    value = obj[key]
                    if value is None:
                        continue
                    self.walk(value, f"{path}{{*}}", depth + 1, max_depth)
                    if len(self.lines) >= self.limit:
                        break
            else:
                self.add(
                    f"{path}: dict keys={len(keys)} :: "
                    + ", ".join(fmt_key(k) for k in sorted(keys)[:34])
                )
                if depth + 1 > max_depth:
                    return
                for key in keys[:34]:
                    value = obj[key]
                    if (
                        key in SAFE_VALUE_KEYS
                        and isinstance(value, (str, int, float, bool))
                        and len(str(value)) <= 40
                    ):
                        self.add(f"{path}.{fmt_key(key)} = {value!r}")
                    elif (
                        key in SAFE_ENUM_KEYS
                        and isinstance(value, (str, int, bool))
                        and len(str(value)) <= 24
                    ):
                        self.add(f"{path}.{fmt_key(key)} = {value!r}")
                    else:
                        self.walk(value, f"{path}.{fmt_key(key)}", depth + 1, max_depth)
            return
        if isinstance(obj, list):
            self.add(f"{path}: list len={len(obj)}")
            variants: set[tuple[str, ...]] = set()
            for item in obj[:80]:
                variant = None
                if isinstance(item, dict):
                    variant = tuple(
                        str(item.get(k))
                        for k in ("type", "role", "phase", "status")
                        if k in item
                    )
                if variant:
                    if variant in variants:
                        continue
                    variants.add(variant)
                self.walk(item, f"{path}[]", depth + 1, max_depth)
                if len(self.lines) >= self.limit:
                    break
            return
        self.add(f"{path}: {type(obj).__name__}")

    def render(self) -> str:
        head = [f"--- schema: {self.title} ---"]
        return "\n".join(head + self.lines)


def load_json(path: Path):
    with path.open("r", encoding="utf-8-sig") as handle:
        return json.load(handle)


def print_tree(base: Path) -> list[Path]:
    files = sorted(p for p in base.rglob("*") if p.is_file())
    dirs = sorted(p for p in base.rglob("*") if p.is_dir())
    total = sum(p.stat().st_size for p in files)
    print(f"archive exists: {base.is_dir()} | dirs={len(dirs)} files={len(files)} total={human_size(total)}")
    exts = Counter(p.suffix.lower() or "<none>" for p in files)
    print("extensions:", dict(exts.most_common(12)))

    top = Counter()
    for p in files:
        rel = p.relative_to(base)
        key = "/".join(rel.parts[:2]) if len(rel.parts) > 2 else (rel.parts[0] if len(rel.parts) > 1 else "<root>")
        top[key] += 1
    print("file groups:", dict(top.most_common(15)))

    print("first files:")
    for p in files[:12]:
        print(f"  {p.relative_to(base).as_posix()} | {p.stat().st_size}")
    if len(files) > 12:
        print(f"  ... ({len(files) - 12} more files)")
    return files


def main() -> int:
    if not DATA.is_dir():
        print("no archive directory")
        return 1

    files = print_tree(DATA)
    json_files = [p for p in files if p.suffix.lower() == ".json"]

    manifests = [p for p in json_files if p.name.lower().startswith("manifest")]
    convs = [p for p in json_files if p.name.lower().startswith("conversations")]
    session_files = [p for p in json_files if "chat_sessions" in [part.lower() for part in p.parts]]
    qwen_files = [p for p in json_files if "qwen-export" in [part.lower() for part in p.relative_to(DATA).parts]]

    print("\nmanifest files:", [p.name for p in manifests[:5]], "total", len(manifests))
    for path in manifests[:2]:
        try:
            data = load_json(path)
            schema = Schema(f"{path.relative_to(DATA).as_posix()}")
            schema.walk(data)
            print(schema.render())
        except Exception as exc:  # noqa: BLE001
            print(f"manifest parse error: {type(exc).__name__}: {exc}")

    print("\nconversations-like files:", len(convs))
    print("chat_sessions-like files:", len(session_files))

    sample = None
    if session_files:
        sample = sorted(session_files, key=lambda p: p.stat().st_size)[:3]
    elif convs:
        sample = sorted(convs, key=lambda p: p.stat().st_size)[:2]
    elif json_files:
        sample = sorted(json_files, key=lambda p: p.stat().st_size)[:2]

    for path in sample or []:
        try:
            data = load_json(path)
            schema = Schema(f"{path.relative_to(DATA).as_posix()} ({human_size(path.stat().st_size)})")
            schema.walk(data)
            print(schema.render())
        except Exception as exc:  # noqa: BLE001
            print(f"sample parse error for {path.name}: {type(exc).__name__}: {exc}")

    if qwen_files:
        print("\n--- qwen-export ---")
        for path in sorted(qwen_files, key=lambda p: p.stat().st_size)[:2]:
            try:
                data = load_json(path)
                schema = Schema(f"{path.relative_to(DATA).as_posix()} ({human_size(path.stat().st_size)})")
                schema.walk(data)
                print(schema.render())
            except Exception as exc:  # noqa: BLE001
                print(f"qwen parse error for {path.name}: {type(exc).__name__}: {exc}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
