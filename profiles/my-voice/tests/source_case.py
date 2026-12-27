from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / 'skills/my-voice-calibrate/scripts'
sys.path.insert(0, str(SCRIPTS))
from voice_sources.common import readonly_db


from voice_sources.cursor import collect_cursor


def write_jsonl(path, records):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(''.join(json.dumps(item) + '\n' for item in records))


def vint(value):
    result = bytearray()
    while value > 127:
        result.append((value & 127) | 128)
        value >>= 7
    result.append(value)
    return bytes(result)


def field(number, value):
    if isinstance(value, int):
        return vint(number << 3) + vint(value)
    if isinstance(value, str):
        value = value.encode()
    return vint(number << 3 | 2) + vint(len(value)) + value


ISOLATED_COLLECT = '''
import json
from pathlib import Path
import runpy
import subprocess
import sys
from unittest.mock import patch

script, source = sys.argv[1:3]
sys.path.insert(0, str(Path(script).parent))
sys.argv = [script, '--local', source, *sys.argv[3:]]

def bb_response(args, **kwargs):
    assert source == 'bb' and args[:2] == ['bb', 'thread'], args
    if args[2] == 'list':
        rows = [] if '--archived' in args else [{'id': 'thread'}]
    elif args[2] == 'messages':
        rows = [] if '--after-seq' in args else [
            {'id': 'fixture', 'seq': 1, 'type': 'client/turn/requested',
             'data': {'requestId': 'fixture', 'source': 'tell', 'initiator': 'user', 'input': 'Fictional message'}},
            {'seq': 2, 'type': 'turn/input/accepted', 'data': {'clientRequestId': 'fixture'}},
        ]
    else:
        raise AssertionError(args)
    return subprocess.CompletedProcess(args, 0, stdout=json.dumps(rows))

with patch('shutil.which', side_effect=lambda name: 'fixture-bb' if name == source == 'bb' else None), \\
        patch('subprocess.run', side_effect=bb_response), \\
        patch('subprocess.Popen', side_effect=AssertionError('Unexpected external execution')):
    runpy.run_path(script, run_name='__main__')
'''


class SourceCase(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='my-voice-sources-')
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.cursor_ide_root = self.home / 'Library/Application Support/Cursor/User/globalStorage'
        guard = patch('voice_sources.cursor.readonly_db', side_effect=self.open_cursor_fixture)
        self.cursor_reader = guard.start()
        self.addCleanup(guard.stop)

    def open_cursor_fixture(self, path):
        self.assertTrue(Path(path).resolve().is_relative_to(self.home.resolve()), 'Cursor tried to open a non-fixture database')
        return readonly_db(path)

    def collect_fixture_cursor(self):
        return collect_cursor(home=self.home, ide_roots=[self.cursor_ide_root])

    def write_isolated_history_fixture(self, source, home):
        text = 'Fictional message'
        if source == 'claude':
            write_jsonl(home / 'claude/projects/project/session.jsonl', [
                {'type': 'user', 'uuid': 'fixture', 'message': {'role': 'user', 'content': text}},
            ])
        elif source == 'codex':
            write_jsonl(home / 'codex/sessions/session.jsonl', [
                {'type': 'session_meta', 'payload': {'id': 'thread', 'source': 'cli'}},
                {'type': 'event_msg', 'payload': {'id': 'fixture', 'type': 'user_message', 'message': text}},
            ])
        elif source == 'cursor':
            self.cursor_ide_database({'thread': {'conversation': [{'type': 1, 'bubbleId': 'fixture', 'text': text}]}},
                                     {}, root=home / 'xdg-config/Cursor/User/globalStorage')
        elif source == 'opencode':
            database = home / 'xdg-data/opencode/opencode.db'
            database.parent.mkdir(parents=True)
            with closing(sqlite3.connect(database)) as connection:
                connection.executescript('CREATE TABLE session_v2(id TEXT,parent_id TEXT,version TEXT,metadata TEXT);'
                                         'CREATE TABLE session_message(id TEXT,session_id TEXT,type TEXT,seq INTEGER,'
                                         'time_created INTEGER,data TEXT);'
                                         "INSERT INTO session_v2 VALUES ('thread', NULL, 'fixture', NULL);")
                connection.execute("INSERT INTO session_message VALUES ('fixture', 'thread', 'user', 1, NULL, ?)",
                                   (json.dumps({'text': text}),))
                connection.commit()

    def cursor_ide_database(self, composers, bubbles, root=None):
        root = root if root is not None else self.cursor_ide_root
        root.mkdir(parents=True)
        with closing(sqlite3.connect(root / 'state.vscdb')) as connection:
            connection.execute('CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY,value TEXT)')
            for identifier, data in composers.items():
                connection.execute('INSERT INTO cursorDiskKV VALUES (?,?)',
                                   ('composerData:' + identifier, json.dumps(data)))
            for identifier, data in bubbles.items():
                connection.execute('INSERT INTO cursorDiskKV VALUES (?,?)',
                                   ('bubbleId:' + identifier, json.dumps(data)))
            connection.commit()
        return root
