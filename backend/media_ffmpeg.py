"""Bounded FFmpeg processing for server-side video and audio tools."""

from __future__ import annotations

import asyncio
import json
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any

MAX_MEDIA_DURATION_SECONDS = 600
MAX_GIF_DURATION_SECONDS = 30
PROCESS_TIMEOUT_SECONDS = 90
PROBE_TIMEOUT_SECONDS = 10
MAX_STREAMS = 8
MAX_WIDTH = 3840
MAX_HEIGHT = 2160
ALLOWED_VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"}
ALLOWED_AUDIO_EXTENSIONS = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".flac", ".aiff", ".wma"}
ALLOWED_FORMATS = {
    "mov", "mp4", "m4a", "3gp", "3g2", "mj2", "matroska", "webm", "avi",
}
ALLOWED_AUDIO_FORMATS = {
    "mp3", "wav", "mov", "mp4", "m4a", "aac", "ogg", "flac", "aiff", "asf",
}
ALLOWED_VIDEO_CODECS = {"h264", "hevc", "vp8", "vp9", "av1", "mpeg4", "h263", "prores", "mjpeg"}
ALLOWED_AUDIO_CODECS = {
    "aac", "mp3", "opus", "vorbis", "ac3", "eac3", "alac", "flac",
    "pcm_s16le", "pcm_s24le", "pcm_s16be", "pcm_s24be", "wmav2",
}
GIF_WIDTHS = {320, 480, 640}
GIF_FPS = {5, 8, 10, 12, 15}
VIDEO_PRESETS = {"balanced": (28, "128k"), "smaller": (31, "96k")}
VIDEO_OUTPUT_FORMATS = {
    "mp4": ("mp4", "video/mp4"),
    "mov": ("mov", "video/quicktime"),
    "webm": ("webm", "video/webm"),
}
VIDEO_RESOLUTIONS = {"original": None, "1080p": 1080, "720p": 720, "480p": 480}
AUDIO_OUTPUT_FORMATS = {
    "mp3": ("mp3", "audio/mpeg", "libmp3lame"),
    "wav": ("wav", "audio/wav", "pcm_s16le"),
    "m4a": ("ipod", "audio/mp4", "aac"),
    "ogg": ("ogg", "audio/ogg", "libopus"),
    "flac": ("flac", "audio/flac", "flac"),
}
AUDIO_BITRATES = {"128k", "192k", "320k"}
MAX_OUTPUT_BYTES = 25 * 1024 * 1024


class MediaFfmpegError(Exception):
    def __init__(self, status: int, code: str) -> None:
        super().__init__(code)
        self.status = status
        self.code = code


@dataclass(frozen=True, slots=True)
class MediaResult:
    output_path: Path
    output_bytes: int
    output_name: str
    media_type: str


def _binary(name: str) -> str:
    binary = shutil.which(name)
    if not binary:
        raise MediaFfmpegError(501, "ENGINE_NOT_READY")
    return binary


