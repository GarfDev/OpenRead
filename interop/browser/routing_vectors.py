"""UPP answer sheet over stdin. Requires only this reader and Python 3.9+."""
import hashlib
import json
import struct
import sys
from reader import browser_operation, fold


def slot_hash(value):
    h = 2166136261
    for c in value:
        h = ((h ^ ord(c)) * 16777619) & 0xffffffff
    h = ((h ^ (h >> 16)) * 0x85ebca6b) & 0xffffffff
    return h ^ (h >> 13)


def allocate(case):
    """One eligible piece, with spare room in the aggregate reader window."""
    choices = []
    for i, offer in enumerate(case['offers']):
        if not case['eligible'][i]:
            continue
        limit = offer.get('pieceSlots')
        if (browser_operation(offer) != 'lookup' or
                type(limit) not in (int, float) or limit not in (1, 2, 3, 4)):
            limit = 4
        load = case['busy'][i]
        if load < limit:
            choices.append((load / limit, i))
    return min(choices)[1] if choices else None


def answers(data):
    def score(peer):
        fraction = slot_hash(f'{peer}:{slot}') / 2**32
        return -(fraction * fraction if peer in data['reduced'] else fraction), peer

    holders = data['holders']
    masks = dict.fromkeys(holders, '')
    for slot in range(64):
        chosen = sorted(holders, key=score)[:2]
        for peer in holders:
            masks[peer] += '1' if peer in chosen else '0'
    methods = []
    for offer in data['offers']:
        room = browser_operation(offer)
        text = offer.get('textSearch')
        native = 'search2' if type(text) in (int, float) and text == 1 else 'search'
        methods.append([room, 'lookup' if room == 'lookup' else native])
    payload = hashlib.sha256()
    for index, encoded in enumerate(data['frames']):
        frame = bytes.fromhex(encoded)
        seq, final = struct.unpack_from('>IB', frame)
        if seq != 5 or final != int(index + 1 == len(data['frames'])):
            raise ValueError('unexpected frame header')
        payload.update(frame[5:])
    packed = bytes([1]) + b''.join(struct.pack('>HB', *pair) for pair in data['counters'])
    return dict(operations=methods, folded=fold(data['title']),
                slots=[(slot_hash(g) ^ slot_hash(d)) & 63 for g, d in data['slots']],
                masks=list(masks.values()), packed=packed.hex(), sha256=payload.hexdigest())


if __name__ == '__main__':
    data = json.load(sys.stdin)
    if sys.argv[1:] == ['--allocation']:
        print(json.dumps([allocate(case) for case in data]))
    else:
        print(json.dumps(answers(data)))
