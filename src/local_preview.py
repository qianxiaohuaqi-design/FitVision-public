"""Run the studio alone, in its own local acceptance profile, beside the existing app."""
import os
from pathlib import Path

import uvicorn

from src.webapp import create_app


def main():
    project = Path(__file__).resolve().parents[1]
    root = project / "local-preview" / "data"
    if root.resolve() != root:
        raise SystemExit("Preview storage must remain in the project without redirection")
    app = create_app(root, local_vault=True, external_enabled=os.getenv("FITVISION_ALLOW_EXTERNAL")=="1")
    uvicorn.run(app, host="127.0.0.1", port=8082, workers=1, proxy_headers=False,
                access_log=False, ws_max_size=2 * 1024 * 1024, ws_max_queue=4)


if __name__ == "__main__":
    main()
