from hashlib import sha256
from pathlib import Path
import re
import unittest
from zipfile import ZipFile


class ParserAssets(unittest.TestCase):
    def test_pinned_offline_parsers_have_no_cyrillic_text(self):
        vendor = Path(__file__).resolve().parents[1] / 'skills/my-voice-calibrate/scripts/vendor'
        wheels = {
            'markdown_it_py-4.0.0-py3-none-any.whl': '87327c59b172c5011896038353a81343b6754500a08cd7a4973bb48c6d578147',
            'mdurl-0.1.2-py3-none-any.whl': '84008a41e51615a49fc9966191ff91509e3c40b939176e643fd50a5c2196b8f8',
        }
        self.assertEqual(set(wheels), {file.name for file in vendor.glob('*.whl')})
        for name, digest in wheels.items():
            file = vendor / name
            self.assertEqual(sha256(file.read_bytes()).hexdigest(), digest)
            with ZipFile(file) as package:
                for member in package.namelist():
                    text = package.read(member).decode('utf-8')
                    self.assertIsNone(re.search(r'[\u0400-\u04ff]', member + text), member)
