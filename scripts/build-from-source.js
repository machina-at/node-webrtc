#!/usr/bin/env node
/* eslint no-console:0, no-process-env:0 */
"use strict";

const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { platform, arch, buildFolder } = require("./build-vars.js");

const args = ["-O", buildFolder, "-a", arch];

if (process.env.LIBWEBRTC_PREBUILT_DIR) {
  args.push(`--CDLIBWEBRTC_PREBUILT_DIR=${process.env.LIBWEBRTC_PREBUILT_DIR}`);
}

// dcSCTP with the congestion control from patches/dcsctp (see
// scripts/prepare-dcsctp.js). Only for the prebuilt libwebrtc, whose commit is
// known from its VERSIONS file.
function prepareDcsctp() {
  if (!process.env.LIBWEBRTC_PREBUILT_DIR) {
    return;
  }
  const out = path.resolve(__dirname, "..", buildFolder, "dcsctp");
  const { status } = spawnSync(
    process.execPath,
    [
      path.join(__dirname, "prepare-dcsctp.js"),
      process.env.LIBWEBRTC_PREBUILT_DIR,
      out,
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  if (status) {
    throw new Error("prepare-dcsctp.js failed");
  }
  args.push(`--CDDCSCTP_PATCHED_DIR=${out.replace(/\\/g, "/")}`);
}

if (process.env.DEBUG) {
  args.push(...["--debug", "--CDCMAKE_EXPORT_COMPILE_COMMANDS=1"]);
}

if (platform === "win32") {
  args.push(...["-G", "Ninja"]);
}

if (arch !== os.arch()) {
  args.push(
    `--CDCMAKE_TOOLCHAIN_FILE=toolchains/${platform}-${arch}.toolchain`,
  );
}

function main() {
  // Resolve cmake-js path before modifying PATH, since it lives in node_modules/.bin
  const cmakeJs = path.resolve(
    __dirname,
    "..",
    "node_modules",
    ".bin",
    "cmake-js",
  );

  if (platform === "win32") {
    // Explicitly find the real rc.exe from the Windows SDK and pass it to
    // CMake, since cmake-js may still find the npm "rc" package otherwise.
    const { stdout } = spawnSync("where", ["rc.exe"], { encoding: "utf-8" });
    // `where` ends its output with a newline; passed on, it would cut the
    // command line there and drop the arguments after it.
    const rc = stdout && stdout.split(/\r?\n/)[0].trim();
    if (rc) {
      args.push(`--CDCMAKE_RC_COMPILER="${rc.replace(/\\/g, "/")}"`);
    }
  }

  prepareDcsctp();

  console.log("Running cmake-js " + args.join(" "));
  let { status } = spawnSync(cmakeJs, ["configure", ...args], {
    shell: true,
    stdio: "inherit",
  });
  if (status) {
    throw new Error("cmake-js configure failed for wrtc");
  }

  console.log("Running cmake-js build");
  status = spawnSync(cmakeJs, ["build", ...args], {
    shell: true,
    stdio: "inherit",
  }).status;
  if (status) {
    throw new Error("cmake-js build failed for wrtc");
  }

  console.log("Built wrtc");
}

module.exports = main;

if (require.main === module) {
  main();
}
