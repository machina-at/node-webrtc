#!/usr/bin/env node
/* eslint no-console:0 */
"use strict";

// Fetches net/dcsctp and media/sctp at the commit the prebuilt libwebrtc was
// built from and applies patches/dcsctp/dcsctp.patch to them. CMakeLists.txt compiles the
// files listed in patches/dcsctp/sources.txt from here into the addon, so
// that they are linked instead of the members of the same name in
// libwebrtc.a / webrtc.lib.
//
// The patch adds congestion control ported from QUIC (quiche Reno with PRR
// and HyStart, quiche BBRv3, pacing), selected at run time with DCX_*
// environment variables. With none of them set, dcSCTP behaves as before.
// It also fixes media/sctp/dcsctp_transport.cc: a data channel that the remote
// opens on a stream id whose previous channel is still waiting for its reset
// to be answered no longer takes that answer as its own.
//
//   node scripts/prepare-dcsctp.js <prebuilt dir> <output dir>

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const TAR =
  process.platform === "win32"
    ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "tar";

const PATCH = path.join(__dirname, "..", "patches", "dcsctp", "dcsctp.patch");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with ${result.status}`,
    );
  }
}

async function fetchWithRetry(url, attempts = 5) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url);
    if (response.ok || attempt === attempts) {
      return response;
    }
    console.error(`GET ${url} returned ${response.status}, retrying`);
    await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
  }
}

function webrtcCommit(prebuiltDir) {
  const line = fs
    .readFileSync(path.join(prebuiltDir, "VERSIONS"), "utf8")
    .split(/\r?\n/)
    .find((l) => l.startsWith("WEBRTC_COMMIT="));
  if (!line) {
    throw new Error(`No WEBRTC_COMMIT in ${prebuiltDir}/VERSIONS`);
  }
  return line.slice("WEBRTC_COMMIT=".length).trim();
}

async function main() {
  const [prebuiltDir, outDir] = process.argv
    .slice(2)
    .map((p) => path.resolve(p));
  if (!prebuiltDir || !outDir) {
    throw new Error("usage: prepare-dcsctp.js <prebuilt dir> <output dir>");
  }
  const commit = webrtcCommit(prebuiltDir);
  const stamp = path.join(outDir, "STAMP");
  const patchHash = crypto
    .createHash("sha256")
    .update(fs.readFileSync(PATCH))
    .digest("hex");
  const want = `${commit} ${patchHash}`;
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8") === want) {
    console.log(outDir);
    return;
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  for (const dir of ["net/dcsctp", "media/sctp"]) {
    const dest = path.join(outDir, ...dir.split("/"));
    fs.mkdirSync(dest, { recursive: true });
    const url = `https://webrtc.googlesource.com/src/+archive/${commit}/${dir}.tar.gz`;
    console.error(`GET ${url}`);
    const response = await fetchWithRetry(url);
    if (!response.ok) {
      throw new Error(`GET ${url} returned ${response.status}`);
    }
    const archive = path.join(
      os.tmpdir(),
      `${dir.replace("/", "-")}-${commit}.tar.gz`,
    );
    fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
    run(TAR, ["-xzf", archive, "-C", dest]);
    fs.rmSync(archive);
  }

  // The output dir is inside this repository; keep git from treating the
  // patch as one against the repository.
  run("git", ["apply", "-p1", PATCH], {
    cwd: outDir,
    env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(outDir) },
  });
  fs.writeFileSync(stamp, want);
  console.log(outDir);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
