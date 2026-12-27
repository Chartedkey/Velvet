"""One local img2img input. Never trust a browser path, filename or embedded metadata."""
import base64
import io
from contextlib import contextmanager
from uuid import uuid4

from PIL import Image, ImageOps
from pydantic import Field

from ..engines import EngineError, managed_dir
from .config import StrictModel
from .telemetry import MIB

LIMIT = 8 * MIB


class Reference(StrictModel):
    data: str = Field(min_length=4, max_length=4 * ((LIMIT + 2) // 3), repr=False)
    strength: int = Field(default=45, ge=5, le=95, strict=True)


def input_folder(storage):
    root = storage.root
    tests = managed_dir(root / "Tests", root)
    return managed_dir(tests / "ComfyInput", root)


def normalize(ref, size):
    try:
        data = base64.b64decode(ref.data, validate=True)
        if len(data) > LIMIT:
            raise ValueError
        with Image.open(io.BytesIO(data), formats=["PNG", "JPEG", "WEBP"]) as image:
            if image.width * image.height > 16_000_000 or getattr(image, "n_frames", 1) != 1:
                raise ValueError
            source = ImageOps.exif_transpose(image).convert("RGB")
            canvas = ImageOps.fit(source, size, method=Image.Resampling.LANCZOS)
            canvas.info.clear()
            encoded = io.BytesIO()
            canvas.save(encoded, format="PNG")
            return encoded.getvalue()
    except (ValueError, OSError, SyntaxError, Image.DecompressionBombError) as error:
        raise EngineError("Нужен один статичный PNG, JPEG или WebP до 8 МиБ и 16 Мп.") from error


@contextmanager
def temporary_input(storage, image):
    if image is None:
        yield None
        return
    folder = input_folder(storage)
    path = folder / f"velvet-{uuid4().hex}.png"
    try:
        output = path.open("xb")
    except OSError as error:
        raise EngineError("Не удалось создать временный файл референса.") from error
    try:
        with output:
            output.write(image)
        yield path.name
    finally:
        try:
            if path.resolve() != path or path.is_symlink():
                raise OSError
            path.unlink(missing_ok=True)
        except OSError as error:
            raise EngineError("Проверьте удаление временного референса в Tests/ComfyInput.") from error
