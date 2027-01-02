"use strict";

const dgram = require("dgram");

const DELAY_MS = 35;

// Connects pc1 and pc2 through a UDP relay on loopback that delays every packet
// by 35 ms plus `jitterMs(now)`, in order, and lets at most `kbps` through from
// pc1 to pc2 (a queue longer than a second drops).
async function connectThroughRelay(
  pc1,
  pc2,
  { jitterMs = () => 0, kbps = Infinity },
) {
  const near2 = dgram.createSocket("udp4");
  const near1 = dgram.createSocket("udp4");
  for (const socket of [near1, near2]) {
    await new Promise((resolve) => socket.bind(0, "127.0.0.1", resolve));
  }
  const timers = new Set();
  function pipe(rate) {
    let last = 0;
    let free = 0;
    return (size, deliver) => {
      const now = Date.now();
      const sent = Math.max(free, now) + (size * 8) / rate;
      if (sent - now > 1000) {
        return;
      }
      free = sent;
      last = Math.max(last, sent + DELAY_MS + jitterMs(now));
      const timer = setTimeout(() => {
        timers.delete(timer);
        deliver();
      }, last - now);
      timers.add(timer);
    };
  }
  const candidates = {};
  const sources = {};
  // ICE pings from every network interface. Relaying more than the first one
  // would let it move between pairs, which restarts the bandwidth estimate.
  function relay(from, pipeTo, to, socket) {
    return (data, source) => {
      sources[from] ??= source;
      if (source.port !== sources[from].port) {
        return;
      }
      pipeTo(data.length, () => {
        const { port, address } = sources[to] ?? candidates[to];
        socket.send(data, port, address);
      });
    };
  }
  near1.on("message", relay("pc1", pipe(kbps), "pc2", near2));
  near2.on("message", relay("pc2", pipe(Infinity), "pc1", near1));

  // Hands the relay's address to the other side instead of the real one.
  function firstHostCandidate(pc) {
    return new Promise((resolve) => {
      pc.addEventListener("icecandidate", ({ candidate }) => {
        const fields = candidate?.candidate.split(" ") ?? [];
        if (
          fields[2]?.toLowerCase() === "udp" &&
          fields[7] === "host" &&
          !fields[4].includes(":")
        ) {
          resolve({ candidate, fields });
        }
      });
    });
  }
  async function redirect(found, name, other, socket) {
    const { candidate, fields } = await found;
    candidates[name] = { address: fields[4], port: Number(fields[5]) };
    fields[4] = "127.0.0.1";
    fields[5] = String(socket.address().port);
    await other.addIceCandidate({
      candidate: fields.join(" "),
      sdpMid: candidate.sdpMid,
      sdpMLineIndex: candidate.sdpMLineIndex,
    });
  }
  function withoutCandidates({ type, sdp }) {
    return {
      type,
      sdp: sdp
        .split("\r\n")
        .filter((line) => !line.startsWith("a=candidate"))
        .join("\r\n"),
    };
  }
  const connected = new Promise((resolve) => {
    pc1.addEventListener("connectionstatechange", () => {
      if (pc1.connectionState === "connected") {
        resolve();
      }
    });
  });
  const found1 = firstHostCandidate(pc1);
  const found2 = firstHostCandidate(pc2);
  await pc1.setLocalDescription(await pc1.createOffer());
  await pc2.setRemoteDescription(withoutCandidates(pc1.localDescription));
  await pc2.setLocalDescription(await pc2.createAnswer());
  await pc1.setRemoteDescription(withoutCandidates(pc2.localDescription));
  await Promise.all([
    redirect(found1, "pc1", pc2, near2),
    redirect(found2, "pc2", pc1, near1),
  ]);
  await connected;

  return () => {
    timers.forEach(clearTimeout);
    near1.close();
    near2.close();
  };
}

module.exports = { connectThroughRelay };
