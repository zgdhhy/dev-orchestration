"""Generate fresh offline SVG avatars combining Lorelei (CC0) and React Nice Avatar (MIT)."""
import argparse
import gzip
import json
import os
from pathlib import Path
import random
import re
import secrets
import shutil
import sys

ASSETS_DIR = Path(__file__).resolve().parent.parent / "assets"
PARTS_ARCHIVE = ASSETS_DIR / "avatar-parts.json.gz"
LOGOS_DIR = ASSETS_DIR / "logos"

# Shared soft pastel backdrop palette so Lorelei and Nice Avatar blend harmoniously in one group.
PASTEL_BACKGROUNDS = (
    "#EEF2FF",  # soft periwinkle
    "#E6F7F0",  # mint mist
    "#FFF1E6",  # warm apricot
    "#F3ECFF",  # lavender tint
    "#FCECF2",  # blush rose
    "#FEF8E2",  # butter cream
    "#E8F1FF",  # sky wash
    "#EAF4EC",  # sage wash
    "#F4F4F5",  # soft zinc
    "#FDEEE8",  # soft peach
)

NICE_HAIR_COLORS = (
    "#18181B",
    "#3B261D",
    "#77311D",
    "#475569",
    "#506AF4",
    "#FC909F",
    "#F48150",
    "#A1624F",
)
NICE_SHIRT_COLORS = ("#9287FF", "#6BD9E9", "#FC909F", "#F4D150", "#77311D", "#506AF4")
NICE_FACE_COLORS = ("#F9C9B6", "#F5D0C5", "#EBC3A6")
NICE_HAIR_MAN = ("normal", "thick", "mohawk")
NICE_HAIR_WOMAN = ("normal", "womanLong", "womanShort")

LORELEI_PROBABILITIES = {
    "glasses": 0.18,
    "earrings": 0.12,
    "hairAccessories": 0.08,
    "freckles": 0.06,
    "beard": 0.06,
}

HEX_COLOR_RE = re.compile(r"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")
SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9._-]+")
TITLE_TAG_RE = re.compile(r"<title>([^<]+)</title>")

SHORT_NAMES_ZH = (
    "阿明", "老周", "阿哲", "林深", "苏禾", "陈默",
    "许安", "顾言", "陆离", "白露", "沈舟", "江月",
    "温宁", "宋清", "程远", "叶青", "周予", "唐宁",
    "方舟", "夏禾", "安然", "知行", "季风", "明远",
    "沐辰", "清川", "子墨", "思源", "景行", "星河",
    "小满", "大川", "书瑶", "锦程", "云舒", "青禾",
)

SHORT_NAMES_EN = (
    "Max", "Leo", "Kai", "Ada", "Zoe", "Sam",
    "Eva", "Ben", "Mia", "Ray", "Eli", "Ivy",
    "Jay", "Noa", "Sky", "Ash", "Lou", "Mae",
    "Rio", "Sol", "Tia", "Val", "Wes", "Fox",
)


def pick_short_name(rng, *, lang="zh", avoid=None):
    """Pick a natural group nickname guaranteed to be <= 3 characters."""
    avoid_set = set(avoid or ())
    pool = SHORT_NAMES_EN if lang == "en" else SHORT_NAMES_ZH
    candidates = [n for n in pool if n not in avoid_set]
    if candidates:
        return rng.choice(candidates)
    prefix = "M" if lang == "en" else "小"
    for i in range(1, 100):
        cand = f"{prefix}{i}"
        if len(cand) <= 3 and cand not in avoid_set:
            return cand
    return rng.choice(pool)


def _xml_escape(text):
    return (
        str(text)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
    )


def _xml_unescape(text):
    return (
        str(text)
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
    )


def load_parts(archive_path=PARTS_ARCHIVE):
    path = Path(archive_path)
    if not path.is_file():
        raise FileNotFoundError(f"Avatar parts archive not found: {path}")
    with gzip.open(path, "rt", encoding="utf-8") as fh:
        data = json.load(fh)
    engines = data.get("engines") if isinstance(data, dict) else None
    if not isinstance(engines, dict) or "lorelei" not in engines or "nice" not in engines:
        raise ValueError(f"Invalid avatar parts archive format: {path}")
    return data


