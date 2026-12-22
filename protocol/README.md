# OpenRead protocol

[Unified Peer Protocol 1](unified.md) adds direct `lookup` when the serving endpoint advertises numeric `upp: 1`. Existing clients continue to use their original binding.

Implementations choose a wire contract by peer type and negotiate capabilities at runtime. Application release numbers do not select a wire format.

| Peer        | Contract                                                                       | Interoperability examples                                         |
| ----------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Browser     | [Direct reader](browser-wire.md) and [room v3 transport](browser-transport.md) | [Discovery, identity, frames and transfers](vectors/browser.json) |
| Native host | [RTC v1](host-wire.md)                                                         | [Requests, replies and file verification](vectors/host.json)      |

[Signed index pages](index-pages.md) extend browser discovery with optional, consented metadata exchange. They are unnecessary for a direct transfer.

This directory is self-contained. Implement one peer type first and check its examples locally. The examples are synthetic. Use fresh keys, timestamps and nonces for actual sessions. Both paths require compatible signaling and an ICE route. Discovery, sharing and retaining copies are separate choices.
