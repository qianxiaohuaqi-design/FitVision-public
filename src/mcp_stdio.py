"""Shared bootstrap for the two optional, standalone MCP processes."""
from contextlib import chdir
from tempfile import TemporaryDirectory


def create_stdio_server(name, *, instructions):
    # FastMCP 1.29.1 looks for .env in the current directory. Construct it in
    # an empty directory before running any tools. Never use chdir in the web app.
    with TemporaryDirectory(prefix="fitvision-mcp-") as empty, chdir(empty):
        from mcp.server.fastmcp import FastMCP
        return FastMCP(name, log_level="ERROR", instructions=instructions)
