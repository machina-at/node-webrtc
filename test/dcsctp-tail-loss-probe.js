"use strict";

const { spawnSync } = require("child_process");
const path = require("path");
const test = require("tape");

// When the last packet of a burst is lost, no SACK reports the hole, and plain
// SCTP waits for the retransmission timer (RTO, at least 400 ms in WebRTC,
// doubling on each expiry). patches/dcsctp adds the probe timeout (PTO) of
// QUIC (RFC 9002 section 6.2) to the QUIC congestion controllers: about one
// RTT after the last packet, the newest unacknowledged chunk is sent again,
// with the SACK-IMMEDIATELY bit (RFC 7053).
//
// DCX_TEST_DROP_DATA_PACKET=3 drops the third packet with DATA that this
// process sends: pc1's OPEN is the first, pc2's OPEN_ACK the second, and the
// only packet of pc1's message the third.
const child = `
const { negotiateRTCPeerConnections } = require(${JSON.stringify(path.join(__dirname, "lib", "pc"))});
(async () => {
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), 10000);
    negotiateRTCPeerConnections({
      withPc1(pc1) {
        const dc = pc1.createDataChannel("x");
        dc.onopen = () => setTimeout(() => {
          const sent = Date.now();
          dc.send("hello");
          pc1.sent = sent;
        }, 300);
      },
      withPc2(pc2) {
        pc2.ondatachannel = ({ channel }) => {
          channel.onmessage = () => {
            clearTimeout(timer);
            resolve(Date.now());
          };
        };
      },
    }).then(([pc1, pc2]) => done.then((at) => {
      console.log("delivered after " + (at - pc1.sent) + " ms");
      pc1.close();
      pc2.close();
    }));
  });
  await done;
  setTimeout(() => process.exit(0), 100);
})().catch((error) => { console.log(String(error)); process.exit(1); });
`;

function deliver(env) {
  const result = spawnSync(process.execPath, ["-e", child], {
    encoding: "utf8",
    env: { ...process.env, DCX_TEST_DROP_DATA_PACKET: "3", ...env },
    timeout: 30000,
    killSignal: "SIGKILL",
  });
  const match = /delivered after (\d+) ms/.exec(result.stdout);
  return { result, ms: match ? Number(match[1]) : null };
}

test("dcSCTP: a lost last packet is resent by the probe timeout, not the RTO", (t) => {
  const { result, ms } = deliver({ DCX_BBR3: "1", DCX_PACING: "1" });
  t.comment(result.stdout.trim());
  t.equal(result.signal, null, "the process did not hang");
  t.ok(ms !== null && ms < 150, `delivered in under 150 ms (${ms} ms)`);
  t.end();
});

test("dcSCTP: without a DCX_* variable the RTO resends the lost last packet", (t) => {
  const { result, ms } = deliver({});
  t.comment(result.stdout.trim());
  t.equal(result.signal, null, "the process did not hang");
  t.ok(ms !== null && ms >= 300, `delivered by the RTO (${ms} ms)`);
  t.end();
});