async def _run(command: list[str], timeout: int = PROCESS_TIMEOUT_SECONDS) -> bytes:
    try:
        process = await asyncio.create_subprocess_exec(
            *command,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, _stderr = await asyncio.wait_for(process.communicate(), timeout=timeout)
    except asyncio.TimeoutError as exc:
        if "process" in locals() and process.returncode is None:
            process.kill()
            await process.wait()
        raise MediaFfmpegError(504, "PROCESSING_TIMEOUT") from exc
    except asyncio.CancelledError:
        if "process" in locals() and process.returncode is None:
            process.kill()
            await process.wait()
        raise
    except OSError as exc:
        raise MediaFfmpegError(501, "ENGINE_NOT_READY") from exc
    if process.returncode != 0:
        raise MediaFfmpegError(422, "MEDIA_PROCESSING_FAILED")
    return stdout


async def _probe(input_path: Path, filename: str, *, audio_only: bool = False) -> dict[str, Any]:
    allowed_exts = ALLOWED_AUDIO_EXTENSIONS if audio_only else ALLOWED_VIDEO_EXTENSIONS
    allowed_fmts = ALLOWED_AUDIO_FORMATS if audio_only else ALLOWED_FORMATS
    if Path(filename).suffix.lower() not in allowed_exts:
        raise MediaFfmpegError(415, "UNSUPPORTED_FILE_TYPE")
    try:
        data = await _run([
            _binary("ffprobe"), "-v", "error", "-protocol_whitelist", "file,pipe",
            "-show_entries", "format=format_name,duration:stream=codec_type,codec_name,width,height",
            "-of", "json", str(input_path),
        ], timeout=PROBE_TIMEOUT_SECONDS)
        probe = json.loads(data)
    except MediaFfmpegError as exc:
        if exc.code == "MEDIA_PROCESSING_FAILED":
            raise MediaFfmpegError(422, "FILE_CONTENT_MISMATCH") from exc
        raise
    except (json.JSONDecodeError, UnicodeDecodeError, TypeError) as exc:
        raise MediaFfmpegError(422, "FILE_CONTENT_MISMATCH") from exc
    except Exception as exc:
        raise MediaFfmpegError(422, "FILE_CONTENT_MISMATCH") from exc

    if not isinstance(probe, dict) or not isinstance(probe.get("format"), dict):
        raise MediaFfmpegError(422, "FILE_CONTENT_MISMATCH")
    format_names = set(str(probe["format"].get("format_name", "")).split(","))
    if not format_names.intersection(allowed_fmts):
        raise MediaFfmpegError(415, "UNSUPPORTED_FILE_TYPE")
    try:
        duration = float(probe["format"]["duration"])
    except (KeyError, TypeError, ValueError) as exc:
        raise MediaFfmpegError(422, "FILE_CONTENT_MISMATCH") from exc
    if not 0 < duration <= MAX_MEDIA_DURATION_SECONDS:
        raise MediaFfmpegError(413, "MEDIA_TOO_LONG")
    streams = probe.get("streams", [])
    if not isinstance(streams, list):
        raise MediaFfmpegError(422, "FILE_CONTENT_MISMATCH")
    if len(streams) == 0 or len(streams) > MAX_STREAMS or any(not isinstance(stream, dict) for stream in streams):
        raise MediaFfmpegError(413, "MEDIA_TOO_COMPLEX")

    if audio_only:
        audio_streams = [stream for stream in streams if stream.get("codec_type") == "audio"]
        if not audio_streams:
            raise MediaFfmpegError(422, "AUDIO_TRACK_REQUIRED")
        for stream in audio_streams:
            if stream.get("codec_name") not in ALLOWED_AUDIO_CODECS:
                raise MediaFfmpegError(415, "UNSUPPORTED_CODEC")
        return {"duration": duration, "streams": streams}

    video_streams = [stream for stream in streams if stream.get("codec_type") == "video"]
    if not video_streams:
        raise MediaFfmpegError(422, "VIDEO_TRACK_REQUIRED")
    for stream in streams:
        codec = stream.get("codec_name")
        if stream.get("codec_type") not in {"video", "audio"}:
            raise MediaFfmpegError(415, "UNSUPPORTED_MEDIA_STREAM")
        if stream.get("codec_type") == "video":
            width, height = stream.get("width"), stream.get("height")
            if codec not in ALLOWED_VIDEO_CODECS:
                raise MediaFfmpegError(415, "UNSUPPORTED_CODEC")
            if not isinstance(width, int) or not isinstance(height, int) or width <= 0 or height <= 0 or width > MAX_WIDTH or height > MAX_HEIGHT:
                raise MediaFfmpegError(413, "MEDIA_DIMENSIONS_UNSUPPORTED")
        elif stream.get("codec_type") == "audio" and codec not in ALLOWED_AUDIO_CODECS:
            raise MediaFfmpegError(415, "UNSUPPORTED_CODEC")
    return {"duration": duration, "streams": streams}


def _validate_options(tool: str, options: dict[str, Any], duration: float) -> dict[str, Any]:
    if tool in {"extract-audio", "mute-video"}:
        if options:
            raise MediaFfmpegError(422, "INVALID_OPTIONS")
        return {}
    if tool == "video-to-gif":
        if set(options) != {"start", "duration", "width", "fps"}:
            raise MediaFfmpegError(422, "INVALID_OPTIONS")
        start, clip, width, fps = (options.get(key) for key in ("start", "duration", "width", "fps"))
        if (
            not isinstance(start, (int, float)) or isinstance(start, bool) or start < 0
            or not isinstance(clip, (int, float)) or isinstance(clip, bool) or not 1 <= clip <= MAX_GIF_DURATION_SECONDS
            or start >= duration
            or width not in GIF_WIDTHS or isinstance(width, bool)
            or fps not in GIF_FPS or isinstance(fps, bool)
        ):
            raise MediaFfmpegError(422, "OPTION_OUT_OF_RANGE")
        return {"start": float(start), "duration": min(float(clip), duration - float(start)), "width": width, "fps": fps}
    if tool == "compress-video":
        if set(options) != {"preset"} or options.get("preset") not in VIDEO_PRESETS:
            raise MediaFfmpegError(422, "INVALID_OPTIONS")
        return {"preset": options["preset"]}
    if tool == "convert-video":
        if set(options) != {"format", "resolution"}:
            raise MediaFfmpegError(422, "INVALID_OPTIONS")
        fmt, res = options.get("format"), options.get("resolution")
        if fmt not in VIDEO_OUTPUT_FORMATS or res not in VIDEO_RESOLUTIONS:
            raise MediaFfmpegError(422, "INVALID_OPTIONS")
        return {"format": fmt, "resolution": res}
    if tool == "convert-audio":
        if set(options) != {"format", "bitrate"}:
            raise MediaFfmpegError(422, "INVALID_OPTIONS")
        fmt, bitrate = options.get("format"), options.get("bitrate")
        if fmt not in AUDIO_OUTPUT_FORMATS or bitrate not in AUDIO_BITRATES:
            raise MediaFfmpegError(422, "INVALID_OPTIONS")
        return {"format": fmt, "bitrate": bitrate}
    if tool == "trim-video":
        if set(options) != {"start", "end"}:
            raise MediaFfmpegError(422, "INVALID_OPTIONS")
        start, end = options.get("start"), options.get("end")
        if (
            not isinstance(start, (int, float)) or isinstance(start, bool) or start < 0
            or not isinstance(end, (int, float)) or isinstance(end, bool) or end <= start
            or start >= duration
        ):
            raise MediaFfmpegError(422, "OPTION_OUT_OF_RANGE")
        clamped_end = min(float(end), duration)
        if clamped_end - float(start) < 0.2:
            raise MediaFfmpegError(422, "OPTION_OUT_OF_RANGE")
        return {"start": float(start), "duration": clamped_end - float(start)}
    raise MediaFfmpegError(422, "INVALID_OPTIONS")


async def process_media(
    tool: str,
    input_path: Path,
    output_dir: Path,
    filename: str,
    options: dict[str, Any],
) -> MediaResult:
    probe = await _probe(input_path, filename, audio_only=(tool == "convert-audio"))
    duration = probe["duration"]
    normalized = _validate_options(tool, options, duration)
    output_dir.mkdir(parents=True, exist_ok=True)
    stem = Path(filename).stem[:80] or "media"

    if tool == "extract-audio":
        if not any(stream.get("codec_type") == "audio" for stream in probe["streams"] if isinstance(stream, dict)):
            raise MediaFfmpegError(422, "AUDIO_TRACK_REQUIRED")
        output = output_dir / "audio.mp3"
        command = [
            _binary("ffmpeg"), "-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file,pipe",
            "-i", str(input_path), "-map", "0:a:0", "-vn", "-c:a", "libmp3lame", "-b:a", "128k",
            "-map_metadata", "-1", "-fs", str(MAX_OUTPUT_BYTES), "-f", "mp3", str(output),
        ]
        result = MediaResult(output, 0, f"{stem}.mp3", "audio/mpeg")
    elif tool == "video-to-gif":
        output = output_dir / "converted.gif"
        clip = normalized["duration"]
        width = normalized["width"]
        fps = normalized["fps"]
        filters = f"fps={fps},scale={width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer"
        command = [
            _binary("ffmpeg"), "-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file,pipe",
            "-ss", f"{normalized['start']:.3f}", "-i", str(input_path), "-t", f"{clip:.3f}",
            "-an", "-filter_complex", filters, "-loop", "0", "-fs", str(MAX_OUTPUT_BYTES), str(output),
        ]
        result = MediaResult(output, 0, f"{stem}.gif", "image/gif")
    elif tool == "compress-video":
        output = output_dir / "compressed.mp4"
        crf, audio_rate = VIDEO_PRESETS[normalized["preset"]]
        command = [
            _binary("ffmpeg"), "-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file,pipe",
            "-i", str(input_path), "-map", "0:v:0", "-map", "0:a?", "-map_metadata", "-1",
            "-vf", "scale=w='min(1280,iw)':h=-2", "-c:v", "libx264", "-preset", "veryfast", "-crf", str(crf),
            "-c:a", "aac", "-b:a", audio_rate, "-movflags", "+faststart", "-fs", str(MAX_OUTPUT_BYTES), "-f", "mp4", str(output),
        ]
        result = MediaResult(output, 0, f"{stem}-compressed.mp4", "video/mp4")
    elif tool == "convert-video":
        fmt = normalized["format"]
        muxer, media_type = VIDEO_OUTPUT_FORMATS[fmt]
        max_h = VIDEO_RESOLUTIONS[normalized["resolution"]]
        output = output_dir / f"converted.{fmt}"
        vf = f"scale=-2:'min({max_h},ih)'" if max_h else "scale=trunc(iw/2)*2:trunc(ih/2)*2"
        if fmt == "webm":
            codec_args = ["-c:v", "libvpx", "-b:v", "1M", "-deadline", "realtime", "-c:a", "libopus", "-b:a", "128k"]
        else:
            codec_args = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"]
        command = [
            _binary("ffmpeg"), "-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file,pipe",
            "-i", str(input_path), "-map", "0:v:0", "-map", "0:a?", "-map_metadata", "-1",
            "-vf", vf, *codec_args, "-fs", str(MAX_OUTPUT_BYTES), "-f", muxer, str(output),
        ]
        result = MediaResult(output, 0, f"{stem}.{fmt}", media_type)
    elif tool == "convert-audio":
        fmt = normalized["format"]
        bitrate = normalized["bitrate"]
        muxer, media_type, codec = AUDIO_OUTPUT_FORMATS[fmt]
        output = output_dir / f"converted.{fmt}"
        bitrate_args = [] if fmt in {"wav", "flac"} else ["-b:a", bitrate]
        command = [
            _binary("ffmpeg"), "-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file,pipe",
            "-i", str(input_path), "-map", "0:a:0", "-vn", "-c:a", codec, *bitrate_args,
            "-map_metadata", "-1", "-fs", str(MAX_OUTPUT_BYTES), "-f", muxer, str(output),
        ]
        result = MediaResult(output, 0, f"{stem}.{fmt}", media_type)
    elif tool == "trim-video":
        output = output_dir / "trimmed.mp4"
        command = [
            _binary("ffmpeg"), "-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file,pipe",
            "-ss", f"{normalized['start']:.3f}", "-i", str(input_path), "-t", f"{normalized['duration']:.3f}",
            "-map", "0:v:0", "-map", "0:a?", "-map_metadata", "-1",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
            "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
            "-fs", str(MAX_OUTPUT_BYTES), "-f", "mp4", str(output),
        ]
        result = MediaResult(output, 0, f"{stem}-trimmed.mp4", "video/mp4")
    elif tool == "mute-video":
        output = output_dir / "muted.mp4"
        video_codecs = {
            stream.get("codec_name")
            for stream in probe["streams"]
            if isinstance(stream, dict) and stream.get("codec_type") == "video"
        }
        can_copy = Path(filename).suffix.lower() in {".mp4", ".mov", ".m4v"} and video_codecs.issubset({"h264", "hevc"})
        video_args = ["-c:v", "copy"] if can_copy else ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23"]
        command = [
            _binary("ffmpeg"), "-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file,pipe",
            "-i", str(input_path), "-map", "0:v:0", "-an", "-map_metadata", "-1",
            *video_args, "-movflags", "+faststart", "-fs", str(MAX_OUTPUT_BYTES), "-f", "mp4", str(output),
        ]
        result = MediaResult(output, 0, f"{stem}-muted.mp4", "video/mp4")
    else:
        raise MediaFfmpegError(422, "INVALID_OPTIONS")

    await _run(command)
    try:
        output_bytes = output.stat().st_size
    except OSError as exc:
        raise MediaFfmpegError(422, "MEDIA_PROCESSING_FAILED") from exc
    if output_bytes <= 0:
        raise MediaFfmpegError(422, "MEDIA_PROCESSING_FAILED")
    if output_bytes >= MAX_OUTPUT_BYTES:
        output.unlink(missing_ok=True)
        raise MediaFfmpegError(413, "OUTPUT_TOO_LARGE")
    return MediaResult(output, output_bytes, result.output_name, result.media_type)
