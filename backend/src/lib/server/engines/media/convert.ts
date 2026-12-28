import { stat, unlink, mkdir } from "node:fs/promises";
import path from "node:path";
import { isRecord, ProcessorError } from "../../contract/errors.js";
import type { MediaTool } from "../../contract/types.js";
import { findBinary, isolatedEnvironment } from "../../runtime/binary.js";
import { ChildProcessError, mapChildProcessError, runChildProcess } from "../../runtime/child-process.js";

const MAX_MEDIA_DURATION_SECONDS = 600;
const MAX_GIF_DURATION_SECONDS = 30;
const PROCESS_TIMEOUT_MS = 90_000;
const PROBE_TIMEOUT_MS = 10_000;
const MAX_STREAMS = 8;
const MAX_WIDTH = 3840;
const MAX_HEIGHT = 2160;
const MAX_OUTPUT_BYTES = 25 * 1024 * 1024;
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"]);
const AUDIO_EXTENSIONS = new Set([
  ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".flac", ".aiff", ".wma",
]);
const VIDEO_FORMATS = new Set(["mov", "mp4", "m4a", "3gp", "3g2", "mj2", "matroska", "webm", "avi"]);
const AUDIO_FORMATS = new Set(["mp3", "wav", "mov", "mp4", "m4a", "aac", "ogg", "flac", "aiff", "asf"]);
const VIDEO_CODECS = new Set(["h264", "hevc", "vp8", "vp9", "av1", "mpeg4", "h263", "prores", "mjpeg"]);
const AUDIO_CODECS = new Set([
  "aac", "mp3", "opus", "vorbis", "ac3", "eac3", "alac", "flac",
  "pcm_s16le", "pcm_s24le", "pcm_s16be", "pcm_s24be", "wmav2",
]);
const GIF_WIDTHS = new Set([320, 480, 640]);
const GIF_FPS = new Set([5, 8, 10, 12, 15]);
const VIDEO_PRESETS = {
  balanced: { crf: 28, audioRate: "128k" },
  smaller: { crf: 31, audioRate: "96k" },
} as const;
const VIDEO_OUTPUTS = {
  mp4: { muxer: "mp4", mediaType: "video/mp4" },
  mov: { muxer: "mov", mediaType: "video/quicktime" },
  webm: { muxer: "webm", mediaType: "video/webm" },
} as const;
const VIDEO_RESOLUTIONS = {
  original: null,
  "1080p": 1080,
  "720p": 720,
  "480p": 480,
} as const;
const AUDIO_OUTPUTS = {
  mp3: { muxer: "mp3", mediaType: "audio/mpeg", codec: "libmp3lame" },
  wav: { muxer: "wav", mediaType: "audio/wav", codec: "pcm_s16le" },
  m4a: { muxer: "ipod", mediaType: "audio/mp4", codec: "aac" },
  ogg: { muxer: "ogg", mediaType: "audio/ogg", codec: "libopus" },
  flac: { muxer: "flac", mediaType: "audio/flac", codec: "flac" },
} as const;
const AUDIO_BITRATES = new Set(["128k", "192k", "320k"]);

type MediaProbe = {
  duration: number;
  streams: Record<string, unknown>[];
};

type MediaOutput = {
  outputPath: string;
  outputBytes: number;
  outputName: string;
  mediaType: string;
};

type NormalizedOptions = Record<string, number | string>;

