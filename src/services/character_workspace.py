"""Role-isolated SOUL, versioned MEMORY and diary storage outside all static mounts."""
import base64
import copy
import io
import hashlib
import re
import time
import uuid
from datetime import date as calendar_date
from pathlib import Path
from src.api.contracts import ApiError
from src.services.character_service import PRESET_CHARACTERS
from src.services.local_store import JsonGroup
from src.services.wardrobe_models import nonempty, check_revision


RETIRED_PRESETS = {"char_iris", "char_vivienne"}


def fingerprint(value):
    return hashlib.sha256(" ".join(value.casefold().split()).encode()).hexdigest()


def memory_marks(text):
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    return {fingerprint(value) for line in lines
            for value in (line, re.sub(r"^[-*+]\s+", "", line))}


def safe_memory(value):
    if not isinstance(value, str) or len(value) > 30000:
        raise ApiError(422, "INVALID_MEMORY", "记忆文本无效或超过 30000 字")
    sensitive = [r"(?i)(api[_ -]?key|password|密码|银行卡|身份证|病历|诊断|私密照片)",
                 r"\b(?:sk-|ek_)[A-Za-z0-9_-]{12,}", r"\b\d{16,19}\b",
                 r"\b\d{17}[0-9Xx]\b", r"-----BEGIN .*PRIVATE KEY-----"]
    if any(re.search(pattern, value) for pattern in sensitive):
        raise ApiError(422, "SENSITIVE_MEMORY_REJECTED", "记忆中包含不允许保存的高风险字段，请移除后重试")
    return value.strip()


