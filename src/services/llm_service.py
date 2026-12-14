"""
FitVision 2.0 - 真实大模型穿搭对话与流式推演服务 (LLM Service)
职责：
1. 兼容 OpenAI / DeepSeek / Claude / Qwen / 本地 Ollama 等标准端点；
2. 支持异步流式响应 (AsyncGenerator) 与思维链 (Reasoning Delta) 提取；
3. 未配置 API Key 时平滑回退至高质量本地穿搭算法 (Local Fallback)，杜绝报错崩溃。
"""

import os
import re
import asyncio
import logging
from typing import Dict, List, Any, AsyncGenerator, Optional
from src.api.contracts import ApiError

try:
    import openai as _openai
except ImportError:
    _openai = None

logger = logging.getLogger("fitvision.llm")

_VISION_MODEL_RE = re.compile(
    r"^deepseek-(?:flash|v4-flash(?:-vision-exp)?)$|"
    r"(?:^|[-_/.])(?:vl|vision|omni)(?:$|[-_/.0-9])|"
    r"gpt-4o|gpt-4\.1|gpt-5|o4-mini|gemini|claude-3|claude-4|"
    r"qwen3\.5|kimi-k2\.5|glm-4v|glm-4\.5v|step-1v",
    re.IGNORECASE,
)
_DEEPSEEK_THINKING_MODELS = {"deepseek-flash", "deepseek-v4-pro", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"}


def supports_vision_model(model: str) -> bool:
    """Return True when the configured chat model accepts OpenAI-style image_url content parts."""
    name = (model or "").strip()
    if not name:
        return False
    return bool(_VISION_MODEL_RE.search(name))

class LLMService:
    def __init__(self, *, api_key=None, base_url=None, model=None, strict_isolated: bool = False):
        self.strict_isolated = strict_isolated
        self.on_request = None
        if strict_isolated:
            self.api_key = str(api_key or "").strip()
            self.base_url = str(base_url or "https://api.deepseek.com/v1").strip()
            self.model = str(model or "deepseek-chat").strip()
        else:
            self.api_key = (str(api_key).strip() if api_key is not None else os.getenv("LLM_API_KEY", "").strip())
            self.base_url = (str(base_url).strip() if base_url is not None else os.getenv("LLM_API_BASE", "https://api.deepseek.com/v1").strip())
            self.model = (str(model).strip() if model is not None else os.getenv("LLM_MODEL", "deepseek-chat").strip())

    def update_config(self, api_key: str, base_url: str, model: str):
        """动态更新配置"""
        self.api_key = api_key.strip()
        self.base_url = base_url.strip()
        self.model = model.strip()

    async def stream_chat(
        self,
        messages: List[Dict[str, str]],
        system_prompt: str = "",
        worn_items: Dict[str, Any] = None,
        allow_external: bool = True,
        max_output_tokens: int = 1536,
        outfit_images: Optional[List[Dict[str, str]]] = None,
        screen_frame: Optional[Dict[str, str]] = None,
    ) -> AsyncGenerator[Dict[str, str], None]:
        """
        流式对话生成器
        Yields: {"type": "content"|"reasoning", "delta": str}
        """
        if self.strict_isolated:
            effective_key = self.api_key if allow_external else ""
            effective_url = self.base_url or "https://api.deepseek.com/v1"
            effective_model = self.model or "deepseek-chat"
        else:
            effective_key = (self.api_key or os.getenv("LLM_API_KEY", "").strip()) if allow_external else ""
            effective_url = self.base_url or os.getenv("LLM_API_BASE", "https://api.deepseek.com/v1").strip()
            effective_model = self.model or os.getenv("LLM_MODEL", "deepseek-chat").strip()

        # 1. 如果没有配置 API Key，启动本地高质量穿搭智能引擎 (Fallback)
        if not effective_key:
            last_user_msg = messages[-1]["content"] if messages else "你好"
            worn = worn_items or {}
            item_names = [it.get("name") for it in worn.values() if it]
            item_str = "、".join(item_names) if item_names else "基础初始状态"

            simulated_reply = (
                f"【Atelier 本地造型顾问】：我已感知到你当前选择的搭配为 [{item_str}]。\n\n"
                f"针对你的提问「{last_user_msg}」，我有以下两点造型建议：\n"
                "1. **视觉重心聚焦**：若穿着剪裁利落的单品，建议通过微量配饰（如细链、小方包）点亮整体，避免大面积色块沉闷；\n"
                "2. **明暗与层次平衡**：内搭与外搭可采用同色系微阶梯差（Tone-on-tone），拉长纵向身形比例。\n\n"
                "💡 提示：如需解锁千亿级多轮深度时尚对谈，请前往「⚙️ 引擎设置」填入 DeepSeek 或 OpenAI 密钥。"
            )

            # 模拟流式打字效果
            words = list(simulated_reply)
            buffer = ""
            for char in words:
                buffer += char
                yield {"type": "content", "delta": buffer}
                await asyncio.sleep(0.012)
            return

        # 2. 调用外部真实 LLM API (OpenAI 协议)
        client = None
        try:
            if _openai is None:
                import openai as openai_mod
            else:
                openai_mod = _openai
            client = openai_mod.AsyncOpenAI(api_key=effective_key, base_url=effective_url.rstrip("/"), timeout=90.0, max_retries=0)

            formatted_messages = []
            if system_prompt:
                formatted_messages.append({"role": "system", "content": system_prompt})
            for m in messages:
                formatted_messages.append({"role": m["role"], "content": m["content"]})

            # Attach live mirror screen frame and garment reference images when using a vision-capable model.
            if (screen_frame or outfit_images) and supports_vision_model(effective_model):
                for idx in range(len(formatted_messages) - 1, -1, -1):
                    if formatted_messages[idx]["role"] == "user" and isinstance(formatted_messages[idx]["content"], str):
                        parts: List[Dict[str, Any]] = [{"type": "text", "text": formatted_messages[idx]["content"]}]
                        if screen_frame:
                            uri = screen_frame.get("data_uri") or ""
                            if uri.startswith("data:image/"):
                                label = (
                                    "[当前实时试衣画面（用户上身试穿效果）]"
                                    if screen_frame.get("source") == "tryon"
                                    else "[当前摄像头实时镜面画面]"
                                )
                                parts.append({"type": "text", "text": label})
                                parts.append({"type": "image_url", "image_url": {"url": uri}})
                        for img in (outfit_images or [])[:3]:
                            uri = img.get("data_uri") or ""
                            if uri.startswith("data:image/"):
                                label = f"[当前所选服装参考图：{img.get('name', '服装')}（{img.get('category', '')}）]"
                                parts.append({"type": "text", "text": label})
                                parts.append({"type": "image_url", "image_url": {"url": uri}})
                        if len(parts) > 1:
                            formatted_messages[idx] = {"role": "user", "content": parts}
                        break

            model_options = {}
            if (effective_url.rstrip("/") in {"https://api.deepseek.com", "https://api.deepseek.com/v1"}
                    and effective_model.lower() in _DEEPSEEK_THINKING_MODELS):
                model_options["extra_body"] = ({"thinking": {"type": "disabled"}} if screen_frame
                                                else {"reasoning_effort": "low"})
            if self.on_request:
                self.on_request()
            response = await client.chat.completions.create(
                model=effective_model,
                messages=formatted_messages,
                stream=True,
                max_tokens=max_output_tokens,
                **model_options,
            )

            full_content = ""
            full_reasoning = ""
            finish_reason = None

            async for chunk in response:
                if not chunk.choices:
                    continue
                choice = chunk.choices[0]
                delta = choice.delta
                finish_reason = getattr(choice, "finish_reason", None) or finish_reason

                # 提取思考过程 (DeepSeek-R1 / o1 / o3)
                reasoning = getattr(delta, "reasoning_content", None) or getattr(delta, "reasoning", None)
                if reasoning:
                    full_reasoning += reasoning
                    yield {"type": "reasoning", "delta": full_reasoning}

                content = getattr(delta, "content", None)
                if content:
                    full_content += content
                    yield {"type": "content", "delta": full_content}

            if finish_reason == "length" or not full_content.strip():
                message = ("已达到模型回复长度上限，点评未完成。" if finish_reason == "length"
                           else "模型未返回可显示的点评。")
                yield {"type": "error", "delta": message, "message": message}

        except ApiError as exc:
            yield {"type":"error", "delta":exc.message, "message":exc.message, "code":exc.code}
        except Exception:
            logger.error("LLM API 调用失败；错误详情不发送到页面")
            yield {"type": "error", "delta": "⚠️ 造型顾问连接失败，请检查配置或稍后重试；本次未生成回复。"}
        finally:
            if client is not None:
                await client.close()
