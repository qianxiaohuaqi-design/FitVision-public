"""Private outfit staging, opt-in image review and accounts' outfit calendars."""
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Literal
from fastapi import APIRouter, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field

from src.api.contracts import ApiError, response
from src.api.wardrobe import reviewed_workspace
from src.services.looks import Looks, Gallery
from src.services.look_stylist import ideas, compare

Revision = Annotated[int, Field(strict=True, ge=1)]
Key = Annotated[str, Field(min_length=1, max_length=180)]
Picture = Annotated[str, Field(max_length=3_200_000)]


class Fields(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Update(Fields):
    expected_revision: Revision


class Outfit(Fields):
    name: str = Field(max_length=120)
    slots: dict[Key, Key | None]
    versions: dict[Key, Revision] = Field(max_length=5)


class QueueEntry(Outfit, Update):
    pass


class PlannedDay(Outfit):
    day: date
    note: str = Field(default="", max_length=800)


class Plan(Update):
    days: list[PlannedDay] = Field(min_length=1, max_length=31)


class Day(PlannedDay, Update):
    id: Key | None = None
    worn: bool = Field(default=False, strict=True)
    rating: int = Field(default=0, ge=-1, le=1, strict=True)


class Apply(Update):
    draft_revision: Revision


class Remove(Update):
    kind: Literal["queue","calendar"]
    id: Key


class Analysis(Fields):
    approved: bool = Field(default=False, strict=True)
    model_revision: Key | None = None
    query: str = Field(default="", max_length=800)
    images: list[Picture] = Field(min_length=2, max_length=3)


class Idea(Analysis):
    task: Literal["outfit","find"] = "outfit"
    feedback: bool = Field(default=False, strict=True)
    scope: dict[Key, Revision] = Field(min_length=1, max_length=500)
    pins: dict[Key, Key] = Field(default_factory=dict, max_length=5)
    scene: str = Field(default="", max_length=50)
    role_id: Key | None = None
    model: bool = Field(default=False, strict=True)
    images: list[Picture] = Field(default_factory=list, max_length=1)


class Photo(Fields):
    name: str = Field(max_length=120)
    source: Literal["camera","tryon","photo"]
    image: Picture
    approved: bool = Field(default=False, strict=True)


def looks_router(context):
    router = APIRouter(prefix="/api/v2/looks")

    @router.get("")
    def overview(request: Request):
        return response(request, Looks(reviewed_workspace(request)).get())

    @router.post("/queue")
    def enqueue(request: Request, fields: QueueEntry):
        return response(request, Looks(reviewed_workspace(request)).save(fields))

    @router.post("/queue/{entry_id}/apply")
    def stage(request: Request, entry_id: str, fields: Apply):
        return response(request, Looks(reviewed_workspace(request)).apply(entry_id, fields))

    @router.post("/calendar")
    def record(request: Request, fields: Day):
        if fields.worn and fields.day > datetime.now(timezone(timedelta(hours=8))).date():
            raise ApiError(422, "FUTURE_WEAR", "未来的日期请保存为计划")
        return response(request, Looks(reviewed_workspace(request)).save(fields, calendar=True))

    @router.post("/plan")
    def plan(request: Request, fields: Plan):
        return response(request, Looks(reviewed_workspace(request)).plan(fields))

    @router.post("/remove")
    def remove(request: Request, fields: Remove):
        return response(request, Looks(reviewed_workspace(request)).remove(fields))

    @router.post("/ideas")
    async def suggest(request: Request, fields: Idea):
        return response(request, await ideas(reviewed_workspace(request), fields))

    @router.post("/compare")
    async def review(request: Request, fields: Analysis):
        return response(request, await compare(reviewed_workspace(request), fields))

    @router.post("/photos")
    def save_photo(request: Request, fields: Photo):
        return response(request, Gallery(reviewed_workspace(request).root).run("save", spec=fields))

    @router.get("/photos")
    def list_photos(request: Request):
        return response(request, Gallery(reviewed_workspace(request).root).run("list"))

    @router.get("/photos/{photo_id}")
    def photo(request: Request, photo_id: str):
        return Response(Gallery(reviewed_workspace(request).root).run("get", photo_id), media_type="image/jpeg")

    @router.delete("/photos/{photo_id}")
    def remove_photo(request: Request, photo_id: str):
        return response(request, Gallery(reviewed_workspace(request).root).run("delete", photo_id))

    return router
