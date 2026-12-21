"""Convert a DeepSeek export (format v3) into Qwen Studio import JSON.

Runs locally, uses only the Python standard library, and never touches the
network. Reads from archive/ and writes to exports/; the two folders are
git-ignored. Input size and file-count limits protect against resource
exhaustion from a malformed archive.

Usage:
    python scripts/convert_to_qwen.py --test
    python scripts/convert_to_qwen.py --all [--max-mb 10]
"""
from __future__ import annotations

import argparse
import json
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "archive"
OUTPUT = ROOT / "exports"
DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000000"
UUID_NS = uuid.NAMESPACE_URL
MAX_JSON_BYTES = 64 * 1024 * 1024
MAX_TOTAL_BYTES = 512 * 1024 * 1024
MAX_SESSIONS = 5000


def load_json(path: Path):
    if path.stat().st_size > MAX_JSON_BYTES:
        raise ValueError(f"JSON file is too large: {path.name}")
    with path.open("r", encoding="utf-8-sig") as handle:
        return json.load(handle)


def find_export_dir() -> Path:
    for manifest_path in DATA.rglob("manifest.json"):
        try:
            manifest = load_json(manifest_path)
        except Exception:  # noqa: BLE001
            continue
        if str(manifest.get("export_format_version")) == "3":
            return manifest_path.parent
    raise SystemExit("DeepSeek export v3 not found under the data folder")


def parse_ts(value) -> int | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return int(parsed.timestamp())


def message_uuid(session_id: str, message_id) -> str:
    return str(uuid.uuid5(UUID_NS, f"deepseek:{session_id}:{message_id}"))


def active_messages(session: dict) -> list[dict]:
    messages = session.get("messages") or []
    by_id: dict = {}
    for message in messages:
        if not isinstance(message, dict) or message.get("id") is None:
            continue
        try:
            by_id[message.get("id")] = message
        except TypeError:
            continue
    chain: list[dict] = []
    cursor = session.get("current_message_id")
    seen: set = set()
    while True:
        try:
            if cursor not in by_id or cursor in seen:
                break
        except TypeError:
            break
        seen.add(cursor)
        node = by_id[cursor]
        chain.append(node)
        cursor = node.get("parent_id")
    chain.reverse()
    return chain


def user_content(message: dict) -> str:
    fragments = message.get("fragments") or []
    parts: list[str] = []
    for fragment in fragments:
        kind = fragment.get("type")
        content = fragment.get("content")
        if kind == "REQUEST" and isinstance(content, str) and content.strip():
            parts.append(content)
    text = "\n\n".join(parts)
    if text.strip():
        return text
    names: list[str] = []
    for fragment in fragments:
        if fragment.get("type") != "FILE":
            continue
        for item in fragment.get("files") or []:
            if isinstance(item, dict):
                name = item.get("file_name")
                if isinstance(name, str) and name.strip():
                    names.append(name.strip())
    if names:
        return "\n".join(f"[Вложение: {name}]" for name in names)
    return text


def assistant_parts(message: dict) -> tuple[str, str]:
    fragments = message.get("fragments") or []
    think: list[str] = []
    answer: list[str] = []
    for fragment in fragments:
        kind = fragment.get("type")
        content = fragment.get("content")
        if not isinstance(content, str) or not content.strip():
            continue
        if kind == "THINK":
            think.append(content)
        elif kind in ("RESPONSE", "TEMPLATE_RESPONSE", "CONTENT_RISK"):
            answer.append(content)
    return "\n\n".join(think), "\n\n".join(answer)


def content_item(text: str, phase: str) -> dict:
    return {
        "content": text,
        "phase": phase,
        "status": "finished",
        "extra": None,
        "role": "assistant",
        "usage": None,
    }


