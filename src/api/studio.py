"""Static studio frontend contains no business data or private file mounts."""
from pathlib import Path
from fastapi.responses import RedirectResponse, FileResponse
from fastapi.staticfiles import StaticFiles


class RevalidatingStaticFiles(StaticFiles):
    """Unversioned ES modules must check their ETag after an application update."""

    async def get_response(self, path, scope):
        result = await super().get_response(path, scope)
        # Keep conditional 304 responses efficient, but do not allow heuristic
        # freshness to keep yesterday's unversioned modules after a page reload.
        result.headers["Cache-Control"] = "no-cache"
        return result


def install_studio(app):
    @app.get("/", include_in_schema=False)
    def studio_home():
        return RedirectResponse("/studio/", headers={"Cache-Control": "no-store"})

    directory = Path(__file__).resolve().parents[1] / "static" / "studio"

    @app.get("/studio/", include_in_schema=False)
    def v9_home():
        return FileResponse(directory / "index.html", headers={"Cache-Control": "no-store"})

    app.mount("/studio", RevalidatingStaticFiles(directory=directory, html=True), name="fitvision-studio")
    app.mount("/studio-runtime", RevalidatingStaticFiles(directory=directory.parent), name="fitvision-studio-runtime")
