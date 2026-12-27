import hashlib
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import tempfile
from unittest.mock import patch
from source_case import SourceCase, field
from voice_sources.common import Report
from voice_sources.bb import collect_bb
from voice_sources.cursor import collect_cursor, fields
from voice_sources.opencode import collect_opencode
from voice_sources import reconcile_bb_codex


class HistoryTests(SourceCase):
    def test_bb_requires_user_origin_and_acceptance_across_pages(self):
        calls = []
        def runner(args):
            calls.append(args)
            if args[2] == 'list':
                return [] if '--archived' in args else [{'id': 't'}]
            if '--after-seq' not in args:
                events = []
                for number, (initiator, sender) in enumerate([('user', None), ('system', None), ('user', 'other'), ('user', None)], 1):
                    events.append({'id': str(number), 'seq': number, 'createdAt': '2026-01-01T00:00:00Z',
                        'type': 'client/turn/requested', 'data': {'requestId': str(number), 'source': 'tell',
                        'initiator': initiator, 'senderThreadId': sender, 'systemMessageKind': 'unlabeled',
                        'input': [{'type': 'text', 'text': 'Synthetic request'}]}})
                return events
            if args[-1] == '4':
                return [{'seq': 4 + number, 'type': 'turn/input/accepted', 'data': {'clientRequestId': str(number)}}
                        for number in (1, 2, 3)]
            return []
        report = collect_bb(runner=runner)
        self.assertEqual('ready', report['status'])
        self.assertEqual(['1'], [m['id'] for m in report['messages']])
        self.assertEqual(2, report['stats']['excluded_origin'])
        self.assertEqual(1, report['stats']['unaccepted_requests'])
        self.assertTrue(any('--archived' in call for call in calls))

    def test_bb_retains_provider_identity_from_accepted_and_completed_events(self):
        def runner(args):
            if args[2] == 'list':
                return [] if '--archived' in args else [{'id': 'bb-thread', 'providerId': 'codex'}]
            if '--after-seq' in args:
                if args[-1] == '2':
                    return [{'id': 'done', 'seq': 3, 'type': 'turn/completed',
                             'scope': {'turnId': 'bb-turn'}, 'data': {'providerCheckpointId': 'codex-turn'}}]
                return []
            return [
                {'id': 'request-event', 'seq': 1, 'type': 'client/turn/requested',
                 'createdAt': '2026-01-01T00:00:00Z', 'data': {'requestId': 'request', 'initiator': 'user',
                 'source': 'tell', 'input': [{'type': 'text', 'text': 'Human message'}]}},
                {'id': 'accepted-event', 'seq': 2, 'type': 'turn/input/accepted',
                 'scope': {'turnId': 'bb-turn'}, 'data': {'clientRequestId': 'request', 'providerThreadId': 'codex-thread'}}]
        report = collect_bb(runner=runner)
        origin = report['messages'][0]['origin']
        self.assertEqual('codex', origin['provider_id'])
        self.assertEqual('codex-thread', origin['provider_thread_id'])
        self.assertEqual('codex-turn', origin['provider_turn_id'])

    def overlap_reports(self, bb_specs, codex_specs):
        reports = [Report('bb'), Report('codex')]
        for report, specs in zip(reports, (bb_specs, codex_specs)):
            report.found = True
            for identifier, conversation, text, origin in specs:
                report.add(identifier, conversation, '2026-01-01T00:00:00Z', text, origin)
        return [report.result() for report in reports]

    def test_bb_codex_exact_identity_dedup_preserves_real_repeated_text(self):
        identity = {'provider_id': 'codex', 'provider_thread_id': 'provider-thread', 'provider_turn_id': 'turn'}
        reports = self.overlap_reports([
            ('request1', 'bb-thread', 'Yes', identity), ('request2', 'bb-thread', 'Yes', identity)], [
            ('native1', 'provider-thread', 'Yes', {'turn_id': 'turn'}),
            ('native2', 'provider-thread', 'Yes', {'turn_id': 'turn', 'client_id': 'request2'}),
            ('another-turn', 'provider-thread', 'Yes', {'turn_id': 'another'}),
            ('another-thread', 'other-thread', 'Yes', {'turn_id': 'turn'})])
        reconcile_bb_codex(reports)
        self.assertEqual(2, len(reports[0]['messages']))
        self.assertEqual(['another-thread', 'another-turn'], sorted(m['id'] for m in reports[1]['messages']))
        self.assertEqual(2, reports[1]['stats']['bb_duplicates'])
        self.assertEqual('ready', reports[1]['status'])

    def test_bb_codex_missing_checkpoint_marks_only_possible_codex_overlap(self):
        reports = self.overlap_reports([
            ('request', 'bb-thread', 'Same text', {'provider_id': 'codex', 'provider_thread_id': 'provider-thread'}),
            ('claude', 'bb-thread2', 'Other provider', {'provider_id': 'claude-code', 'provider_thread_id': 'provider-thread'})], [
            ('native', 'provider-thread', 'Same text', {'turn_id': 'turn'}),
            ('other', 'provider-thread', 'Other provider', {'turn_id': 'turn'})])
        reconcile_bb_codex(reports)
        self.assertEqual(2, len(reports[1]['messages']))
        self.assertEqual('partial', reports[1]['status'])
        self.assertEqual(1, reports[1]['issues']['bb_overlap_unresolved'])
        self.assertEqual(0, reports[1]['stats']['bb_duplicates'])

    def test_bb_codex_one_request_does_not_consume_two_native_messages(self):
        identity = {'provider_id': 'codex', 'provider_thread_id': 'provider-thread', 'provider_turn_id': 'turn'}
        reports = self.overlap_reports([('request', 'bb-thread', 'Repeat', identity)], [
            ('native1', 'provider-thread', 'Repeat', {'turn_id': 'turn', 'client_id': 'request'}),
            ('native2', 'provider-thread', 'Repeat', {'turn_id': 'turn'})])
        reconcile_bb_codex(reports)
        self.assertEqual(['native2'], [m['id'] for m in reports[1]['messages']])
        self.assertEqual(1, reports[1]['stats']['bb_duplicates'])
        self.assertEqual('partial', reports[1]['status'])

    def test_bb_codex_same_client_id_with_different_text_remains_unresolved(self):
        identity = {'provider_id': 'codex', 'provider_thread_id': 'provider-thread', 'provider_turn_id': 'turn'}
        reports = self.overlap_reports([('request', 'bb-thread', 'Original message', identity)], [
            ('native', 'provider-thread', 'Provider-transformed message', {'turn_id': 'turn', 'client_id': 'request'})])
        reconcile_bb_codex(reports)
        self.assertEqual(1, len(reports[1]['messages']))
        self.assertEqual('partial', reports[1]['status'])
        self.assertEqual(1, reports[1]['issues']['bb_overlap_unresolved'])

    def cursor_database(self, users, metadata=None, extra_unreachable=False):
        path = self.home / '.cursor/chats/project/chat/store.db'
        path.parent.mkdir(parents=True)
        con = sqlite3.connect(path)
        con.execute('CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB)')
        con.execute('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)')
        def put(data):
            digest = hashlib.sha256(data).digest()
            con.execute('INSERT OR IGNORE INTO blobs VALUES (?,?)', (digest.hex(), data))
            return digest
        root = b''
        for user in users:
            if isinstance(user, tuple):
                content, user = user
                user += field(18, put(content))
            user_ref = put(user)
            turn_ref = put(field(1, field(1, user_ref)))
            root += field(8, turn_ref)
        if extra_unreachable:
            put(json.dumps({'role': 'user', 'content': 'Stale unrelated blob'}).encode())
        root_ref = put(root)
        meta = {'agentId': 'chat', 'latestRootBlobId': root_ref.hex(), 'createdAt': 1767225600000}
        meta.update(metadata or {})
        con.execute('INSERT INTO meta VALUES (?,?)', ('0', json.dumps(meta).encode().hex()))
        con.commit()
        con.close()
        return path

    def test_cursor_traverses_current_root_and_excludes_simulated_agent_messages(self):
        ordinary = field(1, 'Ordinary user paragraph') + field(2, 'human') + field(25, 1767225600000)
        simulated = field(1, 'Generated content') + field(2, 'simulation') + field(5, 1)
        agent = field(1, 'Worker instruction') + field(2, 'agent') + field(27, 'worker')
        plan = field(1, 'Generated plan execution') + field(2, 'plan') + field(14, b'')
        self.cursor_database([ordinary, simulated, agent, plan], extra_unreachable=True)
        report = self.collect_fixture_cursor()
        self.assertEqual('ready', report['status'])
        self.assertEqual(['human'], [m['id'] for m in report['messages']])
        self.assertEqual('2026-01-01T00:00:00.000000Z', report['messages'][0]['timestamp'])
        self.assertEqual(3, report['stats']['excluded_origin'])

    def test_cursor_text_blob_is_utf8_and_missing_date_stays_unknown(self):
        self.cursor_database([(b'Synthetic long text', field(2, 'user'))])
        report = self.collect_fixture_cursor()
        self.assertEqual('Synthetic long text', report['messages'][0]['text'])
        self.assertIsNone(report['messages'][0]['timestamp'])
        self.assertEqual('unknown', report['messages'][0]['origin']['timestamp_scope'])
        self.assertIsNotNone(report['messages'][0]['origin']['conversation_created_at'])

    def test_cursor_skips_subagent_conversation(self):
        self.cursor_database([field(1, 'Delegated task')], {'subagentInfo': {'parentAgentId': 'parent'}})
        report = self.collect_fixture_cursor()
        self.assertEqual([], report['messages'])
        self.assertEqual(1, report['stats']['excluded_threads'])

    def test_cursor_truncated_blob_is_unsupported(self):
        with self.assertRaisesRegex(ValueError, 'Truncated'):
            fields(b'\x0a\x05a')
        self.cursor_database([b'\x0a\x05a'])
        report = self.collect_fixture_cursor()
        self.assertEqual('unsupported', report['status'])
        self.assertEqual([], report['messages'])

    def test_cursor_fixture_selection_ignores_existing_database_from_environment(self):
        external = tempfile.TemporaryDirectory(prefix='my-voice-decoy-')
        self.addCleanup(external.cleanup)
        decoy = Path(external.name) / 'Cursor/User/globalStorage'
        self.cursor_ide_database({}, {}, root=decoy)
        self.assertTrue((decoy / 'state.vscdb').is_file())
        self.cursor_ide_database({}, {})
        with patch.dict(os.environ, {'VSCODE_APPDATA': external.name}, clear=True):
            report = self.collect_fixture_cursor()
        self.cursor_reader.assert_called_once_with((self.cursor_ide_root / 'state.vscdb').resolve())
        self.assertEqual('ready', report['status'])

    def test_cursor_ide_discovery_uses_only_synthetic_environment_in_this_test(self):
        env_roots = {key: self.home / key.lower() for key in (
            'XDG_CONFIG_HOME', 'APPDATA', 'VSCODE_PORTABLE', 'VSCODE_APPDATA')}
        suffixes = ('Cursor/User/globalStorage', 'Cursor/User/globalStorage',
                    'user-data/User/globalStorage', 'Cursor/User/globalStorage')
        ide_roots = [self.cursor_ide_root, *(root / suffix for root, suffix in zip(env_roots.values(), suffixes))]
        for root in ide_roots:
            self.cursor_ide_database({}, {}, root=root)
        fixture_env = {key: str(root) for key, root in env_roots.items()}
        with patch.dict(os.environ, fixture_env, clear=True):
            report = collect_cursor(home=self.home)
        self.assertEqual([((root / 'state.vscdb').resolve(),) for root in ide_roots],
                         [call.args for call in self.cursor_reader.call_args_list])
        self.assertEqual('ready', report['status'])

    def test_cursor_ide_uses_referenced_human_bubbles_and_never_drafts(self):
        headers = [{'bubbleId': identifier, 'type': typ} for identifier, typ in (
            ('u', 1), ('assistant', 2), ('simulation', 1), ('hidden', 1), ('plan', 1), ('agent', 1))]
        composer = {'_v': 2, 'composerId': 'root', 'fullConversationHeadersOnly': headers,
                    'text': 'This draft must never be treated as sent text'}
        body = {'type': 1, 'text': 'Human authored fixture', 'createdAt': '2026-04-01T09:00:00Z'}
        self.cursor_ide_database({'root': composer,
            'child': dict(composer, composerId='child', subagentInfo={'parentAgentId': 'root'})}, {
            'root:u': body, 'root:assistant': {'type': 2, 'text': 'Assistant'},
            'root:simulation': dict(body, isSimulatedMsg=True), 'root:hidden': dict(body, skipRendering=True),
            'root:plan': dict(body, isPlanExecution=True), 'root:agent': dict(body, sentByAgentId='worker'),
            'root:unreachable': dict(body, text='Detached stale bubble')})
        report = self.collect_fixture_cursor()
        self.assertEqual('ready', report['status'])
        self.assertEqual(['u'], [m['id'] for m in report['messages']])
        self.assertEqual('cursor_ide_human_bubble', report['messages'][0]['origin']['kind'])
        self.assertEqual('2026-04-01T09:00:00.000000Z', report['messages'][0]['timestamp'])
        self.assertEqual(4, report['stats']['excluded_origin'])

    def test_cursor_ide_missing_bubble_is_partial(self):
        composer = {'_v': 2, 'composerId': 'root', 'fullConversationHeadersOnly': [
            {'bubbleId': 'u', 'type': 1}, {'bubbleId': 'missing', 'type': 1}]}
        self.cursor_ide_database({'root': composer}, {'root:u': {'type': 1, 'text': 'Readable message'}})
        report = self.collect_fixture_cursor()
        self.assertEqual('partial', report['status'])
        self.assertEqual(1, report['issues']['missing_ide_bubble'])
        self.assertEqual(1, len(report['messages']))

    def test_cursor_ide_unknown_root_format_is_unsupported(self):
        self.cursor_ide_database({'future': {'_v': 'unknown', 'fullConversationHeadersOnly': []}}, {})
        report = self.collect_fixture_cursor()
        self.assertEqual('unsupported', report['status'])
        self.assertEqual([], report['messages'])

    def test_cursor_ide_legacy_inline_preserves_unknown_dates(self):
        self.cursor_ide_database({'old': {'_v': 1, 'conversation': [
            {'type': 1, 'bubbleId': 'old-user', 'text': 'An older message'},
            {'type': 2, 'bubbleId': 'old-agent', 'text': 'An assistant response'}]}}, {})
        report = self.collect_fixture_cursor()
        self.assertEqual('ready', report['status'])
        self.assertEqual(['old-user'], [m['id'] for m in report['messages']])
        self.assertIsNone(report['messages'][0]['timestamp'])
        self.assertEqual('unknown', report['messages'][0]['origin']['timestamp_scope'])

    def test_opencode_v2_excludes_synthetic_and_child_sessions(self):
        root = self.home / '.local/share/opencode'
        root.mkdir(parents=True)
        con = sqlite3.connect(root / 'opencode.db')
        con.executescript('CREATE TABLE session_v2(id TEXT,parent_id TEXT,version TEXT,metadata TEXT);'
                          'CREATE TABLE session_message(id TEXT,session_id TEXT,type TEXT,seq INTEGER,time_created INTEGER,data TEXT);')
        con.executemany('INSERT INTO session_v2 VALUES (?,?,?,?)', [('root', None, '2.0.20', None), ('child', 'root', '2.0.20', None)])
        for num, (typ, session) in enumerate([('user', 'root'), ('synthetic', 'root'), ('user', 'child')]):
            con.execute('INSERT INTO session_message VALUES (?,?,?,?,?,?)',
                        (str(num), session, typ, num, 1767225600000, json.dumps({'text': 'A synthetic fixture paragraph'})))
        con.commit()
        con.close()
        before = (root / 'opencode.db').read_bytes()
        report = collect_opencode(root=root)
        self.assertEqual('ready', report['status'])
        self.assertEqual(['0'], [m['id'] for m in report['messages']])
        self.assertEqual(before, (root / 'opencode.db').read_bytes())
        self.assertEqual(1, report['stats']['excluded_origin'])

    def test_unknown_opencode_database_is_not_empty_success(self):
        root = self.home / 'opencode'
        root.mkdir()
        sqlite3.connect(root / 'opencode.db').close()
        report = collect_opencode(root=root)
        self.assertEqual('unsupported', report['status'])
        self.assertEqual([], report['messages'])

    def test_database_permission_denial_is_reported_without_copy_or_retry(self):
        self.cursor_database([field(1, 'Synthetic data')])
        with patch('voice_sources.cursor.readonly_db', side_effect=sqlite3.OperationalError('permission denied')) as reader:
            report = self.collect_fixture_cursor()
        self.assertEqual('unavailable', report['status'])
        self.assertEqual(1, reader.call_count)
        self.assertEqual([], report['messages'])
