"""Crash-recoverable grouped JSON writes for the single-process local application."""
import copy
import json
import os
import tempfile
import threading
from pathlib import Path
from src.api.contracts import ApiError

_locks: dict[str, threading.RLock] = {}
_locks_guard = threading.Lock()


def _lock_key(root: Path) -> str:
    # Concurrent Windows resolve() calls can disagree on the extended-length
    # prefix while the directory is being created. Keep the actual I/O path.
    key = os.path.normcase(str(root))
    if os.name == "nt":
        if key.startswith("\\\\?\\unc\\"):
            return "\\\\" + key[8:]
        return key.removeprefix("\\\\?\\")
    return key


def atomic_bytes(path: Path, data: bytes):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
            temporary = Path(f.name)
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def atomic_json(path: Path, value):
    atomic_bytes(path, json.dumps(value, ensure_ascii=False, indent=2).encode("utf-8"))


class JsonGroup:
    def __init__(self, root: Path, files: dict[str, tuple[str, object]], journal_name: str):
        self.root = root.resolve()
        self.files = files
        self.journal = self.root / journal_name
        with _locks_guard:
            self.lock = _locks.setdefault(_lock_key(self.root), threading.RLock())

    def _safe(self, path: Path):
        if not path.resolve().is_relative_to(self.root) or path.is_symlink():
            raise ApiError(503, "UNSAFE_STORAGE_PATH", "数据路径包含越界链接，已停止写入")

    def _write_value(self, key, value):
        filename, default = self.files[key]
        path = self.root / filename
        self._safe(path)
        if isinstance(default, str):
            atomic_bytes(path, value.encode("utf-8"))
        else:
            atomic_json(path, value)

    def _recover(self):
        self._safe(self.journal)
        if not self.journal.exists():
            return
        try:
            committed = json.loads(self.journal.read_text(encoding="utf-8"))
            if set(committed) != set(self.files):
                raise ValueError("journal keys")
            for key, (filename, _) in self.files.items():
                target = self.root / filename
                self._safe(target)
                self._write_value(key, committed[key])
            self.journal.unlink()
        except (ValueError, OSError, UnicodeError):
            raise ApiError(503, "RECOVERY_REQUIRED", "本地事务需要恢复；原始文件和日志已保留") from None

    def _read(self):
        self._recover()
        state = {}
        for key, (filename, default) in self.files.items():
            path = self.root / filename
            self._safe(path)
            try:
                if path.exists():
                    raw = path.read_text(encoding="utf-8-sig")
                    state[key] = raw if isinstance(default, str) else json.loads(raw)
                else:
                    state[key] = copy.deepcopy(default)
            except (ValueError, OSError, UnicodeError):
                raise ApiError(503, "INVALID_LOCAL_DATA", "本地资料损坏或不可读取，未覆盖原文件") from None
        return state

    def snapshot(self):
        with self.lock:
            return self._read()

    def transact(self, change):
        with self.lock:
            state = self._read()
            before = {key: (self.root / filename).read_bytes() if (self.root / filename).exists() else None
                      for key, (filename, _) in self.files.items()}
            result = change(state)
            try:
                atomic_json(self.journal, state)
                for key, (filename, _) in self.files.items():
                    self._write_value(key, state[key])
                self.journal.unlink()
            except OSError:
                try:
                    for key, (filename, _) in self.files.items():
                        target = self.root / filename
                        if before[key] is None:
                            target.unlink(missing_ok=True)
                        else:
                            atomic_bytes(target, before[key])
                    self.journal.unlink(missing_ok=True)
                except OSError:
                    # Keep the committed journal for deterministic roll-forward on next access.
                    pass
                raise ApiError(503, "LOCAL_WRITE_FAILED", "保存未获确认，请重新读取状态后重试；恢复日志已保留") from None
            return copy.deepcopy(result)
