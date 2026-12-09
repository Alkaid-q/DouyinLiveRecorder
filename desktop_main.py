import os
import sys
import json
import time
import signal
import threading
import subprocess
import configparser
from pathlib import Path
from collections import deque

import webview
import pystray
from PIL import Image, ImageDraw

if os.name == "nt":
    import winreg

from transcriber import SubtitleTranscriber


def get_base_dir() -> Path:
    """获取程序运行根目录（兼容源码直接运行与 PyInstaller 打包后的 exe）"""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent


def get_ui_dist_dir() -> Path:
    """定位前端静态资源目录（兼容 PyInstaller 6+ 的 _internal/_MEIPASS 路径）"""
    candidates = [get_base_dir() / "ui_dist"]
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "ui_dist")
    for p in candidates:
        if (p / "index.html").exists():
            return p
    return candidates[0]


BASE_DIR = get_base_dir()
CONFIG_DIR = BASE_DIR / "config"
URL_CONFIG_PATH = CONFIG_DIR / "URL_config.ini"
MAIN_CONFIG_PATH = CONFIG_DIR / "config.ini"
APP_SETTINGS_PATH = CONFIG_DIR / "app_settings.json"
DOWNLOADS_DIR = BASE_DIR / "downloads"
UI_DIST_DIR = get_ui_dist_dir()

STARTUP_REG_PATH = r"Software\Microsoft\Windows\CurrentVersion\Run"
STARTUP_REG_NAME = "DouyinLiveRecorderGUI"
DEFAULT_APP_SETTINGS = {
    "auto_launch_on_boot": False,
    "auto_start_recording": False,
}


def _get_startup_command() -> str:
    """生成写入 Windows 开机启动项的可执行命令"""
    if getattr(sys, "frozen", False):
        return f'"{Path(sys.executable).resolve()}"'
    py_exe = Path(sys.executable).resolve()
    pythonw = py_exe.with_name("pythonw.exe")
    launcher = pythonw if pythonw.exists() else py_exe
    return f'"{launcher}" "{Path(__file__).resolve()}"'


def _is_windows_autostart_enabled() -> bool:
    if os.name != "nt":
        return False
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, STARTUP_REG_PATH, 0, winreg.KEY_READ) as key:
            val, _ = winreg.QueryValueEx(key, STARTUP_REG_NAME)
            return bool(str(val).strip())
    except OSError:
        return False


def _set_windows_autostart(enabled: bool) -> tuple[bool, str]:
    if os.name != "nt":
        return False, "开机自动启动仅支持 Windows 系统"
    try:
        with winreg.CreateKeyEx(
            winreg.HKEY_CURRENT_USER, STARTUP_REG_PATH, 0, winreg.KEY_SET_VALUE
        ) as key:
            if enabled:
                winreg.SetValueEx(key, STARTUP_REG_NAME, 0, winreg.REG_SZ, _get_startup_command())
                return True, "已开启 Windows 开机自动启动"
            else:
                try:
                    winreg.DeleteValue(key, STARTUP_REG_NAME)
                except FileNotFoundError:
                    pass
                return True, "已关闭 Windows 开机自动启动"
    except OSError as e:
        return False, f"修改 Windows 开机启动项失败（可能被安全软件拦截）: {e}"


