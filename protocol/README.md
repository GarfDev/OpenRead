# OpenRead protocol

[Unified Peer Protocol 1](unified.md) adds direct `lookup` when the serving endpoint advertises numeric `upp: 1`. Existing clients continue to use their original binding.

Implementations choose a wire contract by peer type and negotiate capabilities at runtime. Application release numbers do not select a wire format.

| Peer        | Contract                                                                       | Interoperability examples                                         |
| ----------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Browser     | [Direct reader](browser-wire.md) and [room v3 transport](browser-transport.md) | [Discovery, identity, frames and transfers](vectors/browser.json) |
| Native host | [RTC v1](host-wire.md)                                                         | [Requests, replies and file verification](vectors/host.json)      |

[Signed index pages](index-pages.md) extend browser discovery with optional, consented metadata exchange. They are unnecessary for a direct transfer. A [signed sequence](vectors/index-pages.json) demonstrates a full page, an insertion and a deletion. See [how to reconstruct it](index-pages.md#example-of-a-deletion-and-handoff).

This directory is self-contained. Implement one peer type first and check its examples locally. The examples are synthetic. Use fresh keys, timestamps and nonces for actual sessions. Both paths require compatible signaling and an ICE route. Discovery, sharing and retaining copies are separate choices.

## Volunteer extensions and portable checks

See [routing, shard ownership and repair](routing.md) and [the proposal and compatibility process](process.md). The standalone exercise uses Node 24 built-ins. It opens no sockets.

```sh
node protocol/check.mjs
node protocol/check.mjs --input > inputs.json
node protocol/check.mjs --example
# From a reader export, or substitute a separate program reading the same JSON.
python3 -B interop/browser/routing_vectors.py < inputs.json > answers.json
node protocol/check.mjs answers.json
```

Read one JSON object. Return one JSON object using these keys. Preserve list order. Offers in this exercise describe compact volunteering peers.

- `operations` is a list of [room, native] operation names, one pair per offer, and `folded` is the normalized title.
- `slots` holds text slot numbers for each [gram, digest] in the input. Hash exact code points. `masks` gives the 64-character assignment for each holder in input order. IDs in `reduced` have half capacity.
- `packed` is lowercase hex of the sparse representation of the ordered [index, value] counter pairs.
- `sha256` is the lowercase digest of the reassembled content of the native sequence 5 frames. Exclude each frame header.

A mismatch exits nonzero. The example and self-check validate the exercise, not the submitting implementation. Record whether code was independently authored. This subset measures deterministic compatibility only. For runtime evidence record binding, offered and selected operations, verified file size and hash, and the live withdrawal result. A timeout or disconnect cannot establish a successful withdrawal.

The optional [capacity exercise](vectors/allocation.json) is separate from the base answer sheet. For each case assign the next piece using [the reference policy](unified.md#piece-capacity), ignoring the supplied answer. The aggregate window has room. The first eligible offer wins an exact tie. Pipe a JSON list of indices or nulls in case order to the checker. This offline exercise compares scheduling decisions only.

```sh
python3 -B interop/browser/routing_vectors.py --allocation < protocol/vectors/allocation.json | node protocol/check.mjs --allocation
```
