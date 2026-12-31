"use strict";

const test = require("tape");

const { RTCVideoSource, RTCVideoSink } = require("..").nonstandard;
const { negotiateRTCPeerConnections } = require("./lib/pc");
const { I420Frame } = require("./lib/frame");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Sends every source over one connection and returns, per source, a function
// that measures how long the receiver held its frames (ms, averaged).
async function connect(sources) {
  const tracks = sources.map((source) => source.createTrack());
  const received = [];
  const [pc1, pc2] = await negotiateRTCPeerConnections({
    withPc1(pc1) {
      tracks.forEach((track) => pc1.addTrack(track));
    },
    withPc2(pc2) {
      pc2.ontrack = ({ track }) => received.push(track);
    },
  });
  // Without a sink, the receiver has nothing to decode for.
  const sinks = received.map((track) => new RTCVideoSink(track));
  const frame = new I420Frame(320, 240);
  const interval = setInterval(() => {
    sources.forEach((source) => source.onFrame(frame));
  }, 33);
  const mids = pc1.getTransceivers().map((transceiver) => transceiver.mid);
  const inbound = async () => {
    const stats = [...(await pc2.getStats()).values()];
    return mids.map((mid) =>
      stats.find((s) => s.type === "inbound-rtp" && s.mid === mid),
    );
  };
  return {
    async heldMs(ms) {
      const before = await inbound();
      await wait(ms);
      const after = await inbound();
      return after.map(
        (s, i) =>
          (1000 * (s.jitterBufferDelay - before[i].jitterBufferDelay)) /
          (s.jitterBufferEmittedCount - before[i].jitterBufferEmittedCount),
      );
    },
    close() {
      clearInterval(interval);
      sinks.forEach((sink) => sink.stop());
      tracks.forEach((track) => track.stop());
      pc1.close();
      pc2.close();
    },
  };
}

test("RTCVideoSource playoutDelay: getter, setter and range", (t) => {
  t.equal(new RTCVideoSource().playoutDelay, null);
  t.equal(new RTCVideoSource({ isScreencast: true }).playoutDelay, null);
  const source = new RTCVideoSource({ playoutDelay: 0 });
  t.equal(source.playoutDelay, 0);
  source.playoutDelay = 40950;
  t.equal(source.playoutDelay, 40950);
  for (const bad of [-1, 40951, 1.5, NaN, Infinity, "10"]) {
    t.throws(() => {
      source.playoutDelay = bad;
    }, RangeError);
    t.throws(() => new RTCVideoSource({ playoutDelay: bad }), RangeError);
  }
  t.equal(source.playoutDelay, 40950, "a rejected value changes nothing");
  source.playoutDelay = null;
  t.equal(source.playoutDelay, null);
  t.end();
});

test("RTCVideoSource playoutDelay: each source gets its own delay, and it can change", async (t) => {
  const slow = new RTCVideoSource({ playoutDelay: 500 });
  const fast = new RTCVideoSource({ playoutDelay: 0 });
  const connection = await connect([slow, fast]);
  try {
    await wait(3000);
    const [slowMs, fastMs] = await connection.heldMs(1500);
    t.ok(slowMs > 350, `500 ms source is held (${Math.round(slowMs)} ms)`);
    t.ok(fastMs < 100, `0 ms source is not held (${Math.round(fastMs)} ms)`);

    slow.playoutDelay = 0;
    await wait(3000);
    const [changedMs] = await connection.heldMs(1500);
    t.ok(changedMs < 100, `after a change to 0 (${Math.round(changedMs)} ms)`);
  } finally {
    connection.close();
  }
  t.end();
});