def _expand_hex(color):
    h = color.lstrip("#")
    if len(h) == 3:
        h = "".join(ch * 2 for ch in h)
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def _brighten_hex(color, amount=1.0):
    """Lightweight approximation of chroma(color).brighten(amount).hex()."""
    r, g, b = _expand_hex(color)
    # Blend toward white smoothly (amount=1 -> ~28% brighter, amount=2 -> ~48%).
    t = min(0.75, 0.28 * amount)
    nr = min(255, round(r + (255 - r) * t))
    ng = min(255, round(g + (255 - g) * t))
    nb = min(255, round(b + (255 - b) * t))
    return f"#{nr:02x}{ng:02x}{nb:02x}"


def resolve_background(bg_mode, rng, *, used_bgs=None, avoid=None):
    mode = (bg_mode or "pastel").strip().lower()
    if mode == "transparent":
        return None
    if mode == "white":
        return "#FFFFFF"
    if mode == "pastel":
        avoid_upper = {c.upper() for c in (avoid or ()) if c}
        pool = [
            c
            for c in PASTEL_BACKGROUNDS
            if c.upper() not in avoid_upper and (not used_bgs or c not in used_bgs)
        ]
        if not pool:
            pool = [c for c in PASTEL_BACKGROUNDS if c.upper() not in avoid_upper] or list(
                PASTEL_BACKGROUNDS
            )
        return rng.choice(pool)
    if HEX_COLOR_RE.fullmatch(bg_mode.strip()):
        return bg_mode.strip()
    raise ValueError(
        f"Invalid --bg value '{bg_mode}'. Use pastel, white, transparent, or #RGB/#RRGGBB."
    )


def _pick_key(rng, keys, *, avoid=None):
    items = sorted(keys)
    if avoid:
        filtered = [k for k in items if k not in avoid]
        if filtered:
            items = filtered
    return rng.choice(items)


# ---------------------------------------------------------------------------
# Engine 1: Lorelei (CC0 1.0 by Lisa Wischofsky via @dicebear/lorelei)
# ---------------------------------------------------------------------------
def sample_lorelei(engine, rng, *, used_hair=None, used_bgs=None, bg_mode="pastel"):
    comps = engine["components"]
    chosen = {}
    chosen["hair"] = _pick_key(rng, comps["hair"].keys(), avoid=used_hair)
    chosen["head"] = _pick_key(rng, comps["head"].keys())
    chosen["eyes"] = _pick_key(rng, comps["eyes"].keys())
    chosen["eyebrows"] = _pick_key(rng, comps["eyebrows"].keys())
    chosen["nose"] = _pick_key(rng, comps["nose"].keys())

    # Keep full Lorelei mouth variety (both happy and sad/expressive variants) for lively portraits.
    mouth_keys = sorted(comps["mouth"].keys())
    chosen["mouth"] = rng.choice(mouth_keys)

    for opt_cat, prob in LORELEI_PROBABILITIES.items():
        if rng.random() < prob:
            chosen[opt_cat] = _pick_key(rng, comps[opt_cat].keys())
        else:
            chosen[opt_cat] = None

    colors = {
        "hair": "#000000",
        "skin": "#ffffff",
        "earrings": "#000000",
        "eyebrows": "#000000",
        "eyes": "#000000",
        "freckles": "#000000",
        "glasses": "#000000",
        "mouth": "#000000",
        "nose": "#000000",
        "hairAccessories": "#000000",
    }
    # Official @dicebear/lorelei onPostCreate rule: keep mouth visible over dark beard.
    if chosen.get("beard") and colors["hair"] == colors["mouth"]:
        colors["mouth"] = "#ffffff"

    bg = resolve_background(bg_mode, rng, used_bgs=used_bgs)
    flip = rng.random() < 0.35
    return {"engine": "lorelei", "parts": chosen, "colors": colors, "bg": bg, "flip": flip}


