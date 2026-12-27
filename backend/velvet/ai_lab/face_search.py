"""Run OpenCV outside the server so that a stalled native call can be stopped."""
import asyncio
import subprocess
import sys
from contextlib import suppress

from ..engines import EngineError
from .detail import detect, read_scene
from .reference import Crop
from .telemetry import MIB

TIMEOUT = 15
MANUAL = "Сцена сохранена. Нажмите «Обработать лицо на этом кадре» и выберите область вручную."


def worker():
    # The only input is the first pass PNG over a private pipe, never a user path.
    data = sys.stdin.buffer.read(16 * MIB + 1)
    if not 0 < len(data) <= 16 * MIB:
        return 1
    try:
        box = detect(read_scene(data, encoded=False))
    except EngineError as exc:
        # Only the fixed error messages from the image helpers are returned.
        sys.stdout.buffer.write(str(exc).encode("utf-8"))
        return 2
    sys.stdout.buffer.write(box.model_dump_json().encode("ascii"))
    return 0


def command():
    if getattr(sys, "frozen", False):
        return [sys.executable, "--detect-face"]
    return [sys.executable, "-m", "velvet.ai_lab.face_search"]


async def locate(data, cancel):
    if cancel.is_set():
        return None
    try:
        proc = await asyncio.create_subprocess_exec(
            *command(), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        result = asyncio.create_task(proc.communicate(data))
        stop = asyncio.create_task(cancel.wait())
        try:
            done, _ = await asyncio.wait((result, stop), timeout=TIMEOUT, return_when=asyncio.FIRST_COMPLETED)
            if cancel.is_set():
                return None
            if result not in done:
                raise EngineError(f"Поиск лица превысил {TIMEOUT} с. {MANUAL}")
            output, _ = result.result()
            if proc.returncode == 2 and 0 < len(output) <= 512:
                raise EngineError(output.decode("utf-8"))
            if proc.returncode or len(output) > 256:
                raise ValueError
            return Crop.model_validate_json(output)
        finally:
            stop.cancel()
            if proc.returncode is None:
                with suppress(ProcessLookupError):
                    proc.kill()
            await asyncio.gather(result, stop, return_exceptions=True)
            await proc.wait()
    except (OSError, ValueError, NotImplementedError) as error:
        raise EngineError("Автопоиск лица недоступен. " + MANUAL) from error


if __name__ == "__main__":
    sys.exit(worker())
