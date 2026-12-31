"""Small local cache of successful cold GPU measurements. No paths or raw identifiers."""
import hashlib
import json
import re

from ..version import app_version
from .config import read_json, write_json

# Only the provisional scratch allowance may shrink, never the watchdog reserve.
PROBE_MARGIN = 128


def profile_key(gpu, digest, size, context, engine):
    if gpu["source"] != "nvml" or not gpu.get("uuid") or not gpu.get("driver") or not engine:
        return None
    data = [app_version(), gpu["uuid"], gpu["driver"], gpu["total"], engine, digest, size, context]
    return hashlib.sha256(json.dumps(data).encode()).hexdigest()


def profiles(storage, key, value=None):
    if not key:
        return None
    path = storage.folder("data") / "memory-profiles.json"
    try:
        if path.resolve() != path:
            return None
        data = {}
        if path.exists():
            if path.stat().st_size > 16384:
                return None
            data = read_json(path)
            if not isinstance(data, dict) or not all(
                re.fullmatch("[0-9a-f]{64}", k) and type(v) is int and 0 < v <= 1048576
                for k, v in data.items()
            ):
                return None
        if value is None:
            return data.get(key)
        data.pop(key, None)
        if value:
            data[key] = value
        write_json(path, dict(list(data.items())[-64:]))
        return value
    except (OSError, ValueError, RuntimeError):
        return None


def forecast(standard, measured, probe):
    if measured is None:
        return standard - (PROBE_MARGIN if probe else 0)
    return max(standard - PROBE_MARGIN, measured + 256)