export async function processMedia(
  tool: MediaTool,
  inputPath: string,
  outputDirectory: string,
  filename: string,
  options: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<MediaOutput> {
  const probe = await probeMedia(inputPath, filename, tool === "convert-audio", outputDirectory, signal);
  const normalized = validateOptions(tool, options, probe.duration);
  await mkdir(outputDirectory, { recursive: true, mode: 0o700 });
  const stem = path.parse(filename).name.slice(0, 80) || "media";
  const command = await buildCommand(tool, inputPath, outputDirectory, filename, stem, normalized, probe);

  try {
    await runChildProcess(command.binary, command.args, {
      cwd: outputDirectory,
      env: isolatedEnvironment(outputDirectory),
      timeoutMs: PROCESS_TIMEOUT_MS,
      signal,
      outputLimitBytes: 64 * 1024,
    });
  } catch (error) {
    if (error instanceof ChildProcessError && error.kind === "failed") {
      throw new ProcessorError(422, "MEDIA_PROCESSING_FAILED", { cause: error });
    }
    throw mapChildProcessError(error, "MEDIA_PROCESSING_FAILED");
  }

  let outputBytes: number;
  try {
    outputBytes = (await stat(command.outputPath)).size;
  } catch (error) {
    throw new ProcessorError(422, "MEDIA_PROCESSING_FAILED", { cause: error });
  }
  if (outputBytes <= 0) throw new ProcessorError(422, "MEDIA_PROCESSING_FAILED");
  if (outputBytes >= MAX_OUTPUT_BYTES) {
    await unlink(command.outputPath).catch(() => undefined);
    throw new ProcessorError(413, "OUTPUT_TOO_LARGE");
  }
  return {
    outputPath: command.outputPath,
    outputBytes,
    outputName: command.outputName,
    mediaType: command.mediaType,
  };
}

async function probeMedia(
  inputPath: string,
  filename: string,
  audioOnly: boolean,
  jobDirectory: string,
  signal?: AbortSignal,
): Promise<MediaProbe> {
  const extension = path.extname(filename).toLowerCase();
  const allowedExtensions = audioOnly ? AUDIO_EXTENSIONS : VIDEO_EXTENSIONS;
  if (!allowedExtensions.has(extension)) {
    throw new ProcessorError(415, "UNSUPPORTED_FILE_TYPE");
  }

  const binary = await findBinary("ffprobe");
  let stdout: Buffer;
  try {
    ({ stdout } = await runChildProcess(
      binary,
      [
        "-v", "error", "-protocol_whitelist", "file,pipe",
        "-show_entries", "format=format_name,duration:stream=codec_type,codec_name,width,height",
        "-of", "json", inputPath,
      ],
      {
        cwd: jobDirectory,
        env: isolatedEnvironment(jobDirectory),
        timeoutMs: PROBE_TIMEOUT_MS,
        signal,
      },
    ));
  } catch (error) {
    if (error instanceof ChildProcessError && error.kind === "failed") {
      throw new ProcessorError(422, "FILE_CONTENT_MISMATCH", { cause: error });
    }
    throw mapChildProcessError(error, "FILE_CONTENT_MISMATCH");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.toString("utf8"));
  } catch (error) {
    throw new ProcessorError(422, "FILE_CONTENT_MISMATCH", { cause: error });
  }
  if (!isRecord(parsed) || !isRecord(parsed.format)) {
    throw new ProcessorError(422, "FILE_CONTENT_MISMATCH");
  }

  const allowedFormats = audioOnly ? AUDIO_FORMATS : VIDEO_FORMATS;
  const formatNames = String(parsed.format.format_name ?? "").split(",");
  if (!formatNames.some((format) => allowedFormats.has(format))) {
    throw new ProcessorError(415, "UNSUPPORTED_FILE_TYPE");
  }
  const duration = Number(parsed.format.duration);
  if (!Number.isFinite(duration)) {
    throw new ProcessorError(422, "FILE_CONTENT_MISMATCH");
  }
  if (duration <= 0 || duration > MAX_MEDIA_DURATION_SECONDS) {
    throw new ProcessorError(413, "MEDIA_TOO_LONG");
  }
  if (!Array.isArray(parsed.streams)) {
    throw new ProcessorError(422, "FILE_CONTENT_MISMATCH");
  }
  const streams = parsed.streams;
  if (
    streams.length === 0 ||
    streams.length > MAX_STREAMS ||
    !streams.every(isRecord)
  ) {
    throw new ProcessorError(413, "MEDIA_TOO_COMPLEX");
  }

  if (audioOnly) {
    const audioStreams = streams.filter((stream) => stream.codec_type === "audio");
    if (audioStreams.length === 0) throw new ProcessorError(422, "AUDIO_TRACK_REQUIRED");
    if (audioStreams.some((stream) => !AUDIO_CODECS.has(String(stream.codec_name)))) {
      throw new ProcessorError(415, "UNSUPPORTED_CODEC");
    }
    return { duration, streams };
  }

  const videoStreams = streams.filter((stream) => stream.codec_type === "video");
  if (videoStreams.length === 0) throw new ProcessorError(422, "VIDEO_TRACK_REQUIRED");
  for (const stream of streams) {
    if (stream.codec_type !== "video" && stream.codec_type !== "audio") {
      throw new ProcessorError(415, "UNSUPPORTED_MEDIA_STREAM");
    }
    if (stream.codec_type === "video") {
      const width = stream.width;
      const height = stream.height;
      if (!VIDEO_CODECS.has(String(stream.codec_name))) {
        throw new ProcessorError(415, "UNSUPPORTED_CODEC");
      }
      if (
        typeof width !== "number" || typeof height !== "number" ||
        !Number.isInteger(width) || !Number.isInteger(height) ||
        width <= 0 || height <= 0 || width > MAX_WIDTH || height > MAX_HEIGHT
      ) {
        throw new ProcessorError(413, "MEDIA_DIMENSIONS_UNSUPPORTED");
      }
    } else if (!AUDIO_CODECS.has(String(stream.codec_name))) {
      throw new ProcessorError(415, "UNSUPPORTED_CODEC");
    }
  }
  return { duration, streams };
}

