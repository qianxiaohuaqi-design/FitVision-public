"""Wardrobe routes keep selection, persistence and any external trial strictly separate."""
from fastapi import APIRouter, Request, UploadFile, File, Form, Query, Header
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, StrictFloat, StrictInt
from src.api.contracts import response, ApiError
from src.api.security import request_workspace, require_account
from src.services.intake_profile import parse_form_json


def reviewed_workspace(request):
    """Bind a multi-step import or edit to the account which reviewed the images."""
    owner = require_account(request)
    expected = request.headers.get("x-fitvision-owner")
    if expected is not None and expected != (owner["user_id"] if owner else "single"):
        raise ApiError(409, "INTAKE_OWNER_CHANGED", "已切换账号，请刷新后重新选择衣服")
    context = request.app.state.fitvision
    return context.workspace_for(owner["user_id"]) if owner else context.default_workspace


class Fields(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ItemUpdate(Fields):
    expected_revision: int = Field(ge=1, strict=True)
    name: str | None = None
    category: str | None = None
    favorite: bool | None = None
    tag_ids: list[str] | None = None
    description: str | None = None
    brand: str | None = None
    size: str | None = None
    location: str | None = None
    price: StrictInt | StrictFloat | None = None
    purchased_on: str | None = None
    measurements: dict[str, StrictInt | StrictFloat] | None = None


class TagSave(Fields):
    name: str = Field(min_length=1, max_length=40)
    kind: str = "custom"
    expected_revision: int | None = Field(default=None, ge=1, strict=True)


class TagAssignment(Fields):
    expected_item_ids: list[str] | None = None
    item_ids: list[str] = Field(max_length=500)
    expected_revision: int = Field(ge=1, strict=True)


class OutfitSave(Fields):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(max_length=4000, default="")
    slots: dict
    expected_revision: int | None = Field(default=None, ge=1, strict=True)


class DraftSave(Fields):
    slots: dict
    expected_revision: int = Field(ge=1, strict=True)


class OutfitDetails(Fields):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(max_length=4000, default="")
    expected_revision: int = Field(ge=1, strict=True)


class ApplyOutfit(Fields):
    expected_draft_revision: int = Field(ge=1, strict=True)
    expected_outfit_revision: int | None = Field(default=None, ge=1, strict=True)


class ExperimentalPreview(Fields):
    expected_draft_revision: int = Field(ge=1, strict=True)


def wardrobe_router(context):
    router = APIRouter(prefix="/api/v2")

    @router.get("/wardrobe/categories")
    def categories(request: Request):
        return response(request, request_workspace(request).catalog.categories())

    @router.get("/wardrobe/items")
    def items(request: Request, category: str | None = None, favorites: bool = False,
              tag: str | None = None, search: str = "", page: int = Query(1, ge=1),
              page_size: int = Query(30, ge=1, le=100)):
        return response(request, request_workspace(request).catalog.list_items(category_key=category, favorite=favorites,
                        tag_id=tag, search=search, page=page, page_size=page_size))

    @router.post("/wardrobe/items")
    async def import_item(request: Request, file: UploadFile = File(),
                          name: str = Form(), category: str = Form(),
                          details: str | None = Form(None), tags: str | None = Form(None),
                          idempotency_key: str | None = Header(None)):
        try:
            catalog = reviewed_workspace(request).catalog
            raw = await file.read(10 * 1024 * 1024 + 1)
            result = catalog.import_item(name, category, raw, file.filename or "", file.content_type,
                                         request_key=idempotency_key, details=parse_form_json(details, dict),
                                         tags=parse_form_json(tags, list))
            return response(request, result)
        finally:
            await file.close()

    @router.get("/wardrobe/items/{item_id}")
    def item(item_id: str, request: Request):
        return response(request, request_workspace(request).catalog.item(item_id))

    @router.patch("/wardrobe/items/{item_id}")
    def update_item(item_id: str, payload: ItemUpdate, request: Request):
        changes = payload.model_dump(exclude_unset=True, exclude={"expected_revision"})
        return response(request, reviewed_workspace(request).catalog.update_item(item_id, payload.expected_revision, changes))

    @router.delete("/wardrobe/items/{item_id}")
    def delete_item(item_id: str, request: Request, expected_revision: int = Query(ge=1), detach: bool = False):
        return response(request, request_workspace(request).catalog.delete_item(item_id, expected_revision, detach))

    @router.get("/wardrobe/items/{item_id}/image")
    def image(item_id: str, request: Request):
        return Response(request_workspace(request).catalog.image_bytes(item_id), media_type="image/png",
                        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})

    @router.get("/tags")
    def tags(request: Request):
        return response(request, request_workspace(request).catalog.tags())

    @router.post("/tags")
    def create_tag(payload: TagSave, request: Request):
        return response(request, request_workspace(request).catalog.save_tag(payload.name, payload.kind))

    @router.patch("/tags/{tag_id}")
    def update_tag(tag_id: str, payload: TagSave, request: Request):
        return response(request, request_workspace(request).catalog.save_tag(payload.name, payload.kind, tag_id, payload.expected_revision))

    @router.get("/tags/{tag_id}/items")
    def tag_items(tag_id: str, request: Request):
        return response(request, request_workspace(request).catalog.tag_items(tag_id))

    @router.put("/tags/{tag_id}/items")
    def assign_tag(tag_id: str, payload: TagAssignment, request: Request):
        return response(request, request_workspace(request).catalog.assign_tag(tag_id, payload.item_ids, payload.expected_revision, payload.expected_item_ids))

    @router.delete("/tags/{tag_id}")
    def delete_tag(tag_id: str, request: Request, expected_revision: int = Query(ge=1)):
        return response(request, request_workspace(request).catalog.delete_tag(tag_id, expected_revision))

    @router.get("/outfits")
    def outfits(request: Request):
        return response(request, request_workspace(request).catalog.outfits())

    @router.post("/outfits")
    def create_outfit(payload: OutfitSave, request: Request):
        return response(request, request_workspace(request).catalog.save_outfit(payload.name, payload.description, payload.slots))

    @router.get("/outfits/{outfit_id}")
    def outfit(outfit_id: str, request: Request):
        return response(request, request_workspace(request).catalog.outfit(outfit_id))

    @router.patch("/outfits/{outfit_id}")
    def update_outfit(outfit_id: str, payload: OutfitSave, request: Request):
        return response(request, request_workspace(request).catalog.save_outfit(payload.name, payload.description, payload.slots,
                                                    outfit_id, payload.expected_revision))

    @router.patch("/outfits/{outfit_id}/details")
    def outfit_details(outfit_id: str, payload: OutfitDetails, request: Request):
        return response(request, request_workspace(request).catalog.update_outfit_details(outfit_id, payload.name,
                        payload.description, payload.expected_revision))

    @router.delete("/outfits/{outfit_id}")
    def delete_outfit(outfit_id: str, request: Request, expected_revision: int = Query(ge=1)):
        catalog = request_workspace(request).catalog
        outfit = next((x for x in catalog.outfits() if x["id"] == outfit_id), None)
        if outfit is None:
            raise ApiError(404, "OUTFIT_NOT_FOUND", "套装不存在")
        return response(request, catalog.delete_item(outfit_id, expected_revision))

    @router.post("/outfits/{outfit_id}/apply")
    def apply_outfit(outfit_id: str, payload: ApplyOutfit, request: Request):
        return response(request, request_workspace(request).catalog.apply_outfit(
            outfit_id, payload.expected_draft_revision, payload.expected_outfit_revision))

    @router.get("/outfit-draft")
    def draft(request: Request):
        return response(request, request_workspace(request).catalog.draft())

    @router.put("/outfit-draft")
    def save_draft(payload: DraftSave, request: Request):
        return response(request, request_workspace(request).catalog.save_draft(payload.slots, payload.expected_revision))

    @router.post("/outfits/preview")
    def preview(request: Request):
        return Response(request_workspace(request).catalog.preview(), media_type="image/png", headers={"X-FitVision-Result": "offline-reference"})

    @router.get("/outfit-draft/reference-plan")
    def plan(request: Request, mode: str = "experimental"):
        from src.services.trial_reference import reference_plan
        return response(request, reference_plan(request_workspace(request).catalog, mode))

    @router.post("/outfits/preview-experimental")
    def experimental_reference(payload: ExperimentalPreview, request: Request):
        from src.services.trial_reference import experimental_preview
        return Response(experimental_preview(request_workspace(request).catalog, payload.expected_draft_revision), media_type="image/png",
                        headers={"X-FitVision-Result": "experimental-reference"})

    return router
