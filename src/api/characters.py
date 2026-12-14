"""Role workspace routes. File kinds are enums, never arbitrary paths."""
from typing import Literal
from fastapi import APIRouter, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field
from src.api.contracts import response
from src.api.security import request_workspace


class Fields(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RoleFields(Fields):
    name: str = Field(min_length=1, max_length=80)
    title: str = Field(default="", max_length=200)
    copy_from: str | None = None
    expected_revision: int | None = Field(default=None, ge=1, strict=True)


class AvatarSave(Fields):
    value: str = Field(min_length=1, max_length=160000)
    expected_revision: int = Field(ge=1, strict=True)


class FileSave(Fields):
    content: str = Field(max_length=30000)
    expected_revision: int = Field(ge=1, strict=True)


class Restore(Fields):
    revision: int = Field(ge=1, strict=True)
    expected_revision: int = Field(ge=1, strict=True)


class MemoryPolicy(Fields):
    enabled: bool
    expected_revision: int = Field(ge=1, strict=True)


class DiaryFields(Fields):
    title: str = Field(min_length=1, max_length=120)
    content: str = Field(max_length=30000)
    date: str
    confirmed: bool = False
    expected_revision: int | None = Field(default=None, ge=1, strict=True)


def character_router(context):
    router = APIRouter(prefix="/api/v2/characters")

    @router.get("")
    def roles(request: Request):
        return response(request, request_workspace(request).characters.roles())

    @router.post("")
    def create_role(payload: RoleFields, request: Request):
        return response(request, request_workspace(request).characters.create_role(payload.name, payload.title, payload.copy_from))

    @router.get("/{role_id}")
    def role(role_id: str, request: Request):
        return response(request, request_workspace(request).characters.role(role_id))

    @router.patch("/{role_id}")
    def update_role(role_id: str, payload: RoleFields, request: Request):
        return response(request, request_workspace(request).characters.update_role(role_id, payload.name, payload.title, payload.expected_revision))

    @router.delete("/{role_id}")
    def delete_role(role_id: str, request: Request, expected_revision: int = Query(ge=1)):
        return response(request, request_workspace(request).characters.delete_role(role_id, expected_revision))

    @router.get("/{role_id}/files")
    def files(role_id: str, request: Request):
        characters = request_workspace(request).characters
        return response(request, characters.files(role_id) | {"avatar": characters.avatar(role_id)})

    @router.put("/{role_id}/avatar")
    def save_avatar(role_id: str, payload: AvatarSave, request: Request):
        characters = request_workspace(request).characters
        return response(request, characters.save_avatar(role_id, payload.value, payload.expected_revision))

    @router.get("/{role_id}/files/{kind}")
    def read_file(role_id: str, kind: Literal["SOUL", "MEMORY"], request: Request):
        return response(request, request_workspace(request).characters.files(role_id)[kind])

    @router.get("/{role_id}/files/{kind}/export")
    def export_file(role_id: str, kind: Literal["SOUL", "MEMORY"], request: Request):
        content = request_workspace(request).characters.files(role_id)[kind]["content"]
        return Response(content, media_type="text/markdown", headers={"Content-Disposition": f'attachment; filename="{kind}.md"'})

    @router.put("/{role_id}/files/{kind}")
    def save_file(role_id: str, kind: Literal["SOUL", "MEMORY"], payload: FileSave, request: Request):
        return response(request, request_workspace(request).characters.save_file(role_id, kind, payload.content, payload.expected_revision))

    @router.get("/{role_id}/memory/history")
    def history(role_id: str, request: Request):
        return response(request, request_workspace(request).characters.history(role_id))

    @router.post("/{role_id}/memory/restore")
    def restore(role_id: str, payload: Restore, request: Request):
        return response(request, request_workspace(request).characters.restore(role_id, payload.revision, payload.expected_revision))

    @router.delete("/{role_id}/memory/items/{entry_id}")
    def remove_memory(role_id: str, entry_id: str, request: Request,
                      expected_revision: int = Query(ge=1), purge: bool = False):
        return response(request, request_workspace(request).characters.remove_memory(role_id, entry_id, expected_revision, purge))

    @router.patch("/{role_id}/memory-policy")
    def policy(role_id: str, payload: MemoryPolicy, request: Request):
        return response(request, request_workspace(request).characters.set_policy(role_id, payload.enabled, payload.expected_revision))

    @router.get("/{role_id}/diary")
    def diary(role_id: str, request: Request):
        return response(request, request_workspace(request).characters.diary(role_id))

    @router.post("/{role_id}/diary")
    def create_diary(role_id: str, payload: DiaryFields, request: Request):
        return response(request, request_workspace(request).characters.save_diary(role_id, payload.title, payload.content,
                        payload.date, confirmed=payload.confirmed))

    @router.patch("/{role_id}/diary/{entry_id}")
    def update_diary(role_id: str, entry_id: str, payload: DiaryFields, request: Request):
        return response(request, request_workspace(request).characters.save_diary(role_id, payload.title, payload.content,
                        payload.date, entry_id, payload.expected_revision, payload.confirmed))

    @router.delete("/{role_id}/diary/{entry_id}")
    def delete_diary(role_id: str, entry_id: str, request: Request, expected_revision: int = Query(ge=1)):
        return response(request, request_workspace(request).characters.delete_diary(role_id, entry_id, expected_revision))

    return router
