"""Read-only browser profile consumer, Python 3.9+, synthetic loopback use only."""
import argparse
import base64
import hashlib
import json
import re
import select
import struct
import subprocess
import sys
import time
import unicodedata
import uuid
from pathlib import Path

PIECE = 262144
MAX = 4 * 1024 * 1024  # Local demo limit for both a file and a snapshot.
HEX = re.compile('[0-9a-f]{64}')
HEADER = struct.Struct('>BB32sH')


def check(condition, message='unexpected wire value'):
    if not condition:
        raise ValueError(message)


def serialize(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode()


def frame(name, fmt, data, meta=None):
    tag = name.encode()
    info = serialize(meta) if meta else b''
    body = [lambda: data.encode(), lambda: serialize(data), lambda: data][fmt]()
    check(0 < len(tag) <= 32 and len(body) + len(info) + 36 <= 16384)
    return HEADER.pack(3, fmt << 4, tag, len(info)) + info + body


def parse(payload, fmt):
    if fmt == 2:
        return payload
    if fmt == 1:
        return json.loads(payload.decode())
    return payload.decode()


class Frames:
    """At most one bulk body, ordered reliable channel, serial requests."""
    def __init__(self, send):
        self.send = send
        self.bulk = None

    def receive(self, b, expected=None, maximum=0):
        check(2 <= len(b) <= 65536 and b[0] == 3)
        kind, fmt, wide = b[1] & 15, (b[1] >> 4) & 3, b[1] >> 6
        if kind == 2:
            check(b[1] == 2 and self.bulk is not None and len(b) > 14)
            ticket, pos = struct.unpack_from('>Id', b, 2)
            ident, size, stride, tag, info, encoding, buf = self.bulk
            check(ident == ticket and pos == len(buf))
            check(len(b) - 14 == min(stride, size - len(buf)))
            buf.extend(b[14:])
            if len(buf) == size:
                self.bulk = None
                return tag, info, encoding, parse(bytes(buf), encoding)
            return
        if kind in (4, 5):
            raise ValueError('transfer declined')
        check(kind in (0, 1) and fmt <= 2 and wide <= kind)
        start = 36 if kind == 0 else 48
        check(start <= len(b) <= 16384)
        _, _, raw, length = HEADER.unpack_from(b)
        tag = raw.rstrip(b'\0').decode()
        check(tag and '\0' not in tag and start + length <= len(b))
        info = json.loads(b[start:start + length]) if length else {}
        check(isinstance(info, dict))
        if kind == 0:
            return tag, info, fmt, parse(b[start + length:], fmt)
        ident, size = struct.unpack_from('>Id', b, 36)
        check(len(b) == start + length and size.is_integer() and size > 0)
        allowed = (tag == 'catalog' and fmt == 1 and size <= MAX) or (
            tag == '@_response' and expected and info.get('r') == expected and size <= maximum)
        take = allowed and self.bulk is None
        self.send(struct.pack('>BBI', 3, 3 if take else 4, ident))
        if take:
            self.bulk = (ident, int(size), 65522 if wide else 16370, tag, info, fmt, bytearray())


def fold(s):
    s = unicodedata.normalize('NFD', s.lower()).replace('đ', 'd')
    return unicodedata.normalize('NFC', re.sub(
        '([aeiouy])[\u0300\u0301\u0302\u0303\u0306\u0309\u031b\u0323]+', r'\1', s))


def summary(item):
    check(isinstance(item, dict) and HEX.fullmatch(item['id']))
    check(type(item['size']) is int and 0 < item['size'] <= 262144000)
    check(isinstance(item['name'], str))
    return item['id'], item['size'], item['name']


def manifest(book, selected):
    check(summary(book) == selected)
    _, size, name = selected
    check(size <= MAX and re.fullmatch(r'[A-Za-z0-9_-]{1,180}\.txt', name))
    parts = book['parts']
    check(isinstance(parts, list) and len(parts) == (size + PIECE - 1) // PIECE)
    check(all(HEX.fullmatch(x) for x in parts))
    return parts


class Unavailable(Exception):
    pass


class Reader:
    def __init__(self, proc):
        self.proc = proc
        self.frames = Frames(self.send)
        self.items = None
        self.volunteer = False
        self.last = 0

    def send(self, buf):
        self.proc.stdin.write(base64.b64encode(buf) + b'\n')
        self.proc.stdin.flush()

    def line(self, until):
        left = until - time.monotonic()
        if left <= 0 or not select.select([self.proc.stdout], [], [], left)[0]:
            raise TimeoutError('peer timeout')
        line = self.proc.stdout.readline(90000)
        check(line.endswith(b'\n'), 'carrier closed')
        return line.strip()

    def wait(self, condition, seconds=12, req=None, limit=0, pin=None):
        until = time.monotonic() + seconds
        while not condition():
            data = base64.b64decode(self.line(until), validate=True)
            msg = self.frames.receive(data, req, limit)
            if not msg:
                continue
            tag, meta, fmt, result = msg
            if tag == 'catalog':
                check(fmt == 1 and isinstance(result, dict))
                items = result['items']
                check(isinstance(items, list) and len(items) <= 50)
                values = {summary(x) for x in items}
                check(len({x[0] for x in values}) == len(items))
                self.items = values
                self.volunteer = result.get('volunteer') is True
                check(not pin or pin in values, 'listing changed')
            elif tag == '@_leave':
                raise ConnectionError('peer left')
            elif tag == '@_ping' and 'r' in meta:
                self.send(frame('@_response', 0, '', {'r': meta['r']}))
            elif tag == '@_response' and req and meta.get('r') == req:
                if 'e' in meta:
                    check(fmt == 1 and result is None and isinstance(meta['e'], str))
                    raise Unavailable('request refused')
                check(fmt == (2 if limit == PIECE else 1))
                return result

    def ask(self, tag, obj, pin=None):
        if tag == 'find':
            check(self.volunteer, 'search unavailable')
            time.sleep(max(0, self.last + .31 - time.monotonic()))
        rid = str(uuid.uuid4())
        self.send(frame(tag, 0 if tag == 'manifest' else 1, obj, {'r': rid}))
        limit = {'piece': PIECE, 'manifest': 98304, 'find': 32768}[tag]
        value = self.wait(lambda: False, 4 if tag == 'find' else 12, rid, limit, pin)
        if tag == 'find':
            self.last = time.monotonic()
            check(isinstance(value, list) and len(value) <= 20)
        return value

    def run(self, query, watch):
        check(self.line(time.monotonic() + 30) == b'READY')
        self.send(frame('catalog', 1, dict(books=[], items=[], largeFiles=True, wanted='')))
        self.wait(lambda: self.items is not None)
        check(3 <= len(query) <= 192)
        found = self.ask('find', dict(query=query, leaf=True))
        matches = []
        for item in found:
            key = summary(item)
            fields = [item['name'], item.get('title', ''), item.get('edition', {}).get('author', '')]
            text = fold('\n'.join(fields))
            if key in self.items and all(q in text for q in fold(query).split()):
                matches.append(key)
        check(len(matches) == 1, 'expected one direct matching TXT listing')
        pin = matches[0]
        digest, size, _ = pin
        parts = manifest(self.ask('manifest', digest, pin), pin)
        print('Direct find matched. Manifest piece count', len(parts), file=sys.stderr)
        content = bytearray()
        for i, expected in enumerate(parts):
            chunk = self.ask('piece', dict(id=digest, index=i), pin)
            check(len(chunk) == min(PIECE, size - len(content)))
            check(hashlib.sha256(chunk).hexdigest() == expected)
            content.extend(chunk)
            print('Verified piece', i, len(chunk), 'B', file=sys.stderr)
        check(len(content) == size and hashlib.sha256(content).hexdigest() == digest)
        print(json.dumps(dict(verified=digest, size=size, pieces=len(parts), hits=len(matches))), flush=True)
        if watch:
            self.wait(lambda: all(x[0] != digest for x in self.items), 15)
            check(self.ask('find', dict(query=query, leaf=True)) == [])
            for action, obj in [('manifest', digest), ('piece', dict(id=digest, index=0))]:
                try:
                    self.ask(action, obj)
                except Unavailable:
                    continue
                raise ValueError('unexpected result after withdrawal')
            print(json.dumps(dict(withdrawn=digest, refused=['manifest','piece'])), flush=True)


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('relay')
    cli.add_argument('query')
    cli.add_argument('--fetch', required=True, action='store_true')
    cli.add_argument('--watch', action='store_true')
    args = cli.parse_args()
    child = subprocess.Popen(['node', str(Path(__file__).with_name('transport.mjs')), args.relay],
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)
    try:
        Reader(child).run(args.query, args.watch)
    finally:
        child.stdin.close()
        try:
            child.wait(timeout=6)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
    check(child.returncode == 0, 'carrier failure')
