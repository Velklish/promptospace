import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
ROOT = Path(__file__).resolve().parents[1]
SKILL = ROOT / 'skills' / 'my-voice-calibrate'

SCRIPTS = SKILL / 'scripts'
sys.path.insert(0, str(SCRIPTS))


from voice_profile import LEGACY_HEADING

class CalibrationCase(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.profile = self.root / 'SKILL.md'
        self.author = self.root / 'AUTHOR-VOICE.md'
        self.proposal = self.root / 'proposal.json'

    def input(self, name, data):
        path = self.root / name
        path.write_text(json.dumps(data), encoding='utf-8')
        return path

    def cli(self, script, *args, extra_env=None):
        env = {key: os.environ[key] for key in ('SYSTEMROOT', 'WINDIR') if key in os.environ}
        for key in ('HOME', 'USERPROFILE', 'PATH', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_DATA_HOME',
                    'XDG_CONFIG_HOME', 'APPDATA', 'VSCODE_PORTABLE', 'VSCODE_APPDATA'):
            env[key] = str(self.root / key.lower())
        env['PYTHONUTF8'] = '1'
        flags = ('-I', '-S', '-B') if script == 'voice_profile.py' else ('-B',)
        if script == 'voice_profile.py' and (node := shutil.which('node')):
            env['PROMPTOSPACE_NODE'] = str(Path(node).resolve())
        env.update(extra_env or {})
        return subprocess.run([sys.executable, *flags, str(SCRIPTS / script), *map(str, args)],
                              cwd=self.root, encoding='utf-8', capture_output=True, env=env)

    def legacy_profile(self):
        examples = self.root / 'references' / 'drafts.md'
        examples.parent.mkdir()
        examples.write_bytes(b'Approved synthetic examples.\n')
        draft = (f"## {LEGACY_HEADING}\n\n"
                 "- Keep the speaker's point of view and uncertainty.\n"
                 "- Use short sentences in letters, even if the sample is longer.\n"
                 "- Address the audience directly in announcements.\n"
                 "- Use the opening from the [approved examples](references/drafts.md) only in letters.\n"
                 "- See [shared example] for tone and keep the manual exception below.\n\n"
                 "### Manual exception\n\nNever use an exclamation mark in a formal letter.\n\n")
        legacy = ('---\nname: my-voice\ndescription: Synthetic profile.\n---\n\n# Personal voice\n\n'
                  '## Assistant communication (default)\n\n- Use short status replies.\n\n'
                  + draft + '## Shared evidence\n\n- Use English.\n\n[shared example]: references/drafts.md\n')
        self.profile.write_bytes(legacy.encode())
        return legacy, draft, examples
