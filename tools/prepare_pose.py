"""Optional pose detection runtime. No network requests are made at application startup."""
import argparse
import hashlib
import io
from pathlib import Path
import tarfile
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parents[1] / "src" / "static" / "mediapipe"
ARCHIVE_URL = "https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-0.10.14.tgz"
MODEL_URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task"
ARCHIVE_HASH = "3122ba7a70d414ffbb3a1bd194c370594a1bf1c90e467c375a5b8bd25be2c004"
EXPECTED = {
    "models/pose_landmarker_lite.task": "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a",
    "vision_bundle.mjs": "e77f281f9619150d937023c355bae170e9120e3b9e43f1e23a2a7bee07197669",
    "wasm/vision_wasm_internal.js": "9440cf0cc0cea21800e31581ec32aeedcc5fbf9df4509796bbc7d3f99e52ab9c",
    "wasm/vision_wasm_internal.wasm": "f82a8e6c05e08a44cc9f9e7ec5f845935bcbb1b1500ebe8c2f4812fb4e2917dc",
    "wasm/vision_wasm_nosimd_internal.js": "abe9b6fbeaf86fcb53a5edce3926c82ccb0619e18fed4d9d9ce561ee7f55e054",
    "wasm/vision_wasm_nosimd_internal.wasm": "38b61feab2fd7934e05cbe9f68baa308978a5e3b7f85c1913bb8ae89b8ef8b97",
}


def verify(content, checksum, name):
    if hashlib.sha256(content).hexdigest() != checksum:
        raise ValueError(f"Unexpected SHA-256 for {name}")
    return content


def download(url):
    with urlopen(url, timeout=60) as response:
        return response.read(16 * 1024 * 1024)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--download", action="store_true", help="Fetch the pinned runtime and model")
    source.add_argument("--from-dir", type=Path, help="Use an existing mediapipe folder offline")
    source.add_argument("--check", action="store_true", help="Verify the installed files")
    args = parser.parse_args()
    if args.download:
        raw = verify(download(ARCHIVE_URL), ARCHIVE_HASH, "tasks-vision")
        with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as package:
            files = {name: package.extractfile("package/" + name).read()
                     for name in EXPECTED if not name.endswith(".task")}
        files["models/pose_landmarker_lite.task"] = download(MODEL_URL)
    else:
        src = ROOT if args.check else args.from_dir
        files = {name: (src / name).read_bytes() for name in EXPECTED}
    for name, checksum in EXPECTED.items():
        verify(files[name], checksum, name)
        dest = ROOT / name
        if dest.exists():
            verify(dest.read_bytes(), checksum, name)
    if not args.check:
        for name, content in files.items():
            target = ROOT / name
            if not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                with target.open("xb") as fp:
                    fp.write(content)
    print("Verified all six pose runtime files.")


if __name__ == "__main__":
    main()
