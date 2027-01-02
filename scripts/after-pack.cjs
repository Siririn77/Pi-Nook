"use strict";

const { existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");

/**
 * Copy the root package.json next to the packaged app resources for the
 * packaged `nook` CLI (`bin/lib/nook-client.mjs` reads ../../package.json for
 * its version). Done in afterPack instead of extraResources: electron-builder
 * excludes every extraResources source from app files, which previously
 * removed package.json from app.asar and broke the packaged sanity check.
 */
module.exports = async function afterPack(context) {
  const projectDir = context?.packager?.projectDir;
  const appOutDir = context?.appOutDir;
  if (!projectDir || !appOutDir) return;
  const productFilename = context?.packager?.appInfo?.productFilename || "Pi Nook";
  const candidates = [
    path.join(appOutDir, "resources"),
    path.join(appOutDir, `${productFilename}.app`, "Contents", "Resources"),
    path.join(appOutDir, "Contents", "Resources"),
  ];
  const resourcesDir = candidates.find((dir) => existsSync(dir)) || candidates[0];
  mkdirSync(resourcesDir, { recursive: true });
  const source = path.join(projectDir, "package.json");
  const target = path.join(resourcesDir, "package.json");
  writeFileSync(target, readFileSync(source, "utf8"), { mode: 0o644 });
};
