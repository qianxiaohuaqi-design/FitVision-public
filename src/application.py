"""Application composition supporting isolated per-user workspaces in multi-user mode."""
import base64
import colorsys
import io
import shutil
import threading
from pathlib import Path
from PIL import Image
from src.environment import read_env
from src.services.wardrobe_service import WardrobeService
from src.services.wardrobe_catalog import WardrobeCatalog
from src.services.character_workspace import CharacterWorkspace
from src.services.companion_service import CompanionService
from src.services.memory_service import MemoryService, extract_with_configured_model
from src.services.settings_service import SettingsService
from src.services.realtime_workspace import RealtimeWorkspace
from src.services.photo_tryon_service import PhotoTryOnService
from src.services.diary_service import DiaryService
from src.services.external_call_gate import ExternalCallGate
from src.services.local_vault import LocalVault
from src.services.provider_service import ProviderService

ENV_MIGRATED_KEYS = (
    "LLM_API_KEY", "LLM_API_BASE", "LLM_MODEL",
    "VIDU_API_KEY", "VIDU_HOST", "DECART_API_KEY",
    "DASHSCOPE_API_KEY", "KLING_ACCESS_KEY", "KLING_SECRET_KEY",
    "CUSTOM_IMAGE_API_KEY", "CUSTOM_IMAGE_API_BASE", "CUSTOM_IMAGE_MODEL", "CUSTOM_IMAGE_PROTOCOL",
    "DEFAULT_PHOTO_PROVIDER", "DEFAULT_TRIAL_DURATION", "DEFAULT_MIRRORED",
)


