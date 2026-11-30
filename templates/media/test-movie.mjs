import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BufferSource, BufferTarget } from "mediabunny";
import { writePrivateMovie } from "./private-movie.ts";

const dir = await mkdtemp(join(tmpdir(), "synthetic-movie-"));
const marker = "SYNTHETIC-CAMERA";
const run = (program, args) => execFileSync(program, args, {encoding: "utf8"});
const probe = path => JSON.parse(run("ffprobe", [
  "-v", "error", "-show_format", "-show_streams", "-of", "json", path,
]));
const hash = (path, stream) => run("ffmpeg", [
  "-v", "error", "-i", path, "-map", stream, "-f", "hash", "-",
]).trim();

try {
  for (const [codec, audio, flags] of [
    ["libx264", "aac", ["-bsf:v", "h264_metadata=sei_user_data=00112233445566778899aabbccddeeff+" + marker]],
    ["libx265", "aac", ["-x265-params", "log-level=error:pools=1"]],
    ["prores_ks", "pcm_s16le", []],
  ]) {
    const src = join(dir, codec + ".mov");
    const out = join(dir, codec + "-clean.mov");
    run("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=96x64:rate=10:duration=1",
      "-f", "lavfi", "-i", "sine=sample_rate=48000:duration=1",
      "-c:v", codec, "-threads", "1", ...flags, "-c:a", audio,
      "-timecode", "01:02:03:04", "-movflags", "use_metadata_tags",
      "-metadata", "com.apple.quicktime.location.ISO6709=+00.0000+000.0000/",
      "-metadata", "com.apple.quicktime.model=" + marker, "-metadata", "creation_time=2014-07-21T02:03:04Z",
      src,
    ]);
    const input = await readFile(src);
    assert.ok(input.includes(marker));
    const before = probe(src);
    assert.ok(before.streams.some(s => s.codec_tag_string === "tmcd"));
    const target = new BufferTarget();
    await writePrivateMovie(new BufferSource(input), target);
    const clean = Buffer.from(target.buffer);
    assert.equal(clean.includes(marker), false);
    assert.equal(clean.includes("+00.0000"), false);
    await writeFile(out, clean);
    const after = probe(out);
    assert.deepEqual(after.streams.map(s => s.codec_type), ["video", "audio"]);
    assert.equal(after.format.tags?.creation_time, undefined);
    for (const stream of ["0:v:0", "0:a:0"]) assert.equal(hash(src, stream), hash(out, stream));
    console.log(codec + ": private records removed; decoded video and audio match");
  }
  // A normal Android-style MP4 must use the AV-container path, even when its extension is generic.
  const mp4 = join(dir, "synthetic.mp4");
  run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=size=32x32:rate=2", "-frames:v", "2",
    "-c:v", "libx264", "-threads", "1", "-metadata", "comment=" + marker, mp4]);
  const { makeShareCopy } = await import("./upload.mjs");
  const { privateMovieFile } = await import("./private-movie.ts");
  const selected = new File([await readFile(mp4)], "original-private-name.mp4", { type: "video/mp4" });
  await assert.rejects(makeShareCopy(selected));
  const shared = await makeShareCopy(selected, { movie: privateMovieFile });
  assert.equal(shared.name, "video.mov");
  assert.equal(shared.lastModified, 0);
  assert.ok(!Buffer.from(await shared.arrayBuffer()).includes(marker));
  console.log("MP4 uses a fresh MOV sharing copy; absent video cleaner stops the upload.");
  await assert.rejects(writePrivateMovie(new BufferSource(new Uint8Array([1, 2, 3])), new BufferTarget()));
  console.log("Malformed movie rejected");
} finally {
  await rm(dir, {recursive: true, force: true});
}
