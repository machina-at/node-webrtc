"use strict";

const { spawnSync } = require("child_process");
const path = require("path");
const test = require("tape");

// patches/dcsctp adds congestion control ported from QUIC to dcSCTP, picked
// with DCX_* environment variables that are read once per process. Each case
// runs in a child process that sends 1 MB over a data channel and checks that
// every byte arrived in order. DCX_TRACE=2 prints a SCTPTRACE line on every
// SACK, but only from the QUIC congestion controllers, so it also shows which
// code ran.
const child = `
const { negotiateRTCPeerConnections } = require(${JSON.stringify(path.join(__dirname, "lib", "pc"))});
const TOTAL = 1 << 20;
const CHUNK = 16 * 1024;
(async () => {
  let dc1;
  const done = new Promise((resolve, reject) => {
    negotiateRTCPeerConnections({
      withPc1(pc1) {
        dc1 = pc1.createDataChannel("x");
        dc1.onopen = () => {
          for (let sent = 0; sent < TOTAL; sent += CHUNK) {
            const chunk = new Uint8Array(CHUNK);
            for (let i = 0; i < CHUNK; i++) chunk[i] = (sent + i) & 0xff;
            dc1.send(chunk);
          }
        };
      },
      withPc2(pc2) {
        pc2.ondatachannel = ({ channel }) => {
          let received = 0;
          channel.binaryType = "arraybuffer";
          channel.onmessage = ({ data }) => {
            const bytes = new Uint8Array(data);
            for (let i = 0; i < bytes.length; i++) {
              if (bytes[i] !== ((received + i) & 0xff)) {
                reject(new Error("byte " + (received + i) + " is wrong"));
                return;
              }
            }
            received += bytes.length;
            if (received === TOTAL) resolve(received);
          };
        };
      },
    }).then(([pc1, pc2]) => done.finally(() => { pc1.close(); pc2.close(); }));
  });
  console.log("received " + (await done));
  process.exit(0);
})().catch((error) => { console.log(String(error)); process.exit(1); });
`;

function transfer(env) {
  return spawnSync(process.execPath, ["-e", child], {
    encoding: "utf8",
    env: { ...process.env, DCX_TRACE: "2", ...env },
    timeout: 60000,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024 * 1024,
  });
}

const cases = [
  {
    name: "no DCX_* variable (RFC 9260 congestion control)",
    env: {},
    trace: null,
  },
  {
    name: "quiche Reno + quic-go pacer",
    env: { DCX_QUICHE: "1", DCX_PACING: "1", DCX_GOPACER: "1", DCX_ILL: "1" },
    trace: "SCTPTRACE",
  },
  {
    name: "quiche BBRv3",
    env: { DCX_BBR3: "1", DCX_PACING: "1" },
    trace: "bbr3 mode=",
  },
  // DCX_BBR3_LO picks how a loss lowers bandwidth_lo (quiche's BBQ7/8/9).
  // DCX_TEST_DROP_DATA_PACKET drops one packet in the middle, so the loss
  // takes that path.
  ...["7", "8", "9"].map((lo) => ({
    name: `quiche BBRv3, DCX_BBR3_LO=${lo}, one packet lost`,
    env: {
      DCX_BBR3: "1",
      DCX_PACING: "1",
      DCX_BBR3_LO: lo,
      DCX_TEST_DROP_DATA_PACKET: "40",
    },
    trace: "bbr3 mode=",
  })),
];

for (const { name, env, trace } of cases) {
  test(`dcSCTP congestion control: ${name}`, (t) => {
    const result = transfer(env);
    if (result.signal !== null || result.status !== 0) {
      t.comment(
        `child: ${result.error} stdout=${result.stdout} stderr=${result.stderr.slice(-500)}`,
      );
    }
    t.equal(result.signal, null, "the process did not hang");
    t.equal(
      result.stdout.trim(),
      `received ${1 << 20}`,
      "1 MB arrived in order",
    );
    if (trace === null) {
      t.notOk(
        result.stderr.includes("SCTPTRACE"),
        "the QUIC congestion control stayed off",
      );
    } else {
      t.ok(result.stderr.includes(trace), `the patched dcSCTP ran (${trace})`);
    }
    t.end();
  });
}
