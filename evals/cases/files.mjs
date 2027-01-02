import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdirSync, writeFileSync, rmSync, existsSync, symlinkSync, realpathSync, truncateSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
await build({ entryPoints: ["electron/files.ts"], bundle: true, format: "esm", outfile: "/tmp/files-mod.mjs", platform: "node" });
const mod = await import(pathToFileURL("/tmp/files-mod.mjs").href);
const root = "/tmp/files-test-root";
const root2 = "/tmp/files-test-root2";
const agent = "/tmp/files-test-agent";
rmSync(root, { recursive: true, force: true });
rmSync(root2, { recursive: true, force: true });
rmSync(agent, { recursive: true, force: true });
mkdirSync(path.join(root, "src"), { recursive: true });
mkdirSync(path.join(root, "node_modules/pkg"), { recursive: true });
mkdirSync(path.join(root2, "nested"), { recursive: true });
writeFileSync(path.join(root, "src", "hello.ts"), "export const x = 42;\n");
writeFileSync(path.join(root, "README.md"), "# Hello\n");
writeFileSync(path.join(root, "image.bin"), Buffer.from([0, 1, 2, 3, 0, 255]));
writeFileSync(path.join(root, "node_modules/pkg/index.js"), "ignored");
const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
writeFileSync(path.join(root, "pic.png"), pngBytes);
const bigPngBytes = Buffer.alloc(64 * 1024, 0x41);
writeFileSync(path.join(root, "big.png"), bigPngBytes);
writeFileSync(path.join(root2, "nested", "a.txt"), "a\n");
let fail = 0;
const ok = (cond, msg) => { if (!cond) { fail++; console.log("FAIL", msg); } };
const list = await mod.listWorkspaceFiles(root);
ok(list.files.includes("src/hello.ts"), "list text");
ok(list.files.includes("image.bin"), "list binary");
ok(!list.files.some((f) => f.startsWith("node_modules/")), "ignore node_modules");
// Root directory mtime invalidates the list cache without waiting for TTL.
writeFileSync(path.join(root, "new-root-file.txt"), "new\n");
const listAfterCreate = await mod.listWorkspaceFiles(root);
ok(listAfterCreate.files.includes("new-root-file.txt"), "list cache invalidates on root change");
const concurrentLists = await Promise.all([mod.listWorkspaceFiles(root2), mod.listWorkspaceFiles(root2), mod.listWorkspaceFiles(root2)]);
ok(concurrentLists.every((item) => item === concurrentLists[0]) && concurrentLists[0].files.includes("nested/a.txt"), "concurrent listWorkspaceFiles shares in-flight walk");
ok(typeof mod.clearWorkspaceFileListCache === "function", "list cache clear helper exported");
mod.clearWorkspaceFileListCache(root2);
const refreshedList = await mod.listWorkspaceFiles(root2);
ok(refreshedList !== concurrentLists[0] && refreshedList.files.includes("nested/a.txt"), "list cache clear forces a fresh walk");
const text = await mod.readWorkspaceFile(root, "src/hello.ts");
ok(text.kind === "text" && text.text.includes("42") && text.relativePath === "src/hello.ts", "read text");
const bin = await mod.readWorkspaceFile(root, "image.bin");
ok(bin.kind === "binary" && bin.path.endsWith("image.bin"), "read binary");
const img = await mod.readWorkspaceFile(root, "pic.png");
ok(img.kind === "image" && img.data && Buffer.from(img.data, "base64").equals(pngBytes), "read image");
ok(!("preview" in img), "image result omits duplicate preview field");
const bigImg = await mod.readWorkspaceFile(root, "big.png");
const imagePayloadBytes = Buffer.byteLength(JSON.stringify(bigImg));
const imageBase64Bytes = Buffer.byteLength(bigImg.data);
ok(imagePayloadBytes > imageBase64Bytes && imagePayloadBytes < imageBase64Bytes + 512, `image IPC payload carries one base64 copy (${imagePayloadBytes} vs ${imageBase64Bytes})`);
ok(Buffer.from(bigImg.data, "base64").equals(bigPngBytes), "large image data decodes intact");
let blocked = false;
try { await mod.readWorkspaceFile(root, "../files-test-agent/nope"); } catch { blocked = true; }
ok(blocked, "path guard ..");
let absBlocked = false;
try { await mod.readWorkspaceFile(root, "/etc/passwd"); } catch { absBlocked = true; }
ok(absBlocked, "path guard absolute");
let missing = false;
try { await mod.readWorkspaceFile(root, "nope.txt"); } catch { missing = true; }
ok(missing, "missing file");
const staged = mod.stageAttachment(agent, { name: "../evil name.bin", mimeType: "application/octet-stream", dataBase64: Buffer.from("hello").toString("base64") });
ok(existsSync(staged.path) && staged.path.includes(path.join(agent, "attachments")) && staged.path.endsWith("evil_name.bin"), "stage sanitized path");
ok(staged.size === 5, "stage size");