function validateOptions(
  tool: string,
  options: Record<string, unknown>,
  duration: number,
): NormalizedOptions {
  if (tool === "extract-audio" || tool === "mute-video") {
    if (Object.keys(options).length > 0) throw new ProcessorError(422, "INVALID_OPTIONS");
    return {};
  }
  if (tool === "video-to-gif") {
    if (!hasExactKeys(options, ["start", "duration", "width", "fps"])) {
      throw new ProcessorError(422, "INVALID_OPTIONS");
    }
    const start = options.start;
    const clip = options.duration;
    const width = options.width;
    const fps = options.fps;
    if (
      !isNumber(start) || start < 0 || !isNumber(clip) || clip < 1 || clip > MAX_GIF_DURATION_SECONDS ||
      start >= duration || typeof width !== "number" || !GIF_WIDTHS.has(width) ||
      typeof fps !== "number" || !GIF_FPS.has(fps)
    ) {
      throw new ProcessorError(422, "OPTION_OUT_OF_RANGE");
    }
    return { start, duration: Math.min(clip, duration - start), width, fps };
  }
  if (tool === "compress-video") {
    if (!hasExactKeys(options, ["preset"]) || !(options.preset === "balanced" || options.preset === "smaller")) {
      throw new ProcessorError(422, "INVALID_OPTIONS");
    }
    return { preset: options.preset };
  }
  if (tool === "convert-video") {
    if (
      !hasExactKeys(options, ["format", "resolution"]) ||
      typeof options.format !== "string" || !Object.hasOwn(VIDEO_OUTPUTS, options.format) ||
      typeof options.resolution !== "string" || !Object.hasOwn(VIDEO_RESOLUTIONS, options.resolution)
    ) {
      throw new ProcessorError(422, "INVALID_OPTIONS");
    }
    return { format: options.format, resolution: options.resolution };
  }
  if (tool === "convert-audio") {
    if (
      !hasExactKeys(options, ["format", "bitrate"]) ||
      typeof options.format !== "string" || !Object.hasOwn(AUDIO_OUTPUTS, options.format) ||
      typeof options.bitrate !== "string" || !AUDIO_BITRATES.has(options.bitrate)
    ) {
      throw new ProcessorError(422, "INVALID_OPTIONS");
    }
    return { format: options.format, bitrate: options.bitrate };
  }
  if (tool === "trim-video") {
    const start = options.start;
    const end = options.end;
    if (!hasExactKeys(options, ["start", "end"])) {
      throw new ProcessorError(422, "INVALID_OPTIONS");
    }
    if (!isNumber(start) || start < 0 || !isNumber(end) || end <= start || start >= duration) {
      throw new ProcessorError(422, "OPTION_OUT_OF_RANGE");
    }
    const clampedEnd = Math.min(end, duration);
    if (clampedEnd - start < 0.2) throw new ProcessorError(422, "OPTION_OUT_OF_RANGE");
    return { start, duration: clampedEnd - start };
  }
  throw new ProcessorError(422, "INVALID_OPTIONS");
}

