"""Repository hygiene checks: private folders must stay untracked."""
from __future__ import annotations

import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PRIVATE_TOP_LEVEL = {".kilo", "archive", "exports"}


class RepoHygieneTests(unittest.TestCase):
    def tracked_files(self) -> list[str]:
        if not (ROOT / ".git").exists():
            self.skipTest("not a git checkout")
        output = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT)
        return [item for item in output.decode("utf-8").split("\0") if item]

    def test_no_private_paths_tracked(self) -> None:
        tracked = self.tracked_files()
        self.assertGreater(len(tracked), 0)
        bad = [path for path in tracked if Path(path).parts[0] in PRIVATE_TOP_LEVEL]
        self.assertEqual(bad, [], f"private paths are tracked: {bad}")

    def test_gitignore_covers_private_folders(self) -> None:
        lines = (ROOT / ".gitignore").read_text(encoding="utf-8").splitlines()
        for entry in (".kilo/", "archive/", "exports/"):
            self.assertIn(entry, lines)


if __name__ == "__main__":
    unittest.main()
