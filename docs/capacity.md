# Local capacity checks

These observations compare v0.17 (`b711684`) with the v0.18 development build. They are workloads that passed on one arm64 Mac with 24 GiB of RAM, not supported maximums. No public relay or live collection was used.

## Chrome and Rust on loopback

Build with `npm run test:rotation` using Node 24, Chrome and the Rust toolchain. The browser maintained six simultaneous Rust channels. The requested file came from the fifth host, both through direct relay announcements and when only other hosts received its announcement. Bringing up the sixth during a download did not interrupt it. Restarting a host changed its key.

Run `RTC_CLIENTS=24 node client-capacity.mjs` against the debug host. Twenty-four independent client instances in one Chrome page each established an RTC channel to a single Rust process. All downloaded the synthetic file and verified SHA-256. Replacing one client left the others connected. The previous build admitted only 16 of 17 in the baseline test.

## Simulated network

Run `node capacity-benchmark.mjs hosts 80` or `node capacity-benchmark.mjs volunteers 40`. The harness uses synthetic listings, a virtual 20 ms round trip and real signing for host signaling. The last peer holds the only matching book. CPU and RSS include Node and the fixtures. Byte totals exclude transport framing and ICE.

| Hosts | Version | Peak channels | First hit |      CPU |  Peak RSS | Application bytes |
| ----: | ------- | ------------: | --------: | -------: | --------: | ----------------: |
|    40 | 0.17    |             4 |      Miss |   990 ms | 73.75 MiB |           106,986 |
|    40 | 0.18    |            40 |  24.435 s | 1,172 ms | 78.86 MiB |           184,195 |
|    80 | 0.17    |             4 |      Miss | 1,478 ms | 82.72 MiB |           170,506 |
|    80 | 0.18    |            80 |  49.435 s | 2,164 ms | 82.39 MiB |           358,975 |

A second query over open channels took 280 ms for 40 hosts and 540 ms for 80. Pacing increased cold time to the fourth host from 60 ms to 1.935 s. In volunteer mode the last of 40 was found in 280 ms with 1,463 application bytes. A first-wave hit stopped after three requests in 20 ms. The old build missed the last volunteer.

For catalog scaling run `node discovery-benchmark.mjs 1000000`. The 32 MiB automatic import budget stops the synthetic catalog at page 4,916. This exercises the search-only path. The budget is measured in serialized bytes. Decoded objects, browser rendering, connection state and temporary buffers use additional memory.
