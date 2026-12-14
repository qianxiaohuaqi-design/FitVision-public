"""Transport contracts shared by the local API; domain services do not depend on FastAPI."""
from typing import Any
from fastapi import Request


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, details: Any = None):
        super().__init__(message)
        self.status, self.code, self.message, self.details = status, code, message, details


def response(request: Request, data: Any = None, *, status: str = "ok") -> dict:
    return {"request_id": request.state.request_id, "status": status, "data": data, "error": None}


def failure(request_id: str, code: str, message: str, details: Any = None) -> dict:
    return {"request_id": request_id, "status": "error", "data": None,
            "error": {"code": code, "message": message, "details": details}}
