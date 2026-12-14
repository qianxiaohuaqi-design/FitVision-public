"""
FitVision 2.0 - 数字衣橱管理服务 (Wardrobe Service)
职责：
1. 负责衣橱单品元数据读取、过滤、高级多维排序与持久化；
2. 维护已穿槽位 (Worn Slots) 的穿戴/脱下状态机及互斥规则；
3. 支持单品上传落盘、单品删除、批量清理与自定义套装保存。
"""

import time
import uuid
import json
import logging
from pathlib import Path
from typing import List, Dict, Optional, Any

logger = logging.getLogger("fitvision.wardrobe")

STANDARD_CATEGORIES = [
    "全部",
    "连衣裙",
    "外套",
    "上衣",
    "下装",
    "鞋履",
    "饰品",
    "发型",
    "套装"
]

class WardrobeService:
    def __init__(self, json_path: Optional[Path] = None, assets_dir: Optional[Path] = None):
        if json_path is None:
            from src.config import WARDROBE_JSON_PATH, ASSETS_DIR
            json_path, assets_dir = WARDROBE_JSON_PATH, assets_dir or ASSETS_DIR
        self.json_path = json_path
        self.assets_dir = assets_dir or json_path.parent / "wardrobe_assets"
        self.items: List[Dict[str, Any]] = []
        # 当前已穿槽位状态映射
        self.worn_slots: Dict[str, Optional[Dict[str, Any]]] = {
            "连衣裙": None,
            "外套": None,
            "上衣": None,
            "下装": None,
            "鞋履": None,
            "饰品": None,
            "发型": None,
            "套装": None,
        }
        self.load()

    def load(self) -> None:
        """从 JSON 文件加载衣橱列表"""
        if not self.json_path.exists():
            self.items = []
            self.save()
            return

        try:
            with open(self.json_path, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, list):
                    self.items = data
                else:
                    self.items = []
        except Exception as exc:
            logger.error(f"加载衣橱数据失败: {exc}")
            self.items = []

    def save(self) -> bool:
        """持久化保存衣橱列表"""
        try:
            self.json_path.parent.mkdir(parents=True, exist_ok=True)
            with open(self.json_path, "w", encoding="utf-8") as f:
                json.dump(self.items, f, ensure_ascii=False, indent=2)
            return True
        except Exception as exc:
            logger.error(f"保存衣橱数据失败: {exc}")
            return False

    def list_items(
        self,
        category: Optional[str] = None,
        search_query: Optional[str] = None,
        sort_by: str = "默认排序"
    ) -> List[Dict[str, Any]]:
        """按分类、搜索词与排序规则筛选单品"""
        results = list(self.items)

        if category and category != "全部":
            results = [item for item in results if item.get("category") == category]

        if search_query:
            query = search_query.strip().lower()
            results = [
                item for item in results
                if query in item.get("name", "").lower()
                or any(query in tag.lower() for tag in item.get("tags", []))
                or query in item.get("description", "").lower()
            ]

        # 多维排序
        if sort_by == "最新添加":
            results.reverse()
        elif sort_by == "已穿优先":
            results.sort(key=lambda x: not self.is_worn(x.get("id", "")))
        elif sort_by == "名称 A-Z":
            results.sort(key=lambda x: x.get("name", ""))

        return results

    def get_item_by_id(self, item_id: str) -> Optional[Dict[str, Any]]:
        """按 ID 获取单件衣服"""
        for item in self.items:
            if item.get("id") == item_id:
                return item
        return None

    def add_item(self, item_data: Dict[str, Any]) -> Dict[str, Any]:
        """新增单品"""
        if getattr(self, "catalog", None):
            return self.catalog.legacy_add(item_data)
        self.items.append(item_data)
        if not self.save():
            self.items.pop()
            raise OSError("本地衣橱保存失败")
        return item_data

    def remove_item(self, item_id: str) -> bool:
        """删除单件衣服并自动同步已穿状态"""
        if getattr(self, "catalog", None):
            try:
                item = self.catalog._item(self.catalog.snapshot(), item_id)
            except Exception as exc:
                from src.api.contracts import ApiError
                if isinstance(exc, ApiError) and exc.status == 404:
                    return False
                raise
            self.catalog.delete_item(item_id, item.get("revision", 1), detach=True)
            return True
        initial_len = len(self.items)
        self.items = [item for item in self.items if item.get("id") != item_id]
        for cat, worn in list(self.worn_slots.items()):
            if worn and worn.get("id") == item_id:
                self.worn_slots[cat] = None
        if len(self.items) < initial_len:
            self.save()
            return True
        return False

    def batch_remove_items(self, item_ids: List[str]) -> int:
        """批量删除单品"""
        if getattr(self, "catalog", None):
            return sum(self.remove_item(item_id) for item_id in dict.fromkeys(item_ids))
        to_delete = set(item_ids)
        initial_len = len(self.items)
        self.items = [item for item in self.items if item.get("id") not in to_delete]
        for cat, worn in list(self.worn_slots.items()):
            if worn and worn.get("id") in to_delete:
                self.worn_slots[cat] = None
        deleted_count = initial_len - len(self.items)
        if deleted_count > 0:
            self.save()
        return deleted_count

    def save_uploaded_garment(
        self,
        name: str,
        category: str,
        tags: List[str],
        description: str,
        file_bytes: bytes,
        original_filename: str
    ) -> Dict[str, Any]:
        """保存上传的服装图片并持久化落盘"""
        from src.services.image_assets import checked_image
        file_bytes = checked_image(file_bytes, original_filename)
        self.assets_dir.mkdir(parents=True, exist_ok=True)
        ext = ".png"
        clean_ext = ext if ext in [".jpg", ".jpeg", ".png", ".webp"] else ".jpg"
        unique_token = uuid.uuid4().hex[:8]
        filename = f"garment_{int(time.time())}_{unique_token}{clean_ext}"
        target_path = self.assets_dir / filename

        with open(target_path, "wb") as f:
            f.write(file_bytes)

        item_id = f"item_{int(time.time())}_{unique_token}"
        new_item = {
            "id": item_id,
            "name": name.strip() or "私享高定新单品",
            "category": category if category in STANDARD_CATEGORIES else "上衣",
            "image_url": f"/wardrobe_assets/{filename}",
            "tags": tags or ["新入", "私服"],
            "description": description.strip() or "2026 私服数字衣橱新导入单品",
            "created_at": int(time.time())
        }
        try:
            self.add_item(new_item)
        except Exception:
            target_path.unlink(missing_ok=True)
            raise
        return new_item

    def save_custom_suit(self, suit_name: str, description: str = "") -> Dict[str, Any]:
        """将当前正在穿着的单品组合保存为一个新的自定义套装"""
        worn = self.get_worn_items()
        if not worn:
            return {"success": False, "error": "当前未穿着任何衣服，无法保存为套装"}

        piece_ids = [item.get("id") for item in worn.values() if item]
        piece_names = [item.get("name") for item in worn.values() if item]
        # 挑选首个单品的图片作为套装封面
        first_img = list(worn.values())[0].get("image_url", "")

        suit_id = f"suit_{int(time.time())}_{uuid.uuid4().hex[:6]}"
        suit_item = {
            "id": suit_id,
            "name": suit_name.strip() or f"自定义精选套装 · {len(piece_ids)}件套",
            "category": "套装",
            "image_url": first_img,
            "pieces": piece_ids,
            "tags": ["自定义套装", f"{len(piece_ids)}件套"],
            "description": description.strip() or f"包含单品: {', '.join(piece_names)}",
            "created_at": int(time.time())
        }
        self.add_item(suit_item)
        return {"success": True, "suit": suit_item}

    def wear_suit(self, suit_id: str) -> Dict[str, Any]:
        """一键穿上整个套装中的所有单品"""
        suit = self.get_item_by_id(suit_id)
        if not suit or suit.get("category") != "套装":
            return {"success": False, "error": "套装不存在"}

        piece_ids = suit.get("pieces", [])
        self.clear_worn()
        self.worn_slots["套装"] = suit

        for pid in piece_ids:
            piece = self.get_item_by_id(pid)
            if piece:
                cat = piece.get("category", "上衣")
                self.worn_slots[cat] = piece

        return {
            "success": True,
            "suit": suit,
            "worn_slots": self.get_worn_items()
        }

    def toggle_wear(self, item_id: str) -> Dict[str, Any]:
        """
        穿戴或脱下衣服
        返回更新后的槽位状态
        """
        item = self.get_item_by_id(item_id)
        if not item:
            return {"success": False, "error": "衣服不存在", "worn_slots": self.get_worn_items()}

        category = item.get("category", "上衣")

        # 套装单品支持一键整套穿戴/脱下
        if category == "套装":
            if self.is_worn(item_id):
                self.clear_worn()
                return {"success": True, "action": "take_off", "item": item, "worn_slots": self.get_worn_items()}
            else:
                return self.wear_suit(item_id)

        current_worn = self.worn_slots.get(category)

        # 互相排斥逻辑：穿了连衣裙，上衣和下装自动脱下；反之亦然
        if current_worn and current_worn.get("id") == item_id:
            # 已经在穿，点击则脱下
            self.worn_slots[category] = None
            action = "take_off"
        else:
            # 穿上新衣服
            if category == "连衣裙":
                self.worn_slots["上衣"] = None
                self.worn_slots["下装"] = None
                self.worn_slots["套装"] = None
            elif category in ["上衣", "下装"]:
                self.worn_slots["连衣裙"] = None
                self.worn_slots["套装"] = None

            self.worn_slots[category] = item
            action = "put_on"

        return {
            "success": True,
            "action": action,
            "item": item,
            "worn_slots": self.get_worn_items()
        }

    def clear_worn(self) -> None:
        """脱下所有衣服"""
        for cat in self.worn_slots:
            self.worn_slots[cat] = None

    def get_worn_items(self) -> Dict[str, Any]:
        """获取当前已穿戴的所有单品信息清单"""
        return {cat: item for cat, item in self.worn_slots.items() if item is not None}

    def is_worn(self, item_id: str) -> bool:
        """检查特定衣服是否正在穿戴"""
        for worn in self.worn_slots.values():
            if worn and worn.get("id") == item_id:
                return True
        return False

    def get_categories(self) -> List[str]:
        """获取所有可用分类"""
        return STANDARD_CATEGORIES
