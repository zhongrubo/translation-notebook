#!/usr/bin/env python3
"""Run BabelDOC for the Translation-Notebook PDF comparison view.

The plugin calls this helper with a small JSON request.  The request contains
the API key, so it is deleted as soon as it has been read and the status file
never contains any credentials.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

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
        # Keep the API key out of the process list: pass it through a 0600 TOML file.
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
        cmd = [
            sys.executable, "-m", "babeldoc.main",
            "-c", str(cfg_path),
            "--files", input_path,
            "--openai",
            "--openai-model", req["model"],
            "--no-auto-extract-glossary",
            "--no-dual",
            "--lang-in", req["langIn"],
            "--lang-out", req["langOut"],
            "--output", str(output_dir),
            "--working-dir", str(work_dir),
            "--report-interval", "2",
        ]
        thinking = req.get("thinking")
        if thinking in ("enabled", "disabled"):
            cmd.extend(["--openai-thinking", thinking])

        if status_path:
            write_status(status_path, {"state": "running", "stage": "正在启动 PDF 排版翻译引擎…"})

        env = os.environ.copy()
        env.pop("OPENAI_API_KEY", None)
        env.setdefault("PYTHONUNBUFFERED", "1")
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
        if status_path:
            write_status(status_path, {"state": "running", "stage": "正在加载版式模型并翻译全文…"})
        last_stage = ""
        last_write = 0.0
        if proc.stdout is not None:
            for raw in proc.stdout:
                line = clean_line(raw)
                if not line:
                    continue
                log_tail.append(line)
                if len(log_tail) > 60:
                    del log_tail[:-60]
                stage = ""
                for needle, label in STAGES:
                    if needle in line:
                        stage = label
                        break
                now = time.monotonic()
                if status_path and stage and (stage != last_stage or now - last_write > 0.8):
                    last_stage = stage
                    last_write = now
                    write_status(status_path, {"state": "running", "stage": stage})
        rc = proc.wait()
        try:
            cfg_path.unlink()
        except OSError:
            pass
        if rc != 0:
            return fail("排版翻译引擎退出，返回码 " + str(rc))
        result = find_result(output_dir)
        if result is None:
            return fail("排版翻译引擎没有生成译文 PDF")
        if status_path:
            write_status(status_path, {
                "state": "done",
                "result": str(result),
                "name": result.name,
                "logTail": "\n".join(log_tail[-20:])[-2000:],
            })
        return 0
    except Exception as exc:  # noqa: BLE001 - always report through the status file
        return fail(str(exc))


if __name__ == "__main__":
    raise SystemExit(main())
