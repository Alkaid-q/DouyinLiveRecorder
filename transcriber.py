import os
import re
import sys
import json
import time
import queue
import tempfile
import threading
import subprocess
from pathlib import Path
from typing import Callable, Optional

import httpx


DEFAULT_SUBTITLE_CONFIG = {
    "enabled": True,
    "engine": "local",  # "local" | "api"
    "local_model": "large-v3-turbo",  # "small" | "medium" | "large-v3-turbo"
    "local_device": "auto",  # "auto" | "cuda" | "cpu"
    "hf_mirror": "https://hf-mirror.com",
    "api_base_url": "https://api.siliconflow.cn/v1",
    "api_key": "",
    "api_model": "FunAudioLLM/SenseVoiceSmall",
}

MEDIA_EXTS = {".mp4", ".ts", ".flv", ".mkv", ".m4a", ".mp3"}


def _setup_cuda_dll_paths(base_dir: Path):
    """将打包进目录的 NVIDIA CUDA/cuDNN DLL 路径注册到 Windows 加载环境"""
    if os.name != "nt":
        return

    search_roots = [base_dir]
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        search_roots.append(Path(meipass))

    dll_dirs = []
    for root in search_roots:
        nvidia_dir = root / "nvidia"
        if nvidia_dir.exists():
            for sub in nvidia_dir.rglob("bin"):
                if sub.is_dir():
                    dll_dirs.append(sub)
        ct2_dir = root / "ctranslate2"
        if ct2_dir.is_dir():
            dll_dirs.append(ct2_dir)

    path_parts = os.environ.get("PATH", "").split(os.pathsep)
    for d in dll_dirs:
        d_str = str(d)
        if d_str not in path_parts:
            path_parts.insert(0, d_str)
        if hasattr(os, "add_dll_directory"):
            try:
                os.add_dll_directory(d_str)
            except OSError:
                pass
    os.environ["PATH"] = os.pathsep.join(path_parts)


def split_text_to_lines(text: str) -> list[str]:
    """将连续转写文本清洗为“一句话一行”的纯文本"""
    if not text:
        return []
    normalized = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    # 按中英文句末标点断行，保留原标点
    normalized = re.sub(r"([。！？!?]+)\s*", r"\1\n", normalized)
    lines = [line.strip() for line in normalized.split("\n") if line.strip()]
    return lines


