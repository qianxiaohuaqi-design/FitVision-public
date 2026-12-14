"""
FitVision 2.0 - AI 造型师角色人设与记忆服务 (Character Persona Service)
职责：
1. 提供默认穿搭伙伴；
2. 维护顾问性格特征、系统开场白与高定审美 System Prompt；
3. 支持动态切换与上下文参数绑定。
"""

import json
from pathlib import Path
from typing import Dict, List, Any, Optional

PRESET_CHARACTERS = [
    {
        "id": "char_nova",
        "name": "穿搭伙伴",
        "avatar_icon": "💃",
        "title": "穿搭建议",
        "tagline": "根据已选单品提供搭配建议。",
        "personality": "简洁、礼貌。",
        "first_mes": "你好，今天想为哪件衣服找搭配？",
        "system_prompt": "你是穿搭助手。根据用户主动提供的衣物信息、场合和偏好，用简短的中文给出搭配建议。信息不足时先询问。",
        "badge_color": "text-rose-600 bg-rose-50 border-rose-200"
    }
]

class CharacterService:
    def __init__(self):
        self.characters: List[Dict[str, Any]] = PRESET_CHARACTERS
        self.active_character_id: str = "char_nova"

    def list_characters(self) -> List[Dict[str, Any]]:
        """获取所有可用顾问人设列表"""
        return self.characters

    def get_active_character(self) -> Dict[str, Any]:
        """获取当前激活的顾问卡片"""
        for char in self.characters:
            if char["id"] == self.active_character_id:
                return char
        return self.characters[0]

    def set_active_character(self, char_id: str) -> Optional[Dict[str, Any]]:
        """切换当前顾问"""
        for char in self.characters:
            if char["id"] == char_id:
                self.active_character_id = char_id
                return char
        return None

    def build_system_prompt(self, worn_items: Dict[str, Any]) -> str:
        """结合当前人设与身上穿戴槽位，构建上下文感知 System Prompt"""
        char = self.get_active_character()
        base_prompt = char.get("system_prompt", "")

        worn_desc = []
        for cat, item in worn_items.items():
            if item:
                worn_desc.append(f"{cat}: {item.get('name')} (标签: {', '.join(item.get('tags', []))})")

        outfit_context = "【用户当前试衣镜穿搭状态】:\n" + ("\n".join(worn_desc) if worn_desc else "用户当前处于初始便装，尚未穿上任何试衣单品。")

        full_prompt = (
            f"{base_prompt}\n\n"
            f"{outfit_context}\n\n"
            "【回复要求】: 请始终保持你的人设口吻，直接根据用户提问与当前穿戴进行针对性专业解答，字数控制在 120-200 字，排版使用优雅段落与要点。"
        )
        return full_prompt
