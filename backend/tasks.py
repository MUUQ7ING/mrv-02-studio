from __future__ import annotations

import asyncio
import queue
import threading
import time
from typing import Callable, Optional

from backend.logging_setup import get_logger

_LOGGER = get_logger("tasks")


class TaskManager:
    def __init__(self, max_log_lines: int = 120) -> None:
        self.lock = threading.RLock()
        self._task_available = threading.Condition(self.lock)
        self._exclusive = False
        self.state: dict = {
            "is_downloading": False,
            "is_rendering": False,
            "queue_count": 0,
            "current_song": "",
            "logs": [],
            "progress_percent": 0,
        }
        self.max_log_lines = max_log_lines
        self.studio_proc: Optional[object] = None
        self.render_proc: Optional[object] = None
        self.render_cancelled = False
        self._queue: queue.Queue = queue.Queue()
        self._worker: Optional[threading.Thread] = None
        self._subscribers: dict[asyncio.Queue, asyncio.AbstractEventLoop] = {}

    def ensure_worker(self) -> None:
        if self._worker is not None and self._worker.is_alive():
            return
        self._worker = threading.Thread(
            target=self._worker_loop, name="mrv-task-worker", daemon=True
        )
        self._worker.start()

    def _worker_loop(self) -> None:
        while True:
            label, fn, args = self._queue.get()
            with self._task_available:
                self._task_available.wait_for(lambda: not self._exclusive)
            try:
                fn(*args)
            except Exception as exc:
                self.log(f"队列任务异常 ({label}): {exc}")
            finally:
                with self.lock:
                    self.state["queue_count"] = max(0, self.state["queue_count"] - 1)
                    if self.state["queue_count"] == 0:
                        self.state["is_downloading"] = False
                        if not self.state["is_rendering"]:
                            self.state["current_song"] = ""
                    self.publish()
                self._queue.task_done()

    def log(self, msg: str) -> None:
        entry = f"[{time.strftime('%H:%M:%S')}] {msg}"
        _LOGGER.info(msg)
        with self.lock:
            logs = self.state["logs"]
            logs.append(entry)
            if len(logs) > self.max_log_lines:
                del logs[: len(logs) - self.max_log_lines]
            self.publish()

    def set_progress(
        self,
        current_song: Optional[str] = None,
        progress_percent: Optional[int] = None,
    ) -> None:
        with self.lock:
            if current_song is not None:
                self.state["current_song"] = current_song
            if progress_percent is not None:
                self.state["progress_percent"] = max(0, min(100, int(progress_percent)))
            self.publish()

    def snapshot(self) -> dict:
        with self.lock:
            return {**self.state, "logs": list(self.state["logs"])}

    def clear_logs(self) -> None:
        with self.lock:
            self.state["logs"].clear()
            self.publish()

    def busy(self) -> bool:
        with self.lock:
            return bool(
                self.state["is_downloading"]
                or self.state["is_rendering"]
                or self.state["queue_count"] > 0
            )

    def start_exclusive(
        self,
        target: Callable,
        args: tuple = (),
        label: str = "",
        flag: str = "is_downloading",
    ) -> bool:
        with self.lock:
            if (
                self.state["is_downloading"]
                or self.state["is_rendering"]
                or self.state["queue_count"] > 0
            ):
                return False
            self._exclusive = True
            self.state[flag] = True
            self.state["current_song"] = label
            self.state["progress_percent"] = 0
            self.publish()

        def _wrapper() -> None:
            try:
                target(*args)
            except Exception as exc:
                self.log(f"后台任务异常 ({label}): {exc}")
            finally:
                with self.lock:
                    self._exclusive = False
                    self.state[flag] = bool(flag == "is_downloading" and self.state["queue_count"])
                    self._task_available.notify_all()
                    if not self.state["is_downloading"] and not self.state["is_rendering"]:
                        self.state["current_song"] = ""
                    self.publish()

        threading.Thread(target=_wrapper, daemon=True).start()
        return True

    def enqueue(self, label: str, fn: Callable, *args) -> int:
        with self.lock:
            self.state["queue_count"] += 1
            self.state["is_downloading"] = True
            position = self.state["queue_count"]
            self.publish()
            self.ensure_worker()
            self._queue.put((label, fn, args))
        if position > 1:
            self.log(f"已加入下载队列 (排队第 {position} 个): {label}")
        return position

    def subscribe(self) -> tuple[asyncio.Queue, dict]:
        subscriber: asyncio.Queue = asyncio.Queue(maxsize=256)
        with self.lock:
            self._subscribers[subscriber] = asyncio.get_running_loop()
            return subscriber, self.snapshot()

    def unsubscribe(self, subscriber: asyncio.Queue) -> None:
        with self.lock:
            self._subscribers.pop(subscriber, None)

    @staticmethod
    def _deliver(subscriber: asyncio.Queue, snapshot: dict) -> None:
        if subscriber.full():
            subscriber.get_nowait()
        subscriber.put_nowait(snapshot)

    def publish(self) -> None:
        with self.lock:
            if not self._subscribers:
                return
            snapshot = self.snapshot()
            dead: list[asyncio.Queue] = []
            for subscriber, loop in list(self._subscribers.items()):
                try:
                    loop.call_soon_threadsafe(self._deliver, subscriber, snapshot)
                except RuntimeError:
                    dead.append(subscriber)
            for subscriber in dead:
                self._subscribers.pop(subscriber, None)

    def reset(self) -> None:
        with self.lock:
            self.state["is_downloading"] = False
            self.state["is_rendering"] = False
            self.state["queue_count"] = 0
            self.state["current_song"] = ""
            self.state["progress_percent"] = 0
            self.state["logs"] = []
            self.studio_proc = None
            self.render_proc = None
            self.render_cancelled = False


tasks = TaskManager()