class SubtitleTranscriber:
    """后台字幕转写与目录监听引擎（单线程队列，避免抢占录播资源）"""

    def __init__(
        self,
        base_dir: Path,
        downloads_dir: Path,
        config_dir: Path,
        log_cb: Callable[[str], None],
    ):
        self.base_dir = base_dir
        self.downloads_dir = downloads_dir
        self.config_path = config_dir / "subtitle_config.json"
        self.models_dir = base_dir / "models"
        self.log = log_cb

        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._queue: queue.Queue[str] = queue.Queue()
        self._queued_set: set[str] = set()
        self._active_file: Optional[str] = None
        self._failed_map: dict[str, str] = {}

        # 本地模型缓存（避免每转一个视频都重新加载显存）
        self._cached_model = None
        self._cached_model_key = None

        # 目录监听状态：启动时快照已有旧文件，避免重启把历史录像全部重转
        self._known_files: set[str] = set()
        self._file_tracker: dict[str, tuple[int, int]] = {}

        self.config = self._load_config()
        _setup_cuda_dll_paths(self.base_dir)
        self._snapshot_existing_files()

        # 启动单线程转写工人 + 目录监听线程
        threading.Thread(target=self._worker_loop, daemon=True).start()
        threading.Thread(target=self._watcher_loop, daemon=True).start()

    # ---------- 1. 字幕配置读写 ----------
    def _load_config(self) -> dict:
        cfg = dict(DEFAULT_SUBTITLE_CONFIG)
        if self.config_path.exists():
            try:
                with open(self.config_path, "r", encoding="utf-8") as f:
                    saved = json.load(f)
                if isinstance(saved, dict):
                    cfg.update(saved)
            except Exception:
                pass
        return cfg

    def get_config(self) -> dict:
        with self._lock:
            return dict(self.config)

    def save_config(self, updates: dict) -> dict:
        with self._lock:
            self.config.update(updates)
            self.config_path.parent.mkdir(parents=True, exist_ok=True)
            with open(self.config_path, "w", encoding="utf-8") as f:
                json.dump(self.config, f, ensure_ascii=False, indent=2)
            # 切换模型或设备后清空缓存，下次转写按新配置加载
            self._cached_model = None
            self._cached_model_key = None
        self.log("字幕导出配置已保存")
        return {"ok": True, "config": self.get_config()}

    # ---------- 2. 队列与状态查询 ----------
    def enqueue(self, video_path: str, force: bool = False) -> dict:
        p = Path(video_path)
        if not p.exists():
            return {"ok": False, "msg": "视频文件不存在"}

        key = str(p.resolve())
        with self._lock:
            if not force and p.with_suffix(".txt").exists():
                return {"ok": False, "msg": "该视频已存在同名 TXT 字幕"}
            if key == self._active_file or key in self._queued_set:
                return {"ok": False, "msg": "该视频已在字幕转换队列中"}
            self._failed_map.pop(key, None)
            self._queued_set.add(key)
            self._queue.put(key)

        self.log(f"[字幕] 已加入转换队列: {p.name}")
        return {"ok": True, "msg": "已加入字幕生成队列"}

    def get_file_status(self, video_path: str) -> tuple[str, str]:
        p = Path(video_path)
        key = str(p.resolve())
        with self._lock:
            if key == self._active_file:
                return "processing", ""
            if key in self._queued_set:
                return "queued", ""
            if key in self._failed_map:
                return "error", self._failed_map[key]
        if p.with_suffix(".txt").exists():
            return "done", ""
        return "none", ""

    def get_summary(self) -> dict:
        with self._lock:
            active_name = Path(self._active_file).name if self._active_file else ""
            return {
                "subtitle_busy": bool(self._active_file),
                "subtitle_current": active_name,
                "subtitle_queue_count": len(self._queued_set),
            }

    def stop(self):
        self._stop_event.set()

    # ---------- 3. 自动监测录制完成 ----------
    def _snapshot_existing_files(self):
        if not self.downloads_dir.exists():
            return
        for p in self.downloads_dir.rglob("*"):
            if p.is_file() and p.suffix.lower() in MEDIA_EXTS:
                try:
                    self._known_files.add(str(p.resolve()))
                except OSError:
                    pass

    def _watcher_loop(self):
        while not self._stop_event.wait(10):
            cfg = self.get_config()
            if not cfg.get("enabled", True):
                continue
            if not self.downloads_dir.exists():
                continue

            current_paths = set()
            for p in self.downloads_dir.rglob("*"):
                if not p.is_file() or p.suffix.lower() not in MEDIA_EXTS:
                    continue
                try:
                    key = str(p.resolve())
                    size = p.stat().st_size
                except OSError:
                    continue

                current_paths.add(key)
                if key in self._known_files or size <= 0:
                    continue

                # 防止 TS 自动转 MP4 时对同一场直播重复识别
                if p.suffix.lower() == ".ts" and p.with_suffix(".mp4").exists():
                    self._known_files.add(key)
                    continue

                if p.with_suffix(".txt").exists():
                    self._known_files.add(key)
                    continue

                prev_size, stable_ticks = self._file_tracker.get(key, (-1, 0))
                if size == prev_size:
                    stable_ticks += 1
                else:
                    stable_ticks = 0
                self._file_tracker[key] = (size, stable_ticks)

                # 连续 2 次检测（约 20 秒）体积无变化，判定录制完成
                if stable_ticks >= 2:
                    self._known_files.add(key)
                    self._file_tracker.pop(key, None)
                    self.enqueue(key)

            # 清理已被删除或重命名的临时跟踪项
            stale = [k for k in self._file_tracker if k not in current_paths]
            for k in stale:
                self._file_tracker.pop(k, None)

    # ---------- 4. 单线程转写工作循环 ----------
    def _worker_loop(self):
        while not self._stop_event.is_set():
            try:
                video_path = self._queue.get(timeout=1)
            except queue.Empty:
                continue

            with self._lock:
                self._queued_set.discard(video_path)
                self._active_file = video_path

            p = Path(video_path)
            try:
                self.log(f"[字幕] 开始处理: {p.name}")
                lines = self._process_video(p)
                txt_path = p.with_suffix(".txt")
                with open(txt_path, "w", encoding="utf-8") as f:
                    f.write("\n".join(lines) + ("\n" if lines else ""))
                self.log(f"[字幕] 导出成功: {txt_path.name}（共 {len(lines)} 句）")
            except Exception as e:
                err_msg = str(e)
                self.log(f"[字幕] 处理失败 ({p.name}): {err_msg}")
                with self._lock:
                    self._failed_map[video_path] = err_msg
            finally:
                with self._lock:
                    self._active_file = None
                self._queue.task_done()

    # ---------- 5. FFmpeg 音频提取与切片 ----------
    def _get_ffmpeg_exe(self) -> str:
        local_ffmpeg = self.base_dir / "ffmpeg.exe"
        if local_ffmpeg.exists():
            return str(local_ffmpeg)
        return "ffmpeg"

    def _run_ffmpeg(self, args: list[str]):
        creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        proc = subprocess.run(
            [self._get_ffmpeg_exe(), "-hide_banner", "-loglevel", "error", *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=creationflags,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"FFmpeg 提取音频失败: {proc.stderr.strip() or '未知错误'}")

    def _process_video(self, video_path: Path) -> list[str]:
        cfg = self.get_config()
        engine = cfg.get("engine", "local")

        with tempfile.TemporaryDirectory(prefix="dlr_asr_") as tmp_dir:
            tmp_path = Path(tmp_dir)
            if engine == "api":
                # 云端 API：按 30 分钟切分 16kHz 32kbps MP3（每段约 7MB，远低于 25MB 上限）
                out_pattern = str(tmp_path / "chunk_%03d.mp3")
                self._run_ffmpeg([
                    "-y", "-i", str(video_path),
                    "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k",
                    "-f", "segment", "-segment_time", "1800", "-reset_timestamps", "1",
                    out_pattern,
                ])
                chunks = sorted(tmp_path.glob("chunk_*.mp3"))
                if not chunks:
                    raise RuntimeError("未能从视频中提取出有效音频轨")
                return self._transcribe_cloud_api(chunks, cfg)
            else:
                # 本地 faster-whisper：提取单个轻量 16kHz 单声道 MP3
                audio_file = tmp_path / "audio.mp3"
                self._run_ffmpeg([
                    "-y", "-i", str(video_path),
                    "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k",
                    str(audio_file),
                ])
                return self._transcribe_local_whisper(audio_file, cfg)

    # ---------- 6. 本地 faster-whisper 推理 ----------
    def _get_local_model(self, cfg: dict):
        model_name = cfg.get("local_model", "large-v3-turbo")
        device_pref = cfg.get("local_device", "auto")
        mirror = (cfg.get("hf_mirror") or "").strip()
        if mirror:
            os.environ["HF_ENDPOINT"] = mirror

        key = (model_name, device_pref, mirror)
        if self._cached_model is not None and self._cached_model_key == key:
            return self._cached_model

        from faster_whisper import WhisperModel

        self.models_dir.mkdir(parents=True, exist_ok=True)
        self.log(f"[字幕] 正在加载本地模型 {model_name}（首次使用将自动从国内镜像下载）...")

        model = None
        if device_pref in ("auto", "cuda"):
            try:
                model = WhisperModel(
                    model_name,
                    device="cuda",
                    compute_type="float16",
                    download_root=str(self.models_dir),
                )
                self.log(f"[字幕] 已启用 NVIDIA CUDA 显卡加速 ({model_name})")
            except Exception as e:
                if device_pref == "cuda":
                    raise RuntimeError(f"CUDA 加速启动失败（请更新 NVIDIA 显卡驱动）: {e}")
                self.log(f"[字幕] 未检测到可用 N 卡 CUDA，自动降级为 CPU 模式运行")

        if model is None:
            model = WhisperModel(
                model_name,
                device="cpu",
                compute_type="int8",
                download_root=str(self.models_dir),
            )
            self.log(f"[字幕] 已加载 CPU 兼容模式 ({model_name})")

        self._cached_model = model
        self._cached_model_key = key
        return model

    def _transcribe_local_whisper(self, audio_path: Path, cfg: dict) -> list[str]:
        model = self._get_local_model(cfg)
        segments, _info = model.transcribe(
            str(audio_path),
            language="zh",
            beam_size=5,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 500},
            initial_prompt="以下是普通话直播的简体中文内容，请使用简体中文并保留自然标点。",
        )
        lines = []
        for seg in segments:
            text = (seg.text or "").strip()
            if text:
                lines.extend(split_text_to_lines(text))
        return lines

    # ---------- 7. 云端 OpenAI 兼容 API 推理 ----------
    def _transcribe_cloud_api(self, chunks: list[Path], cfg: dict) -> list[str]:
        base_url = (cfg.get("api_base_url") or "").strip().rstrip("/")
        api_key = (cfg.get("api_key") or "").strip()
        model = (cfg.get("api_model") or "").strip()

        if not base_url or not api_key or not model:
            raise RuntimeError("请先在设置中心填全云端 API 地址、API Key 和模型名称")

        endpoint = f"{base_url}/audio/transcriptions"
        headers = {"Authorization": f"Bearer {api_key}"}
        all_lines = []

        with httpx.Client(timeout=300.0) as client:
            for idx, chunk in enumerate(chunks, start=1):
                self.log(f"[字幕] 正在上传云端转写分片 {idx}/{len(chunks)}...")
                with open(chunk, "rb") as f:
                    files = {"file": (chunk.name, f, "audio/mpeg")}
                    data = {
                        "model": model,
                        "language": "zh",
                        "response_format": "json",
                    }
                    resp = client.post(endpoint, headers=headers, files=files, data=data)

                if resp.status_code >= 400:
                    raise RuntimeError(f"API 返回错误 {resp.status_code}: {resp.text[:200]}")

                payload = resp.json()
                text = payload.get("text", "") if isinstance(payload, dict) else str(payload)
                all_lines.extend(split_text_to_lines(text))

        return all_lines