def build_qwen_chat(session: dict) -> dict:
    session_id = str(session.get("id"))
    active = active_messages(session)
    created_at = parse_ts(session.get("inserted_at")) or 0
    updated_at = parse_ts(session.get("updated_at")) or created_at

    qids = [message_uuid(session_id, m.get("id")) for m in active]
    qmessages: list[dict] = []
    previous_ts = created_at

    for index, message in enumerate(active):
        qid = qids[index]
        parent_id = qids[index - 1] if index > 0 else None
        children = [qids[index + 1]] if index + 1 < len(qids) else []
        timestamp = parse_ts(message.get("inserted_at"))
        if timestamp is None:
            timestamp = previous_ts
        previous_ts = timestamp
        role = message.get("role")

        if role == "USER":
            qmessages.append(
                {
                    "id": qid,
                    "role": "user",
                    "content": user_content(message),
                    "models": [],
                    "chat_type": None,
                    "sub_chat_type": None,
                    "edited": False,
                    "error": None,
                    "extra": None,
                    "feature_config": None,
                    "parentId": parent_id,
                    "turn_id": None,
                    "childrenIds": children,
                    "files": [],
                    "timestamp": timestamp,
                }
            )
            continue

        think_text, answer_text = assistant_parts(message)
        items: list[dict] = []
        if think_text.strip():
            items.append(content_item(think_text, "think"))
        if answer_text.strip():
            items.append(content_item(answer_text, "answer"))
        qmessages.append(
            {
                "role": "assistant",
                "content": "",
                "reasoning_content": None,
                "chat_type": None,
                "sub_chat_type": None,
                "model": None,
                "modelName": None,
                "modelIdx": 0,
                "id": qid,
                "parentId": parent_id,
                "childrenIds": children,
                "feature_config": None,
                "content_list": items,
                "is_stop": False,
                "edited": False,
                "error": None,
                "meta": {},
                "extra": None,
                "feedbackId": None,
                "turn_id": None,
                "annotation": None,
                "done": True,
                "info": None,
                "timestamp": timestamp,
            }
        )

    current_id = qids[-1] if qids else None
    last_assistant = next((m for m in reversed(qmessages) if m.get("role") == "assistant"), None)
    current_response_ids = [last_assistant["id"]] if last_assistant and qmessages and qmessages[-1].get("role") == "assistant" else []

    history_messages = {m["id"]: m for m in qmessages}
    chat_payload = {
        "history": {
            "messages": history_messages,
            "currentId": current_id,
            "currentResponseIds": current_response_ids,
        },
        "models": None,
        "messages": qmessages,
    }

    return {
        "id": session_id,
        "user_id": DEFAULT_USER_ID,
        "title": str(session.get("title") or "Untitled Conversation"),
        "chat": chat_payload,
        "updated_at": updated_at,
        "created_at": created_at,
        "share_id": None,
        "archived": False,
        "pinned": bool(session.get("pinned")),
        "meta": {"timestamp": created_at * 1000, "tags": []} if created_at else {"tags": []},
        "folder_id": None,
        "currentResponseIds": current_response_ids,
        "currentId": current_id,
        "chat_type": None,
        "models": None,
    }


def envelope(chats: list[dict]) -> dict:
    return {"success": True, "request_id": str(uuid.uuid4()), "data": chats}


def write_json(path: Path, payload: dict, compact: bool = False) -> int:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":") if compact else None, indent=None if compact else 2)
    path.write_text(text, encoding="utf-8")
    return path.stat().st_size


def summarize(chats: list[dict]) -> dict:
    messages = 0
    think_items = 0
    answer_items = 0
    empty_assistant = 0
    for chat in chats:
        for message in chat["chat"]["messages"]:
            messages += 1
            if message.get("role") == "assistant":
                items = message.get("content_list") or []
                if not items:
                    empty_assistant += 1
                for item in items:
                    if item.get("phase") == "think":
                        think_items += 1
                    elif item.get("phase") == "answer":
                        answer_items += 1
    return {
        "chats": len(chats),
        "messages": messages,
        "think_items": think_items,
        "answer_items": answer_items,
        "empty_assistant_messages": empty_assistant,
    }


def pick_test_sessions(export: Path) -> list[tuple[Path, dict]]:
    candidates = sorted((export / "chat_sessions").glob("*.json"), key=lambda p: p.stat().st_size)
    with_think: tuple[Path, dict] | None = None
    without_think: tuple[Path, dict] | None = None
    for path in candidates[:120]:
        try:
            session = load_json(path)
        except Exception:  # noqa: BLE001
            continue
        active = active_messages(session)
        if len(active) < 2 or len(active) > 8:
            continue
        has_think = any(
            fragment.get("type") == "THINK"
            for message in active
            if message.get("role") == "ASSISTANT"
            for fragment in message.get("fragments") or []
        )
        if has_think and with_think is None:
            with_think = (path, session)
        if not has_think and without_think is None:
            without_think = (path, session)
        if with_think and without_think:
            break
    selected = [item for item in (with_think, without_think) if item]
    if not selected:
        raise SystemExit("no suitable small sessions for the test file")
    return selected


def run_test(export: Path) -> int:
    sessions = pick_test_sessions(export)
    chats = [build_qwen_chat(session) for _, session in sessions]
    out = OUTPUT / "qwen-import-test.json"
    size = write_json(out, envelope(chats))
    print(f"test file: {out.relative_to(ROOT)} | bytes={size} | summary={summarize(chats)}")
    return 0


