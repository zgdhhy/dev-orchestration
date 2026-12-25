import json
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
SCRIPT = str(SCRIPTS_DIR / "avatar.py")


def run_avatar(*args):
    proc = subprocess.run(
        [sys.executable, "-B", SCRIPT, *args],
        text=True,
        capture_output=True,
    )
    assert proc.returncode == 0, f"avatar.py failed: {proc.stderr}"
    return proc.stdout


def test_archive_integrity():
    sys.path.insert(0, str(SCRIPTS_DIR))
    import avatar

    data = avatar.load_parts()
    lorelei = data["engines"]["lorelei"]
    nice = data["engines"]["nice"]

    assert lorelei["license"] == "CC0-1.0"
    assert len(lorelei["components"]["hair"]) == 48
    assert len(lorelei["components"]["eyes"]) == 24
    assert len(lorelei["components"]["mouth"]) == 27

    assert nice["license"] == "MIT"
    assert set(nice["components"].keys()) == {
        "ear",
        "eyebrow",
        "eyes",
        "face",
        "glasses",
        "hair",
        "hat",
        "mouth",
        "nose",
        "shirt",
    }


def test_mix_fresh_random_each_run():
    with tempfile.TemporaryDirectory() as tmp:
        d1 = Path(tmp) / "run1"
        d2 = Path(tmp) / "run2"
        r1 = json.loads(
            run_avatar(
                "--out",
                str(d1),
                "--names",
                "owner",
                "advisor",
                "worker-1",
                "auditor",
                "--copy-logos",
            )
        )
        r2 = json.loads(
            run_avatar("--out", str(d2), "--names", "owner", "advisor", "worker-1", "auditor")
        )

        assert r1["style"] == "mix"
        assert r1["seed"] != r2["seed"]
        assert r1["count"] == 4
        assert "antigravity.svg" in r1["logos"]
        assert (d1 / "antigravity.svg").is_file()

        # Balanced mix: 4 members include both lorelei and nice engines.
        engines_r1 = [item["engine"] for item in r1["avatars"]]
        assert engines_r1.count("lorelei") == 2 and engines_r1.count("nice") == 2

        # Distinct pastel backgrounds within the batch.
        bgs = [item["bg"] for item in r1["avatars"]]
        assert len(bgs) == len(set(bgs)), f"duplicate pastel bg in batch: {bgs}"

        # Fresh randomness across runs produces different SVGs.
        svgs1 = [(d1 / item["file"]).read_text(encoding="utf-8") for item in r1["avatars"]]
        svgs2 = [(d2 / item["file"]).read_text(encoding="utf-8") for item in r2["avatars"]]
        assert svgs1 != svgs2

        # Every SVG must be valid XML with no unresolved placeholders.
        for svg_text in svgs1 + svgs2:
            assert "{{" not in svg_text and "}}" not in svg_text
            root = ET.fromstring(svg_text)
            assert root.tag.endswith("svg")
            assert root.attrib["viewBox"] in ("0 0 980 980", "0 0 380 380")


def test_single_styles_and_determinism():
    # Lorelei deterministic + transparent
    svg_l1 = run_avatar("--stdout", "--style", "lorelei", "--seed", "1001", "--bg", "transparent")
    svg_l2 = run_avatar("--stdout", "--style", "lorelei", "--seed", "1001", "--bg", "transparent")
    assert svg_l1 == svg_l2
    root_l = ET.fromstring(svg_l1)
    assert root_l.attrib["viewBox"] == "0 0 980 980"
    assert "<rect " not in svg_l1

    # Nice Avatar deterministic + custom hex bg
    svg_n1 = run_avatar("--stdout", "--style", "nice", "--seed", "2002", "--bg", "#EEF2FF")
    svg_n2 = run_avatar("--stdout", "--style", "nice", "--seed", "2002", "--bg", "#EEF2FF")
    assert svg_n1 == svg_n2
    root_n = ET.fromstring(svg_n1)
    assert root_n.attrib["viewBox"] == "0 0 380 380"
    assert 'fill="#EEF2FF"' in svg_n1

    # Batch of 12 Lorelei avatars has distinct hairstyles and valid mouth variants (including happy & sad)
    with tempfile.TemporaryDirectory() as tmp:
        res = json.loads(
            run_avatar("--out", tmp, "--style", "lorelei", "--count", "12", "--prefix", "m")
        )
        hairs = [a["parts"]["hair"] for a in res["avatars"]]
        assert len(hairs) == len(set(hairs))
        mouths = [a["parts"]["mouth"] for a in res["avatars"]]
        assert all(m.startswith(("happy", "sad")) for m in mouths), f"unexpected mouth: {mouths}"
        assert [a["file"] for a in res["avatars"]] == [f"m-{i:02d}.svg" for i in range(1, 13)]


def test_skip_existing_preserves_faces_and_avoids_bg_clashes():
    with tempfile.TemporaryDirectory() as tmp:
        r1 = json.loads(
            run_avatar("--out", tmp, "--names", "owner", "worker-1", "--copy-logos")
        )
        owner_before = (Path(tmp) / "owner.svg").read_text(encoding="utf-8")
        worker_before = (Path(tmp) / "worker-1.svg").read_text(encoding="utf-8")
        used_bgs_before = {a["bg"] for a in r1["avatars"]}

        r2 = json.loads(
            run_avatar(
                "--out",
                tmp,
                "--names",
                "owner",
                "worker-1",
                "auditor",
                "--skip-existing",
                "--copy-logos",
            )
        )
        assert (Path(tmp) / "owner.svg").read_text(encoding="utf-8") == owner_before
        assert (Path(tmp) / "worker-1.svg").read_text(encoding="utf-8") == worker_before
        assert (Path(tmp) / "auditor.svg").is_file()
        by_name = {a["name"]: a for a in r2["avatars"]}
        assert by_name["owner"]["reused"] is True
        assert by_name["worker-1"]["reused"] is True
        assert by_name["auditor"]["reused"] is False
        assert by_name["auditor"]["bg"] not in used_bgs_before

        # Auto-generated short nicknames are <= 3 chars, unique, and preserved across skip_existing
        r1_names = {a["name"]: a["display_name"] for a in r1["avatars"]}
        r2_names = {a["name"]: a["display_name"] for a in r2["avatars"]}
        assert all(1 <= len(n) <= 3 for n in r2_names.values()), r2_names
        assert r2_names["owner"] == r1_names["owner"]
        assert r2_names["worker-1"] == r1_names["worker-1"]
        assert len(set(r2_names.values())) == 3


if __name__ == "__main__":
    test_archive_integrity()
    test_mix_fresh_random_each_run()
    test_single_styles_and_determinism()
    test_skip_existing_preserves_faces_and_avoids_bg_clashes()
    print("dual-engine avatar generator OK")
