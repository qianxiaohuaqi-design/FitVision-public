"""Shopping is opt-in. Saving a link does not contact a store."""
from typing import Annotated
from fastapi import APIRouter, Form, Query, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from src.api.contracts import ApiError, response
from src.api.security import workspace_owner_key
from src.api.wardrobe import reviewed_workspace
from src.services import shopping as shop
from src.services.shopping_search import integrations, product_image, search_products
from src.services.shopping_buyer import prepare_query
from src.services.shopping_watch import ShoppingWatch


class Revision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: int = Field(ge=1, strict=True)


class Wish(Revision):
    name: str = Field(min_length=1, max_length=120)
    category: str = Field(max_length=20)
    url: str = Field(default="", max_length=2048)
    brand: str = Field(default="", max_length=80)
    color: str = Field(default="", max_length=40)
    size: str = Field(default="", max_length=80)
    price: float | None = Field(default=None, strict=True, allow_inf_nan=False)
    target: float | None = Field(default=None, strict=True, allow_inf_nan=False)
    measurements: dict[str, Annotated[float, Field(strict=True, allow_inf_nan=False)]] = Field(default_factory=dict)
    notes: str = Field(default="", max_length=500)


class Budget(Revision):
    month: str
    budget: float | None = Field(strict=True, allow_inf_nan=False)


class Candidate(Revision):
    item_revision: int | None = Field(default=None, ge=1, strict=True)


class Purchase(Candidate):
    paid: float = Field(strict=True, allow_inf_nan=False)
    on: str


class QueryFields(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirm: bool = Field(strict=True)


class Quote(QueryFields, Revision):
    pass


class Link(BaseModel):
    url: str = Field(max_length=2048)


class Search(QueryFields):
    query: str = Field(min_length=1, max_length=180)
    platform: str
    max_price: float | None = Field(default=None, strict=True, allow_inf_nan=False)


class ShopImage(QueryFields):
    token: str = Field(max_length=8192)


class Buyer(QueryFields):
    prompt: str = Field(default="", max_length=600)
    settings_revision: str = Field(min_length=1, max_length=64)
    selected: list[Annotated[str, Field(max_length=160)]] = Field(default_factory=list, max_length=12)
    candidates: list[Annotated[str, Field(max_length=160)]] = Field(default_factory=list, max_length=12)


def external(request, payload):
    workspace = reviewed_workspace(request)
    if not workspace.external_enabled or not payload.confirm:
        raise ApiError(403, "SHOP_PERMISSION", "请开启外部服务并确认本次传输")
    return workspace


def shopping_router(context):
    watcher = context.shopping_watch = ShoppingWatch()
    router = APIRouter(prefix="/api/v2/shopping", lifespan=watcher.lifespan)

    @router.get("")
    def overview(request: Request, month: str = ""):
        ws = reviewed_workspace(request)
        return response(request, {**watcher.describe(ws, shop.overview(ws.catalog, month)), "integrations": integrations(),
                                  "external": ws.external_enabled})

    @router.put("/wishes/{wish_id}/watch")
    def subscribe(request: Request, wish_id: str, payload: Quote):
        return response(request, watcher.subscribe(external(request, payload), wish_id, payload.expected_revision))

    @router.delete("/wishes/{wish_id}/watch")
    def cancel(request: Request, wish_id: str):
        return response(request, watcher.cancel(reviewed_workspace(request), wish_id))

    @router.post("/notices/read")
    def read_notices(request: Request, payload: Revision):
        return response(request, shop.read_notices(reviewed_workspace(request).catalog, payload.expected_revision))

    @router.post("/parse")
    def parse(request: Request, payload: Link):
        reviewed_workspace(request)
        if not payload.url.strip():
            raise ApiError(422, "BAD_PRODUCT_URL", "请先粘贴商品链接")
        return response(request, shop.product_link(payload.url.strip()))

    @router.get("/wishes/{wish_id}/advice")
    def advice(request: Request, wish_id: str):
        return response(request, shop.advice(reviewed_workspace(request).catalog, wish_id))

    @router.post("/search")
    def search(request: Request, payload: Search):
        external(request, payload)
        results = search_products(payload.query, payload.platform, payload.max_price,
                                  owner=workspace_owner_key(request))
        return response(request, {"results": results})

    @router.post("/buyer")
    async def buyer(request: Request, fields: str = Form(max_length=8192), file: UploadFile | None = None):
        try:
            payload = Buyer.model_validate_json(fields)
        except ValidationError:
            raise ApiError(422, "BUYER_FIELDS", "请检查输入，最多选择十二件衣服") from None
        ws = external(request, payload)
        upload = (await file.read(shop.MAX_BYTES + 1), file.filename, file.content_type) if file else None
        return response(request, await prepare_query(ws, payload, upload))

    @router.post("/product-image")
    def download(request: Request, payload: ShopImage):
        external(request, payload)
        return Response(product_image(payload.token, workspace_owner_key(request)), media_type="image/png")

    @router.put("/budget")
    def set_budget(request: Request, payload: Budget):
        return response(request, shop.budget(reviewed_workspace(request).catalog, payload.expected_revision,
                                              payload.month, payload.budget))

    @router.post("/wishes/{wish_id}/prepare")
    def prepare(request: Request, wish_id: str, payload: Candidate):
        return response(request, shop.materialize(reviewed_workspace(request).catalog, wish_id, payload.expected_revision,
                                                  item_revision=payload.item_revision))

    @router.post("/wishes/{wish_id}/quote")
    def quote(request: Request, wish_id: str, payload: Quote):
        ws = external(request, payload)
        result = shop.quote_product(ws.catalog, wish_id, payload.expected_revision, search_products)
        watcher.changed(ws, result)
        return response(request, result)

    @router.post("/wishes/{wish_id}/purchase")
    def purchase(request: Request, wish_id: str, payload: Purchase):
        ws = reviewed_workspace(request)
        result = shop.materialize(ws.catalog, wish_id, payload.expected_revision,
                                  item_revision=payload.item_revision, purchase=payload.model_dump())
        watcher.cancel(ws, wish_id)
        return response(request, result)

    @router.delete("/wishes/{wish_id}")
    def remove(request: Request, wish_id: str, expected_revision: int = Query(ge=1), candidate_only: bool = False):
        ws = reviewed_workspace(request)
        result = shop.remove(ws.catalog, wish_id, expected_revision, candidate_only=candidate_only)
        if not candidate_only:
            watcher.cancel(ws, wish_id)
        return response(request, result)

    @router.post("/wishes")
    @router.post("/wishes/{wish_id}")
    def save(request: Request, fields: str = Form(max_length=8192),
             file: UploadFile | None = None, wish_id: str | None = None):
        try:
            values = Wish.model_validate_json(fields).model_dump()
        except ValidationError:
            raise ApiError(422, "WISH_FIELDS", "请检查名称、商品链接和金额") from None
        upload = (file.file.read(shop.MAX_BYTES + 1), file.filename, file.content_type) if file else None
        ws = reviewed_workspace(request)
        result = shop.save_wish(ws.catalog, values, upload, wish_id)
        watcher.changed(ws, result)
        return response(request, result)

    @router.get("/wishes/{wish_id}/image")
    def image(request: Request, wish_id: str, revision: int = Query(ge=1)):
        return Response(shop.wish_image(reviewed_workspace(request).catalog, wish_id, revision), media_type="image/png")

    return router
