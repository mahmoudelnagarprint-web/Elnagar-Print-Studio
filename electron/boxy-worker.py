#!/usr/bin/env python3
"""Elnagar Print Laser Studio - persistent Boxes.py worker.

Reads one JSON request per stdin line and writes one JSON response per stdout
line. Importing ``boxes`` is the expensive part (several seconds on a cold
start), so the process is kept alive and only re-renders per request.

Protocol (one JSON object per line):

    -> {"id": 1, "cmd": "generate", "name": "ABox",
        "params": {"x": 150, "y": 100, "h": 60}, "format": "svg"}
    <- {"id": 1, "ok": true, "format": "svg", "data": "<svg ...>"}
    <- {"id": 1, "ok": false, "error": "..."}

    -> {"id": 2, "cmd": "schema", "name": "ABox"}
    <- {"id": 2, "ok": true, "help": "usage: ...", "description": "..."}

    -> {"id": 3, "cmd": "ping"}
    <- {"id": 3, "ok": true, "pong": true}

The worker never writes anything except protocol lines to stdout: anything the
generators print is redirected to an in-memory buffer.
"""

from __future__ import annotations

import argparse
import contextlib
import io
import json
import os
import sys
import threading
import traceback
from pathlib import Path

ROOT = Path(os.environ.get("BOXY_PATH", r"G:\ai\Boxy")).resolve()
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
try:
    os.chdir(ROOT)
except OSError:
    pass

# The Node bridge always reads UTF-8. Reconfigure before importing boxes so
# every later write uses the same codec (Windows defaults to cp1252/cp437).
try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", newline="\n")
except Exception:  # pragma: no cover - exotic Python builds
    pass

_REAL_STDOUT = sys.stdout

# Import once. `boxes_main` already imports `boxes.generators` and yaml.
with contextlib.redirect_stdout(io.StringIO()):
    import importlib

    import boxes
    from boxes.scripts.boxes_main import generators_by_name, get_translation

_GENERATORS = None


def _generators():
    global _GENERATORS
    if _GENERATORS is None:
        _GENERATORS = generators_by_name()
    return _GENERATORS


def _generator_class(name: str):
    """Resolve one generator without importing all 190 modules.

    The full scan (`generators_by_name`) imports every generator module and
    takes ~30 s on a cold interpreter. A generator's canonical name is its
    class name lower-cased, which almost always matches its module name, so the
    fast path imports exactly one module. Anything unusual falls back to the
    cached full scan.
    """
    key = str(name).lower()
    try:
        module = importlib.import_module(f"boxes.generators.{key}")
        candidates = [
            value
            for value in vars(module).values()
            if isinstance(value, type)
            and issubclass(value, boxes.Boxes)
            and value is not boxes.Boxes
            and not value.__name__.startswith("_")
        ]
        for cls in candidates:
            if cls.__name__.lower() == key:
                return cls
        if len(candidates) == 1:
            return candidates[0]
    except Exception:
        pass

    generators = _generators()
    for full_name, cls in generators.items():
        if full_name.split(".")[-1].lower() == key:
            return cls
    raise ValueError(f"Unknown generator '{name}'")


def _make_box(name: str):
    box = _generator_class(name)()
    with contextlib.suppress(Exception):
        box.translations = get_translation()
    return box


def _flag_actions(box) -> set[str]:
    """Option names whose argparse action is a bare flag (store_true/…).

    Passing a value to these ("--outside 1") makes argparse abort with
    "ignored explicit argument", so they must be sent as presence-only flags.
    """
    flags: set[str] = set()
    if box is None:
        return flags
    try:
        for name, action in (getattr(box.argparser, "_option_string_actions", {}) or {}).items():
            if isinstance(
                action,
                (
                    argparse._StoreTrueAction,
                    argparse._StoreFalseAction,
                    argparse._StoreConstAction,
                    argparse._CountAction,
                    argparse._BooleanOptionalAction,
                ),
            ):
                flags.add(name)
    except Exception:  # private argparse internals — never fail generation
        return set()
    return flags


def _as_bool(value) -> bool | None:
    """Interpret a possibly-string boolean ('True'/'False' from the UI).

    Returns None when the value is not boolean-ish and must pass through raw.
    """
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        low = value.strip().lower()
        if low in ("true", "1", "yes", "on"):
            return True
        if low in ("false", "0", "no", "off"):
            return False
    return None


def _arg_list(params: dict, box=None) -> list[str]:
    flag_actions = _flag_actions(box)
    args: list[str] = []
    for key, value in (params or {}).items():
        if value is None or value == "":
            continue
        bool_value = _as_bool(value)
        if f"--{key}" in flag_actions and bool_value is not None:
            # Bare flag: present = True, absent = False.
            if bool_value:
                args.append(f"--{key}")
            continue
        if isinstance(value, bool):
            # Non-flag option received a JSON boolean — serialise plainly.
            args.extend([f"--{key}", "1" if value else "0"])
            continue
        args.extend([f"--{key}", str(value)])
    return args


def _explicit_reference(value) -> bool:
    """True only for a deliberately entered, positive calibration length."""
    try:
        return float(value) > 0
    except (TypeError, ValueError):
        return False