class UserWorkspace:
    """Isolated wardrobe, AI companions, settings, and sessions belonging to one user (or single-user root)."""

    def __init__(self, root: Path, *, external_enabled: bool = False, wardrobe=None, settings_path=None,
                 provider=None, vault_view=None, strict_isolated: bool = False, public: bool = False,
                 model_gate=None, vidu_gate=None):
        self.root = root.resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.external_enabled = external_enabled
        self.vault = vault_view
        self.model_calls = ExternalCallGate(on_attempt=vault_view.record if vault_view else None, parent=model_gate)
        self.wardrobe = wardrobe or WardrobeService(self.root / "wardrobe.json", self.root / "wardrobe_assets")
        self.catalog = WardrobeCatalog(self.wardrobe, max_items=200 if public else None)
        self.characters = CharacterWorkspace(self.root / "private")
        effective_provider = provider
        if strict_isolated and vault_view is not None and effective_provider is None:
            effective_provider = ProviderService(isolated_env=vault_view.values())
        self.settings = SettingsService(
            settings_path or (self.root / ".env"),
            external_enabled,
            effective_provider,
            model_limits=self.model_calls.policy(),
            vault=vault_view,
            strict_isolated=strict_isolated,
            public=public,
        )
        self.companion = CompanionService(
            self.characters,
            external_enabled=external_enabled,
            llm_factory=self.settings.model_client,
            outfit_provider=self.outfit_context,
            outfit_images_provider=self.outfit_images,
            call_gate=self.model_calls,
        )
        self.memory = MemoryService(
            self.characters,
            extract_with_configured_model if external_enabled else None,
            external_enabled=external_enabled,
            scope_provider=self.settings.get,
            call_gate=self.model_calls,
            model_factory=self.settings.model_client if vault_view else None,
        )
        self.companion.memory_service = self.memory
        self.realtime = RealtimeWorkspace(self.root, self.catalog, self.settings, external_enabled, creation_gate=vidu_gate)
        self.photo_tryon = PhotoTryOnService(self.root, self.catalog, self.settings, external_enabled)
        self.diary = DiaryService(
            self.characters,
            external_enabled,
            llm_factory=self.settings.model_client,
            call_gate=self.model_calls,
        )

    @staticmethod
    def _visual_summary(raw: bytes) -> str:
        """Extract truthful local dominant color/tone cues from garment pixels (zero cloud calls)."""
        try:
            with Image.open(io.BytesIO(raw)) as src:
                w, h = src.size
                rgba = src.convert("RGBA")
                rgba.thumbnail((72, 72))
                pixels = list(rgba.get_flattened_data() if hasattr(rgba, "get_flattened_data") else rgba.getdata())
            fg = [(r, g, b) for r, g, b, a in pixels if a >= 64 and not (r > 240 and g > 240 and b > 240)]
            if not fg:
                fg = [(r, g, b) for r, g, b, a in pixels if a >= 64]
            if not fg:
                return ""
            buckets = {}
            for r, g, b in fg:
                h_val, s_val, v_val = colorsys.rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)
                if v_val < 0.22:
                    label = "黑色"
                elif s_val < 0.14:
                    label = "白色/米白" if v_val > 0.78 else "浅灰" if v_val > 0.52 else "深灰"
                else:
                    deg = h_val * 360.0
                    if deg < 18 or deg >= 342:
                        label = "酒红/暗红" if v_val < 0.55 else ("粉色" if s_val < 0.45 else "红色")
                    elif deg < 42:
                        label = "棕色/驼色" if v_val < 0.65 else ("米杏/卡其" if s_val < 0.45 else "橙色")
                    elif deg < 68:
                        label = "橄榄/军绿" if v_val < 0.52 else ("浅黄/奶油黄" if s_val < 0.45 else "黄色")
                    elif deg < 165:
                        label = "墨绿" if v_val < 0.48 else "绿色"
                    elif deg < 205:
                        label = "青蓝/雾霾蓝"
                    elif deg < 252:
                        label = "藏青/深蓝" if v_val < 0.48 else ("浅蓝" if s_val < 0.45 else "蓝色")
                    elif deg < 298:
                        label = "紫色/香芋紫"
                    else:
                        label = "玫红/粉紫"
                buckets[label] = buckets.get(label, 0) + 1
            top = [k for k, _ in sorted(buckets.items(), key=lambda kv: -kv[1])[:2]]
            tone = "偏浅" if (sum(r + g + b for r, g, b in fg) / (3 * len(fg))) > 150 else "偏深"
            return f"主色调约{'/'.join(top)}（整体{tone}，图幅{w}×{h}）"
        except Exception:
            return ""

    def outfit_context(self, state=None):
        from src.services.wardrobe_models import category, piece_ids
        if state is None:
            state = self.catalog.snapshot()
        ids = set(piece_ids(state["meta"]["draft"]["slots"]))
        return {
            "selection_kind": "local_draft",
            "items": [
                {"name": str(item.get("name", ""))[:120], "category": category(item.get("category"))}
                for item in state["items"] if item["id"] in ids
            ],
        }

    def outfit_images(self, state=None):
        from src.services.wardrobe_models import category, piece_ids
        if state is None:
            state = self.catalog.snapshot()
        ids = piece_ids(state["meta"]["draft"]["slots"])[:3]
        images = []
        for item_id in ids:
            item = next((x for x in state["items"] if x["id"] == item_id), None)
            if not item:
                continue
            try:
                raw = self.catalog.image_bytes(item_id)
                summary = self._visual_summary(raw)
                with Image.open(io.BytesIO(raw)) as src:
                    rgb = Image.new("RGB", src.size, (255, 255, 255))
                    rgba = src.convert("RGBA")
                    rgb.paste(rgba, mask=rgba.split()[3])
                    rgb.thumbnail((512, 512))
                    out = io.BytesIO()
                    rgb.save(out, format="JPEG", quality=82)
                    uri = "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode("ascii")
                images.append({
                    "id": item_id,
                    "name": str(item.get("name", ""))[:120],
                    "category": category(item.get("category")),
                    "tags": [str(t) for t in item.get("tags", []) if isinstance(t, str) and t.strip()][:8],
                    "description": str(item.get("description", "") or "").strip()[:200],
                    "visual_summary": summary,
                    "data_uri": uri,
                })
            except Exception:
                continue
        return images


