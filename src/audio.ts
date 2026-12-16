// Turns recorded or imported media into the 16 kHz mono PCM16 WAV the speech engine expects.
// Used for microphone recordings, the web version, and formats the desktop converters
// cannot read. Files are decoded piece by piece (container parsing by Mediabunny, decoding
// by the browser's WebCodecs), so size is not limited by memory; only length is.
const RATE = 16000;
const PEAK_COUNT = 240;
const MAX_SECONDS = 8 * 3600;
const TOO_LONG =
  "Please split recordings longer than eight hours before importing.";
export type Prepared = { audio: Blob; duration: number; peaks: number[] };
function header(dataBytes: number) {
  const view = new DataView(new ArrayBuffer(44));
  const string = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++)
      view.setUint8(offset + i, value.charCodeAt(i));
  };
  string(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  string(8, "WAVE");
  string(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  string(36, "data");
  view.setUint32(40, dataBytes, true);
  return view.buffer;
}
// Collects 16 kHz mono samples into ~1 MB blob parts (which the browser can keep on disk)
// and tracks the loudest sample per 50 ms for the waveform.
function wavWriter() {
  const parts: Blob[] = [],
    loud: number[] = [];
  let block = new Int16Array(1 << 19),
    used = 0,
    total = 0;
  return {
    push(sample: number) {
      const clamped = Math.max(-1, Math.min(1, sample));
      block[used++] = clamped * (clamped < 0 ? 32768 : 32767);
      const slot = Math.floor(total++ / 800),
        level = Math.abs(clamped);
      if (!(loud[slot] >= level)) loud[slot] = level;
      if (used === block.length) {
        parts.push(new Blob([block]));
        block = new Int16Array(block.length);
        used = 0;
        if (total > MAX_SECONDS * RATE) throw new Error(TOO_LONG);
      }
    },
    finish(): Prepared {
      parts.push(new Blob([block.subarray(0, used)]));
      const peaks = new Array(PEAK_COUNT).fill(0);
      loud.forEach((level, slot) => {
        const bucket = Math.min(
          PEAK_COUNT - 1,
          Math.floor((slot * PEAK_COUNT) / loud.length),
        );
        if (level > peaks[bucket]) peaks[bucket] = level;
      });
      return {
        audio: new Blob([header(total * 2), ...parts], { type: "audio/wav" }),
        duration: total / RATE,
        peaks,
      };
    },
  };
}
// Streaming band-limited resampler (windowed sinc, 8 zero crossings each side), so
// downsampling 44.1/48 kHz speech to 16 kHz does not alias.
function resampler(sourceRate: number, emit: (sample: number) => void) {
  const step = sourceRate / RATE,
    cutoff = Math.min(1, 1 / step) * 0.95,
    half = Math.ceil(8 / cutoff),
    taps = half * 2,
    PHASES = 256,
    table = new Float32Array(PHASES * taps);
  for (let p = 0; p < PHASES; p++)
    for (let k = 0; k < taps; k++) {
      const x = k - half + 1 - p / PHASES,
        sinc =
          x === 0 ? 1 : Math.sin(Math.PI * cutoff * x) / (Math.PI * cutoff * x);
      table[p * taps + k] =
        Math.abs(x) >= half
          ? 0
          : cutoff * sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / half));
    }
  // `pending` holds input not fully consumed yet, starting with silence for the filter's
  // look-behind; `position` is the next output instant, in input samples within `pending`.
  // The trailing silence that flushes the filter must not add samples: `limit` caps the
  // output at the input's own length once that is known.
  let pending = new Float32Array(half),
    position = half,
    received = 0,
    emitted = 0,
    limit = Infinity;
  const run = (input: Float32Array) => {
    const joined = new Float32Array(pending.length + input.length);
    joined.set(pending);
    joined.set(input, pending.length);
    let index = Math.floor(position);
    while (index + half < joined.length && emitted < limit) {
      const row =
        Math.min(PHASES - 1, Math.round((position - index) * PHASES)) * taps;
      let sum = 0;
      for (let k = 0, at = index - half + 1; k < taps; k++, at++)
        sum += joined[at] * table[row + k];
      emit(sum);
      emitted++;
      position += step;
      index = Math.floor(position);
    }
    const keep = Math.max(0, index - half + 1);
    pending = joined.subarray(keep);
    position -= keep;
  };
  return {
    write(input: Float32Array) {
      received += input.length;
      run(input);
    },
    end() {
      limit = Math.round(received / step);
      run(new Float32Array(half));
    },
  };
}
async function decodeStreaming(blob: Blob): Promise<Prepared> {
  const { Input, BlobSource, ALL_FORMATS, AudioSampleSink } =
    await import("mediabunny");
  const input = new Input({
    source: new BlobSource(blob),
    formats: ALL_FORMATS,
  });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error("This file has no audio track.");
    if (!(await track.canDecode()))
      throw new Error("This browser cannot decode this file's audio.");
    const writer = wavWriter();
    let resample: ReturnType<typeof resampler> | null = null,
      rate = 0,
      plane = new Float32Array(0),
      mono = new Float32Array(0);
    for await (const sample of new AudioSampleSink(track).samples()) {
      try {
        // Frames before time zero are encoder padding (e.g. AAC priming), not audio.
        const frames = sample.numberOfFrames,
          skip = Math.min(
            frames,
            Math.max(0, Math.round(-sample.timestamp * sample.sampleRate)),
          ),
          count = frames - skip;
        if (!count) continue;
        if (!resample) {
          rate = sample.sampleRate;
          resample = resampler(rate, writer.push);
        } else if (sample.sampleRate !== rate)
          throw new Error("This file changes sample rate partway through.");
        if (plane.length < count) {
          plane = new Float32Array(count);
          mono = new Float32Array(count);
        }
        const mix = mono.subarray(0, count).fill(0),
          channel = plane.subarray(0, count);
        for (let c = 0; c < sample.numberOfChannels; c++) {
          sample.copyTo(channel, {
            planeIndex: c,
            format: "f32-planar",
            frameOffset: skip,
            frameCount: count,
          });
          for (let i = 0; i < count; i++) mix[i] += channel[i];
        }
        if (sample.numberOfChannels > 1)
          for (let i = 0; i < count; i++) mix[i] /= sample.numberOfChannels;
        resample.write(mix);
      } finally {
        sample.close();
      }
    }
    if (!resample) throw new Error("This file has no audio.");
    resample.end();
    return writer.finish();
  } finally {
    input.dispose();
  }
}
// Whole-file decode by the browser's audio stack: the fallback for containers or codecs the
// streaming path cannot read. It holds the decoded audio in memory, so it is size-limited.
async function decodeWhole(blob: Blob): Promise<Prepared> {
  const context = new AudioContext({ sampleRate: RATE });
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    if (decoded.duration > MAX_SECONDS) throw new Error(TOO_LONG);
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, c) =>
      decoded.getChannelData(c),
    );
    const writer = wavWriter();
    for (let i = 0; i < decoded.length; i++) {
      let sample = 0;
      for (const channel of channels) sample += channel[i];
      writer.push(sample / channels.length);
    }
    return writer.finish();
  } finally {
    await context.close();
  }
}
export async function prepareAudio(blob: Blob): Promise<Prepared> {
  try {
    return await decodeStreaming(blob);
  } catch (error) {
    if (error instanceof Error && error.message === TOO_LONG) throw error;
    if (blob.size > 150e6)
      throw new Error(
        `Voices could not read the audio in this file (${error instanceof Error ? error.message : error}). Convert it to M4A, MP3 or WAV and import it again.`,
      );
    return decodeWhole(blob);
  }
}
export function clock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(s / 60)
    .toString()
    .padStart(2, "0")}:${(s % 60).toString().padStart(2, "0")}`;
}
