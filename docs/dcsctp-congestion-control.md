dcSCTP congestion control from QUIC
===================================

Data channels run over dcSCTP, libwebrtc's SCTP. Its congestion control is the
one of RFC 9260: NewReno without pacing, a 3-packet fast retransmit, and one
lost packet repaired per round trip in fast recovery. On lossy paths with a
long round trip this throttles data channels far below what QUIC gets over
the same path.

`patches/dcsctp/dcsctp.patch` ports QUIC's congestion control into dcSCTP. The
build compiles the patched dcSCTP files into the addon (see
`scripts/prepare-dcsctp.js` and the end of `CMakeLists.txt`); the prebuilt
libwebrtc archive is used as shipped.

Everything the patch adds is **off by default**. It is switched on per process
with environment variables, read once when the first SCTP association is set
up:

| Variable            | Effect                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------- |
| `DCX_QUICHE=1`      | Reno from quiche (`TcpCubicSenderBytes` in Reno mode) with PRR and HyStart, and QUIC's RTT and loss handling  |
| `DCX_QUICGO=1`      | quic-go's sender instead (Reno with beta 0.7, no PRR)                                                         |
| `DCX_BBR3=1`        | BBRv3 from quiche (`Bbr3Sender`) instead of Reno. Use with `DCX_PACING=1`                                     |
| `DCX_PACING=1`      | Pace packets (quiche's `PacingSender`, or quic-go's token bucket with `DCX_QUICGO=1`). Needs one of the above |
| `DCX_GOPACER=1`     | With `DCX_QUICHE=1`, pace with quic-go's token bucket                                                         |
| `DCX_ILL=1`         | Back off less for losses while the send queue is empty                                                        |
| `DCX_QC_CONNS=<n>`  | Connections emulated by quiche Reno (default 2)                                                               |
| `DCX_QC_IW=<n>`     | Initial window in packets (default 32)                                                                        |
| `DCX_BBR3_AL=0`     | Don't tell BBRv3 when the send queue runs empty                                                               |
| `DCX_BBR3_RACK=0`   | Don't retransmit what QUIC's loss rules (RFC 9002 §6.1) found lost                                            |
| `DCX_TRACE=1\|2\|3` | Print congestion events to stderr as `SCTPTRACE` lines (2: every SACK, 3: every packet)                       |

Only the sender's variables matter: each side picks the congestion control of
what it sends.

Two combinations worth starting from:

```sh
# quiche Reno + pacing: the most throughput on bulk transfers
DCX_QUICHE=1 DCX_PACING=1 DCX_GOPACER=1 DCX_ILL=1 node app.js

# quiche BBRv3: the shortest request times on lossy, long paths
DCX_BBR3=1 DCX_PACING=1 node app.js
```

Measured between two containers with netem (100 Mbit/s, queue of 2 BDP),
median of 3 runs, time to fetch 1 MB over a data channel:

| RTT / loss   | default | `DCX_QUICHE` + pacing | `DCX_BBR3` + pacing |
| ------------ | ------- | --------------------- | ------------------- |
| 2 ms / 0 %   | 122 ms  | 114 ms                | 103 ms              |
| 20 ms / 1 %  | 2116 ms | 314 ms                | 270 ms              |
| 40 ms / 1 %  | 4237 ms | 561 ms                | 319 ms              |
| 100 ms / 0 % | 263 ms  | 197 ms                | 198 ms              |
| 100 ms / 1 % | 9768 ms | 1064 ms               | 432 ms              |

The numbers come from netem only, not from real networks.

How the port maps SCTP onto QUIC's model: each packet with DATA gets a QUIC
packet number, a SACK acknowledges the packets whose TSNs it covers, and RTT is
sampled only from packets that were never retransmitted (Karn). The QUIC
sources live next to dcSCTP as `net/dcsctp/tx/dcx_q_*` and `dcx_bbr3_cc.*`.
