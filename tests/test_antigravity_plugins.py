import json
from pathlib import Path
import shutil
import subprocess
import sys
import unittest


ROOT = Path(__file__).resolve().parents[1]
PLUGINS = {
    "mattpocock-skills-zh": (
        ROOT / "claude-code-market/plugins/mattpocock-skills-zh",
        ".antigravity-plugin/plugin.json",
        ROOT / "claude-code-market/plugins/mattpocock-skills-zh/.claude-plugin/plugin.json",
    ),
    "ghost-agent-skills": (
        ROOT / "claude-code-market/plugins/ghost-agent-skills",
        ".antigravity-plugin/plugin.json",
        ROOT / "claude-code-market/plugins/ghost-agent-skills/.claude-plugin/plugin.json",
    ),
    "ghost-home-repo": (
        ROOT / "antigravity-market/plugins/ghost-home-repo",
        "plugin.json",
        ROOT / "dsh-market/ghost-home-repo/package.json",
    ),
}
ALLOWED = {
    "name", "displayName", "description", "version", "author", "homepage",
    "repository", "logo", "suggestedPrompts", "disabled",
}


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


class AntigravityPluginTests(unittest.TestCase):
    def test_manifests_use_valid_fields_and_match_versions(self) -> None:
        for name, (directory, manifest_path, version_source) in PLUGINS.items():
            manifest = load(directory / manifest_path)
            self.assertEqual(manifest["name"], name)
            self.assertLessEqual(set(manifest), ALLOWED, name)
            self.assertEqual(manifest["version"], load(version_source)["version"], name)
            self.assertEqual(len(manifest["suggestedPrompts"]), 3, name)

    def test_skill_names_do_not_collide(self) -> None:
        seen = {}
        for name, (directory, _manifest, _source) in PLUGINS.items():
            for skill in (directory / "skills").glob("*/SKILL.md"):
                self.assertNotIn(skill.parent.name, seen, f"{skill.parent.name}: {name} vs {seen.get(skill.parent.name)}")
                seen[skill.parent.name] = name
        self.assertEqual(len(seen), 27 + 10 + 11)

    def test_home_repo_output_is_current(self) -> None:
        if shutil.which("node") is None:
            self.skipTest("node unavailable")
        subprocess.run(["node", "tooling/build-antigravity-home-repo.mjs", "--check"], cwd=ROOT, check=True)

    def test_agy_validate(self) -> None:
        if shutil.which("agy") is None:
            self.skipTest("agy unavailable")
        for name, (directory, _manifest, _source) in PLUGINS.items():
            result = subprocess.run(["agy", "plugin", "validate", str(directory)],
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, name + result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