def run_all(
    export: Path,
    max_mb: float,
    limit: int | None,
    exclude_test: bool = False,
    only_pinned: bool = False,
    exclude_pinned: bool = False,
    prefix: str = "qwen-import-batch",
    force_unpinned: bool = False,
) -> int:
    paths = sorted((export / "chat_sessions").glob("*.json"))
    if limit is not None:
        paths = paths[:limit]
    if len(paths) > MAX_SESSIONS:
        raise SystemExit(f"too many session files: {len(paths)}, maximum is {MAX_SESSIONS}")
    declared_bytes = 0
    for path in paths:
        try:
            declared_bytes += path.stat().st_size
        except OSError:
            pass
    if declared_bytes > MAX_TOTAL_BYTES:
        raise SystemExit(f"JSON input is too large: {declared_bytes} bytes, maximum is {MAX_TOTAL_BYTES}")
    exclude_ids: set[str] = set()
    if exclude_test or only_pinned:
        exclude_ids = {str(session.get("id")) for _, session in pick_test_sessions(export)}
    OUTPUT.mkdir(parents=True, exist_ok=True)
    budget = int(max_mb * 1024 * 1024)
    batch: list[dict] = []
    batch_bytes = 0
    batch_no = 0
    total_chats = 0
    total_messages = 0
    total_files = 0
    total_bytes = 0
    skipped_test = 0
    skipped_pinned = 0
    skipped_unpinned = 0
    stats = {"think_items": 0, "answer_items": 0, "empty_assistant_messages": 0}

    def flush() -> None:
        nonlocal batch, batch_bytes, batch_no, total_chats, total_files, total_bytes
        if not batch:
            return
        batch_no += 1
        path = OUTPUT / f"{prefix}-{batch_no:03d}.json"
        size = write_json(path, envelope(batch), compact=True)
        s = summarize(batch)
        total_chats += s["chats"]
        total_files += 1
        total_bytes += size
        for key in stats:
            stats[key] += s[key]
        print(f"batch {batch_no:03d}: chats={s['chats']} messages={s['messages']} bytes={size}")
        batch = []
        batch_bytes = 0

    for path in paths:
        try:
            session = load_json(path)
        except Exception as exc:  # noqa: BLE001
            print(f"skip unreadable session file {path.relative_to(ROOT)}: {exc!r}")
            continue
        session_id = str(session.get("id"))
        is_pinned = bool(session.get("pinned"))
        if session_id in exclude_ids:
            skipped_test += 1
            continue
        if only_pinned and not is_pinned:
            skipped_unpinned += 1
            continue
        if exclude_pinned and is_pinned:
            skipped_pinned += 1
            continue
        try:
            chat = build_qwen_chat(session)
        except Exception as exc:  # noqa: BLE001
            print(f"skip unprocessable session file {path.relative_to(ROOT)}: {exc!r}")
            continue
        if force_unpinned:
            chat["pinned"] = False
        serialized = json.dumps(chat, ensure_ascii=False, separators=(",", ":"))
        chat_size = len(serialized.encode("utf-8"))
        if batch and batch_bytes + chat_size > budget:
            flush()
        batch.append(chat)
        batch_bytes += chat_size
        total_messages += summarize([chat])["messages"]
    flush()

    print(
        f"done: batches={total_files} chats={total_chats} messages={total_messages} "
        f"bytes={total_bytes} think_items={stats['think_items']} answer_items={stats['answer_items']} "
        f"empty_assistant_messages={stats['empty_assistant_messages']} skipped_test={skipped_test} "
        f"skipped_pinned={skipped_pinned} skipped_unpinned={skipped_unpinned}"
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Convert DeepSeek export v3 to Qwen import JSON.")
    parser.add_argument("--test", action="store_true", help="build a small two-chat test file")
    parser.add_argument("--all", action="store_true", help="convert all chats into size-limited batches")
    parser.add_argument("--pinned-only", action="store_true", help="convert only pinned chats (skips test chats)")
    parser.add_argument("--regular", action="store_true", help="write chats as ordinary (pinned=false), e.g. with --pinned-only")
    parser.add_argument("--exclude-pinned", action="store_true", help="skip pinned chats in --all mode")
    parser.add_argument("--max-mb", type=float, default=10.0, help="batch size limit in megabytes (default: 10)")
    parser.add_argument("--limit", type=int, default=None, help="limit number of chats in --all mode")
    parser.add_argument("--exclude-test", action="store_true", help="skip the two chats already in the test file")
    args = parser.parse_args()

    export = find_export_dir()
    if args.test:
        return run_test(export)
    if args.pinned_only:
        prefix = "qwen-import-regular" if args.regular else "qwen-import-pinned"
        return run_all(
            export, args.max_mb, args.limit, exclude_test=True,
            only_pinned=True, prefix=prefix, force_unpinned=args.regular,
        )
    if args.all:
        return run_all(
            export, args.max_mb, args.limit,
            exclude_test=args.exclude_test, exclude_pinned=args.exclude_pinned,
            force_unpinned=args.regular,
        )
    parser.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
