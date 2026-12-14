"""A separately authorised model call may only create an editable, unconfirmed diary draft."""
import asyncio
from datetime import date as calendar_date
from src.api.contracts import ApiError
from src.services.llm_service import LLMService
from src.services.wardrobe_models import nonempty
from src.services.external_call_gate import ExternalCallGate


class DiaryService:
    def __init__(self, workspace, external_enabled=False, llm_factory=LLMService, call_gate=None):
        self.workspace, self.external_enabled, self.llm_factory = workspace, external_enabled, llm_factory
        self.call_gate = call_gate or ExternalCallGate()

    async def generate(self, role_id, title, date, notes, approved=False, include_memory=False):
        if not self.external_enabled or approved is not True:
            raise ApiError(403, "DIARY_TRANSFER_NOT_AUTHORIZED", "日记生成需要独立的模型传输与费用授权")
        title = nonempty(title, "日记标题", 120)
        try:
            calendar_date.fromisoformat(date)
        except (ValueError, TypeError):
            raise ApiError(422, "INVALID_DIARY", "日记日期无效；未请求模型") from None
        notes = nonempty(notes, "本次日记素材", 6000)
        files = self.workspace.files(role_id)
        llm = self.llm_factory()
        if not llm.api_key:
            raise ApiError(409, "LLM_NOT_CONFIGURED", "日记模型尚未配置")
        prompt = (files["SOUL"]["content"] + "\n根据用户本次提供的素材写一篇简短角色日记草稿。"
                  "明确这是角色创作，不推断未知事实，不生成高风险敏感资料。不会自动写入长期记忆。")
        if include_memory:
            prompt += "\n用户本次许可参与创作的已保存记忆：\n" + files["MEMORY"]["content"]
        content = ""
        with self.call_gate.acquire():
            try:
                async with asyncio.timeout(40):
                    async for event in llm.stream_chat([{"role": "user", "content": notes}], prompt,
                                                       allow_external=True, max_output_tokens=700):
                        if event["type"] == "error":
                            raise ValueError("model failure")
                        if event["type"] == "content":
                            content = event["delta"]
            except Exception:
                raise ApiError(503, "DIARY_GENERATION_FAILED", "日记生成未完成，未保存草稿，也未自动重试") from None
            if not content.strip():
                raise ApiError(503, "DIARY_EMPTY_RESULT", "模型未返回草稿内容")
            return self.workspace.save_diary(role_id, title, content, date, confirmed=False, source="model_draft")