def render_lorelei(engine, spec, *, title=None):
    comps = engine["components"]
    chosen = spec["parts"]
    colors = spec["colors"]

    def render_comp(name):
        variant = chosen.get(name)
        if not variant:
            return ""
        tpl = comps[name][variant]
        rendered = re.sub(
            r"\{\{comp:(\w+)\}\}",
            lambda m: render_comp(m.group(1)),
            tpl,
        )
        rendered = re.sub(
            r"\{\{color:(\w+)\}\}",
            lambda m: colors.get(m.group(1), "#000000"),
            rendered,
        )
        return rendered

    hair_svg = render_comp("hair")
    acc_svg = render_comp("hairAccessories")
    body = (
        f'<g transform="translate(10 -60)">{hair_svg}</g>'
        f'<g transform="translate(10 -60)">{acc_svg}</g>'
    )
    if spec.get("flip"):
        body = f'<g transform="scale(-1,1) translate(-980, 0)">{body}</g>'

    title_el = f"<title>{_xml_escape(title)}</title>" if title else ""
    bg = spec.get("bg")
    bg_rect = f'<rect width="980" height="980" fill="{bg}"/>' if bg else ""
    return (
        f'<svg viewBox="{engine.get("viewBox", "0 0 980 980")}" fill="none" '
        f'shape-rendering="auto" xmlns="http://www.w3.org/2000/svg">'
        f"{title_el}{bg_rect}{body}</svg>\n"
    )


# ---------------------------------------------------------------------------
# Engine 2: React Nice Avatar (MIT by dapi-labs/react-nice-avatar)
# ---------------------------------------------------------------------------
def _pick_weighted(rng, options, *, avoid=None, usually=None, weight=12):
    avoid_set = set(avoid or ())
    pool = [o for o in options if o not in avoid_set]
    if not pool:
        pool = list(options)
    if usually:
        for item in usually:
            if item in pool:
                pool.extend([item] * weight)
    return rng.choice(pool)


def sample_nice(
    engine, rng, *, used_hair=None, used_hat=None, used_bgs=None, bg_mode="pastel"
):
    sex = rng.choice(("man", "woman"))
    face_color = rng.choice(NICE_FACE_COLORS)
    ear_size = rng.choice(("small", "big"))
    eye_style = rng.choice(("circle", "oval", "smile"))
    nose_style = rng.choice(("short", "long", "round"))
    mouth_style = rng.choice(("laugh", "smile", "peace"))
    shirt_style = rng.choice(("hoody", "short", "polo"))
    glasses_style = _pick_weighted(
        rng, ("round", "square", "none"), usually=("none",), weight=7
    )

    if sex == "man":
        hair_color = _pick_weighted(
            rng, NICE_HAIR_COLORS, usually=("#18181B", "#3B261D"), weight=3
        )
        hair_style = _pick_weighted(
            rng, NICE_HAIR_MAN, avoid=used_hair, usually=("normal", "thick"), weight=4
        )
        eyebrow_style = "up"
    else:
        hair_color = rng.choice(NICE_HAIR_COLORS)
        hair_style = _pick_weighted(rng, NICE_HAIR_WOMAN, avoid=used_hair)
        eyebrow_style = rng.choice(("up", "upWoman"))

    hat_style = _pick_weighted(
        rng, ("beanie", "turban", "none"), avoid=used_hat, usually=("none",), weight=12
    )
    hat_color = rng.choice(NICE_HAIR_COLORS)
    hair_or_hat_color = hair_color if hat_style == "none" else hat_color

    shirt_color = _pick_weighted(rng, NICE_SHIRT_COLORS, avoid=(hair_or_hat_color,))
    bg = resolve_background(
        bg_mode, rng, used_bgs=used_bgs, avoid=(hair_or_hat_color, shirt_color)
    )
    flip = rng.random() < 0.35

    return {
        "engine": "nice",
        "parts": {
            "sex": sex,
            "ear": ear_size,
            "eyebrow": eyebrow_style,
            "eyes": eye_style,
            "glasses": glasses_style,
            "nose": nose_style,
            "mouth": mouth_style,
            "hair": hair_style,
            "hat": hat_style,
            "shirt": shirt_style,
        },
        "colors": {
            "face": face_color,
            "hair": hair_color,
            "hat": hat_color,
            "shirt": shirt_color,
        },
        "bg": bg,
        "flip": flip,
    }