class DesktopBridge:
    """前端界面与 DouyinLiveRecorder 内核、字幕引擎之间的通信桥梁"""

    def __init__(self):
        self.process = None
        self.is_running = False
        self._manual_stopped = False
        self.logs = deque(maxlen=300)
        self._lock = threading.Lock()
        self._app_settings = self._load_app_settings()
        self.transcriber = SubtitleTranscriber(
            base_dir=BASE_DIR,
            downloads_dir=DOWNLOADS_DIR,
            config_dir=CONFIG_DIR,
            log_cb=self._append_log,
        )

    def _append_log(self, text: str):
        timestamp = time.strftime("%H:%M:%S")
        self.logs.append(f"[{timestamp}] {text.strip()}")

    # ---------- 0. 桌面端启动与值守设置 ----------
    def _load_app_settings(self) -> dict:
        cfg = dict(DEFAULT_APP_SETTINGS)
        if APP_SETTINGS_PATH.exists():
            try:
                with open(APP_SETTINGS_PATH, "r", encoding="utf-8") as f:
                    saved = json.load(f)
                if isinstance(saved, dict):
                    cfg.update(saved)
            except Exception:
                pass
        if os.name == "nt":
            cfg["auto_launch_on_boot"] = _is_windows_autostart_enabled()
        return cfg

    def get_app_settings(self):
        with self._lock:
            if os.name == "nt":
                self._app_settings["auto_launch_on_boot"] = _is_windows_autostart_enabled()
            return dict(self._app_settings)

    def save_app_settings(self, updates: dict):
        msg = "启动设置已保存"
        with self._lock:
            next_cfg = dict(self._app_settings)

            if "auto_launch_on_boot" in updates:
                want_boot = bool(updates["auto_launch_on_boot"])
                ok, reg_msg = _set_windows_autostart(want_boot)
                if not ok:
                    self._append_log(reg_msg)
                    return {"ok": False, "msg": reg_msg, "settings": dict(self._app_settings)}
                next_cfg["auto_launch_on_boot"] = want_boot
                msg = reg_msg

            if "auto_start_recording" in updates:
                want_auto = bool(updates["auto_start_recording"])
                next_cfg["auto_start_recording"] = want_auto
                if "auto_launch_on_boot" not in updates:
                    msg = "已开启「打开软件自动开始监控录制」" if want_auto else "已关闭「打开软件自动开始监控录制」"

            self._app_settings = next_cfg
            CONFIG_DIR.mkdir(parents=True, exist_ok=True)
            with open(APP_SETTINGS_PATH, "w", encoding="utf-8") as f:
                json.dump(self._app_settings, f, ensure_ascii=False, indent=2)

        self._append_log(msg)
        return {"ok": True, "msg": msg, "settings": self.get_app_settings()}

    def auto_start_if_enabled(self, quitting_ref: dict):
        """软件启动后按设置自动开启监控录制"""
        settings = self.get_app_settings()
        if not settings.get("auto_start_recording"):
            return

        # 延时 2 秒等待窗口和系统网络就绪
        time.sleep(2.0)
        if quitting_ref.get("flag") or self._manual_stopped or self.is_running:
            return

        active_rooms = [r for r in self.get_rooms() if not r.get("paused")]
        if not active_rooms:
            self._append_log("已开启「启动自动监控」，但当前没有启用中的直播间，已跳过自动启动")
            return

        self._append_log(f"检测到已开启「启动自动监控」，正在自动值守 {len(active_rooms)} 个直播间...")
        self.start_engine()

    # ---------- 1. 直播间列表管理 (读写 URL_config.ini) ----------
    def get_rooms(self):
        rooms = []
        if not URL_CONFIG_PATH.exists():
            return rooms

        with open(URL_CONFIG_PATH, "r", encoding="utf-8-sig") as f:
            for idx, raw_line in enumerate(f, start=1):
                line = raw_line.strip()
                if not line:
                    continue
                paused = line.startswith("#")
                clean = line.lstrip("#").strip()

                quality = "原画"
                url = clean
                for sep in (",", "，"):
                    if sep in clean:
                        parts = clean.split(sep, 1)
                        if not parts[0].startswith("http"):
                            quality = parts[0].strip() or "原画"
                            url = parts[1].strip()
                        break

                if url.startswith("http"):
                    rooms.append({
                        "id": idx,
                        "url": url,
                        "quality": quality,
                        "paused": paused,
                    })
        return rooms

    def save_rooms(self, rooms: list):
        CONFIG_DIR.mkdir(parents=True, exist_ok=True)
        lines = []
        for r in rooms:
            url = (r.get("url") or "").strip()
            if not url:
                continue
            quality = (r.get("quality") or "原画").strip()
            paused = bool(r.get("paused", False))
            prefix = "#" if paused else ""
            if quality and quality != "原画":
                lines.append(f"{prefix}{quality},{url}")
            else:
                lines.append(f"{prefix}{url}")

        with open(URL_CONFIG_PATH, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")

        self._append_log(f"已同步 {len(lines)} 个直播间到 URL_config.ini")
        return {"ok": True, "count": len(lines)}

    # ---------- 2. 全局设置管理 (读写 config.ini) ----------
    def get_config(self):
        cp = configparser.ConfigParser()
        if MAIN_CONFIG_PATH.exists():
            cp.read(MAIN_CONFIG_PATH, encoding="utf-8-sig")
        result = {}
        for section in cp.sections():
            result[section] = dict(cp.items(section))
        return result

    def save_config(self, updates: dict):
        cp = configparser.ConfigParser()
        if MAIN_CONFIG_PATH.exists():
            cp.read(MAIN_CONFIG_PATH, encoding="utf-8-sig")

        for section, kv in updates.items():
            if not cp.has_section(section):
                cp.add_section(section)
            for k, v in kv.items():
                cp.set(section, str(k), str(v))

        CONFIG_DIR.mkdir(parents=True, exist_ok=True)
        with open(MAIN_CONFIG_PATH, "w", encoding="utf-8") as f:
            cp.write(f)

        self._append_log("已保存全局配置到 config.ini")
        return {"ok": True}

    # ---------- 3. 字幕引擎配置与控制 ----------
    def get_subtitle_config(self):
        return self.transcriber.get_config()

    def save_subtitle_config(self, cfg: dict):
        return self.transcriber.save_config(cfg)

    def transcribe_video(self, video_path: str, force: bool = False):
        return self.transcriber.enqueue(video_path, force=force)

    def open_subtitle_file(self, txt_path: str):
        p = Path(txt_path)
        if not p.exists():
            return {"ok": False, "msg": "字幕文件不存在"}
        if os.name == "nt":
            os.startfile(str(p))
        return {"ok": True}

    # ---------- 4. 录制内核启停 ----------
    def start_engine(self):
        with self._lock:
            self._manual_stopped = False
            if self.is_running and self.process and self.process.poll() is None:
                return {"ok": False, "msg": "录制引擎已在运行中"}

            core_exe = BASE_DIR / "recorder_core.exe"
            main_py = BASE_DIR / "main.py"

            if core_exe.exists():
                cmd = [str(core_exe)]
            elif main_py.exists():
                python_exe = sys.executable if not getattr(sys, "frozen", False) else "python"
                cmd = [python_exe, str(main_py)]
            else:
                return {"ok": False, "msg": "未找到录制内核（recorder_core.exe 或 main.py）"}

            creationflags = 0
            if os.name == "nt":
                creationflags = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP

            try:
                self.process = subprocess.Popen(
                    cmd,
                    cwd=str(BASE_DIR),
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    creationflags=creationflags,
                )
            except FileNotFoundError as e:
                return {"ok": False, "msg": f"启动失败（请确认已打包 recorder_core.exe 或已安装 Python）: {e}"}

            self.is_running = True
            self._append_log("录制引擎已启动，正在巡逻直播间...")
            threading.Thread(target=self._read_output, daemon=True).start()
            return {"ok": True, "msg": "启动成功"}

    def _read_output(self):
        if not self.process or not self.process.stdout:
            return
        for line in self.process.stdout:
            if line.strip():
                self._append_log(line)
        self.is_running = False
        self._append_log("录制引擎已停止运行")

    def stop_engine(self):
        with self._lock:
            self._manual_stopped = True
            if not self.process or self.process.poll() is not None:
                self.is_running = False
                return {"ok": True, "msg": "当前未在运行"}

            self._append_log("正在安全停止全部录制并保存视频...")
            try:
                if os.name == "nt":
                    vbs_path = BASE_DIR / "StopRecording.vbs"
                    if vbs_path.exists():
                        subprocess.Popen(["wscript", str(vbs_path)], cwd=str(BASE_DIR))
                    self.process.send_signal(signal.CTRL_BREAK_EVENT)
                else:
                    self.process.send_signal(signal.SIGINT)

                self.process.wait(timeout=8)
            except Exception:
                self.process.terminate()
            finally:
                self.is_running = False
                self._append_log("全部录制任务已安全结束")
            return {"ok": True, "msg": "已安全停止"}

    def get_status(self):
        summary = self.transcriber.get_summary()
        return {
            "is_running": self.is_running,
            "logs": list(self.logs),
            **summary,
        }

    # ---------- 5. 本地录制文件管理 ----------
    def list_videos(self):
        videos = []
        if not DOWNLOADS_DIR.exists():
            return videos
        exts = {".mp4", ".ts", ".flv", ".mkv", ".m4a", ".mp3"}
        candidates = []
        for p in DOWNLOADS_DIR.rglob("*"):
            if p.is_file() and p.suffix.lower() in exts:
                try:
                    candidates.append((p.stat().st_mtime, p))
                except OSError:
                    continue

        candidates.sort(key=lambda item: item[0], reverse=True)
        for mtime, p in candidates[:100]:
            try:
                stat = p.stat()
            except OSError:
                continue
            sub_status, sub_err = self.transcriber.get_file_status(str(p))
            videos.append({
                "name": p.name,
                "path": str(p),
                "txt_path": str(p.with_suffix(".txt")),
                "size_mb": round(stat.st_size / (1024 * 1024), 2),
                "mtime": time.strftime("%Y-%m-%d %H:%M", time.localtime(mtime)),
                "subtitle_status": sub_status,
                "subtitle_error": sub_err,
            })
        return videos

    def open_downloads_folder(self):
        DOWNLOADS_DIR.mkdir(parents=True, exist_ok=True)
        if os.name == "nt":
            os.startfile(str(DOWNLOADS_DIR))
        return {"ok": True}


# ---------- 6. 系统托盘与桌面窗口控制 ----------
def create_tray_icon_image():
    img = Image.new("RGBA", (64, 64), (0, 103, 192, 255))
    draw = ImageDraw.Draw(img)
    draw.ellipse((18, 18, 46, 46), fill=(255, 255, 255, 255))
    draw.ellipse((25, 25, 39, 39), fill=(232, 17, 35, 255))
    return img


def main():
    # 锁定工作目录为程序所在文件夹，避免开机自启时落入 System32
    try:
        os.chdir(str(BASE_DIR))
    except OSError:
        pass

    bridge = DesktopBridge()
    index_html = UI_DIST_DIR / "index.html"
    entry_url = index_html.as_uri() if index_html.exists() else None

    window = webview.create_window(
        title="DouyinLiveRecorder 桌面端",
        url=entry_url,
        html=None if entry_url else "<h2 style='font-family:sans-serif;padding:40px;'>未检测到 ui_dist/index.html，请先构建前端界面文件。</h2>",
        js_api=bridge,
        width=1240,
        height=800,
        min_size=(980, 660),
    )

    quitting = {"flag": False}

    def on_closing():
        if not quitting["flag"]:
            window.hide()
            return False
        return True

    window.events.closing += on_closing

    def show_window(icon, item):
        window.show()

    def safe_exit(icon, item):
        quitting["flag"] = True
        bridge.transcriber.stop()
        bridge.stop_engine()
        icon.stop()
        window.destroy()

    tray_icon = pystray.Icon(
        "DouyinLiveRecorder",
        create_tray_icon_image(),
        "DouyinLiveRecorder 正在后台值守",
        menu=pystray.Menu(
            pystray.MenuItem("打开主界面", show_window, default=True),
            pystray.MenuItem("打开录制文件夹", lambda i, it: bridge.open_downloads_folder()),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("安全停止并退出", safe_exit),
        ),
    )

    threading.Thread(target=tray_icon.run, daemon=True).start()
    threading.Thread(target=bridge.auto_start_if_enabled, args=(quitting,), daemon=True).start()
    webview.start(debug=False)


if __name__ == "__main__":
    main()
