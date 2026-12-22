"""Offline direct application and action framing vectors. Run with python3 -B."""
import hashlib
import json
import struct
import unittest
from pathlib import Path
from reader import browser_operation, Frames, frame, manifest, summary, fold

FIXTURE = Path(__file__).resolve().parents[2] / 'protocol' / 'vectors' / 'browser.json'
V = json.loads(FIXTURE.read_text(encoding='utf8'))


class Conformance(unittest.TestCase):
    def test_unified(self):
        profile = json.loads(FIXTURE.with_name('unified.json').read_text(encoding='utf8'))
        self.assertEqual(fold(profile['title']), profile['query'])
        for case in profile['cases']:
            self.assertEqual(browser_operation(case['offer']), case['room'])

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
        meta = json.dumps(b['metadata'], separators=(',', ':')).encode()
        offer = struct.pack('>BB32sHId', 3, 1 + 16 * b['format'] + 64 * b['wide'],
                            b['action'].encode(), len(meta), b['transferId'], b['count']) + meta
        self.assertEqual(offer.hex(), b['offer'])
        parser.receive(offer, b['metadata']['r'], b['count'])
        accept = struct.pack('>BBI', 3, 3, b['transferId'])
        self.assertEqual(accept.hex(), b['accept'])
        self.assertEqual(out, [accept])
        stride = 65522 if b['wide'] else 16370
        body = bytes.fromhex(b['repeatByte']) * b['count']
        headers = []
        for i, offset in enumerate(range(0, b['count'], stride)):
            header = struct.pack('>BBId', 3, 2, b['transferId'], offset)
            headers.append(header.hex())
            result = parser.receive(header + body[offset:offset + stride])
            if i == 0:
                self.assertIsNone(result)
        self.assertEqual(headers, b['chunkHeaders'])
        self.assertEqual(result[:3], (b['action'], b['metadata'], b['format']))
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
