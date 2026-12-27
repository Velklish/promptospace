from source_case import SourceCase, write_jsonl
from voice_sources.codex import ReadOnlyAppServer, collect_codex, pages


class CodexTests(SourceCase):
    def test_codex_legacy_uses_event_messages_and_skips_subagents(self):
        root = self.home / '.codex'
        meta = {'type': 'session_meta', 'payload': {'id': 'root', 'source': 'cli', 'cli_version': '0.156.1'}}
        event = {'type': 'event_msg', 'timestamp': '2026-04-05T12:00:00Z',
                 'payload': {'type': 'user_message', 'message': 'Original user sentence'}}
        duplicate = {'type': 'response_item', 'timestamp': event['timestamp'],
                     'payload': {'role': 'user', 'content': [{'type': 'input_text', 'text': 'Original user sentence'}]}}
        write_jsonl(root / 'sessions/root.jsonl', [meta, event, duplicate])
        write_jsonl(root / 'sessions/child.jsonl', [dict(meta, payload={'source': {'subagent': {}}, 'id': 'child'}), event])
        def failing(_):
            raise OSError('Unavailable runtime')
        report = collect_codex(roots=[root], rpc_factory=failing)
        self.assertEqual(1, len(report['messages']))
        self.assertEqual('partial', report['status'])
        self.assertEqual(1, report['stats']['excluded_threads'])

    def test_codex_custom_originator_exclusion_covers_api_and_fallback(self):
        root = self.home / '.codex'
        for name, originator in [('from-file', 'automation-console:v1'), ('human', 'interactive')]:
            write_jsonl(root / 'sessions' / f'{name}.jsonl', [
                {'type': 'session_meta', 'payload': {'id': name, 'source': 'cli', 'originator': originator}},
                {'type': 'event_msg', 'payload': {'type': 'user_message', 'message': f'Fixture from {name}'}},
            ])

        class Client:
            def __init__(self):
                self.read_threads = []

            def call(self, method, params):
                if method == 'thread/list':
                    return {'data': [] if params['archived'] else [
                        {'id': 'from-api', 'source': 'appServer', 'originator': 'AUTOMATION-CONSOLE:v2'},
                        {'id': 'scheduled', 'source': 'cli', 'threadSource': 'scheduled automation'}]}
                if method == 'thread/turns/list':
                    self.read_threads.append(params['threadId'])
                    return {'data': [{'id': 'turn', 'items': [{'id': 'message', 'type': 'userMessage',
                                                              'content': 'Fixture from API'}]}]}
                raise AssertionError(method)

            def close(self):
                pass

        for markers, expected_ids, read_threads, excluded in (
            ((), {'from-api', 'from-file', 'human'}, ['from-api'], 1),
            (('automation-console',), {'human'}, [], 3),
        ):
            with self.subTest(markers=markers):
                client = Client()
                report = collect_codex(roots=[root], rpc_factory=lambda _: client, excluded_originators=markers)
                self.assertEqual('ready', report['status'])
                self.assertEqual(expected_ids, {message['conversation_id'] for message in report['messages']})
                self.assertEqual(read_threads, client.read_threads)
                self.assertEqual(excluded, report['stats']['excluded_threads'])

    def test_codex_paginated_rollout_requires_complete_retained_source(self):
        root = self.home / '.codex'
        meta = {'type': 'session_meta', 'payload': {'id': 'root', 'source': 'vscode',
                'history_mode': 'paginated', 'cli_version': '0.162.1'}}
        user = {'type': 'response_item', 'metadata': {'retained_source': {'complete': True, 'id': {'message_id': 'm'}}},
                'payload': {'role': 'user', 'content': [{'type': 'input_text', 'text': 'Actual local text'}],
                            'internal_chat_message_metadata_passthrough': {'create_time': '2026-01-01T00:00:00Z'}}}
        inherited = dict(user, metadata={'inherited_user_message': True, 'retained_source': {'complete': True}})
        incomplete = dict(user, metadata={'retained_source': {'complete': False}})
        write_jsonl(root / 'sessions/root.jsonl', [meta, user, inherited, incomplete])
        def failing(_):
            raise OSError('Unavailable runtime')
        report = collect_codex(roots=[root], rpc_factory=failing)
        self.assertEqual(['m'], [m['id'] for m in report['messages']])
        self.assertIn('paginated_rollout_is_not_complete_history', report['issues'])

    def test_codex_pages_turns_items_and_archives_without_starting_turns(self):
        root = self.home / '.codex'
        root.mkdir()
        class Client:
            closed = False
            calls = []
            def call(self, method, params):
                self.calls.append((method, params))
                if method == 'thread/list':
                    if params.get('archived'):
                        return {'data': [], 'nextCursor': None}
                    if params.get('cursor'):
                        return {'data': [{'id': 'child', 'source': {'subAgent': {}}, 'parentThreadId': 't'}]}
                    return {'data': [{'id': 't', 'source': 'cli', 'cliVersion': '0.162.1'}], 'nextCursor': 'threads2'}
                if method == 'thread/turns/list':
                    return {'data': [{'id': 'turn', 'startedAt': 1767225600, 'itemsView': 'summary', 'items': []}]}
                if method == 'thread/items/list':
                    if params.get('cursor'):
                        return {'data': [{'item': {'id': 'a', 'type': 'agentMessage', 'text': 'Not human'}}]}
                    return {'data': [{'item': {'id': 'u', 'type': 'userMessage', 'clientId': 'request',
                            'content': [{'type': 'text', 'text': 'Synthetic user text'}]}}], 'nextCursor': 'items2'}
                raise AssertionError(method)
            def close(self):
                self.closed = True
        client = Client()
        report = collect_codex(roots=[root], rpc_factory=lambda _: client)
        self.assertEqual('ready', report['status'])
        self.assertEqual(1, len(report['messages']))
        self.assertEqual('turn_started', report['messages'][0]['origin']['timestamp_scope'])
        self.assertEqual('2026-01-01T00:00:00.000000Z', report['messages'][0]['timestamp'])
        self.assertTrue(client.closed)
        self.assertTrue(all(method in ReadOnlyAppServer.METHODS for method, _ in client.calls))
        self.assertTrue(any(params.get('cursor') == 'items2' for _, params in client.calls))

    def test_codex_cursor_loop_is_rejected(self):
        class Client:
            def call(self, *_):
                return {'data': [], 'nextCursor': 'same'}
        with self.assertRaisesRegex(ValueError, 'did not advance'):
            list(pages(Client(), 'thread/list', {}))

    def test_codex_includes_unindexed_legacy_rollout_after_reading_state_database(self):
        root = self.home / '.codex'
        write_jsonl(root / 'archived_sessions/old.jsonl', [
            {'type': 'session_meta', 'payload': {'id': 'old', 'source': 'cli', 'cli_version': '0.156.1'}},
            {'type': 'event_msg', 'timestamp': '2026-01-01T00:00:00Z',
             'payload': {'type': 'user_message', 'message': 'A historical user message'}}])
        class Client:
            def call(self, *_):
                return {'data': []}
            def close(self):
                pass
        report = collect_codex(roots=[root], rpc_factory=lambda _: Client())
        self.assertEqual('ready', report['status'])
        self.assertEqual(['old'], [message['conversation_id'] for message in report['messages']])

    def test_codex_recovers_unlisted_paginated_thread_through_read_api(self):
        root = self.home / '.codex'
        write_jsonl(root / 'sessions/unlisted.jsonl', [
            {'type': 'session_meta', 'payload': {'id': 'unlisted', 'source': 'vscode',
                                               'history_mode': 'paginated'}},
            {'type': 'event_msg', 'payload': {'type': 'user_message', 'message': 'Only the retained portion'}}])

        class Client:
            def call(self, method, params):
                if method == 'thread/list':
                    return {'data': []}
                if params.get('cursor'):
                    return {'data': [{'id': 'older', 'startedAt': 1767225600, 'items': [
                        {'type': 'userMessage', 'id': 'older-user', 'content': 'Older API text'}]}]}
                return {'data': [{'id': 'current', 'startedAt': 1767225600, 'items': [
                    {'type': 'userMessage', 'id': 'current-user', 'content': 'Only the retained portion'}]}],
                    'nextCursor': 'older-page'}
            def close(self):
                pass

        report = collect_codex(roots=[root], rpc_factory=lambda _: Client())
        self.assertEqual('ready', report['status'])
        self.assertEqual(['current-user', 'older-user'], [message['id'] for message in report['messages']])
        self.assertEqual(1, report['stats']['unlisted_paginated_threads_recovered'])

    def test_codex_empty_api_does_not_certify_unlisted_paginated_rollout(self):
        root = self.home / '.codex'
        write_jsonl(root / 'sessions/unlisted.jsonl', [
            {'type': 'session_meta', 'payload': {'id': 'unlisted', 'source': 'vscode',
                                               'history_mode': 'paginated'}},
            {'type': 'event_msg', 'payload': {'type': 'user_message', 'message': 'Retained portion'}}])

        class Client:
            def call(self, *_):
                return {'data': []}
            def close(self):
                pass

        report = collect_codex(roots=[root], rpc_factory=lambda _: Client())
        self.assertEqual('partial', report['status'])
        self.assertEqual(['Retained portion'], [message['text'] for message in report['messages']])
        self.assertEqual(1, report['issues']['paginated_rollout_is_not_complete_history'])

    def test_codex_recovered_thread_is_not_duplicated_when_server_close_fails(self):
        root = self.home / '.codex'
        write_jsonl(root / 'sessions/unlisted.jsonl', [
            {'type': 'session_meta', 'payload': {'id': 'unlisted', 'source': 'vscode',
                                               'history_mode': 'paginated'}},
            {'type': 'event_msg', 'payload': {'type': 'user_message', 'message': 'Retained portion'}}])

        class Client:
            def call(self, method, params):
                if method == 'thread/list':
                    return {'data': []}
                return {'data': [{'id': 'turn', 'items': [
                    {'type': 'userMessage', 'id': 'api-id', 'content': 'Retained portion'}]}]}
            def close(self):
                raise RuntimeError('Synthetic failure on close')

        report = collect_codex(roots=[root], rpc_factory=lambda _: Client())
        self.assertEqual(['api-id'], [message['id'] for message in report['messages']])

    def test_codex_unlisted_recovery_page_failure_preserves_api_messages_once(self):
        root = self.home / '.codex'
        write_jsonl(root / 'sessions/unlisted.jsonl', [
            {'type': 'session_meta', 'payload': {'id': 'unlisted', 'source': 'vscode',
                                               'history_mode': 'paginated'}},
            {'type': 'event_msg', 'payload': {'type': 'user_message', 'message': 'Retained portion'}}])

        class Client:
            def call(self, method, params):
                if method == 'thread/list':
                    return {'data': []}
                if params.get('cursor'):
                    raise RuntimeError('Synthetic page failure')
                return {'data': [{'id': 'turn', 'items': [
                    {'type': 'userMessage', 'id': 'api-id', 'content': 'Retained portion'},
                    {'type': 'userMessage', 'id': 'api-only', 'content': 'API only portion'}]}],
                    'nextCursor': 'next'}
            def close(self):
                pass

        report = collect_codex(roots=[root], rpc_factory=lambda _: Client())
        self.assertEqual('partial', report['status'])
        self.assertEqual(['api-id', 'api-only'], [message['id'] for message in report['messages']])
        self.assertEqual(1, report['issues']['unlisted_paginated_thread_read_failed'])

    def test_codex_failed_thread_does_not_block_next_thread(self):
        root = self.home / '.codex'
        root.mkdir()

        class Client:
            def call(self, method, params):
                if method == 'thread/list':
                    return {'data': [] if params['archived'] else [
                        {'id': 'failed', 'source': 'cli'}, {'id': 'good', 'source': 'cli'}]}
                if params['threadId'] == 'failed':
                    raise RuntimeError('Synthetic first thread failure')
                return {'data': [{'id': 'turn', 'items': [
                    {'type': 'userMessage', 'id': 'saved', 'content': 'Second thread text'}]}]}
            def close(self):
                pass

        report = collect_codex(roots=[root], rpc_factory=lambda _: Client())
        self.assertEqual('partial', report['status'])
        self.assertEqual(['saved'], [message['id'] for message in report['messages']])
        self.assertEqual(1, report['issues']['app_server_thread_read_failed'])

    def test_codex_fallback_preserves_api_only_messages_without_readding_rollouts(self):
        root = self.home / '.codex'
        for identifier, text in [('read', 'Original user message'), ('failed', 'Recovered from local history')]:
            write_jsonl(root / f'sessions/{identifier}.jsonl', [
                {'type': 'session_meta', 'payload': {'id': identifier, 'source': 'cli'}},
                {'type': 'event_msg', 'timestamp': '2026-01-01T00:00:00Z',
                 'payload': {'type': 'user_message', 'message': text}}])
        class Client:
            def call(self, method, params):
                if method == 'thread/list':
                    return {'data': [{'id': 'read', 'source': 'cli'}, {'id': 'failed', 'source': 'cli'}]}
                if params['threadId'] == 'failed':
                    raise RuntimeError('Synthetic failure after one successful thread')
                return {'data': [{'id': 'turn', 'startedAt': 1767225600, 'items': [
                    {'id': 'api-id', 'type': 'userMessage', 'content': [{'type': 'text', 'text': 'Original user message'}]},
                    {'id': 'api-only', 'type': 'userMessage', 'content': [{'type': 'text', 'text': 'Stored only by API'}]}]}]}
            def close(self):
                pass
        report = collect_codex(roots=[root], rpc_factory=lambda _: Client())
        self.assertEqual('partial', report['status'])
        self.assertEqual(['Original user message', 'Recovered from local history', 'Stored only by API'],
                         sorted(message['text'] for message in report['messages']))

    def test_codex_turn_page_failure_keeps_partial_thread_once(self):
        root = self.home / '.codex'
        write_jsonl(root / 'sessions/thread.jsonl', [
            {'type': 'session_meta', 'payload': {'id': 'thread', 'source': 'cli'}},
            {'type': 'event_msg', 'timestamp': '2026-01-01T00:00:00Z',
             'payload': {'type': 'user_message', 'message': 'First visible message'}}])
        class Client:
            def call(self, method, params):
                if method == 'thread/list':
                    return {'data': [{'id': 'thread', 'source': 'cli'}]}
                if params.get('cursor'):
                    raise RuntimeError('Synthetic second page failure')
                return {'data': [{'id': 'turn', 'startedAt': 1767225600, 'items': [
                    {'id': 'api-id', 'type': 'userMessage', 'content': [{'type': 'text', 'text': 'First visible message'}]},
                    {'id': 'api-only', 'type': 'userMessage', 'content': [{'type': 'text', 'text': 'API only message'}]}]}],
                    'nextCursor': 'second-page'}
            def close(self):
                pass
        report = collect_codex(roots=[root], rpc_factory=lambda _: Client())
        self.assertEqual('partial', report['status'])
        self.assertEqual(['api-id', 'api-only'], sorted(message['id'] for message in report['messages']))