def _positive_float(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _supports_option(box, dest: str) -> bool:
    """True when this generator actually declares an argparse option."""
    try:
        return any(getattr(action, "dest", None) == dest for action in box.argparser._actions)
    except Exception:  # pragma: no cover - exotic generator
        return False


# Workshop material standard: 2.6 mm plywood/MDF.
DEFAULT_THICKNESS = 2.6


def _start_parent_watchdog() -> None:
    """Exit as soon as the Node bridge disappears.

    stdin EOF is the primary signal, but a hard-killed parent may never close
    the pipe. Polling the parent pid guarantees no orphan Python process can
    linger in Task Manager after the app window is closed.
    """
    try:
        parent = os.getppid()
    except OSError:  # pragma: no cover - exotic platforms
        return
    if parent <= 0:
        return

    def watch() -> None:
        import time

        while True:
            time.sleep(2.0)
            try:
                if os.getppid() != parent:
                    os._exit(0)
            except Exception:  # pragma: no cover
                os._exit(0)

    threading.Thread(target=watch, name="parent-watchdog", daemon=True).start()


def generate(name: str, params: dict, fmt: str = "svg") -> dict:
    box = _make_box(name)
    # Workshops do not want the 100 mm calibration bar on production parts.
    # The bridge already forces `reference: 0`; this is the defensive twin for
    # direct worker use and for older callers.
    params = dict(params or {})
    if _supports_option(box, "reference") and not _explicit_reference(params.get("reference")):
        params["reference"] = 0
    # Material standard: 2.6 mm unless the operator typed a thickness.
    if _supports_option(box, "thickness") and _positive_float(params.get("thickness")) is None:
        params["thickness"] = DEFAULT_THICKNESS
    # STRICT 1:1 ZERO-KERF CAD MODE: force burn = 0 on every call. boxes.py's
    # own default is 0.1 mm of per-side compensation; the workshop wants exact
    # nominal geometry (mating tabs/slots overlap with 0.000 mm difference),
    # so this overrides both the engine default and any caller-supplied value.
    # Mirrors the native engine's kerf = 0 and the Node-bridge normalisation.
    if _supports_option(box, "burn"):
        params["burn"] = 0
    args = _arg_list(params, box)
    args.extend(["--format", fmt])
    box.parseArgs(args)

    # Generators that need a runtime layout (e.g. the box maker) advertise it
    # through the same hook the CLI honours.
    if getattr(box, "layout", None) == "__GENERATE__":
        if callable(getattr(box, "generate_layout", None)):
            box.layout = box.generate_layout()

    box.open()
    box.render()
    data = box.close()

    if hasattr(data, "getvalue"):
        raw = data.getvalue()
    elif hasattr(data, "read"):
        raw = data.read()
    else:  # pragma: no cover - defensive
        raw = data
    if isinstance(raw, bytes):
        raw = raw.decode("utf-8", errors="replace")
    return {"format": fmt, "data": raw}


def _classify_action(action) -> str:
    """Exact parameter type from the argparse action itself.

    boxes.py booleans arrive as either bare flags (store_true) or store
    actions with the custom ``BoolArg`` converter — both are booleans.
    Numeric params use int/float or numeric converter callables; anything
    with choices is a dropdown; the rest is plain text.
    """
    cls_name = type(action).__name__
    if cls_name in (
        "_StoreTrueAction",
        "_StoreFalseAction",
        "_StoreConstAction",
        "_CountAction",
        "_BooleanOptionalAction",
    ):
        return "boolean"
    conv = getattr(action, "type", None)
    if conv is not None and type(conv).__name__ == "BoolArg":
        return "boolean"
    if getattr(action, "choices", None):
        return "choice"
    if conv is str:
        return "string"
    if conv is not None:  # int / float / custom numeric converters
        return "number"
    return "string"


def schema(name: str) -> dict:
    box = _make_box(name)
    help_text = box.argparser.format_help()
    description = ""
    doc = getattr(box, "__doc__", None) or getattr(type(box), "__doc__", None) or ""
    if doc:
        description = " ".join(str(doc).strip().split())
    # Exact types + defaults straight from the argparse actions — the help
    # text alone cannot tell a BoolArg store action from a numeric one.
    types: dict[str, str] = {}
    defaults: dict[str, str] = {}
    for action in getattr(box.argparser, "_actions", []):
        for opt in getattr(action, "option_strings", None) or ():
            if not opt.startswith("--"):
                continue
            key = opt[2:]
            if key in ("help", "output", "debug", "format", "qr_code"):
                continue
            types[key] = _classify_action(action)
            if getattr(action, "default", None) is not None:
                defaults[key] = str(action.default)
    return {"help": help_text, "description": description, "types": types, "defaults": defaults}


def _handle(request: dict) -> dict:
    cmd = request.get("cmd")
    if cmd == "ping":
        return {"ok": True, "pong": True}
    if cmd == "generate":
        out = generate(
            request.get("name", ""),
            request.get("params") or {},
            request.get("format") or "svg",
        )
        return {"ok": True, **out}
    if cmd == "schema":
        return {"ok": True, **schema(request.get("name", ""))}
    raise ValueError(f"Unknown command '{cmd}'")


def main() -> None:
    _start_parent_watchdog()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get("id")
            payload = _handle(request)
        except SystemExit as exc:  # argparse --help / bad args
            payload = {"ok": False, "error": f"Generator exited with status {exc.code}"}
        except Exception as exc:  # generation errors must not kill the worker
            payload = {
                "ok": False,
                "error": f"{type(exc).__name__}: {exc}",
                "trace": traceback.format_exc(limit=3),
            }
        payload["id"] = request_id
        _REAL_STDOUT.write(json.dumps(payload, ensure_ascii=True) + "\n")
        _REAL_STDOUT.flush()

    # stdin reached EOF → the host is gone. Exit immediately so Windows never
    # keeps a zombie python.exe around after the window closes.
    try:
        _REAL_STDOUT.flush()
    finally:
        os._exit(0)


if __name__ == "__main__":
    main()