class Application:
    def __init__(self, data_root: Path, *, external_enabled: bool = False, wardrobe=None, settings_path=None,
                 provider=None, local_vault=False, public_origin="", public_key=None):
        self.root = data_root.resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.external_enabled = external_enabled
        self.public_origin = public_origin
        self.hosted = None
        self.public_model_calls = ExternalCallGate(max_concurrent=8, max_requests=60) if public_origin else None
        self.public_vidu_creation = ExternalCallGate(max_concurrent=4, max_requests=24) if public_origin else None
        self.public_vidu_controls = ExternalCallGate(max_concurrent=12, max_requests=36) if public_origin else None
        self.settings_path = settings_path or (self.root / ".env")
        if public_origin:
            from src.services.public_vault import PublicVault
            self.vault = PublicVault(self.root / "public_accounts.sqlite3", public_key)
        else:
            self.vault = LocalVault(self.root / "local_account.sqlite3") if local_vault else None
        self._ws_lock = threading.RLock()
        self._workspaces: dict[str, UserWorkspace] = {}
        self.default_workspace = None
        if self.vault is None:
            self.default_workspace = UserWorkspace(
                self.root,
                external_enabled=external_enabled,
                wardrobe=wardrobe,
                settings_path=self.settings_path,
                provider=provider,
                vault_view=None,
                strict_isolated=False,
            )
        elif not self.public_origin:
            self._migrate_legacy_owner_workspace()

    def _migrate_legacy_owner_workspace(self) -> None:
        """Move pre-multiuser root data/ and .env keys into the original owner's isolated workspace once."""
        if self.vault is None:
            return
        legacy_uid = self.vault.legacy_owner_id()
        if not legacy_uid:
            return
        target_root = self.root / "users" / legacy_uid
        if self.vault.meta(f"workspace_migrated_{legacy_uid}") != "1":
            target_root.mkdir(parents=True, exist_ok=True)
            for name in (
                "wardrobe.json",
                "wardrobe_meta.json",
                ".wardrobe_transaction.json",
                "wardrobe_assets",
                "private",
                "realtime_sessions.sqlite3",
                "realtime_sessions.sqlite3-wal",
                "realtime_sessions.sqlite3-shm",
                "photo_tryon_jobs.sqlite3",
                "photo_tryon_results",
            ):
                src = self.root / name
                dst = target_root / name
                if not src.exists():
                    continue
                if dst.exists():
                    # Preserve non-empty root directory if dst was just created empty (e.g. empty wardrobe_assets)
                    if src.is_dir() and dst.is_dir() and not any(dst.iterdir()):
                        dst.rmdir()
                    else:
                        continue
                shutil.move(str(src), str(dst))
            self.vault.set_meta(f"workspace_migrated_{legacy_uid}", "1")

        if self.vault.meta(f"env_migrated_{legacy_uid}") != "1":
            if self.settings_path and Path(self.settings_path).exists():
                env_vals = read_env(Path(self.settings_path))
                existing = self.vault.values_for_user(legacy_uid)
                seed = {
                    k: str(env_vals[k]).strip()
                    for k in ENV_MIGRATED_KEYS
                    if isinstance(env_vals.get(k), str)
                    and env_vals[k].strip()
                    and k not in existing
                }
                if seed:
                    self.vault.save_for_user(legacy_uid, seed, record_activity=False)
            self.vault.set_meta(f"env_migrated_{legacy_uid}", "1")

    def workspace_for(self, user_id: str) -> UserWorkspace:
        if self.vault is None:
            return self.default_workspace
        with self._ws_lock:
            ws = self._workspaces.get(user_id)
            if ws is not None:
                return ws
            view = self.hosted.view(self.vault, user_id) if self.hosted else self.vault.user_view(user_id)
            ws = UserWorkspace(
                self.root / "users" / user_id,
                external_enabled=self.external_enabled,
                settings_path=self.settings_path,
                vault_view=view,
                strict_isolated=True,
                public=bool(self.public_origin),
                model_gate=self.public_model_calls,
                vidu_gate=self.public_vidu_creation,
            )
            self._workspaces[user_id] = ws
            return ws

    def __getattr__(self, name: str):
        if self.default_workspace is not None:
            return getattr(self.default_workspace, name)
        raise AttributeError(name)
