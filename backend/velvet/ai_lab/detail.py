"""One local, masked SDXL pass over an existing scene."""
import base64
import io
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps
from pydantic import Field

from ..engines import EngineError
from . import face
from .config import StrictModel
from .reference import LIMIT, Crop


class Scene(StrictModel):
    data: str = Field(min_length=4, max_length=4 * ((LIMIT + 2) // 3), repr=False)
    crop: Crop


class Detail(StrictModel):
    adapter: Literal["plus", "plus_face"] = "plus"
    strength: int = Field(default=80, ge=5, le=95, strict=True)
    denoise: int = Field(default=40, ge=10, le=80, strict=True)
    resolution: Literal[512, 768, 1024] = 768
    prompt: str = Field(min_length=1, max_length=4096, repr=False)
    negative: str | None = Field(default=None, max_length=4096, repr=False)
    scene: Scene | None = None

    @property
    def adapter_file(self):
        return face.PLUS_FACE if self.adapter == "plus_face" else face.ADAPTER


def read_scene(data, expected=None, *, encoded=True):
    try:
        if expected is None and encoded:
            data = base64.b64decode(data, validate=True)
            if len(data) > LIMIT:
                raise ValueError
        with Image.open(io.BytesIO(data), formats=["PNG", "JPEG", "WEBP"]) as img:
            if (img.width * img.height > 4_000_000 or min(img.size) < 32 or getattr(img, "n_frames", 1) != 1
                    or (expected and (img.size != expected or img.format != "PNG"))):
                raise ValueError
            source = ImageOps.exif_transpose(img)
            if source.has_transparency_data and source.convert("RGBA").getchannel("A").getextrema()[0] < 255:
                raise ValueError
            scene = source.convert("RGB")
            scene.info.clear()
            return scene
    except (ValueError, SyntaxError, OSError, Image.DecompressionBombError) as error:
        raise EngineError("Проверьте сцену. Нужен статичный непрозрачный PNG, JPEG или WebP до 8 МиБ и 4 Мп.") from error


def detect(scene):
    # The classifier is packaged with OpenCV. No network, GPU or face identity data.
    try:
        import cv2
        import numpy as np

        # On Windows the PyInstaller extraction directory may contain non-ASCII characters.
        source = Path(cv2.data.haarcascades, "haarcascade_frontalface_default.xml").read_text(encoding="utf-8")
        xml = cv2.FileStorage(source, cv2.FILE_STORAGE_READ | cv2.FILE_STORAGE_MEMORY | cv2.FILE_STORAGE_FORMAT_XML)
        classifier = cv2.CascadeClassifier()
        try:
            if not classifier.read(xml.getFirstTopLevelNode()):
                raise ValueError
        finally:
            xml.release()
        gray = scene.convert("L")
        gray.thumbnail((1536, 1536))
        boxes = classifier.detectMultiScale(np.asarray(gray), 1.08, 6, minSize=(28, 28))
    except Exception as error:
        raise EngineError("Автопоиск лица недоступен. Выберите область вручную на сохранённой сцене.") from error
    if len(boxes) != 1:
        issue = "Найдено несколько лиц." if len(boxes) else "Лицо не найдено."
        raise EngineError(issue + " Выберите область вручную на сохранённой сцене.")
    x, y, w, h = map(int, boxes[0])
    scale = scene.width / gray.width
    side = min(min(scene.size), max(32, round(max(w, h) * scale * 1.18)))
    left = round((x + w / 2) * scale - side / 2)
    top = round((y + h / 2) * scale - side / 2)
    return Crop(x=max(0, min(left, scene.width - side)), y=max(0, min(top, scene.height - side)), side=side)


def oval(side):
    # Feather inwards. No blur may extend beyond the chosen ellipse.
    edge = Image.new("L", (side, side))
    ImageDraw.Draw(edge).ellipse((0, 0, side - 1, side - 1), fill=255)
    core = Image.new("L", edge.size)
    m = round(side * .085)
    ImageDraw.Draw(core).ellipse((m, m, side - 1 - m, side - 1 - m), fill=255)
    return ImageChops.multiply(edge, core.filter(ImageFilter.GaussianBlur(side * .042)))


@dataclass
class Patch:
    scene: Image.Image
    crop: Crop
    box: tuple[int, int, int, int]
    mask: Image.Image
    size: tuple[int, int]
    png: bytes

    def composite(self, data):
        result = read_scene(data, self.size).resize(self.mask.size, Image.Resampling.LANCZOS)
        merged = self.scene.copy()
        merged.paste(result, self.box, self.mask)
        return encode(merged)


def encode(image):
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


def prepare(data, settings, expected=None, *, detected=None):
    scene = read_scene(data, expected)
    crop = settings.scene.crop if settings.scene else detected
    if crop is None:
        raise EngineError("Выберите лицо на сохранённой сцене.")
    x, y, side = crop.x, crop.y, crop.side
    if x + side > scene.width or y + side > scene.height:
        raise EngineError("Выделите лицо внутри готовой сцены.")
    # Keep context available to the VAE around the editable oval, including at the frame edges.
    span = min(*scene.size, round(side * 1.5))
    left = max(0, min(x - (span - side) // 2, scene.width - span))
    top = max(0, min(y - (span - side) // 2, scene.height - span))
    box = (left, top, left + span, top + span)
    mask = Image.new("L", (span, span))
    mask.paste(oval(side), (x - left, y - top))
    size = (settings.resolution,) * 2
    fragment = scene.crop(box).resize(size, Image.Resampling.LANCZOS)
    # LoadImage returns the inverse of the alpha channel as the noise mask.
    fragment.putalpha(ImageOps.invert(mask.resize(size, Image.Resampling.BILINEAR)))
    return Patch(scene, crop, box, mask, size, encode(fragment))


def configure(graph, settings, filename):
    graph["4"]["inputs"]["text"] = settings.prompt
    if settings.negative is not None:
        graph["5"]["inputs"]["text"] = settings.negative
    graph["11"]["inputs"]["ipadapter_file"] = settings.adapter_file
    graph["13"]["inputs"]["weight"] = settings.strength / 100
    graph["14"] = {"class_type": "LoadImage", "inputs": {"image": filename}}
    graph["6"] = {"class_type": "VAEEncode", "inputs": {"pixels": ["14", 0], "vae": ["1", 2]}}
    graph["15"] = {"class_type": "SetLatentNoiseMask", "inputs": {"samples": ["6", 0], "mask": ["14", 1]}}
    graph["7"]["inputs"].update(latent_image=["15", 0], denoise=settings.denoise / 100)
