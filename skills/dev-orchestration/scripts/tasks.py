"""Compute deterministic revision digests and validate independent audit reports in memory."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def nonempty(x):
    return isinstance(x, str) and bool(x.strip())


def _sha256_file(path):
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _git(*args, cwd, text=True):
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=text)


def _parse_porcelain_z(raw):
    tokens = raw.split(b"\0")
    paths = set()
    i = 0
    while i < len(tokens):
        entry = tokens[i]
        i += 1
        if not entry or len(entry) < 4:
            continue
        status = entry[:2].decode("utf-8", errors="replace")
        rel = entry[3:].decode("utf-8", errors="surrogateescape")
        paths.add(rel)
        # Renames and copies emit the original path as the next NUL-delimited token.
        if ("R" in status or "C" in status) and i < len(tokens) and tokens[i]:
            paths.add(tokens[i].decode("utf-8", errors="surrogateescape"))
            i += 1
    return sorted(paths)


def _hash_paths(base, targets):
    collected = {}
    skip_dirs = {".git", "__pycache__"}
    for raw_target in targets:
        target = Path(raw_target)
        full = target if target.is_absolute() else (base / target)
        require(full.exists() or full.is_symlink(), f"Path not found: {raw_target}")
        if full.is_dir() and not full.is_symlink():
            for root, dirs, files in os.walk(full):
                dirs[:] = sorted(d for d in dirs if d not in skip_dirs)
                root_path = Path(root)
                for name in sorted(files):
                    p = root_path / name
                    rel = os.path.relpath(p, base).replace(os.sep, "/")
                    collected[rel] = p
        else:
            rel = os.path.relpath(full, base).replace(os.sep, "/")
            collected[rel] = full
    if not collected:
        return {"kind": "files", "revision": "files.empty", "file_count": 0}
    h = hashlib.sha256()
    for rel in sorted(collected):
        p = collected[rel]
        if p.is_symlink():
            h.update(f"L\0{rel}\0{os.readlink(p)}\0".encode("utf-8", errors="surrogateescape"))
        elif p.is_file():
            h.update(f"F\0{rel}\0{_sha256_file(p)}\0".encode("utf-8", errors="surrogateescape"))
    return {
        "kind": "files",
        "revision": f"files.{h.hexdigest()[:12]}",
        "file_count": len(collected),
    }


def compute_revision(cwd=None, paths=None):
    base = Path(cwd).resolve() if cwd else Path.cwd().resolve()
    require(base.is_dir(), f"Directory not found: {base}")
    if paths:
        return _hash_paths(base, paths)

    top = _git("rev-parse", "--show-toplevel", cwd=base)
    if top.returncode != 0 or not top.stdout.strip():
        return _hash_paths(base, [str(base)])

    repo_root = Path(top.stdout.strip()).resolve()
    head_proc = _git("rev-parse", "HEAD", cwd=repo_root)
    head = head_proc.stdout.strip() if head_proc.returncode == 0 and head_proc.stdout.strip() else "unborn"

    status_proc = _git("status", "--porcelain=v1", "-z", "-uall", cwd=repo_root, text=False)
    require(status_proc.returncode == 0, "Failed to inspect git status")
    porcelain = status_proc.stdout
    if not porcelain:
        return {"kind": "git", "revision": head, "head": head, "dirty": False}

    changed_paths = _parse_porcelain_z(porcelain)
    cached_proc = _git("diff", "--cached", "--binary", cwd=repo_root, text=False)
    require(cached_proc.returncode == 0, "Failed to inspect staged git diff")

    h = hashlib.sha256()
    h.update(b"status\0")
    h.update(porcelain)
    h.update(b"\0cached\0")
    h.update(cached_proc.stdout)
    for rel in changed_paths:
        p = repo_root / rel
        if p.is_symlink():
            h.update(f"\0L\0{rel}\0{os.readlink(p)}".encode("utf-8", errors="surrogateescape"))
        elif p.is_file():
            h.update(f"\0F\0{rel}\0{_sha256_file(p)}".encode("utf-8", errors="surrogateescape"))
        else:
            h.update(f"\0D\0{rel}".encode("utf-8", errors="surrogateescape"))

    digest = h.hexdigest()[:12]
    return {
        "kind": "git",
        "revision": f"{head}+dirty.{digest}",
        "head": head,
        "dirty": True,
        "changed_count": len(changed_paths),
    }


def review(spec, report):
    developers, reviewer = spec["developers"], report["reviewer"]
    require(isinstance(developers, list) and developers and
            all(nonempty(x) and x == x.strip() for x in developers), "Invalid developer IDs")
    require(nonempty(reviewer) and reviewer == reviewer.strip() and reviewer not in developers,
            "Independent reviewer required")
    require(nonempty(spec["revision"]) and report["revision"] == spec["revision"], "Revision mismatch")
    if "reviewer_session_id" in report:
        require(nonempty(report["reviewer_session_id"]) and report["reviewer_session_id"] == report["reviewer_session_id"].strip(),
                "Invalid reviewer_session_id")
    required = spec["required"]
    kind = spec.get("kind")
    core = {"Deliverable Review", "Requirement Verification"} if kind == "general" else {"Code Review", "Acceptance Testing"}
    require(kind in ("general", "code"), "kind must be 'general' or 'code'")
    require(isinstance(required, list) and all(nonempty(k) for k in required)
            and core <= set(required), "Missing required core checks")
    require(isinstance(report["checks"], dict), "Invalid checks format")
    blocked = False
    failed = False
    limitations = {}
    for key in required:
        check = report["checks"].get(key, {})
        status = check.get("status")
        evidence = check.get("evidence")
        if status == "fail":
            failed = True
        elif not nonempty(evidence):
            blocked = True
        elif status == "na":
            limitations[key] = evidence
        elif status != "pass":
            blocked = True
    # An environment exception can cover a specific probe, never the whole review.
    if limitations.keys() == set(required):
        blocked = True

    # A blocking finding applies even when discovered outside the required checks.
    require(isinstance(report["findings"], list), "Missing findings list")
    for issue in report["findings"]:
        require(issue["severity"] in ("P0", "P1", "P2", "P3") and nonempty(issue["detail"]), "Invalid finding fields")
        if issue["severity"] in ("P0", "P1"):
            require(nonempty(issue.get("evidence")) and nonempty(issue.get("fix")),
                    "Blocking P0/P1 findings require evidence and fix")
        failed |= issue["severity"] in ("P0", "P1")
    result = {"verdict": "fail" if failed else "unverified" if blocked else "pass"}
    if limitations:
        result["limitations"] = limitations
    return result


def verdict(spec, report):
    return review(spec, report)["verdict"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("review", help="Validate gate and report, returning the verdict and any limitations")
    rev = actions.add_parser("revision", help="Compute a deterministic revision ID for a git repo or file set")
    rev.add_argument("--cwd", help="Working directory (default: current directory)")
    rev.add_argument("--paths", nargs="+", help="Explicit file or directory paths to hash instead of git status")
    rev.add_argument("--plain", action="store_true", help="Print only the revision string")
    args = parser.parse_args()
    try:
        if args.action == "review":
            data = json.load(sys.stdin)
            output = review(data["gate"], data["report"])
        else:
            output = compute_revision(cwd=args.cwd, paths=args.paths)
            if args.plain:
                print(output["revision"])
                return
    except (ValueError, KeyError, TypeError, AttributeError, OSError, subprocess.SubprocessError) as exc:
        parser.error(str(exc))
    print(json.dumps(output, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
