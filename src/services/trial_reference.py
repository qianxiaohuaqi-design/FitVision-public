"""Local-only reference planning. Experimental grids imply no provider support or quality."""
import math
from PIL import Image, ImageDraw
from src.api.contracts import ApiError
from src.services.image_assets import png_bytes
from src.services.wardrobe_models import category, piece_ids


def reference_plan(catalog, mode, *, state=None):
    if mode not in {"single", "outfit", "experimental"}:
        raise ApiError(409, "TRIAL_CAPABILITY_UNAVAILABLE", "试穿模式不可用")
    if state is None:
        state = catalog.snapshot()
    draft = state["meta"]["draft"]
    slots, ids = draft["slots"], piece_ids(draft["slots"])
    if mode == "single" and len(ids) != 1:
        raise ApiError(422, "SINGLE_ITEM_REQUIRED", "快速试穿需只选择一件服装")
    if mode == "outfit" and (not slots["top"] or not slots["bottom"] or len(ids) != 2):
        raise ApiError(422, "TOP_BOTTOM_ONLY", "此组合模式仅允许上装+下装，请移除其他服装")
    if mode == "experimental" and not 1 <= len(ids) <= 8:
        raise ApiError(422, "EXPERIMENT_ITEM_LIMIT", "实验参考图需选择 1–8 件服装")
    panels = []
    for number, item_id in enumerate(ids, 1):
        item = catalog._item(state, item_id)
        key = category(item.get("category"))
        if key == "legacy":
            raise ApiError(422, "EXPERIMENT_CATEGORY_UNAVAILABLE", "旧分类/发型不在服装实验范围")
        panels.append({"panel": number, "id": item_id, "name": str(item.get("name", ""))[:120], "category": key})
    if mode == "outfit":
        prompt = "Replace both top and bottom clothing using the upper and lower regions of this reference. Preserve identity, pose and background."
    elif mode == "experimental":
        layout = "; ".join(f"panel {p['panel']}: {p['category']}" for p in panels)
        prompt = ("Experimental multi-garment reference, read left-to-right then top-to-bottom. "
                  + layout + ". Apply the pictured garments to their corresponding body regions; outerwear over inner clothing. "
                  "Preserve identity, pose, lighting and background. Category support and visual quality are unverified.")
    else:
        prompt = "Replace the selected garment using this reference while preserving identity, pose and background."
    return {"mode": mode, "draft_revision": draft["revision"], "items": panels,
            "experimental": mode == "experimental", "verified": False, "prompt": prompt,
            "result_kind": "experimental-reference" if mode == "experimental" else "local-selection",
            "notice": "本地参考图和指令准备；未证明服务商支持、真人效果或停止计费"}


def experimental_preview(catalog, expected_revision):
    plan = reference_plan(catalog, "experimental")
    if plan["draft_revision"] != expected_revision:
        raise ApiError(409, "DRAFT_CHANGED", "搭配已变化，请重新读取后生成参考图")
    with experimental_canvas(catalog, plan) as canvas:
        return png_bytes(canvas)


def experimental_canvas(catalog, plan):
    """Use the verified panel order for both the local preview and the Vidu JPEG."""
    canvas = Image.new("RGB", (768, 1024), "white")
    draw = ImageDraw.Draw(canvas)
    draw.text((16, 12), "EXPERIMENTAL REFERENCE - NOT A TRY-ON RESULT", fill="black")
    columns = 1 if len(plan["items"]) == 1 else 2 if len(plan["items"]) <= 4 else 3
    rows = math.ceil(len(plan["items"]) / columns)
    cell_w, cell_h = 768 // columns, 984 // rows
    for index, panel in enumerate(plan["items"]):
        left, top = (index % columns) * cell_w, 40 + (index // columns) * cell_h
        draw.rectangle((left+3, top+3, left+cell_w-4, top+cell_h-4), outline="#ddd5c8")
        draw.text((left+12, top+9), f"{panel['panel']}. {panel['category']}", fill="black")
        with catalog.image_rgba(panel["id"]) as image:
            image.thumbnail((cell_w-24, cell_h-48))
            canvas.paste(image, (left+(cell_w-image.width)//2, top+30+(cell_h-42-image.height)//2), image)
    if catalog.draft()["revision"] != plan["draft_revision"]:
        raise ApiError(409, "DRAFT_CHANGED", "生成时搭配发生变化，本次参考图未交付")
    return canvas