def _render_nice_layer(part, *, color="#18181B", light_color=None, contrast_color=None):
    svg = part["svg"]
    svg = svg.replace("{{color}}", color)
    if light_color is not None:
        svg = svg.replace("{{lightColor}}", light_color)
    if contrast_color is not None:
        svg = svg.replace("{{contrastColor}}", contrast_color)
    return (
        f'<svg x="{part["x"]}" y="{part["y"]}" width="{part["w"]}" height="{part["h"]}" '
        f'viewBox="{part["vb"]}" fill="none">{svg}</svg>'
    )


def render_nice(engine, spec, *, title=None):
    comps = engine["components"]
    p = spec["parts"]
    c = spec["colors"]
    layers = []

    layers.append(_render_nice_layer(comps["face"]["index"], color=c["face"]))

    if p["hat"] != "none":
        contrast = "#696969" if c["hat"].lower() in ("#000", "#000000", "#18181b") else "#000000"
        layers.append(
            _render_nice_layer(comps["hat"][p["hat"]], color=c["hat"], contrast_color=contrast)
        )
    else:
        hair_part = comps["hair"][p["hair"]]
        hair_light = _brighten_hex(c["hair"], 2.0)
        layers.append(_render_nice_layer(hair_part, color=c["hair"], light_color=hair_light))

    layers.append(_render_nice_layer(comps["eyebrow"][p["eyebrow"]]))
    layers.append(_render_nice_layer(comps["eyes"][p["eyes"]]))
    if p["glasses"] != "none":
        layers.append(_render_nice_layer(comps["glasses"][p["glasses"]]))
    layers.append(_render_nice_layer(comps["ear"][p["ear"]], color=c["face"]))
    layers.append(_render_nice_layer(comps["nose"][p["nose"]]))
    layers.append(_render_nice_layer(comps["mouth"][p["mouth"]]))

    shirt_light = _brighten_hex(c["shirt"], 1.0)
    layers.append(
        _render_nice_layer(comps["shirt"][p["shirt"]], color=c["shirt"], light_color=shirt_light)
    )

    body = "".join(layers)
    if spec.get("flip"):
        body = f'<g transform="scale(-1,1) translate(-380, 0)">{body}</g>'

    title_el = f"<title>{_xml_escape(title)}</title>" if title else ""
    bg = spec.get("bg")
    bg_rect = f'<rect width="380" height="380" fill="{bg}"/>' if bg else ""
    return (
        f'<svg viewBox="{engine.get("viewBox", "0 0 380 380")}" fill="none" '
        f'xmlns="http://www.w3.org/2000/svg">'
        f"{title_el}"
        f'<defs><clipPath id="nice-clip"><rect width="380" height="380"/></clipPath></defs>'
        f'<g clip-path="url(#nice-clip)">{bg_rect}{body}</g></svg>\n'
    )


# ---------------------------------------------------------------------------
# Batch generation & CLI
# ---------------------------------------------------------------------------
def sanitize_filename(name):
    raw = name.strip()
    if raw.lower().endswith(".svg"):
        raw = raw[:-4]
    cleaned = SAFE_NAME_RE.sub("-", raw).strip(".-")
    if not cleaned:
        raise ValueError(f"Invalid avatar name: {name!r}")
    return f"{cleaned}.svg"


def _assign_engines(count, style, rng, *, existing_counts=None):
    if style in ("lorelei", "nice"):
        return [style] * count
    if count == 0:
        return []
    counts = dict(existing_counts or {"lorelei": 0, "nice": 0})
    engines = []
    for _ in range(count):
        if counts["lorelei"] < counts["nice"]:
            pick = "lorelei"
        elif counts["nice"] < counts["lorelei"]:
            pick = "nice"
        else:
            pick = rng.choice(("lorelei", "nice"))
        engines.append(pick)
        counts[pick] += 1
    rng.shuffle(engines)
    return engines


