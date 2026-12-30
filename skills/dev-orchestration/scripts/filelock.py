"""Cross-platform exclusive locking helper (POSIX fcntl + Windows msvcrt) without polluting data dirs."""
from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import tempfile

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
