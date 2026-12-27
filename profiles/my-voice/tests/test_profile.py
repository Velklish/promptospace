from hashlib import sha256
import json
import os
from unittest.mock import patch
from calibration_case import CalibrationCase, ROOT, SKILL
from collect import collect
from voice_profile import AUTHOR_RULE, AUTHOR_TEMPLATE, LEGACY_HEADING, TEMPLATE, apply, review


class ProfileTests(CalibrationCase):
    def test_new_or_edited_author_file_blocks_the_entire_stale_proposal(self):
        legacy, _, _ = self.legacy_profile()
        approved = review(self.profile, {}, self.proposal)
        self.author.write_bytes(b'Manual author file created after review.\n')
        with self.assertRaisesRegex(ValueError, 'AUTHOR-VOICE.md changed since review'):
            apply(self.profile, self.proposal, approved)
        self.assertEqual(self.profile.read_bytes(), legacy.encode())
        self.assertEqual(self.author.read_bytes(), b'Manual author file created after review.\n')
        self.author.unlink()
        apply(self.profile, self.proposal, approved)
        default = self.profile.read_bytes()
        update = self.root / 'update.json'
        approved = review(self.profile, {'communication': [
            {'before': 'Use short status replies.', 'after': 'Use detailed status replies.'},
        ]}, update)
        self.author.write_bytes(self.author.read_bytes() + b'\nManual author note.\n')
        with self.assertRaisesRegex(ValueError, 'AUTHOR-VOICE.md changed since review'):
            apply(self.profile, update, approved)
        self.assertEqual(self.profile.read_bytes(), default)
        self.assertTrue(self.author.read_bytes().endswith(b'Manual author note.\n'))

    def test_fenced_definitions_do_not_shadow_real_definition_bytes_during_migration(self):
        legacy, _, _ = self.legacy_profile()
        real = b'  [ShArEd Example]: <references/drafts.md>  \r\n    "Confirmed title"  \r\n'
        fake_source = b'````markdown\r\n```\r\n[shared example]: wrong-source.md\r\n````\r\n'
        fake_author = b'~~~markdown\r\n[shared example]: wrong-author.md\r\n~~~\r\n'
        text = legacy.replace('\n', '\r\n').encode().replace(
            b'### Manual exception', fake_author + b'\r\n### Manual exception').replace(
            b'[shared example]: references/drafts.md\r\n', fake_source + b'\r\n' + real)
        self.profile.write_bytes(text)
        revision = review(self.profile, {}, self.proposal)
        apply(self.profile, self.proposal, revision)
        self.assertIn(fake_source + b'\r\n' + real, self.profile.read_bytes())
        author = self.author.read_bytes()
        self.assertIn(fake_author, author)
        self.assertNotIn(b'wrong-source.md', author)
        self.assertTrue(author.endswith(real))

    def test_adjacent_indented_definitions_are_copied_individually_with_their_titles(self):
        default = b'# Personal voice\r\n\r\nReply briefly.\r\n\r\n'
        draft = (f'## {LEGACY_HEADING}\r\n\r\n'
                 'Read [needed] and [also needed].\r\n\r\n').encode()
        first = b'   [needed]: <references/a.md>  \r\n    "Exact title"  \r\n'
        second = b' [also needed]: references/b.md\r\n'
        evidence = (b'## Shared evidence\r\n\r\n'
                    b'```markdown\r\n[needed]: wrong-fenced-target.md\r\n```\r\n\r\n'
                    b'[unneeded one]: references/private-a.md\r\n' + first +
                    b'  [unneeded two]: references/private-b.md\r\n' + second)
        self.profile.write_bytes(default + draft + evidence)
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal))

        pointer = (b"For drafts or revisions in the user's voice only, load `AUTHOR-VOICE.md` beside this file. "
                   b'Do not load it for ordinary replies.\r\n\r\n')
        author_intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].replace('\n', '\r\n').encode()
        self.assertEqual(self.profile.read_bytes(), default + pointer + evidence)
        self.assertEqual(self.author.read_bytes(), author_intro + draft + b'\r\n\r\n' + first + second)

    def test_unindented_reference_destinations_keep_exact_bytes_without_consuming_neighbors(self):
        default = b'# Personal voice\r\n\r\nReply briefly.\r\n\r\n'
        draft = (f'## {LEGACY_HEADING}\r\n\r\n'
                 'Read [guide] and [ordinary]. Do not copy [missing] or [blocked].\r\n\r\n').encode()
        angle = b'[guide]:  \r\n<references/author guide.md>  \r\n"Exact title"  \r\n'
        ordinary = b'[ordinary]:\r\nreferences/drafts(v2).md\t\'Other title\' \r\n'
        evidence = (b'## Shared evidence\r\n\r\n'
                    b'~~~markdown\r\n[guide]:\r\nwrong-fenced-target.md\r\n~~~\r\n\r\n'
                    + angle + b'   [private]: references/private.md\r\n' + ordinary
                    + b'> "Keep this block in the default profile."\r\n\r\n'
                    b'[missing]:\r\n [next]: references/next.md\r\n\r\n'
                    b'[blocked]:\r\n> "This block is not a destination."\r\n')
        self.profile.write_bytes(default + draft + evidence)
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal))

        pointer = (b"For drafts or revisions in the user's voice only, load `AUTHOR-VOICE.md` beside this file. "
                   b'Do not load it for ordinary replies.\r\n\r\n')
        author_intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].replace('\n', '\r\n').encode()
        self.assertEqual(self.profile.read_bytes(), default + pointer + evidence)
        self.assertEqual(self.author.read_bytes(), author_intro + draft + b'\r\n\r\n' + angle + ordinary)

    def test_reference_inside_paragraph_does_not_shadow_active_definition(self):
        default = b'# Personal voice\r\n\r\nReply briefly.\r\n\r\n'
        draft = f'## {LEGACY_HEADING}\r\n\r\nRead [guide].\r\n\r\n'.encode()
        sample = (b'## Shared evidence\r\n\r\nPrevious spelling in a draft:\r\n'
                  b'[guide]:\r\nreferences/obsolete.md\r\n\r\n')
        heading = b'## Approved evidence\r\n'
        live = b'[guide]:\r\nreferences/approved.md\r\n'
        self.profile.write_bytes(default + draft + sample + heading + live)
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal))

        pointer = (b"For drafts or revisions in the user's voice only, load `AUTHOR-VOICE.md` beside this file. "
                   b'Do not load it for ordinary replies.\r\n\r\n')
        intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].replace('\n', '\r\n').encode()
        self.assertEqual(self.profile.read_bytes(), default + pointer + sample + heading + live)
        self.assertEqual(self.author.read_bytes(), intro + draft + b'\r\n\r\n' + live)

    def test_reference_after_closed_html_comment_keeps_its_destination(self):
        default = b'# Personal voice\r\n\r\nReply briefly.\r\n\r\n'
        draft = f'## {LEGACY_HEADING}\r\n\r\nRead [guide] and [other].\r\n\r\n'.encode()
        prefix = b'## Shared evidence\r\n\r\n<!-- Approved references -->\r\n'
        guide = b'[guide]: references/approved.md\r\n'
        comment = b'<!-- A note\r\n[other]: references/obsolete.md\r\n-->\r\n'
        other = b'[other]: references/other-approved.md\r\n'
        self.profile.write_bytes(default + draft + prefix + guide + comment + other)
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal))

        pointer = (b"For drafts or revisions in the user's voice only, load `AUTHOR-VOICE.md` beside this file. "
                   b'Do not load it for ordinary replies.\r\n\r\n')
        intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].replace('\n', '\r\n').encode()
        self.assertEqual(self.profile.read_bytes(), default + pointer + prefix + guide + comment + other)
        self.assertEqual(self.author.read_bytes(), intro + draft + b'\r\n\r\n' + guide + other)

    def test_migration_keeps_file_uri_reference_without_reading_its_destination(self):
        draft = f'## {LEGACY_HEADING}\n\nRead [examples].\n\n'
        reference = f'[examples]: {(self.root / "missing examples.md").as_uri()}\n'
        self.profile.write_text(draft + '## Shared evidence\n\n' + reference, encoding='utf-8')
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal))
        self.assertTrue(self.profile.read_text(encoding='utf-8').endswith(reference))
        self.assertTrue(self.author.read_text(encoding='utf-8').endswith(reference))

    def test_genre_and_warning_migration_leaves_fenced_examples_byte_for_byte(self):
        default = b'# Personal voice\r\n\r\nReply briefly.\r\n\r\n'
        draft = f'## {LEGACY_HEADING}\r\n\r\nWrite short letters.\r\n\r\n'.encode()
        heading = b'## Language and evidence\r\n\r\n'
        warning = (b'- Do not extrapolate a style to a language or genre that lacks evidence. '
                   b'Follow the current request and ordinary audience conventions there.')
        example = (b'~~~markdown\r\n- Genre-specific evidence and limits: fictitious.\r\n'
                   b'  Fictitious continuation.\r\n' + warning + b'\r\n~~~\r\n\r\n')
        genre = b'- Genre-specific evidence and limits: letters only.  \r\n  Keep this exact continuation.  \r\n'
        language = b'- Profile languages: English.\r\n'
        suffix = b'\r\n## Other preferences\r\n\r\nKeep this note.\r\n'
        self.profile.write_bytes(default + draft + heading + example + genre + language + warning + b'\n' + suffix)
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal))

        pointer = (b"For drafts or revisions in the user's voice only, load `AUTHOR-VOICE.md` beside this file. "
                   b'Do not load it for ordinary replies.\r\n\r\n')
        shortened = b'- Do not extrapolate preferences to a language that lacks evidence.\n'
        author_intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].replace('\n', '\r\n').encode()
        self.assertEqual(self.profile.read_bytes(), default + pointer + heading + example + language + shortened + suffix)
        self.assertEqual(self.author.read_bytes(), author_intro + draft + b'\r\n' + heading + genre + warning + b'\n')

    def test_genre_migration_transfers_the_entire_nested_list_item(self):
        draft = f'## {LEGACY_HEADING}\r\n\r\nWrite short letters.\r\n\r\n'.encode()
        evidence = b'## Language and evidence\r\n\r\n'
        example = (b'<div>\r\n<!--\r\n\r\n- Genre-specific evidence and limits: example.\r\n\r\n'
                   b'-->\r\n</div>\r\n\r\n')
        genre = (b'- Genre-specific evidence and limits:\r\n'
                 b'  - Letters only.\r\n'
                 b'    - Preserve the salutation.\r\n')
        language = b'- Profile languages: English.\r\n'
        self.profile.write_bytes(draft + evidence + example + genre + b'\r\n' + language)
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal))
        pointer = AUTHOR_RULE.encode() + b'\r\n\r\n'
        intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].replace('\n', '\r\n').encode()
        self.assertEqual(self.profile.read_bytes(), pointer + evidence + example + b'\r\n' + language)
        self.assertEqual(self.author.read_bytes(), intro + draft + b'\r\n' + evidence + genre)

    def test_custom_profile_cli_preserves_filename_and_checks_both_reviewed_targets(self):
        legacy, _, _ = self.legacy_profile()
        custom = self.profile.with_name('Personal Voice.md')
        self.profile.rename(custom)
        edits = self.input('edits.json', {})
        drafted = self.cli('voice_profile.py', 'review', '--profile', custom, '--edits', edits, '--output', self.proposal)
        self.assertEqual(drafted.returncode, 0, drafted.stderr)
        proposal = json.loads(self.proposal.read_bytes())
        self.assertEqual([row['path'] for row in proposal['files']],
                         [str(custom.parent.resolve() / custom.name), str(self.author.parent.resolve() / self.author.name)])
        self.assertEqual([row['base_sha256'] for row in proposal['files']], [sha256(legacy.encode()).hexdigest(), None])
        approved = json.loads(drafted.stdout)['proposal_revision']
        args = ('apply', '--profile', custom, '--proposal', self.proposal, '--approved', approved)

        other = custom.with_name('Other Voice.md')
        other.write_bytes(custom.read_bytes())
        refused = self.cli('voice_profile.py', 'apply', '--profile', other, '--proposal', self.proposal, '--approved', approved)
        self.assertEqual(refused.returncode, 2, refused.stderr)
        self.assertIn('not for this profile', refused.stderr)
        proposal['files'][1]['path'] = str(self.author.with_name('Unreviewed.md'))
        altered = self.input('altered.json', proposal)
        refused = self.cli('voice_profile.py', 'apply', '--profile', custom, '--proposal', altered,
                           '--approved', sha256(altered.read_bytes()).hexdigest())
        self.assertEqual(refused.returncode, 2, refused.stderr)
        self.assertIn('not for this profile', refused.stderr)

        for target, edited in [(custom, legacy.encode() + b'Manual edit.\n'), (self.author, b'Manual companion.\n')]:
            target.write_bytes(edited)
            refused = self.cli('voice_profile.py', *args)
            self.assertEqual(refused.returncode, 2, refused.stderr)
            self.assertIn(f'{target.name} changed since review', refused.stderr)
            self.assertEqual(target.read_bytes(), edited)
            if target == custom:
                self.assertFalse(self.author.exists())
                custom.write_bytes(legacy.encode())
            else:
                self.assertEqual(custom.read_bytes(), legacy.encode())
                self.author.unlink()

        applied = self.cli('voice_profile.py', *args)
        self.assertEqual(applied.returncode, 0, applied.stderr)
        self.assertEqual(custom.read_bytes(), proposal['files'][0]['result'].encode())
        self.assertEqual(self.author.read_bytes(), proposal['files'][1]['result'].encode())
        self.assertFalse(self.profile.exists())

    def test_profile_path_cannot_collide_with_its_companion(self):
        for target in (self.author, self.author.with_name('author-voice.md')):
            with self.subTest(target=target.name), self.assertRaisesRegex(ValueError, 'must not collide'):
                review(target, {}, self.proposal)
        approved = review(self.profile, {}, self.proposal)
        with self.assertRaisesRegex(ValueError, 'must not collide'):
            apply(self.author, self.proposal, approved)
        self.assertFalse(self.profile.exists() or self.author.exists())

    def test_existing_hardlink_to_companion_is_rejected(self):
        before = b'Existing companion.\n'
        self.author.write_bytes(before)
        other = self.profile.with_name('Custom Voice.md')
        os.link(self.author, other)
        with self.assertRaisesRegex(ValueError, 'must not collide'):
            review(other, {}, self.proposal)
        self.assertEqual(other.read_bytes(), before)
        self.assertEqual(self.author.read_bytes(), before)
        self.assertFalse(self.proposal.exists())

    def test_renamed_section_requires_review_and_standard_genre_evidence_moves_with_it(self):
        legacy, _, _ = self.legacy_profile()
        renamed = legacy.replace(LEGACY_HEADING, 'My writing preferences').replace('## Shared evidence',
            '## Language and evidence\n\n- Genre-specific evidence and limits: no sales examples.\n'
            '  Letters only so far.\n- Profile languages: English.')
        self.profile.write_text(renamed, encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'select its exact title'):
            review(self.profile, {}, self.proposal)
        self.assertFalse(self.proposal.exists() or self.author.exists())
        approved = review(self.profile, {}, self.proposal, legacy_heading='My writing preferences')
        apply(self.profile, self.proposal, approved)
        self.assertIn('Profile languages: English.', self.profile.read_text())
        self.assertNotIn('Genre-specific evidence', self.profile.read_text())
        self.assertIn('no sales examples.\n  Letters only so far.', self.author.read_text())

    def test_exact_legacy_heading_preserves_trailing_hash(self):
        edits = self.input('edits.json', {})
        for index, heading in enumerate(('## C#', '## C# ##', '## C# ## <!-- keep this note -->')):
            with self.subTest(heading=heading):
                proposal = self.root / f'proposal-{index}.json'
                draft = f'{heading}\n\nWrite short letters.\n'
                self.profile.write_text(f'# Personal voice\n\n{draft}', encoding='utf-8')
                result = self.cli('voice_profile.py', 'review', '--profile', self.profile, '--edits', edits,
                                  '--output', proposal, '--legacy-heading', 'C#')
                self.assertEqual(result.returncode, 0, result.stderr)
                communication, author = json.loads(proposal.read_bytes())['files']
                self.assertIn(AUTHOR_RULE, communication['result'])
                self.assertNotIn(heading, communication['result'])
                self.assertTrue(author['result'].endswith(draft))

    def test_duplicate_exact_headings_refuse_migration(self):
        draft = '## C#\n\nWrite short letters.\n'
        self.profile.write_text(f'# Personal voice\n\n{draft}\n{draft}', encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'Cannot identify one legacy author section'):
            review(self.profile, {}, self.proposal, legacy_heading='C#')
        self.assertFalse(self.proposal.exists() or self.author.exists())

    def test_failed_default_publication_removes_the_new_author_file(self):
        legacy, _, _ = self.legacy_profile()
        approved = review(self.profile, {}, self.proposal)
        with patch('voice_profile.os.replace', side_effect=OSError('fixture replace failure')):
            with self.assertRaisesRegex(OSError, 'fixture replace failure'):
                apply(self.profile, self.proposal, approved)
        self.assertEqual(self.profile.read_bytes(), legacy.encode())
        self.assertFalse(self.author.exists())
        apply(self.profile, self.proposal, approved)
        self.assertTrue(self.author.exists())

    def test_apply_refuses_tampering_and_profile_switch(self):
        approved = review(self.profile, {'communication': [{'before': 'Form of address: not specified.', 'after': 'Use first names.'}]},
                          self.proposal)
        other = self.root / 'other' / 'SKILL.md'
        other.parent.mkdir()
        with self.assertRaisesRegex(ValueError, 'not for this profile'):
            apply(other, self.proposal, approved)
        self.proposal.write_bytes(self.proposal.read_bytes() + b' ')
        with self.assertRaisesRegex(ValueError, 'does not match'):
            apply(self.profile, self.proposal, approved)
        self.assertFalse(self.profile.exists() or other.exists())

    def test_an_approved_digest_cannot_apply_a_result_inconsistent_with_its_displayed_diff(self):
        review(self.profile, {}, self.proposal)
        proposal = json.loads(self.proposal.read_bytes())
        proposal['files'][1]['result'] += '\nThis line was not in the displayed proposal.\n'
        tampered = json.dumps(proposal).encode()
        self.proposal.write_bytes(tampered)
        with self.assertRaisesRegex(ValueError, 'AUTHOR-VOICE.md does not match its reviewed diff'):
            apply(self.profile, self.proposal, sha256(tampered).hexdigest())
        self.assertFalse(self.profile.exists() or self.author.exists())

    def test_review_rejects_profile_path_as_output_even_through_an_alias(self):
        edits = self.input('edits.json', {'communication': [
            {'before': 'Form of address: not specified.', 'after': 'Use first names.'},
        ]})
        for label, relative in (('direct', 'SKILL.md'), ('relative', 'nested/../SKILL.md'), ('case', 'skill.md'),
                                ('author', 'AUTHOR-VOICE.md')):
            with self.subTest(spelling=label):
                parent = self.root / label
                (parent / 'nested').mkdir(parents=True)
                profile = parent / 'SKILL.md'
                output = parent / relative
                result = self.cli('voice_profile.py', 'review', '--profile', profile, '--edits', edits,
                                  '--output', output)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn('proposal output must be separate', result.stderr)
                self.assertFalse(profile.exists() or output.exists())

    def test_review_rejects_a_raw_corpus_as_edits(self):
        samples = self.input('samples.json', [{'id': 'only', 'text': 'SOURCE ONLY MARKER'}])
        corpus, code = collect(selected=[], samples=samples, languages=['en'])
        self.assertEqual(code, 0)
        raw = self.input('corpus.json', corpus)
        result = self.cli('voice_profile.py', 'review', '--profile', self.profile, '--edits', raw,
                          '--output', self.proposal)
        self.assertEqual(result.returncode, 2)
        self.assertNotIn('SOURCE ONLY MARKER', result.stdout + result.stderr)
        self.assertFalse(self.profile.exists() or self.proposal.exists())

    def test_documented_entry_points_and_neutral_template(self):
        readme = (ROOT.parents[1] / 'README.md').read_text()
        self.assertIn('(profiles/my-voice/README.md)', readme)
        self.assertIn('Python 3.10 or newer', readme)
        docs = (SKILL / 'references' / 'calibration.md').read_text()
        commands = (
            (('collect.py',), ('--samples', '--local', '--report', '--language', '--all-available')),
            (('voice_profile.py', 'review'), ('--profile', '--edits', '--output', '--legacy-heading')),
            (('voice_profile.py', 'apply'), ('--profile', '--proposal', '--approved')),
        )
        for command, flags in commands:
            help_text = self.cli(*command, '--help')
            self.assertEqual(help_text.returncode, 0, help_text.stderr)
            for flag in flags:
                with self.subTest(command=command, flag=flag):
                    self.assertIn(flag, help_text.stdout)
                    self.assertIn(flag, docs)
        template = TEMPLATE.read_text()
        self.assertTrue(template.isascii())
        for field in ('Form of address', 'Reply tone', 'Level of detail', 'Reply structure',
                      'Question grouping', 'Question phrasing', 'Options', 'Language and evidence'):
            self.assertIn(field, template)
