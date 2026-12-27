"""Tests for server FFmpeg media conversion, trim, and mute tools."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

from media_ffmpeg import MediaFfmpegError, process_media


def _make_sample_mp4(target: Path) -> Path:
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", "color=c=blue:s=320x240:d=2",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
            "-c:v", "libx264", "-c:a", "aac", "-shortest",
            str(target),
        ],
        check=True,
    )
    return target


def _make_sample_wav(target: Path) -> Path:
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
            str(target),
        ],
        check=True,
    )
    return target


@pytest.mark.asyncio
@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")
async def test_convert_video_trim_and_mute(tmp_path: Path) -> None:
    src = _make_sample_mp4(tmp_path / "clip.mp4")

    converted = await process_media(
        "convert-video", src, tmp_path / "conv", "clip.mp4", {"format": "mov", "resolution": "480p"}
    )
    assert converted.output_name == "clip.mov"
    assert converted.output_bytes > 0

    trimmed = await process_media(
        "trim-video", src, tmp_path / "trim", "clip.mp4", {"start": 0.2, "end": 1.2}
    )
    assert trimmed.output_name == "clip-trimmed.mp4"
    assert trimmed.output_bytes > 0

    muted = await process_media("mute-video", src, tmp_path / "mute", "clip.mp4", {})
    assert muted.output_name == "clip-muted.mp4"
    assert muted.output_bytes > 0


@pytest.mark.asyncio
@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")
async def test_convert_audio_and_invalid_trim(tmp_path: Path) -> None:
    wav = _make_sample_wav(tmp_path / "tone.wav")
    converted = await process_media(
        "convert-audio", wav, tmp_path / "aud", "tone.wav", {"format": "mp3", "bitrate": "192k"}
    )
    assert converted.output_name == "tone.mp3"
    assert converted.output_bytes > 0

    src = _make_sample_mp4(tmp_path / "clip.mp4")
    with pytest.raises(MediaFfmpegError) as exc_info:
        await process_media("trim-video", src, tmp_path / "bad", "clip.mp4", {"start": 5, "end": 2})
    assert exc_info.value.code == "OPTION_OUT_OF_RANGE"
