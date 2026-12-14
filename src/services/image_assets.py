"""Decode and re-encode local images, rejecting spoofed formats and oversized raster data."""
import io
import warnings
from pathlib import Path
from PIL import Image, ImageOps, UnidentifiedImageError
from src.api.contracts import ApiError

MAX_BYTES = 10 * 1024 * 1024


def checked_rgba(raw: bytes, filename: str, content_type: str | None = None) -> Image.Image:
    """Validate the original bytes and return detached pixels for local composition."""
    if not raw or len(raw) > MAX_BYTES:
        raise ApiError(413, "IMAGE_TOO_LARGE", "图片为空或超过 10 MiB")
    if any(c in filename for c in "/\\\x00"):
        raise ApiError(422, "INVALID_FILENAME", "文件名不能包含目录或控制字符")
    extensions = {"JPEG": {".jpg", ".jpeg"}, "PNG": {".png"}, "WEBP": {".webp"}}
    mimes = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(raw)) as image:
                fmt = image.format
                if fmt not in extensions or Path(filename).suffix.lower() not in extensions[fmt]:
                    raise ValueError("spoofed format")
                if content_type and content_type != mimes[fmt]:
                    raise ValueError("spoofed MIME")
                if image.width * image.height > 20_000_000 or max(image.size) > 6000 or getattr(image, "n_frames", 1) != 1:
                    raise ValueError("raster limit")
                image.verify()
            with Image.open(io.BytesIO(raw)) as image:
                image.load()
                return ImageOps.exif_transpose(image).convert("RGBA")
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise ApiError(422, "INVALID_IMAGE", "仅支持可解码的单帧 JPG、PNG、WebP；请检查类型与分辨率") from None


def png_bytes(image: Image.Image) -> bytes:
    output = io.BytesIO()
    try:
        image.save(output, format="PNG")
    except (OSError, ValueError):
        raise ApiError(422, "INVALID_IMAGE", "无法生成 PNG 图片，请检查类型与分辨率") from None
    return output.getvalue()


def checked_image(raw: bytes, filename: str, content_type: str | None = None) -> bytes:
    with checked_rgba(raw, filename, content_type) as image:
        return png_bytes(image)