// ----- audio MIME mappings, workspace file resolution and audio read -----
ok(
  mod.mimeForName("tone.wav") === "audio/wav" &&
    mod.mimeForName("clip.mp3") === "audio/mpeg" &&
    mod.mimeForName("voice.ogg") === "audio/ogg" &&
    mod.mimeForName("voice.oga") === "audio/ogg" &&
    mod.mimeForName("song.m4a") === "audio/mp4" &&
    mod.mimeForName("sfx.aac") === "audio/aac" &&
    mod.mimeForName("master.flac") === "audio/flac" &&
    mod.mimeForName("memo.opus") === "audio/ogg" &&
    mod.mimeForName("clip.weba") === "audio/webm",
  "audio MIME mapping",
);
ok(mod.AUDIO_MIME_BY_EXT?.[".wav"] === "audio/wav" && mod.AUDIO_MIME_BY_EXT?.[".mp3"] === "audio/mpeg", "audio MIME map exported");

const outsideAudioDir = "/tmp/files-test-outside-audio";
rmSync(outsideAudioDir, { recursive: true, force: true });
mkdirSync(outsideAudioDir, { recursive: true });
const wavBytes = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([36, 0, 0, 0]),
  Buffer.from("WAVEfmt "),
  Buffer.from([16, 0, 0, 0, 1, 0, 1, 0, 0x44, 0xac, 0, 0, 0x88, 0x58, 1, 0, 2, 0, 16, 0]),
  Buffer.from("data"),
  Buffer.from([8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
]);
writeFileSync(path.join(root, "tone.wav"), wavBytes);
writeFileSync(path.join(root, ".env"), "SECRET=1\n");
writeFileSync(path.join(root, "auth.json"), "{}\n");
writeFileSync(path.join(outsideAudioDir, "outside.wav"), wavBytes);
symlinkSync(path.join(outsideAudioDir, "outside.wav"), path.join(root, "escape.wav"));
writeFileSync(path.join(root, "huge.wav"), "");
truncateSync(path.join(root, "huge.wav"), mod.MAX_STAGE_BYTES + 1);

const rootReal = realpathSync(root);
const resolvedInside = mod.resolveWorkspaceFilePath(root, "src/hello.ts");
ok(resolvedInside === path.join(rootReal, "src", "hello.ts") && path.isAbsolute(resolvedInside), "resolveWorkspaceFilePath accepts inside file");
for (const [bad, label] of [
  ["/etc/passwd", "absolute path"],
  ["../files-test-root2/nested/a.txt", "parent traversal"],
  ["nope.txt", "missing file"],
  ["src", "directory"],
  ["escape.wav", "symlink outside workspace"],
  [".env", "sensitive"],
  ["auth.json", "sensitive"],
]) {
  let rejected = false;
  try {
    mod.resolveWorkspaceFilePath(root, bad);
  } catch {
    rejected = true;
  }
  ok(rejected, `resolveWorkspaceFilePath rejects ${label}`);
}

const audio = await mod.readWorkspaceAudio(root, "tone.wav");
ok(
  audio.name === "tone.wav" &&
    audio.relativePath === "tone.wav" &&
    audio.mimeType === "audio/wav" &&
    audio.size === wavBytes.length &&
    Buffer.from(audio.dataBase64, "base64").equals(wavBytes),
  "readWorkspaceAudio returns base64/mime/size for WAV",
);
for (const [bad, needle, label] of [
  ["README.md", "not an audio", "non-audio file"],
  ["missing.wav", "not found", "missing audio"],
  ["/etc/passwd", "relative", "absolute audio path"],
  ["../files-test-root2/nested/a.txt", "outside", "audio traversal"],
  ["escape.wav", "outside", "audio symlink escape"],
  [".env", "sensitive", "sensitive audio path"],
  ["huge.wav", "too large", "oversized audio"],
]) {
  let message = "";
  try {
    await mod.readWorkspaceAudio(root, bad);
  } catch (error) {
    message = String(error?.message || error).toLowerCase();
  }
  ok(message.includes(needle), `readWorkspaceAudio rejects ${label}: ${message}`);
}
rmSync(outsideAudioDir, { recursive: true, force: true });
console.log(fail ? `FAILED ${fail}` : "FILES_OK");
process.exit(fail ? 1 : 0);
