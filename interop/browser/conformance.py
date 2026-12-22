"""Offline direct application and action framing vectors. Run with python3 -B."""
import hashlib
import json
import unittest
from pathlib import Path
from reader import Frames, frame, manifest, summary, fold

V = json.loads(Path(__file__).with_name('vectors.json').read_text(encoding='utf8'))


class Conformance(unittest.TestCase):
    def test_transcript(self):
        parser = Frames(self.fail)
        for x in V['inline']:
            expected = (x['action'], x['metadata'], x['format'], x['payload'])
            if x['format'] == 2:
                expected = (*expected[:3], bytes.fromhex(x['payload']))
            data = bytes.fromhex(x['hex'])
            self.assertEqual(parser.receive(data), expected)
            name, meta, fmt, value = expected
            self.assertEqual(frame(name, fmt, value, meta), data)

    def test_listing(self):
        rows = V['inline']
        pin = summary(rows[2]['payload']['items'][0])
        self.assertEqual(summary(rows[4]['payload'][0]), pin)
        digests = manifest(rows[6]['payload'], pin)
        body = bytes.fromhex(rows[8]['payload'])
        self.assertEqual(len(body), pin[1])
        self.assertEqual(hashlib.sha256(body).hexdigest(), pin[0])
        self.assertEqual(digests, [pin[0]])
        self.assertEqual(rows[9]['payload']['items'], [])
        self.assertEqual(rows[11]['payload'], [])
        for i in (13, 15):
            self.assertIn('e', rows[i]['metadata'])
            self.assertEqual(rows[i]['metadata']['r'], rows[i-1]['metadata']['r'])
            self.assertIsNone(rows[i]['payload'])

    def test_bulk(self):
        out = []
        parser = Frames(out.append)
        b = V['bulk']
        request = V['inline'][7]['metadata']['r']
        parser.receive(bytes.fromhex(b['offer']), request, b['count'])
        self.assertEqual(out, [bytes.fromhex(b['accept'])])
        for i, header in enumerate(b['chunkHeaders']):
            n = min(65522, b['count'] - i * 65522)
            result = parser.receive(bytes.fromhex(header + b['repeatByte'] * n))
            if i == 0:
                self.assertIsNone(result)
        self.assertEqual(result[:3], ('@_response', {'r': request}, 2))
        self.assertEqual(hashlib.sha256(result[3]).hexdigest(), b['sha256'])

    def test_unsupported_frames(self):
        for data in V['invalidInline']:
            with self.assertRaises(ValueError):
                Frames(self.fail).receive(bytes.fromhex(data))

    def test_search(self):
        self.assertEqual(fold('VƯỜN độc lập'), 'vuon doc lap')
        self.assertEqual(fold('Vườn'), 'vuon')


if __name__ == '__main__':
    unittest.main()