class CharacterWorkspace:
    def __init__(self, root: Path):
        self.root = root.resolve()
        self.presets = {p["id"]: p for p in PRESET_CHARACTERS}
        defaults = [{"id": p["id"], "name": p["name"], "title": p["title"],
                     "avatar_icon": p["avatar_icon"], "preset": True, "revision": 1}
                    for p in PRESET_CHARACTERS]
        self.index = JsonGroup(self.root, {"roles": ("characters.json", defaults)}, ".characters_transaction.json")

    def roles(self):
        return [role for role in self.index.snapshot()["roles"] if role["id"] not in RETIRED_PRESETS]

    def role(self, role_id):
        if not isinstance(role_id, str) or not re.fullmatch(r"char_[a-z0-9]{3,40}", role_id):
            raise ApiError(404, "ROLE_NOT_FOUND", "角色不存在")
        role = next((r for r in self.roles() if r["id"] == role_id), None)
        if role is None:
            raise ApiError(404, "ROLE_NOT_FOUND", "角色不存在")
        return role

    def create_role(self, name, title="", copy_from=None):
        name = nonempty(name, "角色名称", 80)
        if not isinstance(title, str) or len(title) > 200:
            raise ApiError(422, "INVALID_ROLE_TITLE", "角色简介无效")
        source = self.files(copy_from) if copy_from else None
        role = {"id": "char_" + uuid.uuid4().hex, "name": name, "title": title,
                "avatar_icon": "✦", "preset": False, "revision": 1}
        self.index.transact(lambda state: state["roles"].append(role) or role)
        if source:
            self.save_file(role["id"], "SOUL", source["SOUL"]["content"], 1)
        return role

    def update_role(self, role_id, name, title, expected_revision):
        self.role(role_id)
        name = nonempty(name, "角色名称", 80)
        if not isinstance(title, str) or len(title) > 200:
            raise ApiError(422, "INVALID_ROLE_TITLE", "角色简介无效")
        def change(state):
            role = next((r for r in state["roles"] if r["id"] == role_id), None)
            if role is None:
                raise ApiError(404, "ROLE_NOT_FOUND", "角色不存在")
            check_revision(role, expected_revision)
            role.update(name=name, title=title, revision=role["revision"]+1)
            return role
        return self.index.transact(change)

    def delete_role(self, role_id, expected_revision):
        role = self.role(role_id)
        if role["preset"]:
            raise ApiError(409, "PRESET_ROLE_REQUIRED", "预设角色保留，可编辑其设定")
        state = self._group(role_id).snapshot()
        if any(c["status"] in {"sending", "streaming"} for c in state["meta"]["conversations"]):
            raise ApiError(409, "ROLE_BUSY", "角色仍在回复，请先停止后再移除")
        def change(state):
            target = next((r for r in state["roles"] if r["id"] == role_id), None)
            if target is None:
                raise ApiError(404, "ROLE_NOT_FOUND", "角色不存在")
            check_revision(target, expected_revision)
            state["roles"] = [r for r in state["roles"] if r["id"] != role_id]
            return {"id": role_id, "removed": True, "private_files_retained": True,
                    "notice": "角色已移出列表，私有历史仍保留；这不是彻底删除"}
        return self.index.transact(change)

    def _group(self, role_id):
        role = self.role(role_id)
        root = self.root / "characters" / role_id
        if root.resolve() != root.absolute():
            raise ApiError(503, "UNSAFE_STORAGE_PATH", "角色目录包含链接，拒绝访问")
        soul = self.presets.get(role_id, {}).get("system_prompt", f"你是 {role['name']}。尊重用户边界，不编造事实记忆。")
        meta = {"revision": 1, "soul_revision": 1, "memory_revision": 1,
                "history": [{"revision": 1, "content": "", "reason": "initial", "at": 0}],
                "soul_history": [], "suppressed": [], "policy": {"enabled": False, "revision": 1},
                "jobs": [], "conversations": [], "diary": []}
        return JsonGroup(root, {"meta": ("profile.json", meta), "soul": ("SOUL.md", soul),
                                "memory": ("MEMORY.md", "")}, ".role_transaction.json")

    def _avatars(self, role_id):
        # Reuse the validated role directory but keep photos out of chat and memory transactions.
        root = self._group(role_id).root
        return JsonGroup(root, {"avatar": ("avatar.json", {"value": None, "revision": 1})},
                         ".avatar_transaction.json")

    def avatar(self, role_id):
        return self._avatars(role_id).snapshot()["avatar"]

    def save_avatar(self, role_id, value, expected_revision):
        group = self._avatars(role_id)
        if value not in {"nova", "iris", "sage", "sky", "lilac", "ink", "rose", "mint"}:
            from src.services.image_assets import checked_rgba
            prefix = "data:image/jpeg;base64,"
            if not value.startswith(prefix) or len(value) > 160000:
                raise ApiError(422, "INVALID_AVATAR", "请选择预设或上传头像图片")
            try:
                raw = base64.b64decode(value[len(prefix):], validate=True)
            except ValueError:
                raise ApiError(422, "INVALID_AVATAR", "头像图片格式错误") from None
            with checked_rgba(raw, "avatar.jpg", "image/jpeg") as pixels:
                if pixels.size != (256, 256):
                    raise ApiError(422, "INVALID_AVATAR", "请重新选择头像图片")
                output = io.BytesIO()
                pixels.convert("RGB").save(output, format="JPEG", quality=92)
                value = prefix + base64.b64encode(output.getvalue()).decode("ascii")

        def update(state):
            check_revision(state["avatar"], expected_revision)
            state["avatar"] = {"value": value, "revision": expected_revision + 1}
            return state["avatar"]
        return group.transact(update)

    def files(self, role_id):
        group = self._group(role_id)
        state = group.snapshot()
        return {"SOUL": {"content": state["soul"], "revision": state["meta"]["soul_revision"]},
                "MEMORY": {"content": state["memory"], "revision": state["meta"]["memory_revision"]},
                "policy": state["meta"]["policy"], "entries": self._entries(state["memory"]),
                "purge_available": False,
                "purge_notice": "本机备份可能保留历史；未提供无法兑现的彻底删除功能"}

    def _entries(self, text):
        return [{"id": fingerprint(line)[:24], "text": line} for line in text.splitlines() if line.strip()]

    def _commit_memory(self, state, content, reason):
        meta = state["meta"]
        before, after = memory_marks(state["memory"]), memory_marks(content)
        meta["suppressed"] = sorted(set(meta["suppressed"]).union(before - after) - after)
        state["memory"] = content
        meta["memory_revision"] += 1
        version = {"revision": meta["memory_revision"], "content": content,
                   "reason": reason, "at": int(time.time())}
        meta["history"].append(version)
        return {"content": content, "revision": version["revision"]}

    def save_file(self, role_id, kind, content, expected_revision, actor="user"):
        if kind not in {"SOUL", "MEMORY"}:
            raise ApiError(404, "FILE_KIND_NOT_FOUND", "仅支持 SOUL 或 MEMORY")
        if actor != "user":
            raise ApiError(403, "USER_EDIT_REQUIRED", "此接口只允许用户主动保存")
        if not isinstance(content, str) or len(content) > 30000:
            raise ApiError(422, "INVALID_ROLE_FILE", "角色文件过长或无效")
        if kind == "MEMORY":
            content = safe_memory(content)
        def change(state):
            key = kind.lower() + "_revision"
            check_revision({"revision": state["meta"][key]}, expected_revision)
            if kind == "MEMORY":
                return self._commit_memory(state, content, "user_edit")
            return self._commit_soul(state, content)
        return self._group(role_id).transact(change)

    def _commit_soul(self, state, content):
        meta = state["meta"]
        meta["soul_history"].append({"revision": meta["soul_revision"], "content": state["soul"]})
        state["soul"] = content
        meta["soul_revision"] += 1
        return {"content": content, "revision": meta["soul_revision"]}

    def apply_reviewed_edits(self, state, changes):
        # Validate every revision before writing either file in the role transaction.
        meta = state["meta"]
        for edit in changes:
            key = edit["kind"].lower()
            if state[key] != edit["before"] or meta[key + "_revision"] != edit["revision"]:
                raise ApiError(409, "PROPOSAL_STALE", "人设或记忆已变化，请让伙伴重新提出建议")
        for edit in changes:
            if edit["kind"] == "SOUL":
                self._commit_soul(state, edit["after"])
            else:
                self._commit_memory(state, safe_memory(edit["after"]), "approved_ai_edit")

    def history(self, role_id):
        return self._group(role_id).snapshot()["meta"]["history"]

    def restore(self, role_id, revision, expected_revision):
        def change(state):
            check_revision({"revision": state["meta"]["memory_revision"]}, expected_revision)
            old = next((v for v in state["meta"]["history"] if v["revision"] == revision), None)
            if old is None:
                raise ApiError(404, "MEMORY_VERSION_NOT_FOUND", "该角色的记忆版本不存在")
            return self._commit_memory(state, old["content"], "restore_as_new")
        return self._group(role_id).transact(change)

    def remove_memory(self, role_id, entry_id, expected_revision, purge=False):
        if purge:
            raise ApiError(409, "PURGE_UNAVAILABLE", "备份保留范围尚不能保证清除；未执行或宣称彻底删除")
        def change(state):
            check_revision({"revision": state["meta"]["memory_revision"]}, expected_revision)
            lines = state["memory"].splitlines()
            matched = [line for line in lines if fingerprint(line)[:24] == entry_id]
            if not matched:
                raise ApiError(404, "MEMORY_ENTRY_NOT_FOUND", "记忆条目不存在")
            result = self._commit_memory(state, "\n".join(x for x in lines if x not in matched), "remove_reversible")
            return result | {"history_retained": True}
        return self._group(role_id).transact(change)

    def set_policy(self, role_id, enabled, expected_revision):
        if not isinstance(enabled, bool):
            raise ApiError(422, "INVALID_POLICY", "策略开关无效")
        def change(state):
            policy = state["meta"]["policy"]
            check_revision(policy, expected_revision)
            policy.update(enabled=enabled, revision=policy["revision"]+1)
            if not enabled:
                policy.pop("transfer_grant", None)
            return policy
        return self._group(role_id).transact(change)

    def grant_memory_transfer(self, role_id, expected_revision, max_jobs, scope):
        if not isinstance(max_jobs, int) or isinstance(max_jobs, bool) or not 1 <= max_jobs <= 10:
            raise ApiError(422, "INVALID_MEMORY_BUDGET", "自动整理许可限 1–10 次")
        def change(state):
            policy = state["meta"]["policy"]
            check_revision(policy, expected_revision)
            if not policy["enabled"]:
                raise ApiError(409, "MEMORY_POLICY_DISABLED", "先明确启用该角色整理策略")
            policy["transfer_grant"] = {"remaining_jobs": max_jobs, "expires_at": time.time()+3600,
                                        "scope": scope, "max_output_tokens": 1000}
            policy["revision"] += 1
            return policy
        return self._group(role_id).transact(change)

    def diary(self, role_id):
        return self._group(role_id).snapshot()["meta"]["diary"]

    def save_diary(self, role_id, title, content, date, entry_id=None, expected_revision=None, confirmed=False, source="user"):
        title = nonempty(title, "日记标题", 120)
        if not isinstance(content, str) or len(content) > 30000 or not isinstance(date, str):
            raise ApiError(422, "INVALID_DIARY", "日记内容或日期无效")
        try:
            calendar_date.fromisoformat(date)
        except ValueError:
            raise ApiError(422, "INVALID_DIARY", "日记日期无效") from None
        def change(state):
            entries = state["meta"]["diary"]
            if entry_id:
                entry = next((e for e in entries if e["id"] == entry_id), None)
                if entry is None:
                    raise ApiError(404, "DIARY_NOT_FOUND", "日记不存在")
                check_revision(entry, expected_revision)
                entry["revision"] += 1
            else:
                entry = {"id": uuid.uuid4().hex, "revision": 1, "source": source}
                entries.append(entry)
            entry.update(title=title, content=content, date=date, status="confirmed" if confirmed else "draft")
            return entry
        return self._group(role_id).transact(change)

    def delete_diary(self, role_id, entry_id, expected_revision):
        def change(state):
            entries = state["meta"]["diary"]
            entry = next((e for e in entries if e["id"] == entry_id), None)
            if entry is None:
                raise ApiError(404, "DIARY_NOT_FOUND", "日记不存在")
            check_revision(entry, expected_revision)
            state["meta"]["diary"] = [e for e in entries if e["id"] != entry_id]
            return {"id": entry_id, "removed": True, "backup_notice": "外部备份可能保留，非彻底清除"}
        return self._group(role_id).transact(change)
