from hashlib import sha256
import json
import re
from calibration_case import CalibrationCase
from profile_markdown import is_profile_metadata
from voice_profile import AUTHOR_RULE, AUTHOR_TEMPLATE, apply, profile_diff, review


class MarkdownTests(CalibrationCase):
    def test_migration_retains_preferences_references_and_loads_author_rules_only_for_drafting(self):
        legacy, draft, examples = self.legacy_profile()
        revision = review(self.profile, {}, self.proposal)
        self.assertEqual(self.profile.read_bytes(), legacy.encode())
        self.assertFalse(self.author.exists())
        default_change, author_change = json.loads(self.proposal.read_bytes())['files']
        self.assertIn('-Never use an exclamation mark', default_change['diff'])
        self.assertIn('+Never use an exclamation mark', author_change['diff'])
        apply(self.profile, self.proposal, revision)

        def host_context(*, drafting):
            default = self.profile.read_text(encoding='utf-8')
            if drafting:
                pointer = re.search(r'load `([^`]+)` beside this file', default)[1]
                return default + (self.profile.parent / pointer).read_text(encoding='utf-8')
            return default

        ordinary = host_context(drafting=False)
        self.assertIn('Use short status replies.', ordinary)
        self.assertIn('Use English.', ordinary)
        self.assertNotIn('formal letter', ordinary)
        drafting = host_context(drafting=True)
        self.assertIn(draft, drafting)
        self.assertIn('[shared example]: references/drafts.md', self.author.read_text())
        self.assertEqual(examples.read_bytes(), b'Approved synthetic examples.\n')
        saved = len(legacy.encode()) - len(ordinary.encode())
        self.assertGreater(saved, 0)
        self.assertEqual(saved, len(draft.encode()) - len(
            "For drafts or revisions in the user's voice only, load `AUTHOR-VOICE.md` beside this file. Do not load it for ordinary replies.\n\n".encode()))
        print(f'Synthetic default profile: {len(legacy.encode())} -> {len(ordinary.encode())} bytes ({saved} fewer)')

    def test_fenced_filename_allows_legacy_migration(self):
        legacy, draft, _ = self.legacy_profile()
        example = '```markdown\nKeep `AUTHOR-VOICE.md` beside the profile.\n```\n\n'
        self.profile.write_text(legacy.replace(draft, example + draft), encoding='utf-8')
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal))
        default = self.profile.read_text(encoding='utf-8')
        self.assertIn(example + AUTHOR_RULE, default)
        self.assertIn(draft, self.author.read_text(encoding='utf-8'))

    def test_split_profile_requires_a_visible_author_instruction(self):
        self.author.write_bytes(AUTHOR_TEMPLATE.read_bytes())
        edits = {'author': [{'before': 'Draft tone and vocabulary: not specified.',
                             'after': 'Write short letters.'}]}
        hidden_html = f'<div>\n<!-- <p>\n\n{AUTHOR_RULE}\n\n</p> -->\n</div>'
        examples = ('See `AUTHOR-VOICE.md` for an example.', f'```markdown\n{AUTHOR_RULE}\n```',
                    f'<!--\n{AUTHOR_RULE}\n-->', f'Note <!--\n{AUTHOR_RULE}\n-->',
                    f'<!-- First comment\n--> <!-- Second comment\n{AUTHOR_RULE}\n-->',
                    f'``Example\n{AUTHOR_RULE}\n``',
                    f'A literal backtick: `.\n<!--\n- Another literal: `.\n\n{AUTHOR_RULE}\n-->',
                    f'A literal backtick: `.\n<!--\nA literal backtick in the comment: `.\n\n{AUTHOR_RULE}\n-->',
                    f'Intro\n    <!--\n{AUTHOR_RULE}\n-->',
                    f'[guide]: ./guide.md "Example:\n{AUTHOR_RULE}\n"',
                    f'```markdown\r{AUTHOR_RULE}\r```\r',
                    f'<!--\n{AUTHOR_RULE}\n-->\n\n&#70;{AUTHOR_RULE[1:]}',
                    hidden_html, hidden_html + '\n\nagenthands-profile-marker-0-end',
                    hidden_html + '\n\n&#97;genthands-profile-marker-0-end',
                    f'<div>\n<script>\n\n{AUTHOR_RULE}\n\n</script>\n</div>',
                    f'<div>\n<style>\n\n{AUTHOR_RULE}\n\n</style>\n</div>',
                    f'<code>\n\n{AUTHOR_RULE}\n\n</code>',
                    f'<div>\n<pre><code>Example</code>\n\n{AUTHOR_RULE}\n\n</pre>\n</div>',
                    f'<template>\n\n{AUTHOR_RULE}\n\n</template>',
                    f'<div hidden>\n\n{AUTHOR_RULE}\n\n</div>',
                    f'<div HIDDEN="false"><div>Example</div>\n\n{AUTHOR_RULE}\n\n</div>',
                    f'<ul><li hidden>Archived example<ul><li>Nested example\n\n{AUTHOR_RULE}\n\n</ul></ul>',
                    f'    {AUTHOR_RULE}', f'> {AUTHOR_RULE}')
        for index, example in enumerate(examples):
            with self.subTest(example=example):
                proposal = self.root / f'proposal-{index}.json'
                self.profile.write_bytes(f'# Personal voice\n\n{example}\n'.encode())
                with self.assertRaisesRegex(ValueError, 'without a default pointer'):
                    review(self.profile, edits, proposal)
                self.assertFalse(proposal.exists())

    def test_instruction_after_literal_markdown_remains_visible(self):
        self.author.write_bytes(AUTHOR_TEMPLATE.read_bytes())
        edits = {'author': [{'before': 'Draft tone and vocabulary: not specified.',
                             'after': 'Write short letters.'}]}
        span = '``Example\n<!--\n``'
        examples = ('```sample```', '```<!--```', 'Note: `<!--`', '    <!--',
                    r'Note \<!--', span, '\n'.join((span, span)), '\n\n'.join((span, span)),
                    '``Unclosed example',
                    '- ```md\n  sample\n  ```', '<!-- First\n--> <!-- Second\n-->',
                    f'<div>\n<!-- <p>\n\n{AUTHOR_RULE}\n\n</p> -->\n</div>',
                    '<template><pre><code>Example</code></pre></template>',
                    '<div hidden><img alt="Example"><div>Example</div></div>',
                    '<img hidden alt="Example">', '<p hidden>Example<hr>')
        for index, example in enumerate(examples):
            with self.subTest(example=example):
                proposal = self.root / f'proposal-{index}.json'
                default = f'# Personal voice\n\n{example}\n\n{AUTHOR_RULE}\n\nAnother paragraph with a literal ``.\n'
                self.profile.write_text(default, encoding='utf-8')
                review(self.profile, edits, proposal)
                files = json.loads(proposal.read_bytes())['files']
                self.assertEqual(files[0]['result'], default)
                self.assertIn('Write short letters.', files[1]['result'])

    def test_instruction_in_sibling_list_item_is_visible_after_optional_close(self):
        self.author.write_bytes(AUTHOR_TEMPLATE.read_bytes())
        default = f'<ul><li hidden>Archived example<li>Current example\n\n{AUTHOR_RULE}\n\n</ul>\n'
        self.profile.write_text(default, encoding='utf-8')
        edits = {'author': [{'before': 'Draft tone and vocabulary: not specified.',
                             'after': 'Write short letters.'}]}
        apply(self.profile, self.proposal, review(self.profile, edits, self.proposal))
        self.assertEqual(self.profile.read_bytes(), default.encode())
        self.assertIn('Write short letters.', self.author.read_text(encoding='utf-8'))

    def test_instruction_on_its_own_line_within_a_paragraph(self):
        self.author.write_bytes(AUTHOR_TEMPLATE.read_bytes())
        self.profile.write_text(f'Prior prose.\n{AUTHOR_RULE}\nFollowing prose.\n', encoding='utf-8')
        edits = {'communication': [{'before': 'Prior prose.', 'after': 'Edited prose.'}]}
        review(self.profile, edits, self.proposal)

    def test_review_requires_the_author_instruction_in_the_result(self):
        example = f'```markdown\n{AUTHOR_RULE}\n```'
        edits = {'communication': [{'before': AUTHOR_RULE, 'after': example}]}
        with self.assertRaisesRegex(ValueError, 'Keep the author-voice pointer'):
            review(self.profile, edits, self.proposal)
        self.assertFalse(self.proposal.exists())

    def test_apply_requires_the_author_instruction_in_the_result(self):
        examples = (f'```markdown\n{AUTHOR_RULE}\n```', f'<template>\n\n{AUTHOR_RULE}\n\n</template>',
                    f'<div hidden>\n\n{AUTHOR_RULE}\n\n</div>')
        for index, example in enumerate(examples):
            with self.subTest(example=example):
                proposal_path = self.root / f'proposal-{index}.json'
                review(self.profile, {}, proposal_path)
                proposal = json.loads(proposal_path.read_bytes())
                default = proposal['files'][0]
                default['result'] = default['result'].replace(AUTHOR_RULE, example)
                # The diff and approval still match the proposal.
                default['diff'] = profile_diff(self.profile, None, default['result'])
                payload = json.dumps(proposal).encode()
                proposal_path.write_bytes(payload)
                with self.assertRaisesRegex(ValueError, 'does not contain a complete profile pair'):
                    apply(self.profile, proposal_path, sha256(payload).hexdigest())
                self.assertFalse(self.profile.exists() or self.author.exists())

    def test_hidden_headings_do_not_end_the_migrated_author_section(self):
        prefix = b'# Personal voice\r\n\r\nReply briefly.\r\n\r\n'
        draft = (b'## Letters\r\n\r\n<div>\r\n<!--\r\n\r\n## Example\r\n\r\n-->\r\n</div>\r\n\r\n'
                 b'<template>\r\n\r\n## Letters\r\n\r\n</template>\r\n\r\n'
                 b'<div hidden><div>Example</div>\r\n\r\n## Hidden example\r\n\r\n</div>\r\n\r\n'
                 b'Letters only.\r\n\r\n')
        shared = b'## Shared\r\n\r\nKeep this note.\r\n'
        self.profile.write_bytes(prefix + draft + shared)
        edits = self.input('edits.json', {})
        reviewed = self.cli('voice_profile.py', 'review', '--profile', self.profile, '--edits', edits,
                            '--output', self.proposal, '--legacy-heading', 'Letters')
        self.assertEqual(reviewed.returncode, 0, reviewed.stderr)
        revision = json.loads(reviewed.stdout)['proposal_revision']
        applied = self.cli('voice_profile.py', 'apply', '--profile', self.profile, '--proposal', self.proposal,
                           '--approved', revision)
        self.assertEqual(applied.returncode, 0, applied.stderr)
        intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].replace('\n', '\r\n').encode()
        self.assertEqual(self.profile.read_bytes(), prefix + AUTHOR_RULE.encode() + b'\r\n\r\n' + shared)
        self.assertEqual(self.author.read_bytes(), intro + draft)

    def test_front_matter_description_is_preserved_and_excluded_from_markdown(self):
        prefix = (b'---\r\nname: my-voice\r\ndescription: "Explain <code> examples in reviews."\r\n---\r\n\r\n'
                  b'# Personal voice\r\n\r\nReply briefly.\r\n\r\n')
        draft = b'## Letters\r\n\r\nLetters only.\r\n\r\n'
        shared = b'## Shared\r\n\r\nKeep this note.\r\n'
        self.profile.write_bytes(prefix + draft + shared)
        edits = self.input('edits.json', {})
        reviewed = self.cli('voice_profile.py', 'review', '--profile', self.profile, '--edits', edits,
                            '--output', self.proposal, '--legacy-heading', 'Letters')
        self.assertEqual(reviewed.returncode, 0, reviewed.stderr)
        revision = json.loads(reviewed.stdout)['proposal_revision']
        applied = self.cli('voice_profile.py', 'apply', '--profile', self.profile, '--proposal', self.proposal,
                           '--approved', revision)
        self.assertEqual(applied.returncode, 0, applied.stderr)
        intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].replace('\n', '\r\n').encode()
        self.assertEqual(self.profile.read_bytes(), prefix + AUTHOR_RULE.encode() + b'\r\n\r\n' + shared)
        self.assertEqual(self.author.read_bytes(), intro + draft)

    def test_closing_list_ancestor_keeps_shared_content_in_default_profile(self):
        draft = b'## Letters\n\nLetters only.\n\n<ul><li hidden>Archived example</ul>\n\n'
        shared = b'## Shared\n\nReply briefly.\n'
        self.profile.write_bytes(draft + shared)
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal, legacy_heading='Letters'))
        intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].encode()
        self.assertEqual(self.profile.read_bytes(), AUTHOR_RULE.encode() + b'\n\n' + shared)
        self.assertEqual(self.author.read_bytes(), intro + draft)

    def test_thematic_breaks_are_preserved_around_migrated_markdown_sections(self):
        prefix = b'---\r\n\r\n'
        draft = b'## Letters\r\n\r\nLetters only.\r\n\r\n'
        shared = b'## Shared\r\n\r\nReply briefly.\r\n\r\n---\r\n'
        self.profile.write_bytes(prefix + draft + shared)
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal, legacy_heading='Letters'))
        intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].replace('\n', '\r\n').encode()
        self.assertEqual(self.profile.read_bytes(), prefix + AUTHOR_RULE.encode() + b'\r\n\r\n' + shared)
        self.assertEqual(self.author.read_bytes(), intro + draft)

    def test_fenced_yaml_example_between_thematic_breaks_is_not_metadata(self):
        prefix = b'---\n\n```yaml\nname: sample\ndescription: Example.\n```\n\n'
        draft = b'## Letters\n\nLetters only.\n\n'
        shared = b'## Shared\n\nReply briefly.\n\n---\n'
        self.profile.write_bytes(prefix + draft + shared)
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal, legacy_heading='Letters'))
        intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].encode()
        self.assertEqual(self.profile.read_bytes(), prefix + AUTHOR_RULE.encode() + b'\n\n' + shared)
        self.assertEqual(self.author.read_bytes(), intro + draft)

    def test_indented_metadata_with_multiline_values_is_preserved(self):
        prefix = (b'---\r\n  name: my-voice\r\n  "x extra field": &notes |-\r\n'
                  b'    Explain <style> tags.\r\n    ## Letters\r\n  description: *notes\r\n'
                  b'  preferences: {languages: [English, Portuguese]}\r\n---\r\n\r\n')
        draft = b'## Letters\r\n\r\nLetters only.\r\n\r\n'
        shared = b'## Shared\r\n\r\nReply briefly.\r\n'
        self.profile.write_bytes(prefix + draft + shared)
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal, legacy_heading='Letters'))
        intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].replace('\n', '\r\n').encode()
        self.assertEqual(self.profile.read_bytes(), prefix + AUTHOR_RULE.encode() + b'\r\n\r\n' + shared)
        self.assertEqual(self.author.read_bytes(), intro + draft)

    def test_metadata_with_block_sequence_is_preserved(self):
        prefix = (b'---\nname: my-voice\ndescription: "Explain <style> tags in reviews."\n'
                  b'tag:\n- writing\n- style\n---\n\n')
        draft = b'## Letters\n\nLetters only.\n\n'
        shared = b'## Shared\n\nReply briefly.\n'
        self.profile.write_bytes(prefix + draft + shared)
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal, legacy_heading='Letters'))
        intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].encode()
        self.assertEqual(self.profile.read_bytes(), prefix + AUTHOR_RULE.encode() + b'\n\n' + shared)
        self.assertEqual(self.author.read_bytes(), intro + draft)

    def test_metadata_with_cr_line_endings_is_preserved(self):
        prefix = b'---\rname: my-voice\rdescription: "Explain <style> tags in reviews."\r---\r\r'
        draft = b'## Letters\r\rLetters only.\r\r'
        shared = b'## Shared\r\rReply briefly.\r'
        self.profile.write_bytes(prefix + draft + shared)
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal, legacy_heading='Letters'))
        intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].replace('\n', '\r').encode()
        self.assertEqual(self.profile.read_bytes(), prefix + AUTHOR_RULE.encode() + b'\r\r' + shared)
        self.assertEqual(self.author.read_bytes(), intro + draft)

    def test_yaml_shaped_opening_with_visible_headings_is_left_as_markdown(self):
        prefix = b'---\nname: my-voice\ndescription: Plain.\n\n'
        draft = b'## Letters\n\n'
        shared = b'## Shared\n\n---\n'
        self.profile.write_bytes(prefix + draft + shared)
        apply(self.profile, self.proposal, review(self.profile, {}, self.proposal, legacy_heading='Letters'))
        intro = AUTHOR_TEMPLATE.read_text(encoding='utf-8').split('## ', 1)[0].encode()
        self.assertEqual(self.profile.read_bytes(), prefix + AUTHOR_RULE.encode() + b'\n\n' + shared)
        self.assertEqual(self.author.read_bytes(), intro + draft)

    def test_metadata_disambiguation_uses_exact_comment_offsets(self):
        fields = 'name: my-voice\r\ndescription: "Explain 📘 examples."\r\n'
        self.assertTrue(is_profile_metadata(fields + 'note: "Example\r  ## Letters" # comment\n'))
        self.assertFalse(is_profile_metadata(fields + '\r## Letters\n'))

    def test_review_reports_missing_node_package_and_yaml_without_writing(self):
        edits = self.input('edits.json', {})
        install = self.root / 'incomplete install'
        install.mkdir()
        (install / 'package.json').write_text('{"name":"promptospace"}', encoding='utf-8')
        cases = (
            ({'PROMPTOSPACE_NODE': str(self.root / 'missing-node')}, 'Cannot start Node.js 26 or newer'),
            ({'PROMPTOSPACE_ROOT': str(self.root / 'missing-install')}, 'Cannot find installed promptospace'),
            ({'PROMPTOSPACE_ROOT': str(install)}, 'Cannot load the installed promptospace yaml dependency'),
        )
        for env, diagnostic in cases:
            with self.subTest(diagnostic=diagnostic):
                refused = self.cli('voice_profile.py', 'review', '--profile', self.profile, '--edits', edits,
                                   '--output', self.proposal, extra_env=env)
                self.assertEqual(refused.returncode, 2, refused.stderr)
                self.assertIn(diagnostic, refused.stderr)
                self.assertFalse(self.profile.exists() or self.author.exists() or self.proposal.exists())
