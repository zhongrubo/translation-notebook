#!/usr/bin/env python3
"""Run BabelDOC for the Translation-Notebook PDF comparison view.

The plugin calls this helper with a small JSON request.  The request contains
the API key, so it is deleted as soon as it has been read and the status file
never contains any credentials.

Before translation, BabelDOC's layout pass is used to identify content that
must stay in its original form: authors and affiliations, journal/copyright
metadata, running headers/footers, table/figure regions, and the reference
list.  Those regions are removed from a working copy of the PDF, translated
pages are generated from the cleaned copy, and the original vector content is
pasted back at the exact positions.  This keeps bibliographic information
accurate and prevents reference/table layout from being reflowed.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

try:
    import pymupdf
except Exception:  # BabelDOC installs PyMuPDF; keep a graceful fallback
    pymupdf = None

ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
STAGES = [
    ("Loading ONNX model", "正在加载版式模型…"),
    ("Parse PDF", "正在解析 PDF 版式…"),
    ("Parse Page Layout", "正在分析页面版式…"),
    ("Parse Paragraphs", "正在识别段落与表格…"),
    ("Translate Paragraphs", "正在翻译全文…"),
    ("Typesetting", "正在还原版式…"),
    ("Add Fonts", "正在嵌入字体…"),
    ("Subset font", "正在嵌入字体…"),
    ("Save PDF", "正在写入译文 PDF…"),
    ("Translation results", "正在整理输出…"),
]
PREFLIGHT_STAGE = "正在识别作者、期刊与参考文献等原文区域…"
RESTORE_STAGE = "正在恢复作者、期刊、参考文献与表格原文…"
REFERENCES_HEADINGS = re.compile(
    r"^(references|reference|referenceslist|bibliography|workscited|literaturecited|参考文献|參考文獻)$"
)
META_HINTS = re.compile(
    r"(?i)article\s*(info|information)|author\s*info|article\s*history|"
    r"received\s+\d|revised\s+\d|accepted\s+\d|available\s+online|"
    r"keywords?\s*[:：]|key\s*words|©|copyright|all\s+rights\s+reserved|"
    r"creative\s+commons|open\s+access|https?://|doi\s*[:：]|doi\.org|"
    r"e-?mail\s+addresses?|e-?mail\s*[:：]|corresponding\s+authors?|"
    r"journal\s+homepage|contents\s+lists\s+available|sciencedirect|"
    r"elsevier|springer|wiley|taylor\s*&\s*francis|front\s+matter"
)
JOURNAL_LINE = re.compile(
    r"(?i)(journal\s+of|international\s+journal|proceedings\s+of|annals\s+of|"
    r"bulletin\s+of|review\s+of|psychologia|science|nature|cell)\b.*"
    r"(?:\b(?:19|20)\d{2}\b|\b\d+\s*[–-]\s*\d+\b)"
)
INSTITUTION = re.compile(
    r"(?i)(department\s+of|university|universit|institute|laboratory|laboratories|"
    r"school\s+of|college\s+of|faculty\s+of|academy\s+of|hospital|"
    r"research\s+cent(?:er|re)|state\s+key\s+laboratory|ministry\s+of|"
    r"science\s+and\s+technology|email\s+address|e-mail)"
)
PERSON = re.compile(r"\b[A-Z][A-Za-z'’\-]+(?:\s+[A-Z]\.)*\s+[A-Z][A-Za-z'’\-]+\b")


def write_status(path, data):
    path = Path(path)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


def clean_line(line):
    return ANSI_RE.sub("", line).replace("\r", "").strip()


def find_result(output_dir):
    output_dir = Path(output_dir)
    files = sorted(
        (p for p in output_dir.glob("*.mono.pdf") if p.is_file()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not files:
        files = sorted(
            (p for p in output_dir.glob("*.pdf") if p.is_file()),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
    return files[0] if files else None


def norm_text(value):
    return re.sub(r"\s+", "", str(value or "")).lower()


def paragraph_role(p):
    origin = p.get("origin") or {}
    doc_text = origin.get("DocumentText") or {}
    return doc_text.get("layout_role") or doc_text.get("raw_layout_label") or ""


def paragraph_kind(p):
    role = paragraph_role(p)
    if isinstance(role, dict):
        return next(iter(role.keys()), "")
    return str(role or "")


def paragraph_label(p):
    role = paragraph_role(p)
    if isinstance(role, dict) and role:
        value = next(iter(role.values()), None)
        if isinstance(value, dict):
            return str(value.get("label") or "")
        return ""
    origin = p.get("origin") or {}
    return str((origin.get("DocumentText") or {}).get("raw_layout_label") or "")


def is_metadata_text(text, kind, label):
    raw = str(text or "").strip()
    if not raw or len(raw) > 400:
        return False
    if kind == "OtherText" and label == "abandon":
        return True
    compact = norm_text(raw)
    if re.match(r"^(articleinfo|authorinfo)$", compact):
        return True
    if META_HINTS.search(raw):
        return True
    if JOURNAL_LINE.search(raw):
        return True
    return False


def is_affiliation(text):
    raw = str(text or "").strip()
    return len(raw) <= 1000 and bool(INSTITUTION.search(raw))


def is_author_line(text):
    raw = str(text or "").strip()
    if len(raw) > 300:
        return False
    if re.search(r"(?i)\b(university|department|institute|journal|received|accepted|keywords|abstract)\b", raw):
        return False
    names = [n for n in PERSON.findall(raw) if len(n.split()) <= 4]
    return len(names) >= 2 and ("," in raw or re.search(r"(?i)\band\b", raw))


def paragraph_max_font_size(page, paragraph):
    styles = page.get("styles") or []
    best = 0.0
    for block in paragraph.get("content") or []:
        if not isinstance(block, dict):
            continue
        line = (block.get("Line") or {}).get("value") or {}
        for char in line.get("characters") or []:
            style = char.get("style")
            if isinstance(style, int) and 0 <= style < len(styles):
                try:
                    best = max(best, float(styles[style].get("font_size") or 0))
                except (TypeError, ValueError):
                    pass
    return best


def is_reference_heading(text):
    compact = norm_text(text)
    return len(compact) <= 24 and bool(REFERENCES_HEADINGS.match(compact))


def classify_protected_paragraphs(pages):
    """Return paragraphs and the subset that should remain in the source language."""
    all_paragraphs = []
    layout_regions = {}
    for page in pages:
        pno = int(page.get("page_number", 0))
        for p in page.get("paragraphs") or []:
            all_paragraphs.append({
                "page": pno,
                "key": (pno, p.get("id")),
                "p": p,
                "text": p.get("unicode") or "",
                "kind": paragraph_kind(p),
                "label": paragraph_label(p),
                "order": p.get("render_order", 0),
                "font_size": paragraph_max_font_size(page, p),
            })
        for layout in page.get("layouts") or []:
            cls = str(layout.get("class_name") or "").lower()
            if cls in ("table", "figure", "image"):
                layout_regions.setdefault(pno, []).append((cls, layout.get("bounding_box") or {}))
    all_paragraphs.sort(key=lambda e: (e["page"], e["order"]))
    page_count = max([int(p.get("page_number", 0)) for p in pages] + [0]) + 1

    protected = set()
    reasons = {}

    def protect(entry, reason):
        protected.add(entry["key"])
        reasons.setdefault(entry["key"], reason)

    # Reference sections: use BabelDOC's reading order so a two-column page is
    # not cut horizontally.  Prefer headings in the second half of the paper;
    # the exact heading plus everything after it stays in the original language.
    reference_index = None
    for i, entry in enumerate(all_paragraphs):
        if entry["page"] >= max(0, int(page_count * 0.35)) and is_reference_heading(entry["text"]):
            reference_index = i
    if reference_index is None:
        for i, entry in enumerate(all_paragraphs):
            if entry["page"] < int(page_count * 0.65):
                continue
            text = entry["text"]
            years = len(re.findall(r"\((?:19|20)\d{2}[a-z]?\)", text))
            if len(text) > 300 and years >= 3 and (text.count(".") >= 8 or "doi" in text.lower()):
                reference_index = i
                break
    if reference_index is not None:
        for entry in all_paragraphs[reference_index:]:
            protect(entry, "references")

    page0 = [e for e in all_paragraphs if e["page"] == 0]
    title_candidates = [
        e for e in page0
        if len(e["text"].strip()) >= 8
        and e["font_size"] > 0
        and not is_metadata_text(e["text"], e["kind"], e["label"])
        and not is_reference_heading(e["text"])
        and not is_author_line(e["text"])
        and not is_affiliation(e["text"])
    ]
    main_title_keys = set()
    if title_candidates:
        # The article title is normally the largest-font block on page 1.
        # Keep all near-largest paragraphs translatable even if the layout
        # model mislabels the title as body text.
        largest = max(e["font_size"] for e in title_candidates)
        main_title_keys = {
            e["key"] for e in title_candidates if e["font_size"] >= largest * 0.95
        }
    abstract_heading = next(
        (e for e in page0 if e["kind"] == "Title" and norm_text(e["text"]) in ("abstract", "summary", "摘要")),
        None,
    )
    front_end = None
    if abstract_heading is not None:
        for e in page0:
            if e["order"] > abstract_heading["order"] and e["kind"] == "LlmBody" and len(e["text"].strip()) >= 150:
                front_end = e["order"]
                break
    if front_end is None:
        for e in page0:
            if (e["kind"] == "LlmBody" and len(e["text"].strip()) >= 350
                    and not is_affiliation(e["text"])
                    and not is_author_line(e["text"])
                    and not is_metadata_text(e["text"], e["kind"], e["label"])):
                front_end = e["order"]
                break

    for e in page0:
        before_body = front_end is not None and e["order"] < front_end
        if e["key"] in main_title_keys:
            continue
        if e["kind"] == "LlmBody" and before_body:
            protect(e, "frontmatter")
        if before_body and (is_author_line(e["text"]) or is_affiliation(e["text"])):
            protect(e, "author")

    for e in all_paragraphs:
        if e["key"] in main_title_keys:
            continue
        if is_metadata_text(e["text"], e["kind"], e["label"]):
            protect(e, "metadata")

    # Table and figure text is kept verbatim as a unit.  Table/figure cells may
    # be emitted as fallback_line paragraphs, so geometry is more reliable than
    # the paragraph label here.
    for e in all_paragraphs:
        bbox = e["p"].get("bounding_box") or {}
        cx = (float(bbox.get("x", 0)) + float(bbox.get("x2", 0))) / 2
        cy = (float(bbox.get("y", 0)) + float(bbox.get("y2", 0))) / 2
        for _cls, region in layout_regions.get(e["page"], []):
            if (float(region.get("x", 0)) - 1 <= cx <= float(region.get("x2", 0)) + 1
                    and float(region.get("y", 0)) - 1 <= cy <= float(region.get("y2", 0)) + 1):
                protect(e, "table/figure")
                break

    return {
        "all": all_paragraphs,
        "protected": protected,
        "reasons": reasons,
        "layout_regions": layout_regions,
        "reference_index": reference_index,
        "front_end": front_end,
    }


def page_cropbox(page, pdf_page):
    crop = page.get("cropbox")
    if crop:
        return crop
    return {"x": 0.0, "y": 0.0, "x2": pdf_page.rect.width, "y2": pdf_page.rect.height}


def babel_bbox_to_rect(pdf_page, page, bbox):
    crop = page_cropbox(page, pdf_page)
    x0 = pdf_page.rect.x0 + (float(bbox.get("x", 0)) - float(crop.get("x", 0)))
    x1 = pdf_page.rect.x0 + (float(bbox.get("x2", 0)) - float(crop.get("x", 0)))
    top = pdf_page.rect.y0 + (float(crop.get("y2", pdf_page.rect.height)) - float(bbox.get("y2", 0)))
    bottom = pdf_page.rect.y0 + (float(crop.get("y2", pdf_page.rect.height)) - float(bbox.get("y", 0)))
    rect = pymupdf.Rect(x0, top, x1, bottom)
    if pdf_page.rotation:
        rect = rect * pdf_page.rotation_matrix
        rect.normalize()
    return rect


def containing_rect(inner, outer):
    return (inner.x0 >= outer.x0 - 0.6 and inner.y0 >= outer.y0 - 0.6
            and inner.x1 <= outer.x1 + 0.6 and inner.y1 <= outer.y1 + 0.6)


def rectangle_contains_point(rect, x, y):
    return rect.x0 - 0.6 <= x <= rect.x1 + 0.6 and rect.y0 - 0.6 <= y <= rect.y1 + 0.6


def build_region_plan(input_path, pages):
    if pymupdf is None:
        return [], 0
    data = classify_protected_paragraphs(pages)
    page_by_number = {int(p.get("page_number", 0)): p for p in pages}
    protected = data["protected"]
    plan = []
    doc = pymupdf.open(input_path)
    try:
        for pi, pdf_page in enumerate(doc):
            page = page_by_number.get(pi)
            # Rotation transforms are provider-dependent; leave such pages
            # untouched instead of risking a misplaced redaction/overlay.
            if page is None or pdf_page.rotation:
                plan.append([])
                continue
            table_rects = []
            figure_rects = []
            for cls, bbox in data["layout_regions"].get(pi, []):
                if not bbox:
                    continue
                rect = babel_bbox_to_rect(pdf_page, page, bbox)
                if rect.is_empty:
                    continue
                if cls == "table":
                    table_rects.append(rect)
                else:
                    figure_rects.append(rect)
            protected_rects = []
            for entry in data["all"]:
                if entry["page"] != pi or entry["key"] not in protected:
                    continue
                rect = babel_bbox_to_rect(pdf_page, page, entry["p"].get("bounding_box") or {})
                if not rect.is_empty:
                    protected_rects.append(rect)
            regions = list(table_rects)
            for figure_rect in figure_rects:
                if any(
                    rectangle_contains_point(figure_rect, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2)
                    for r in protected_rects
                ):
                    regions.append(figure_rect)
            for rect in protected_rects:
                if any(containing_rect(rect, table_rect) for table_rect in table_rects):
                    continue
                if any(containing_rect(rect, figure_rect) for figure_rect in figure_rects):
                    continue
                regions.append(rect)
            unique = []
            for rect in sorted(regions, key=lambda r: -(r.width * r.height)):
                if rect.is_empty or any(containing_rect(rect, other) for other in unique):
                    continue
                unique.append(rect)
            plan.append(unique)
    finally:
        doc.close()
    return plan, len(protected)


def remove_protected_text(input_path, output_path, plan):
    if pymupdf is None:
        return False
    doc = pymupdf.open(input_path)
    try:
        for pi, rects in enumerate(plan):
            if not rects:
                continue
            page = doc[pi]
            for rect in rects:
                page.add_redact_annot(rect, fill=False)
            page.apply_redactions(
                images=pymupdf.PDF_REDACT_IMAGE_NONE,
                graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
                text=pymupdf.PDF_REDACT_TEXT_REMOVE,
            )

        # A few PDFs use characters that are not removed by the first pass.
        # Retry with the exact word boxes, then fall back to the normal
        # translation path if any protected text is still present.
        for _pass in range(1):
            leftovers = []
            for pi, rects in enumerate(plan):
                if not rects:
                    continue
                for word in doc[pi].get_text("words"):
                    word_rect = pymupdf.Rect(word[:4])
                    center = ((word_rect.x0 + word_rect.x1) / 2, (word_rect.y0 + word_rect.y1) / 2)
                    if any(rectangle_contains_point(rect, center[0], center[1]) for rect in rects):
                        leftovers.append((pi, word_rect))
            if not leftovers:
                break
            touched = set()
            for pi, word_rect in leftovers:
                doc[pi].add_redact_annot(word_rect, fill=False)
                touched.add(pi)
            for pi in touched:
                doc[pi].apply_redactions(
                    images=pymupdf.PDF_REDACT_IMAGE_NONE,
                    graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
                    text=pymupdf.PDF_REDACT_TEXT_REMOVE,
                )
        for pi, rects in enumerate(plan):
            if not rects:
                continue
            for word in doc[pi].get_text("words"):
                word_rect = pymupdf.Rect(word[:4])
                center = ((word_rect.x0 + word_rect.x1) / 2, (word_rect.y0 + word_rect.y1) / 2)
                if any(rectangle_contains_point(rect, center[0], center[1]) for rect in rects):
                    return False
        doc.save(output_path, garbage=4, deflate=True)
        return True
    finally:
        doc.close()


def overlay_original_content(original_path, translated_path, plan):
    if pymupdf is None:
        return False
    original = pymupdf.open(original_path)
    translated = pymupdf.open(translated_path)
    try:
        if len(original) != len(translated):
            return False
        for pi, rects in enumerate(plan):
            if not rects:
                continue
            source_page = original[pi]
            target_page = translated[pi]
            for rect in rects:
                try:
                    target_page.show_pdf_page(
                        rect, original, pi, clip=rect, keep_proportion=False, overlay=True
                    )
                except Exception:
                    # Rare PDFs cannot share their page content as a Form
                    # XObject.  A high-resolution clipped raster is a safe
                    # visual fallback; text/format fidelity is still intact.
                    matrix = pymupdf.Matrix(2.5, 2.5)
                    pixmap = source_page.get_pixmap(clip=rect, matrix=matrix, alpha=False)
                    target_page.insert_image(rect, pixmap=pixmap, overlay=True)
        tmp_path = translated_path.with_name(translated_path.name + ".restore.tmp")
        translated.save(tmp_path, garbage=4, deflate=True)
        translated.close()
        original.close()
        os.replace(tmp_path, translated_path)
        return True
    except Exception:
        try:
            translated.close()
        except Exception:
            pass
        try:
            original.close()
        except Exception:
            pass
        return False
    finally:
        pass


def build_babeldoc_cmd(req, cfg_path, input_path, output_dir, work_dir, extra=None):
    cmd = [
        sys.executable, "-m", "babeldoc.main",
        "-c", str(cfg_path),
        "--files", str(input_path),
        "--openai",
        "--openai-model", str(req.get("model") or "gpt-4o-mini"),
        "--no-auto-extract-glossary",
        "--no-dual",
        "--lang-in", str(req.get("langIn") or "en"),
        "--lang-out", str(req.get("langOut") or "zh-CN"),
        "--output", str(output_dir),
        "--working-dir", str(work_dir),
        "--report-interval", "2",
    ]
    thinking = req.get("thinking")
    if thinking in ("enabled", "disabled"):
        cmd.extend(["--openai-thinking", thinking])
    if extra:
        cmd.extend(extra)
    return cmd


def run_babeldoc(cmd, env, status_path=None, stage_updates=False, log_tail=None):
    if log_tail is None:
        log_tail = []
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
        env=env,
    )
    last_stage = ""
    last_write = 0.0
    if proc.stdout is not None:
        for raw in proc.stdout:
            line = clean_line(raw)
            if not line:
                continue
            log_tail.append(line)
            if len(log_tail) > 120:
                del log_tail[:-120]
            if not stage_updates or not status_path:
                continue
            stage = ""
            for needle, label in STAGES:
                if needle in line:
                    stage = label
                    break
            now = time.monotonic()
            if stage and (stage != last_stage or now - last_write > 0.8):
                last_stage = stage
                last_write = now
                write_status(status_path, {"state": "running", "stage": stage})
    return proc.wait()


def find_zstd():
    candidate = shutil.which("zstd")
    if candidate:
        return candidate
    for path in ("/usr/local/bin/zstd", "/opt/homebrew/bin/zstd", "/opt/local/bin/zstd"):
        if os.path.isfile(path) and os.access(path, os.X_OK):
            return path
    return None


def read_paragraph_pages_capture(capture_dir, tmp_dir, zstd_bin):
    files = sorted(Path(capture_dir).rglob("paragraph.json.zst"))
    if not files:
        return None
    pages = []
    tmp_dir = Path(tmp_dir)
    tmp_dir.mkdir(parents=True, exist_ok=True)
    for i, path in enumerate(files):
        out_path = tmp_dir / f"paragraph-{i}.json"
        with out_path.open("wb") as out_file:
            subprocess.run(
                [zstd_bin, "-dc", str(path)],
                stdout=out_file,
                stderr=subprocess.PIPE,
                check=True,
                timeout=180,
            )
        obj = json.loads(out_path.read_text(encoding="utf-8"))
        pages.extend(obj.get("pages") or [])
        try:
            out_path.unlink()
        except OSError:
            pass
    pages.sort(key=lambda p: int(p.get("page_number", 0)))
    return pages or None


def read_paragraph_pages_debug(work_dir):
    files = sorted(Path(work_dir).rglob("paragraph_finder.json"))
    if not files:
        return None
    pages = []
    for path in files:
        obj = json.loads(path.read_text(encoding="utf-8"))
        pages.extend(obj.get("pages") or [])
    pages.sort(key=lambda p: int(p.get("page_number", 0)))
    return pages or None


def run_preflight(req, cfg_path, env, log_tail):
    """Extract BabelDOC's paragraph/layout plan without calling the model."""
    work_root = Path(tempfile.mkdtemp(prefix=".transread-preflight-", dir=str(Path(req["workDir"]).parent)))
    try:
        zstd_bin = find_zstd()
        modes = []
        if zstd_bin:
            modes.append("capture")
        modes.append("debug")
        for mode in modes:
            pre_out = work_root / f"out-{mode}"
            pre_work = work_root / f"work-{mode}"
            cap_dir = work_root / f"capture-{mode}"
            for directory in (pre_out, pre_work, cap_dir):
                directory.mkdir(parents=True, exist_ok=True)
            extra = ["--skip-translation"]
            if mode == "capture":
                extra.extend(["--capture-stages", "--capture-dir", str(cap_dir)])
            else:
                extra.append("--debug")
            cmd = build_babeldoc_cmd(
                req, cfg_path, req["input"], pre_out, pre_work, extra=extra
            )
            rc = run_babeldoc(cmd, env, status_path=None, stage_updates=False, log_tail=log_tail)
            if rc != 0:
                continue
            pages = (
                read_paragraph_pages_capture(cap_dir, work_root / "zstd-tmp", zstd_bin)
                if mode == "capture"
                else read_paragraph_pages_debug(pre_work)
            )
            if pages:
                return pages
        return None
    finally:
        shutil.rmtree(work_root, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True)
    args = parser.parse_args()
    req_path = Path(args.request)
    try:
        req = json.loads(req_path.read_text(encoding="utf-8"))
    finally:
        try:
            req_path.unlink()
        except OSError:
            pass

    status_path = req.get("statusPath")
    log_tail = []
    kept_paragraphs = 0
    kept_regions = 0

    def fail(message, code=1):
        if status_path:
            write_status(status_path, {
                "state": "error",
                "error": str(message)[:1200],
                "logTail": "\n".join(log_tail[-30:])[-3000:],
            })
        return code

    try:
        input_path = req["input"]
        output_dir = Path(req["outputDir"])
        work_dir = Path(req["workDir"])
        output_dir.mkdir(parents=True, exist_ok=True)
        work_dir.mkdir(parents=True, exist_ok=True)
        api_key = req.get("apiKey") or "sk-no-key"
        cfg_path = work_dir / "babeldoc-config.toml"
        cfg_path.write_text(
            "[babeldoc]\n"
            "openai-api-key = " + json.dumps(api_key) + "\n"
            "openai-base-url = " + json.dumps(req["baseUrl"]) + "\n",
            encoding="utf-8",
        )
        try:
            os.chmod(cfg_path, 0o600)
        except OSError:
            pass

        env = os.environ.copy()
        env.pop("OPENAI_API_KEY", None)
        env.setdefault("PYTHONUNBUFFERED", "1")

        active_input = input_path
        protection_plan = None
        if req.get("smartKeep", True) and pymupdf is not None:
            if status_path:
                write_status(status_path, {"state": "running", "stage": PREFLIGHT_STAGE})
            pages = run_preflight(req, cfg_path, env, log_tail)
            if pages:
                try:
                    plan, count = build_region_plan(input_path, pages)
                    if any(plan):
                        protected_dir = work_dir / "protected-input"
                        protected_dir.mkdir(parents=True, exist_ok=True)
                        protected_input = protected_dir / Path(input_path).name
                        if remove_protected_text(input_path, protected_input, plan):
                            active_input = str(protected_input)
                            protection_plan = plan
                            kept_paragraphs = count
                            kept_regions = sum(len(items) for items in plan)
                        else:
                            log_tail.append("Protected-region cleanup left text behind; using normal translation")
                    else:
                        log_tail.append("No non-translatable regions detected; using normal translation")
                except Exception as exc:
                    log_tail.append("Protected-region setup failed; using normal translation: " + str(exc))
            else:
                log_tail.append("BabelDOC layout preflight unavailable; using normal translation")

        if status_path:
            write_status(status_path, {"state": "running", "stage": "正在启动 PDF 排版翻译引擎…"})
        cmd = build_babeldoc_cmd(req, cfg_path, active_input, output_dir, work_dir)
        rc = run_babeldoc(cmd, env, status_path=status_path, stage_updates=True, log_tail=log_tail)
        if rc != 0:
            return fail("排版翻译引擎退出，返回码 " + str(rc))
        result = find_result(output_dir)
        if result is None:
            return fail("排版翻译引擎没有生成译文 PDF")

        if protection_plan:
            if status_path:
                write_status(status_path, {"state": "running", "stage": RESTORE_STAGE})
            if not overlay_original_content(input_path, result, protection_plan):
                return fail("无法恢复作者、期刊、参考文献与表格原文，已停止输出不完整译文")

        try:
            shutil.rmtree(work_dir, ignore_errors=True)
        except Exception:
            pass
        if status_path:
            write_status(status_path, {
                "state": "done",
                "result": str(result),
                "name": result.name,
                "protectedParagraphs": kept_paragraphs,
                "protectedRegions": kept_regions,
                "logTail": "\n".join(log_tail[-20:])[-2000:],
            })
        return 0
    except Exception as exc:  # noqa: BLE001 - always report through the status file
        return fail(str(exc))


if __name__ == "__main__":
    raise SystemExit(main())
