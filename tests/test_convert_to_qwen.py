"""Unit tests for the Python converter using synthetic sessions only."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import convert_to_qwen as conv  # noqa: E402

BASE_TS = 1767312245


def iso(offset: int = 0) -> str:
    from datetime import datetime, timezone

    return datetime.fromtimestamp(BASE_TS + offset, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def make_session() -> dict:
    return {
        "id": "11111111-1111-4111-8111-111111111111",
        "title": "Тестовый чат",
        "inserted_at": iso(),
        "updated_at": iso(60),
        "pinned": True,
        "current_message_id": 3,
        "messages": [
            {"id": 1, "role": "USER", "parent_id": None, "inserted_at": iso(), "fragments": [{"type": "REQUEST", "content": "Привет"}]},
            {"id": 2, "role": "ASSISTANT", "parent_id": 1, "inserted_at": iso(1), "fragments": [{"type": "THINK", "content": "думаю"}, {"type": "RESPONSE", "content": "ответ"}]},
            {"id": 3, "role": "USER", "parent_id": 2, "inserted_at": iso(2), "fragments": [{"type": "FILE", "files": [{"file_name": "doc.pdf"}]}]},
            {"id": 9, "role": "ASSISTANT", "parent_id": 1, "inserted_at": iso(3), "fragments": [{"type": "RESPONSE", "content": "старая ветка"}]},
        ],
    }


class ConverterTests(unittest.TestCase):
    def test_uuid5_matches_browser_golden_value(self) -> None:
        self.assertEqual(
            conv.message_uuid("11111111-1111-4111-8111-111111111111", 1),
            "7d0437cf-2b1a-5ed1-93d1-01503ab63ad4",
        )

    def test_active_messages_uses_current_chain_and_ignores_missing_ids(self) -> None:
        session = make_session()
        session["messages"].append({"id": None, "role": "USER", "parent_id": None, "fragments": []})
        self.assertEqual([m["id"] for m in conv.active_messages(session)], [1, 2, 3])

    def test_build_qwen_chat_maps_thinking_answer_and_placeholder(self) -> None:
        chat = conv.build_qwen_chat(make_session())
        self.assertEqual(chat["id"], "11111111-1111-4111-8111-111111111111")
        self.assertEqual(chat["title"], "Тестовый чат")
        self.assertTrue(chat["pinned"])
        self.assertEqual([m["role"] for m in chat["chat"]["messages"]], ["user", "assistant", "user"])
        self.assertEqual(chat["chat"]["messages"][0]["content"], "Привет")
        self.assertEqual(chat["chat"]["messages"][2]["content"], "[Вложение: doc.pdf]")
        self.assertEqual(
            [item["phase"] for item in chat["chat"]["messages"][1]["content_list"]],
            ["think", "answer"],
        )
        self.assertEqual(chat["currentId"], chat["chat"]["messages"][-1]["id"])
        self.assertEqual(chat["chat"]["messages"][-1]["childrenIds"], [])

    def test_envelope_has_success_request_id_and_data(self) -> None:
        payload = conv.envelope([conv.build_qwen_chat(make_session())])
        self.assertTrue(payload["success"])
        self.assertRegex(payload["request_id"], r"^[0-9a-f-]{36}$")
        self.assertEqual(len(payload["data"]), 1)


if __name__ == "__main__":
    unittest.main()