function hasExactKeys(options: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(options).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

async function buildCommand(
  tool: string,
  inputPath: string,
  outputDirectory: string,
  filename: string,
  stem: string,
  options: NormalizedOptions,
  probe: MediaProbe,
): Promise<{ binary: string; args: string[]; outputPath: string; outputName: string; mediaType: string }> {
  const binary = await findBinary("ffmpeg");
  const inputArgs = ["-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file,pipe"];
  const outputLimit = ["-fs", String(MAX_OUTPUT_BYTES)];
  const output = (filename: string, outputName: string, mediaType: string, args: string[]) => ({
    binary,
    args: [...inputArgs, ...args, ...outputLimit, filename],
    outputPath: filename,
    outputName,
    mediaType,
  });

  if (tool === "extract-audio") {
    if (!probe.streams.some((stream) => stream.codec_type === "audio")) {
      throw new ProcessorError(422, "AUDIO_TRACK_REQUIRED");
    }
    const outputPath = path.join(outputDirectory, "audio.mp3");
    return output(outputPath, `${stem}.mp3`, "audio/mpeg", [
      "-i", inputPath, "-map", "0:a:0", "-vn", "-c:a", "libmp3lame", "-b:a", "128k",
      "-map_metadata", "-1", "-f", "mp3",
    ]);
  }
  if (tool === "video-to-gif") {
    const outputPath = path.join(outputDirectory, "converted.gif");
    const filter = `fps=${options.fps},scale=${options.width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer`;
    return output(outputPath, `${stem}.gif`, "image/gif", [
      "-ss", seconds(options.start), "-i", inputPath, "-t", seconds(options.duration),
      "-an", "-filter_complex", filter, "-loop", "0",
    ]);
  }
  if (tool === "compress-video") {
    const outputPath = path.join(outputDirectory, "compressed.mp4");
    const preset = VIDEO_PRESETS[options.preset as keyof typeof VIDEO_PRESETS];
    return output(outputPath, `${stem}-compressed.mp4`, "video/mp4", [
      "-i", inputPath, "-map", "0:v:0", "-map", "0:a?", "-map_metadata", "-1",
      "-vf", "scale=w='min(1280,iw)':h=-2", "-c:v", "libx264", "-preset", "veryfast",
      "-crf", String(preset.crf), "-c:a", "aac", "-b:a", preset.audioRate,
      "-movflags", "+faststart", "-f", "mp4",
    ]);
  }
  if (tool === "convert-video") {
    const format = options.format as keyof typeof VIDEO_OUTPUTS;
    const resolution = options.resolution as keyof typeof VIDEO_RESOLUTIONS;
    const { muxer, mediaType } = VIDEO_OUTPUTS[format];
    const maxHeight = VIDEO_RESOLUTIONS[resolution];
    const filter = maxHeight
      ? `scale=-2:'min(${maxHeight},ih)'`
      : "scale=trunc(iw/2)*2:trunc(ih/2)*2";
    const codecs = format === "webm"
      ? ["-c:v", "libvpx", "-b:v", "1M", "-deadline", "realtime", "-c:a", "libopus", "-b:a", "128k"]
      : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"];
    const outputPath = path.join(outputDirectory, `converted.${format}`);
    return output(outputPath, `${stem}.${format}`, mediaType, [
      "-i", inputPath, "-map", "0:v:0", "-map", "0:a?", "-map_metadata", "-1",
      "-vf", filter, ...codecs, "-f", muxer,
    ]);
  }
  if (tool === "convert-audio") {
    const format = options.format as keyof typeof AUDIO_OUTPUTS;
    const bitrate = options.bitrate as string;
    const { muxer, mediaType, codec } = AUDIO_OUTPUTS[format];
    const bitrateArgs = format === "wav" || format === "flac" ? [] : ["-b:a", bitrate];
    const outputPath = path.join(outputDirectory, `converted.${format}`);
    return output(outputPath, `${stem}.${format}`, mediaType, [
      "-i", inputPath, "-map", "0:a:0", "-vn", "-c:a", codec, ...bitrateArgs,
      "-map_metadata", "-1", "-f", muxer,
    ]);
  }
  if (tool === "trim-video") {
    const outputPath = path.join(outputDirectory, "trimmed.mp4");
    return output(outputPath, `${stem}-trimmed.mp4`, "video/mp4", [
      "-ss", seconds(options.start), "-i", inputPath, "-t", seconds(options.duration),
      "-map", "0:v:0", "-map", "0:a?", "-map_metadata", "-1", "-c:v", "libx264",
      "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-b:a", "128k",
      "-movflags", "+faststart", "-f", "mp4",
    ]);
  }
  if (tool === "mute-video") {
    const outputPath = path.join(outputDirectory, "muted.mp4");
    const extension = path.extname(filename).toLowerCase();
    const codecs = new Set(
      probe.streams
        .filter((stream) => stream.codec_type === "video")
        .map((stream) => String(stream.codec_name)),
    );
    const canCopy = [".mp4", ".mov", ".m4v"].includes(extension) &&
      [...codecs].every((codec) => codec === "h264" || codec === "hevc");
    const videoArgs = canCopy
      ? ["-c:v", "copy"]
      : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23"];
    return output(outputPath, `${stem}-muted.mp4`, "video/mp4", [
      "-i", inputPath, "-map", "0:v:0", "-an", "-map_metadata", "-1", ...videoArgs,
      "-movflags", "+faststart", "-f", "mp4",
    ]);
  }
  throw new ProcessorError(422, "INVALID_OPTIONS");
}

function seconds(value: string | number | undefined): string {
  return typeof value === "number" ? value.toFixed(3) : "0";
}

