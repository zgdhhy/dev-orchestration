"""Cross-platform exclusive locking helper (POSIX fcntl + Windows msvcrt) without polluting data dirs."""
from contextlib import contextmanager
import errno
import hashlib
import json
import os
from pathlib import Path
import secrets
import tempfile
import time

try:
    import fcntl
except ImportError:
    fcntl = None

try:
    import msvcrt
except ImportError:
    msvcrt = None


@contextmanager
def exclusive_lock(target_path):
    """Acquire an exclusive lock for a directory or file path without leaving stray files inside it."""
    path = Path(target_path).resolve()
    is_dir = path.is_dir() or not path.suffix
    lock_dir = path if is_dir else path.parent
    lock_dir.mkdir(parents=True, mode=0o700, exist_ok=True)

    if fcntl is not None:
        fd = os.open(lock_dir, os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            os.close(fd)
        return

    if msvcrt is not None:
        digest = hashlib.sha1(str(lock_dir).encode("utf-8")).hexdigest()[:16]
        lock_file = Path(tempfile.gettempdir()) / f"dev-orchestration-{digest}.lock"
        fh = open(lock_file, "a+b")
        try:
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_LOCK, 1)
            yield
        finally:
            try:
                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
            finally:
                fh.close()
        return

    yield


GROUP_LOCK_PREFIX = "dev-orchestration-group-"
GROUP_LOCK_TIMEOUT_MS = 3000
GROUP_LOCK_STALE_MS = 5 * 60 * 1000


def group_lock_path(group_dir):
    """Deterministic lock-file path shared with the Orca plugin and the MCP server."""
    digest = hashlib.sha1(os.path.realpath(str(group_dir)).encode("utf-8")).hexdigest()[:16]
    return Path(tempfile.gettempdir()) / f"{GROUP_LOCK_PREFIX}{digest}.lock"


def _pid_alive(pid):
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def _lock_is_stale(lock_path, now_ms):
    try:
        raw = lock_path.read_text(encoding="utf-8")
    except OSError:
        return False
    try:
        info = json.loads(raw)
    except ValueError:
        try:
            return now_ms - lock_path.stat().st_mtime * 1000 > 10_000
        except OSError:
            return False
    if not isinstance(info, dict):
        return False
    ts = info.get("ts")
    if isinstance(ts, (int, float)) and not isinstance(ts, bool) and now_ms - ts > GROUP_LOCK_STALE_MS:
        return True
    pid = info.get("pid")
    return isinstance(pid, int) and not _pid_alive(pid)


def uses_flock():
    return fcntl is not None and os.path.exists("/usr/bin/flock")


@contextmanager
def _group_flock(path):
    fd = os.open(path, os.O_RDONLY)
    deadline = time.monotonic() + GROUP_LOCK_TIMEOUT_MS / 1000
    acquired = False
    try:
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                acquired = True
                break
            except OSError as exc:
                if exc.errno not in (errno.EAGAIN, errno.EWOULDBLOCK):
                    raise
                if time.monotonic() >= deadline:
                    raise RuntimeError(f"Timed out acquiring group lock {path} (fail-closed)") from exc
                time.sleep(0.01)
        yield
    finally:
        try:
            if acquired:
                fcntl.flock(fd, fcntl.LOCK_UN)
        finally:
            os.close(fd)


@contextmanager
def _group_lockfile(path):
    lock_file = group_lock_path(path)
    token = secrets.token_hex(8)
    deadline = time.monotonic() + GROUP_LOCK_TIMEOUT_MS / 1000
    while True:
        now_ms = int(time.time() * 1000)
        try:
            fd = os.open(lock_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            if _lock_is_stale(lock_file, now_ms):
                try:
                    lock_file.unlink()
                except OSError:
                    pass
                continue
            if time.monotonic() >= deadline:
                raise RuntimeError(f"Timed out acquiring group lock {lock_file} (fail-closed)")
            time.sleep(0.01)
            continue
        try:
            os.write(fd, json.dumps({"pid": os.getpid(), "ts": now_ms, "token": token}).encode("utf-8"))
        finally:
            os.close(fd)
        break
    try:
        yield
    finally:
        try:
            info = json.loads(lock_file.read_text(encoding="utf-8"))
            if isinstance(info, dict) and info.get("token") == token:
                lock_file.unlink()
        except (OSError, ValueError):
            pass


@contextmanager
def group_lock(target_dir):
    """Group stream lock shared by group_chat.py, the Orca plugin and the MCP server.

    Linux with /usr/bin/flock: flock(2) on the group directory (matches the Node flock binary).
    macOS / Windows: exclusive lock file in the system temp dir with stale-lock recovery.
    """
    path = Path(target_dir).resolve()
    path.mkdir(parents=True, mode=0o700, exist_ok=True)
    if uses_flock():
        with _group_flock(path):
            yield
        return
    with _group_lockfile(path):
        yield
