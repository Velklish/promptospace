from contextlib import ExitStack
import json
import os
from unittest.mock import patch
from calibration_case import CalibrationCase
from collect import collect
from voice_profile import AUTHOR_TEMPLATE, TEMPLATE, apply, review


class CalibrationTests(CalibrationCase):
    def test_samples_only_cli_works_outside_a_project_and_keeps_language_and_genre(self):
        samples = self.input('samples.json', [
            {'id': 'one', 'text': 'O céu está limpo.', 'language': 'pt-BR', 'genre': 'note'},
            {'id': 'two', 'text': 'Clear skies.', 'language': 'en', 'genre': 'letter'},
            {'id': 'three', 'text': 'Cielo despejado.', 'language': 'es'},
            {'id': 'four', 'text': 'SOURCE ONLY MARKER', 'purpose': 'agent-interaction'},
        ])
        output = self.root / 'corpus.json'
        result = self.cli('collect.py', '--samples', samples, '--all-available', '--language', 'en',
                          '--language', 'pt-br', '--output', output)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn('SOURCE ONLY MARKER', result.stdout + result.stderr)
        self.assertEqual(result.stderr, '')
        source, = json.loads(output.read_text(encoding='utf-8'))['sources']
        self.assertEqual(source['language_counts'], {'en': 1, 'pt-br': 1, 'unknown': 1})
        self.assertEqual(source['genre_counts'], {'note': 1, 'letter': 1, 'unknown': 1})
        self.assertEqual(source['stats']['outside_languages'], 1)
        rows = {row['id']: row for row in source['messages']}
        self.assertEqual(rows['one']['text'], 'O céu está limpo.')
        self.assertEqual(rows['one']['origin']['input_kind'], 'provided-sample')
        self.assertEqual(rows['four']['purpose'], 'agent-interaction')

    def test_local_selection_reads_only_selected_reader_and_filters_period(self):
        record = {'type': 'user', 'userType': 'external', 'sessionId': 'sample',
                  'message': {'role': 'user', 'content': 'Write a short note'}}
        history = self.root / 'projects' / 'sample' / 'session.jsonl'
        history.parent.mkdir(parents=True)
        dates = ['2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', None]
        history.write_text('\n'.join(json.dumps(dict(record, uuid=str(i), timestamp=date))
                                     for i, date in enumerate(dates)), encoding='utf-8')
        with ExitStack() as stack:
            stack.enter_context(patch.dict(os.environ, {'CLAUDE_CONFIG_DIR': str(self.root)}, clear=True))
            excluded = [stack.enter_context(patch(f'voice_sources.{name}.collect_{name}'))
                        for name in ('bb', 'codex', 'cursor', 'opencode')]
            value, code = collect(selected=['claude'], since=dates[0], until=dates[1], languages=['en'])
        for reader in excluded:
            reader.assert_not_called()
        source, = value['sources']
        message, = source['messages']
        self.assertEqual((code, source['status'], message['id']), (3, 'partial', '0'))
        self.assertEqual(source['issues'], {'undated_message_outside_filter': 1})
        self.assertEqual(message['purpose'], 'agent-interaction')
        self.assertIsNone(message['language'])
        self.assertEqual(message['origin']['line'], 1)

    def test_import_retains_partial_provenance_and_unavailable_selection(self):
        report = self.input('external.json', {'schema_version': 1, 'source': 'journal', 'status': 'partial',
                            'reason': 'SOURCE ONLY MARKER', 'messages': [
                                {'id': 'one', 'text': 'Synthetic note.', 'language': 'en', 'purpose': 'authored',
                                 'conversation_id': 'notebook', 'origin': {'line': 4}},
                            ]})
        output = self.root / 'corpus.json'
        result = self.cli('collect.py', '--report', f'journal={report}', '--report', 'missing=missing.json',
                          '--all-available', '--language', 'en', '--output', output)
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertNotIn('SOURCE ONLY MARKER', result.stdout + result.stderr)
        partial, failed = json.loads(output.read_text())['sources']
        self.assertEqual(partial['status'], 'partial')
        self.assertEqual(partial['upstream_reason'], 'SOURCE ONLY MARKER')
        self.assertEqual(partial['messages'][0]['origin'], {'line': 4, 'input_kind': 'imported-report'})
        self.assertEqual((failed['status'], failed['messages']), ('unavailable', []))

    def test_import_retains_ready_reason_only_in_private_output(self):
        marker = 'FICTIONAL COVERAGE NOTE'
        report = self.input('external.json', {'schema_version': 1, 'source': 'journal', 'status': 'ready',
                            'reason': marker, 'messages': [
                                {'id': 'one', 'text': 'Synthetic note.', 'language': 'en',
                                 'conversation_id': 'notebook', 'origin': {'line': 1}},
                            ]})
        output = self.root / 'corpus.json'
        result = self.cli('collect.py', '--report', f'journal={report}', '--all-available', '--language', 'en',
                          '--output', output)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn(marker, result.stdout + result.stderr)
        source, = json.loads(output.read_text())['sources']
        self.assertEqual((source['status'], source.get('upstream_reason')), ('ready', marker))

    def test_empty_sample_selection_is_not_ready_evidence(self):
        value, code = collect(selected=[], samples=self.input('empty.json', []), languages=['en'])
        self.assertEqual(code, 3)
        self.assertEqual(value['sources'][0]['messages'], [])

    def test_invalid_request_does_not_start_readers_or_create_a_corpus(self):
        output = self.root / 'corpus.json'
        result = self.cli('collect.py', '--all-available', '--language', 'en', '--output', output)
        self.assertEqual(result.returncode, 2)
        self.assertIn('select at least one source', result.stderr)
        result = self.cli('collect.py', '--local', 'bb', '--language', 'en', '--output', output,
                          '--since', '2026-01-01T00:00:00Z', '--until', '2026-01-01T00:00:00Z')
        self.assertEqual(result.returncode, 2)
        self.assertNotIn('bb started', result.stderr)
        self.assertFalse(output.exists())

    def test_bad_source_rows_do_not_discard_good_evidence(self):
        path = self.input('samples.json', [None, {'id': 'bad', 'text': 'sample', 'language': {}},
                                          {'id': 'good', 'text': 'sample', 'language': 'en'}])
        value, code = collect(selected=[], samples=path, languages=['en'])
        self.assertEqual(code, 3)
        source, = value['sources']
        self.assertEqual(source['status'], 'partial')
        self.assertEqual(source['issues'], {'invalid_input_message': 2})
        self.assertEqual([row['id'] for row in source['messages']], ['good'])

    def test_first_profile_cli_saves_reviewed_preferences_in_two_files(self):
        raw = self.input('samples.json', [{'id': 'note', 'text': 'SOURCE ONLY MARKER'}])
        edits = self.input('edits.json', {'communication': [
            {'before': 'Form of address: not specified.', 'after': 'Tratamento: use você.'},
            {'before': 'Question grouping: not specified.', 'after': 'Agrupe perguntas sobre a mesma decisão.'},
            {'before': 'Profile languages: not specified.', 'after': 'Idiomas: português.'},
        ], 'author': [
            {'before': 'Draft tone and vocabulary: not specified.', 'after': 'Prefira palavras simples no rascunho.'},
        ]})
        result = self.cli('voice_profile.py', 'review', '--profile', self.profile, '--edits', edits, '--output', self.proposal)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(self.profile.exists() or self.author.exists())
        files = json.loads(self.proposal.read_bytes())['files']
        self.assertIn('+---', files[0]['diff'])
        self.assertIn('use você', files[0]['diff'])
        self.assertIn('palavras simples', files[1]['diff'])
        result = self.cli('voice_profile.py', 'apply', '--profile', self.profile, '--proposal', self.proposal,
                          '--approved', json.loads(result.stdout)['proposal_revision'])
        self.assertEqual(result.returncode, 0, result.stderr)
        text = self.profile.read_text(encoding='utf-8')
        for expected in ('Assistant communication (default)', 'use você', 'Agrupe perguntas', 'Idiomas: português', 'permissions'):
            self.assertIn(expected, text)
        draft = self.author.read_text(encoding='utf-8')
        self.assertIn('palavras simples', draft)
        self.assertNotIn('palavras simples', text)
        self.assertNotIn('use você', draft)
        self.assertEqual([entry['result'].encode() for entry in files],
                         [self.profile.read_bytes(), self.author.read_bytes()])
        self.assertNotIn('SOURCE ONLY MARKER', text)
        self.assertIn('SOURCE ONLY MARKER', raw.read_text())

    def test_manual_edits_during_review_refuse_write_until_reapproved(self):
        original = TEMPLATE.read_bytes() + b'Original preference.\n\nManual note.\n'
        self.profile.write_bytes(original)
        self.author.write_bytes(AUTHOR_TEMPLATE.read_bytes())
        edits = {'communication': [{'before': 'Original preference.', 'after': 'New preference.'}]}
        approved = review(self.profile, edits, self.proposal)
        user_content = original.replace(b'Manual note.', b'Updated manual note.')
        self.profile.write_bytes(user_content)
        with self.assertRaisesRegex(ValueError, 'changed since review'):
            apply(self.profile, self.proposal, approved)
        self.assertEqual(self.profile.read_bytes(), user_content)
        current_proposal = self.root / 'new-proposal.json'
        apply(self.profile, current_proposal, review(self.profile, edits, current_proposal))
        self.assertEqual(self.profile.read_bytes(), user_content.replace(b'Original preference.', b'New preference.'))
