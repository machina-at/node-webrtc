"use strict";

const { spawnSync } = require("child_process");
const path = require("path");
const test = require("tape");

// A peer frees the SCTP stream id of a closed data channel as soon as its own
// side of the close is done, and may open a new channel on that id at once.
// The other peer can still be waiting for the answer to its own stream reset
// (the answer was lost). libwebrtc then closes the old channel to make room
// for the new one, and the answer that arrives later used to mark the new
// channel's stream as reset: the new channel could open, but the first message
// it sent closed it.
//
// DCX_TEST_DROP_RECONFIG_RESPONSE=2 drops the second RE-CONFIG response this
// process sends: pc1's answer to pc2's reset of channel "a". pc1 is done with
// "a" at once and opens "b" on the same id; pc2 only finishes "a" after its
// reset is retransmitted, after "b" has opened.
const child = `
const { negotiateRTCPeerConnections } = require(${JSON.stringify(path.join(__dirname, "lib", "pc"))});
const log = [];
(async () => {
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout: " + log.join(","))), 15000);
    negotiateRTCPeerConnections({
      withPc1(pc1) {
        const a = pc1.createDataChannel("a");
        a.onopen = () => setTimeout(() => a.close(), 200);
        a.onclose = () => {
          log.push("pc1 a closed");
          const b = pc1.createDataChannel("b");
          log.push("ids " + a.id + " " + b.id);
          b.onmessage = ({ data }) => {
            clearTimeout(timer);
            resolve(String(data));
          };
        };
      },
      withPc2(pc2) {
        pc2.ondatachannel = ({ channel }) => {
          channel.onclose = () => log.push("pc2 " + channel.label + " closed");
          if (channel.label !== "b") return;
          channel.onopen = () => {
            log.push("pc2 b open");
            setTimeout(() => {
              log.push("pc2 b " + channel.readyState + " before send");
              try {
                channel.send("hello");
              } catch (error) {
                log.push("pc2 send threw " + error);
              }
            }, 3000);
          };
        };
      },
    }).then(([pc1, pc2]) => done.finally(() => { pc1.close(); pc2.close(); }));
  });
  console.log("received " + (await done));
  console.log(log.join(","));
  process.exit(0);
})().catch((error) => { console.log(String(error)); process.exit(1); });
`;

test("a data channel opened on a stream id the remote has not finished closing can send", (t) => {
  const result = spawnSync(process.execPath, ["-e", child], {
    encoding: "utf8",
    env: { ...process.env, DCX_TEST_DROP_RECONFIG_RESPONSE: "2" },
    timeout: 30000,
    killSignal: "SIGKILL",
  });
  const [first, second = ""] = result.stdout.trim().split("\n");
  t.comment(second || first);
  t.equal(result.signal, null, "the process did not hang");
  t.equal(first, "received hello", "pc2's message on the new channel arrived");
  const ids = /ids (\d+) (\d+)/.exec(result.stdout);
  t.ok(ids && ids[1] === ids[2], "the new channel reused the stream id");
  t.end();
});
