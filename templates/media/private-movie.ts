import {
  BufferTarget, BlobSource, EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource,
  Input, MP4, MovOutputFormat, Output, PCM_AUDIO_CODECS, QTFF,
  type InputAudioTrack, type InputTrack, type InputVideoTrack, type Source, type Target,
} from "mediabunny";

// Build a new movie from picture and sound. Never copy container tags, track names,
// chapters, cover images, timecode or timed camera/location tracks.
function requireMedia(ok: unknown): asserts ok {
  if (!ok) throw new Error("未対応または破損した MOV です。元ファイルは送信していません。");
}

function bytesOf(value: AllowSharedBufferSource | undefined): Uint8Array {
  if (!value) return new Uint8Array();
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return new Uint8Array(value);
}

function join(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

function u16(bytes: Uint8Array, at: number) {
  requireMedia(at + 2 <= bytes.length);
  return bytes[at] * 256 + bytes[at + 1];
}

function cleanDescription(codec: "avc" | "hevc", raw: Uint8Array) {
  requireMedia(raw[0] === 1);
  let at: number;
  function parameterSet(kind: number) {
    const length = u16(raw, at);
    at += 2;
    requireMedia(length > 0 && at + length <= raw.length);
    const actual = codec === "avc" ? raw[at] & 31 : (raw[at] >> 1) & 63;
    requireMedia(actual === kind);
    at += length;
  }
  if (codec === "avc") {
    requireMedia(raw.length >= 7);
    at = 6;
    for (let n = raw[5] & 31; n > 0; n--) parameterSet(7);
    requireMedia(at < raw.length);
    for (let n = raw[at++]; n > 0; n--) parameterSet(8);
    if (at < raw.length) {
      requireMedia(at + 4 <= raw.length);
      at += 3;
      for (let n = raw[at++]; n > 0; n--) parameterSet(13);
    }
    requireMedia(at === raw.length);
    return { description: Uint8Array.from(raw), width: (raw[4] & 3) + 1 };
  }
  requireMedia(raw.length >= 23);
  const header = raw.slice(0, 23);
  const parts = [header];
  header[22] = 0;
  at = 23;
  for (let i = 0; i < raw[22]; i++) {
    const start = at;
    requireMedia(at + 3 <= raw.length);
    const kind = raw[at++] & 63;
    const count = u16(raw, at);
    at += 2;
    for (let n = 0; n < count; n++) parameterSet(kind);
    if ([32, 33, 34].includes(kind)) {
      parts.push(raw.slice(start, at));
      header[22]++;
    }
  }
  requireMedia(at === raw.length);
  return { description: join(parts), width: (raw[21] & 3) + 1 };
}

function cleanSample(data: Uint8Array, codec: "avc" | "hevc", width: number) {
  // Parameter sets, access delimiters and coded picture slices are needed for playback.
  // SEI may contain camera/user data, captions or recording time; do not pass it through.
  const parts: Uint8Array[] = [];
  let changed = false;
  for (let at = 0; at < data.length;) {
    const start = at;
    requireMedia(at + width <= data.length);
    let length = 0;
    for (let i = 0; i < width; i++) length = length * 256 + data[at++];
    requireMedia(length >= (codec === "hevc" ? 2 : 1) && at + length <= data.length);
    const kind = codec === "avc" ? data[at] & 31 : (data[at] >> 1) & 63;
    const keep = codec === "avc" ? (kind >= 1 && kind <= 5) || [7, 8, 9, 13].includes(kind) : kind <= 35;
    at += length;
    if (keep) parts.push(data.subarray(start, at)); else changed = true;
  }
  return changed ? join(parts) : data;
}

async function copyPackets(track: InputTrack, accept: (p: import("mediabunny").EncodedPacket) => Promise<void>) {
  let count = 0;
  for await (const packet of new EncodedPacketSink(track).packets()) {
    await accept(packet);
    count++;
  }
  requireMedia(count > 0);
}

async function addVideo(output: Output, track: InputVideoTrack) {
  const codec = await track.getCodec();
  const input = await track.getDecoderConfig();
  requireMedia(input && (codec === "avc" || codec === "hevc" || codec === "prores"));
  const nal = codec === "prores" ? null : cleanDescription(codec, bytesOf(input.description));
  const decoderConfig: VideoDecoderConfig = {
    codec: input.codec, codedWidth: input.codedWidth, codedHeight: input.codedHeight,
    colorSpace: input.colorSpace, displayAspectWidth: input.displayAspectWidth, displayAspectHeight: input.displayAspectHeight,
    description: nal?.description,
  };
  const source = new EncodedVideoPacketSource(codec);
  output.addVideoTrack(source, { decoderConfig, transformationMatrix: await track.getTransformationMatrix() });
  return async () => {
    let written = 0;
    await copyPackets(track, async packet => {
      const data = codec !== "prores" && nal ? cleanSample(packet.data, codec, nal.width) : packet.data;
      if (!data.length) return;
      await source.add(packet.clone({data, sideData: {}}), written++ === 0 ? {decoderConfig} : undefined);
    });
    requireMedia(written > 0);
    source.close();
  };
}

async function addAudio(output: Output, track: InputAudioTrack) {
  const codec = await track.getCodec();
  const decoderConfig = await track.getDecoderConfig();
  requireMedia(decoderConfig && codec && (codec === "aac" || PCM_AUDIO_CODECS.some(c => c === codec)));
  const source = new EncodedAudioPacketSource(codec);
  output.addAudioTrack(source, {decoderConfig});
  return async () => {
    let first = true;
    await copyPackets(track, async packet => {
      await source.add(packet.clone({ sideData: {} }), first ? {decoderConfig} : undefined);
      first = false;
    });
    source.close();
  };
}

export async function writePrivateMovie(source: Source, target: Target) {
  const input = new Input({formats: [QTFF, MP4], source});
  const output = new Output({format: new MovOutputFormat({fastStart: false}), target});
  output.setMetadataTags({creationTime: null}); // Omit both capture time and the device's current time.
  try {
    const videos = await input.getVideoTracks();
    requireMedia(videos.length === 1);
    const pumps = [await addVideo(output, videos[0])];
    for (const audio of await input.getAudioTracks()) pumps.push(await addAudio(output, audio));
    await output.start();
    await Promise.all(pumps.map(pump => pump()));
    await output.finalize();
  } catch (error) {
    if (output.state === "started") await output.cancel();
    throw error;
  } finally { input.dispose(); }
}

export async function privateMovieFile(file: Blob): Promise<File> {
  const target = new BufferTarget();
  await writePrivateMovie(new BlobSource(file), target);
  requireMedia(target.buffer);
  return new File([target.buffer], "video.mov", {type: "video/quicktime", lastModified: 0});
}
