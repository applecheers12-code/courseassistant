#!/usr/bin/env python3
"""
100% local, free FastAPI + Whisper transcription server for Course Companion.
Binds strictly to 127.0.0.1:8765 with CORS restricted to chrome-extension://*.
"""

from __future__ import annotations

import logging
import os
import platform
import shutil
import tempfile
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

logger = logging.getLogger("local-whisper-server")
logging.basicConfig(level=logging.INFO, format="[%(asctime)s] %(levelname)s: %(message)s")

IS_APPLE_SILICON = platform.system() == "Darwin" and platform.machine().lower() == "arm64"
BACKEND_NAME = "mlx-whisper" if IS_APPLE_SILICON else "faster-whisper"
MODEL_NAME = "mlx-community/whisper-large-v3-turbo" if IS_APPLE_SILICON else "large-v3-turbo"

_jobs_lock = threading.Lock()
_jobs: Dict[str, Dict[str, Any]] = {}
_executor = ThreadPoolExecutor(max_workers=1)
_faster_model: Any = None
_faster_model_lock = threading.Lock()


def _check_ffmpeg() -> bool:
    has_ffmpeg = shutil.which("ffmpeg") is not None
    if not has_ffmpeg:
        logger.warning("ffmpeg not found on PATH. Install it with: brew install ffmpeg")
    return has_ffmpeg


def _get_faster_whisper_model():
    global _faster_model
    with _faster_model_lock:
        if _faster_model is None:
            from faster_whisper import WhisperModel

            _faster_model = WhisperModel(MODEL_NAME, device="cpu", compute_type="int8")
        return _faster_model


def _format_segments(raw_segments: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    formatted: List[Dict[str, Any]] = []
    for seg in raw_segments:
        text = str(seg.get("text") or "").strip()
        if not text:
            continue
        formatted.append(
            {
                "start": float(seg.get("start") or 0.0),
                "end": float(seg.get("end") or 0.0),
                "text": text,
            }
        )
    return formatted


def _transcribe_file(audio_path: str) -> Dict[str, Any]:
    if IS_APPLE_SILICON:
        import mlx_whisper

        result = mlx_whisper.transcribe(audio_path, path_or_hf_repo=MODEL_NAME)
        raw_segments = result.get("segments") or []
        segments = _format_segments(raw_segments)
        transcript = str(result.get("text") or "").strip()
        if not transcript and segments:
            transcript = " ".join(s["text"] for s in segments).strip()
        duration_sec = float(segments[-1]["end"]) if segments else 0.0
        return {
            "transcript": transcript,
            "segments": segments,
            "duration_sec": duration_sec,
        }

    model = _get_faster_whisper_model()
    raw_iter, info = model.transcribe(audio_path, beam_size=5)
    raw_segments = [{"start": s.start, "end": s.end, "text": s.text} for s in raw_iter]
    segments = _format_segments(raw_segments)
    transcript = " ".join(s["text"] for s in segments).strip()
    duration_sec = float(getattr(info, "duration", 0.0) or (segments[-1]["end"] if segments else 0.0))
    return {
        "transcript": transcript,
        "segments": segments,
        "duration_sec": duration_sec,
    }


def _run_job(job_id: str, temp_path: str) -> None:
    with _jobs_lock:
        if job_id in _jobs:
            _jobs[job_id]["status"] = "processing"
            _jobs[job_id]["progress"] = 0.1

    try:
        output = _transcribe_file(temp_path)
        with _jobs_lock:
            if job_id in _jobs:
                _jobs[job_id].update(
                    {
                        "status": "done",
                        "progress": 1.0,
                        "transcript": output["transcript"],
                        "segments": output["segments"],
                        "duration_sec": output["duration_sec"],
                        "error": None,
                    }
                )
    except Exception as exc:
        logger.exception("Transcription job %s failed", job_id)
        with _jobs_lock:
            if job_id in _jobs:
                _jobs[job_id].update(
                    {
                        "status": "error",
                        "progress": 0.0,
                        "error": str(exc),
                    }
                )
    finally:
        try:
            if temp_path and os.path.exists(temp_path):
                os.remove(temp_path)
        except OSError:
            pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    has_ffmpeg = _check_ffmpeg()
    logger.info("Local Whisper server ready (backend=%s, model=%s, ffmpeg=%s)", BACKEND_NAME, MODEL_NAME, has_ffmpeg)
    yield
    _executor.shutdown(wait=False)


app = FastAPI(title="Course Companion Local Whisper Server", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^chrome-extension://.*$",
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


@app.get("/health")
def health() -> Dict[str, Any]:
    return {
        "status": "ok",
        "backend": BACKEND_NAME,
        "model": MODEL_NAME,
        "ffmpeg": shutil.which("ffmpeg") is not None,
    }


@app.post("/transcribe")
async def transcribe(file: UploadFile = File(...)) -> Dict[str, Any]:
    suffix = Path(file.filename or "audio.webm").suffix or ".webm"
    temp_fd, temp_path = tempfile.mkstemp(prefix="cpd-whisper-", suffix=suffix)
    try:
        with os.fdopen(temp_fd, "wb") as out_f:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                out_f.write(chunk)
    except Exception as exc:
        try:
            if os.path.exists(temp_path):
                os.remove(temp_path)
        except OSError:
            pass
        raise HTTPException(status_code=500, detail=f"Failed saving upload: {exc}") from exc
    finally:
        await file.close()

    job_id = str(uuid.uuid4())
    with _jobs_lock:
        _jobs[job_id] = {
            "job_id": job_id,
            "status": "queued",
            "progress": 0.0,
            "transcript": "",
            "segments": [],
            "duration_sec": 0.0,
            "error": None,
        }

    _executor.submit(_run_job, job_id, temp_path)
    return {"job_id": job_id, "status": "queued"}


@app.get("/jobs/{job_id}")
def get_job(job_id: str) -> Dict[str, Any]:
    with _jobs_lock:
        job: Optional[Dict[str, Any]] = _jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        return dict(job)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8765)
