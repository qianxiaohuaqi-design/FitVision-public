"""
FitVision 2.0 - 时尚造型顾问服务 (Stylist Service)
职责：
1. 分析镜头中当前试穿的单品与身形色彩搭配；
2. 基于衣橱单品生成明日/场合穿搭推荐；
3. 输出结构化、饱满、排版优美的造型建议卡，彻底告别空旷留白与微小字体。
"""

import random
from typing import Dict, List, Any, Optional

class StylistService:
    def __init__(self):
        self.color_palettes = {
            "法式优雅": ["燕麦白", "暖羊绒驼", "纯黑", "浅杏色"],
            "都市极简": ["炭黑", "铅灰", "米白", "藏青"],
            "春日灵动": ["薄荷绿", "浅樱粉", "奶油黄", "天空蓝"],
            "复古摩登": ["焦糖棕", "复古墨绿", "深酒红", "哑光金"]
        }

    def analyze_worn_outfit(self, worn_items: Dict[str, Any]) -> Dict[str, Any]:
        """
        分析当前已穿服装的色彩与身形比例
        """
        if not worn_items:
            return {
                "title": "当前试衣镜处于初始状态",
                "score": "85",
                "summary": "您尚未在试衣镜中穿上单品。从右侧买手衣架挑选一件心仪的连衣裙或外套试试吧！",
                "silhouette_advice": "建议先选定一件视觉主导单品（如大衣或连衣裙），再搭配简约配饰确定身形轮廓。",
                "color_harmony": "基础自然基调，适合任意低饱和度法式色系扩展。",
                "occasion_tags": ["日常起居", "探店闲逛", "随性试穿"]
            }

        names = [item.get("name", "未命名") for item in worn_items.values() if item]
        categories = list(worn_items.keys())

        # 逻辑判断
        has_dress = "连衣裙" in categories or "套装" in categories
        has_coat = "外套" in categories
        has_acc = "饰品" in categories

        if has_dress and has_coat:
            proportion = "经典内搭裙装外搭利落外套，视觉纵深感强，极佳优化上下身比例。"
            occasion = ["商务晚宴", "高档画廊", "都市轻熟通勤"]
            score = "96"
        elif has_dress:
            proportion = "一件式一体廓形，垂直拉长身形线条，优雅得体。"
            occasion = ["周末约会", "下午茶", "度假漫步"]
            score = "92"
        else:
            proportion = f"当前由 {len(categories)} 件单品搭配，叠穿层次丰富，整体轮廓松弛有度。"
            occasion = ["日常通勤", "创意街拍", "周末出行"]
            score = "89"

        return {
            "title": f"今日主打造型 · {' + '.join(names[:2])}",
            "score": score,
            "summary": f"当前装扮包含 {len(worn_items)} 件单品（{', '.join(names)}）。整体色彩克制优雅，尽显 Editorial Cashmere 高级审美韵律。",
            "silhouette_advice": proportion,
            "color_harmony": "以天然面料质感为核心，低饱和自然过渡，凸显面部气色与身形轻盈感。",
            "occasion_tags": occasion
        }

    def get_daily_recommendation(self, wardrobe_items: List[Dict[str, Any]]) -> Dict[str, Any]:
        """
        从衣橱库中精选一套推荐搭配组合
        """
        if not wardrobe_items:
            return {
                "theme": "极简买手精选",
                "items": [],
                "advice": "衣橱中暂无单品，请先点击「导入单品」丰富您的私人数字衣橱。"
            }

        # 挑出 1~2 件单品组合
        picked = random.sample(wardrobe_items, min(2, len(wardrobe_items)))
        picked_names = [it.get("name", "单品") for it in picked]

        palette_name, colors = random.choice(list(self.color_palettes.items()))

        return {
            "theme": f"{palette_name} · 灵感漫步",
            "recommended_items": picked,
            "colors": colors,
            "styling_tip": f"推荐选用 {picked_names[0]} 作为主体，配色呼应 {colors[0]} 与 {colors[1]}，营造从容高级的买手店质感。"
        }
