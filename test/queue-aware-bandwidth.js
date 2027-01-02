"use strict";

const test = require("tape");

const { RTCPeerConnection, RTCRtpSender } = require("..");
const { RTCVideoSource, RTCVideoSink } = require("..").nonstandard;
const { connectThroughRelay } = require("./lib/relay");

const WIDTH = 1280;
const HEIGHT = 720;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Text-like lines: a scroll changes the whole picture, a still screen nothing.
function createPage() {
  const rows = 6000;
  const page = new Uint8Array(WIDTH * rows);
  for (let y = 0; y < rows; y++) {
    const line = Math.floor(y / 20);
    for (let x = 0; x < WIDTH; x++) {
      const ink =
        y % 20 < 14 && ((x * 7919) ^ (line * 104729)) & (4 << ((x + y) % 5));
      page[y * WIDTH + x] = ink ? 30 : 235;
    }
  }
  return page;
}

// Shows a page the way a shared browser does, still for a second and scrolled
// for the next, over `network` and measures the sender.
async function measure(network) {
  const pc1 = new RTCPeerConnection();
  const pc2 = new RTCPeerConnection();
  const source = new RTCVideoSource({ isScreencast: true, playoutDelay: 0 });
  const track = source.createTrack();
  const sinks = [];
  pc2.ontrack = (event) => sinks.push(new RTCVideoSink(event.track));
  track.contentHint = "text";
  pc1.addTrack(track);
  const { codecs } = RTCRtpSender.getCapabilities("video");
  function isAV1({ mimeType }) {
    return mimeType === "video/AV1";
  }
  pc1
    .getTransceivers()[0]
    .setCodecPreferences([
      ...codecs.filter(isAV1),
      ...codecs.filter((codec) => !isAV1(codec)),
    ]);
  const closeRelay = await connectThroughRelay(pc1, pc2, network);

  const page = createPage();
  const data = new Uint8ClampedArray((WIDTH * HEIGHT * 3) / 2).fill(128);
  let frames = 0;
  let top = 0;
  const interval = setInterval(() => {
    if (frames % 60 >= 30) {
      top += 12;
    } else if (frames % 30 === 0) {
      top += 400;
    }
    top %= page.length / WIDTH - HEIGHT;
    frames++;
    data.set(page.subarray(top * WIDTH, (top + HEIGHT) * WIDTH));
    source.onFrame({ width: WIDTH, height: HEIGHT, data });
  }, 33);
  async function read() {
    const stats = [...(await pc1.getStats()).values()];
    return {
      outbound: stats.find(
        (s) => s.type === "outbound-rtp" && s.kind === "video",
      ),
      // Only the pair in use has an estimate, and none while sending is paused
      // because too much is waiting.
      estimate:
        stats.find((s) => "availableOutgoingBitrate" in s)
          ?.availableOutgoingBitrate ?? 0,
    };
  }
  try {
    await wait(6000);
    const before = await read();
    const estimates = [];
    for (let i = 0; i < 24; i++) {
      await wait(250);
      estimates.push((await read()).estimate);
    }
    const after = await read();
    const packets = after.outbound.packetsSent - before.outbound.packetsSent;
    const queued =
      after.outbound.totalPacketSendDelay -
      before.outbound.totalPacketSendDelay;
    estimates.sort((a, b) => a - b);
    return {
      lowestKbps: Math.round(estimates[0] / 1000),
      medianKbps: Math.round(estimates[12] / 1000),
      queuedMs: Math.round((1000 * queued) / packets),
    };
  } finally {
    clearInterval(interval);
    sinks.forEach((sink) => sink.stop());
    track.stop();
    pc1.close();
    pc2.close();
    closeRelay();
  }
}

test("jitter without a queue does not lower the send rate", async (t) => {
  const { lowestKbps, queuedMs } = await measure({
    jitterMs: (now) => 60 * Math.sin((now / 700) * Math.PI) ** 8,
  });
  t.ok(lowestKbps > 1500, `the estimate stays up (${lowestKbps} kbps)`);
  t.ok(queuedMs < 100, `packets leave at once (${queuedMs} ms)`);
  t.end();
});

test("a standing queue still lowers the send rate", async (t) => {
  const { medianKbps } = await measure({ kbps: 800 });
  t.ok(medianKbps > 100, `the link is used (${medianKbps} kbps)`);
  t.ok(
    medianKbps < 1600,
    `the estimate comes down to an 800 kbps link (${medianKbps} kbps)`,
  );
  t.end();
});
