import json
import os
from pathlib import Path
from shutil import copyfile
import subprocess
import sys
from source_case import SourceCase, SCRIPTS, write_jsonl, ISOLATED_COLLECT
from voice_sources.common import Report, timestamp
from voice_sources.claude import collect_claude


class SourceTests(SourceCase):
    def test_each_local_reader_runs_through_collect_without_sibling_modules(self):
        for source in ('claude', 'codex', 'bb', 'cursor', 'opencode'):
            with self.subTest(source=source):
                sandbox = self.home / source
                home = sandbox / 'home'
                package = sandbox / 'voice_sources'
                package.mkdir(parents=True)
                modules = {'__init__.py', 'common.py', f'{source}.py'}
                for name in modules:
                    copyfile(SCRIPTS / 'voice_sources' / name, package / name)
                self.assertEqual(modules, {path.name for path in package.iterdir()})
                script = sandbox / 'collect.py'
                copyfile(SCRIPTS / 'collect.py', script)
                self.write_isolated_history_fixture(source, home)
                env = {key: os.environ[key] for key in ('SYSTEMROOT', 'WINDIR') if key in os.environ}
                env.update(HOME=str(home), USERPROFILE=str(home), PATH=str(home / 'no-executables'), PYTHONUTF8='1',
                           CLAUDE_CONFIG_DIR=str(home / 'claude'), CODEX_HOME=str(home / 'codex'),
                           XDG_CONFIG_HOME=str(home / 'xdg-config'), XDG_DATA_HOME=str(home / 'xdg-data'))
                corpus = sandbox / 'corpus.json'
                result = subprocess.run([sys.executable, '-B', '-c', ISOLATED_COLLECT, str(script), source,
                                         '--all-available', '--language', 'en', '--output', str(corpus)],
                                        cwd=sandbox, env=env, capture_output=True, encoding='utf-8', timeout=15)
                status, code = ('partial', 3) if source == 'codex' else ('ready', 0)
                self.assertEqual(code, result.returncode, result.stderr)
                self.assertEqual([{'source': source, 'status': status, 'messages': 1}],
                                 json.loads(result.stdout)['sources'])
                report, = json.loads(corpus.read_text(encoding='utf-8'))['sources']
                message, = report['messages']
                self.assertEqual((source, 'fixture', 'Fictional message'),
                                 (message['source'], message['id'], message['text']))

    def test_timestamp_and_period_are_utc_and_half_open(self):
        report = Report('test', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z')
        report.add('yes', 's', '2026-01-01T03:00:00.5+03:00', 'Synthetic user prose', {})
        report.add('comma', 's', '2026-01-01T03:00:00,5+03:00', 'Synthetic user prose', {})
        report.add('before', 's', '2025-12-31T23:59:59Z', 'Before', {})
        report.add('end', 's', '2026-01-02T00:00:00Z', 'After', {})
        self.assertEqual(['yes', 'comma'], [m['id'] for m in report.messages])
        self.assertEqual(['2026-01-01T00:00:00.500000Z'] * 2, [m['timestamp'] for m in report.messages])
        self.assertIsNone(timestamp('2026-01-01T12:00:00'))

    def test_duplicates_use_identity_not_text_only(self):
        report = Report('test')
        for identifier in ('a', 'a', 'b'):
            report.add(identifier, 's', None, 'Same short reply', {'timestamp_scope': 'unknown'})
        self.assertEqual(2, len(report.messages))
        self.assertIsNone(report.messages[0]['timestamp'])
        self.assertEqual(1, report.stats['duplicates'])

    def test_codex_mixed_envelopes_do_not_become_author_samples(self):
        fixtures = Path(__file__).parent / 'fixtures'
        report = Report('codex')
        for name in ('mixed-question-reply', 'mixed-browser-context'):
            report.add(name, 'thread', None, (fixtures / (name + '.txt')).read_text(),
                       {'kind': 'interactive_user_candidate'})
        report.add('human', 'thread', None, 'A normal user mentions in-app-browser-context inline', {})
        self.assertEqual(['human'], [message['id'] for message in report.messages])
        self.assertEqual(1, report.stats['excluded_question_reply_envelope'])
        self.assertEqual(1, report.stats['excluded_browser_context_envelope'])

    def test_claude_excludes_tools_sidechains_and_system_origins(self):
        base = {'type': 'user', 'message': {'role': 'user', 'content': 'Synthetic original prose'},
                'sessionId': 'session', 'version': '2.1.286', 'userType': 'external',
                'timestamp': '2026-05-01T10:00:00Z'}
        rows = [dict(base, uuid='human', turnOrigin='human'), dict(base, uuid='meta', isMeta=True),
                dict(base, uuid='peer', turnOrigin='peer'), dict(base, uuid='job', promptSource='system'),
                dict(base, uuid='agent', isSidechain=True),
                dict(base, uuid='tool', message={'role': 'user', 'content': [{'type': 'tool_result', 'content': 'Not prose'}]}),
                dict(base, uuid='wrap', message={'role': 'user', 'content': '# AGENTS.md instructions for a fixture'})]
        path = self.home / '.claude/projects/project/session.jsonl'
        write_jsonl(path, rows)
        report = collect_claude(home=self.home, root=path.parents[1])
        self.assertEqual('ready', report['status'])
        self.assertEqual(['human'], [m['id'] for m in report['messages']])
        self.assertEqual(4, report['stats']['excluded_origin'])

    def test_claude_invalid_json_is_partial_not_silent_success(self):
        path = self.home / 'claude/project/session.jsonl'
        write_jsonl(path, [{'type': 'user', 'uuid': 'u', 'message': {'role': 'user', 'content': 'A human sentence'}}])
        with path.open('a') as stream:
            stream.write('{broken\n')
        report = collect_claude(root=path.parents[1])
        self.assertEqual('partial', report['status'])
        self.assertEqual(1, report['issues']['invalid_jsonl_record'])