def _inspect_existing_svg(path):
    """Read engine type, backdrop hex color, and embedded nickname from an existing avatar SVG."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return None, None, None
    engine = None
    if 'viewBox="0 0 980 980"' in text:
        engine = "lorelei"
    elif 'viewBox="0 0 380 380"' in text:
        engine = "nice"
    m = re.search(r'<rect width="(?:980|380)" height="(?:980|380)" fill="(#[0-9a-fA-F]{3,6})"/>', text)
    bg = m.group(1) if m else None
    tm = TITLE_TAG_RE.search(text)
    display_name = _xml_unescape(tm.group(1)).strip() if tm else None
    return engine, bg, display_name


def generate_batch(
    targets,
    *,
    out_dir=None,
    style="mix",
    seed=None,
    bg_mode="pastel",
    lang="zh",
    display_names=None,
    copy_logos=False,
    skip_existing=False,
    archive_path=PARTS_ARCHIVE,
    logos_dir=LOGOS_DIR,
):
    if style not in ("mix", "lorelei", "nice"):
        raise ValueError(f"Invalid --style value '{style}'. Use mix, lorelei, or nice.")

    data = load_parts(archive_path)
    engines_data = data["engines"]
    actual_seed = secrets.randbits(64) if seed is None else seed
    rng = random.Random(actual_seed)

    out_path = Path(out_dir) if out_dir is not None else None
    if out_path is not None:
        out_path.mkdir(parents=True, exist_ok=True)

    used_hair = {"lorelei": set(), "nice": set()}
    used_hat = set()
    used_bgs = set()
    used_display_names = set()
    existing_counts = {"lorelei": 0, "nice": 0}
    explicit_names = dict(display_names or {})

    # Pre-scan existing files when skip_existing is enabled to keep faces & names stable.
    existing_map = {}
    to_generate = []
    for label in targets:
        filename = sanitize_filename(label)
        if skip_existing and out_path is not None and (out_path / filename).is_file():
            eng, bg, dname = _inspect_existing_svg(out_path / filename)
            if eng in existing_counts:
                existing_counts[eng] += 1
            if bg:
                used_bgs.add(bg)
            resolved_name = explicit_names.get(label) or dname
            if resolved_name:
                used_display_names.add(resolved_name)
            existing_map[label] = (filename, eng, bg, resolved_name)
        else:
            if explicit_names.get(label):
                used_display_names.add(explicit_names[label])
            to_generate.append((label, filename))

    assigned_new = iter(_assign_engines(len(to_generate), style, rng, existing_counts=existing_counts))
    items = []

    for label in targets:
        if label in existing_map:
            filename, eng, bg, resolved_name = existing_map[label]
            if not resolved_name:
                resolved_name = pick_short_name(rng, lang=lang, avoid=used_display_names)
                used_display_names.add(resolved_name)
            items.append(
                {
                    "name": label,
                    "display_name": resolved_name,
                    "file": filename,
                    "engine": eng or "existing",
                    "bg": bg,
                    "reused": True,
                    "path": str(out_path / filename),
                }
            )
            continue

        filename = sanitize_filename(label)
        dname = explicit_names.get(label)
        if not dname:
            dname = pick_short_name(rng, lang=lang, avoid=used_display_names)
            used_display_names.add(dname)

        eng_name = next(assigned_new)
        eng_data = engines_data[eng_name]
        if eng_name == "lorelei":
            spec = sample_lorelei(
                eng_data,
                rng,
                used_hair=used_hair["lorelei"],
                used_bgs=used_bgs,
                bg_mode=bg_mode,
            )
            used_hair["lorelei"].add(spec["parts"]["hair"])
            svg = render_lorelei(eng_data, spec, title=dname)
        else:
            spec = sample_nice(
                eng_data,
                rng,
                used_hair=used_hair["nice"],
                used_hat=used_hat,
                used_bgs=used_bgs,
                bg_mode=bg_mode,
            )
            if spec["parts"]["hat"] == "none":
                used_hair["nice"].add(spec["parts"]["hair"])
            else:
                used_hat.add(spec["parts"]["hat"])
            svg = render_nice(eng_data, spec, title=dname)

        if spec["bg"]:
            used_bgs.add(spec["bg"])

        record = {
            "name": label,
            "display_name": dname,
            "file": filename,
            "engine": eng_name,
            "bg": spec["bg"],
            "flip": spec["flip"],
            "reused": False,
            "parts": spec["parts"],
        }
        if out_path is not None:
            dest = out_path / filename
            dest.write_text(svg, encoding="utf-8")
            record["path"] = str(dest)
        else:
            record["svg"] = svg
        items.append(record)

    copied_logos = []
    if copy_logos and out_path is not None:
        src_logos = Path(logos_dir)
        if src_logos.is_dir():
            for logo in sorted(src_logos.glob("*.svg")):
                dest = out_path / logo.name
                if not (skip_existing and dest.is_file()):
                    shutil.copy2(logo, dest)
                copied_logos.append(logo.name)

    return {
        "engines": {
            k: {"title": v.get("title"), "license": v.get("license")}
            for k, v in engines_data.items()
        },
        "style": style,
        "seed": actual_seed,
        "count": len(items),
        "avatars": items,
        "logos": copied_logos,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Generate fresh offline SVG avatars combining Lorelei (CC0) & React Nice Avatar (MIT)."
    )
    parser.add_argument(
        "--out",
        default=None,
        help="Output directory (defaults to $ORCA_CHAT_SCRATCH_DIR when set).",
    )
    parser.add_argument(
        "--names",
        nargs="+",
        default=None,
        help="Participant filenames/labels to generate (e.g. owner advisor worker-1 auditor).",
    )
    parser.add_argument(
        "--count",
        type=int,
        default=1,
        help="Number of avatars to generate when --names is omitted (default: 1).",
    )
    parser.add_argument(
        "--prefix",
        default="avatar",
        help="Filename prefix used with --count (default: avatar -> avatar-01.svg).",
    )
    parser.add_argument(
        "--style",
        choices=("mix", "lorelei", "nice"),
        default="mix",
        help="Avatar engine: mix (Lorelei + Nice Avatar, default), lorelei, or nice.",
    )
    parser.add_argument(
        "--bg",
        default="pastel",
        help="Background style: pastel (default), white, transparent, or #RRGGBB.",
    )
    parser.add_argument(
        "--lang",
        choices=("zh", "en"),
        default="zh",
        help="Language for auto-generated <=3-char display names (default: zh).",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=None,
        help="Optional integer seed for reproducible output (default: fresh OS randomness).",
    )
    parser.add_argument(
        "--copy-logos",
        action="store_true",
        help="Also copy official Agent SVG logos into --out.",
    )
    parser.add_argument(
        "--skip-existing",
        action="store_true",
        help="Keep existing avatar files untouched and only generate missing ones.",
    )
    parser.add_argument(
        "--stdout",
        action="store_true",
        help="Write a single generated SVG directly to stdout instead of files.",
    )
    args = parser.parse_args(argv)

    if args.stdout:
        if args.names and len(args.names) != 1:
            parser.error("--stdout supports only a single avatar.")
        if not args.names and args.count != 1:
            parser.error("--stdout requires --count 1.")
        target = args.names[0] if args.names else "avatar"
        result = generate_batch(
            [target],
            out_dir=None,
            style=args.style,
            seed=args.seed,
            bg_mode=args.bg,
        )
        sys.stdout.write(result["avatars"][0]["svg"])
        return 0

    out_dir = args.out or os.environ.get("ORCA_CHAT_SCRATCH_DIR")
    if not out_dir:
        parser.error("Provide --out DIR (or set ORCA_CHAT_SCRATCH_DIR) unless using --stdout.")

    if args.names:
        targets = args.names
    else:
        if args.count < 1:
            parser.error("--count must be >= 1.")
        width = max(2, len(str(args.count)))
        targets = [f"{args.prefix}-{i:0{width}d}" for i in range(1, args.count + 1)]

    result = generate_batch(
        targets,
        out_dir=out_dir,
        style=args.style,
        seed=args.seed,
        bg_mode=args.bg,
        lang=args.lang,
        copy_logos=args.copy_logos,
        skip_existing=args.skip_existing,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (ValueError, FileNotFoundError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        raise SystemExit(1)
