"""Run an explicit research question from stdin using the shared supervisor."""
import asyncio
import sys


async def main():
    if __package__:
        from .clinical.config import AppMode, read_app_mode
    else:
        from clinical.config import AppMode, read_app_mode

    if read_app_mode() != AppMode.RESEARCH:
        raise SystemExit("The research CLI is unavailable in this app mode.")
    question = input("Public or synthetic research question: ") if sys.stdin.isatty() else sys.stdin.read()
    if not question.strip():
        raise SystemExit("Supply a public or synthetic research question on stdin.")
    if __package__:
        from .radsysx import stream_query
    else:
        from radsysx import stream_query
    async for response in stream_query(question.strip(), mcp_enabled=False):
        print(response["chunk"], flush=True)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        raise SystemExit(130) from None
    except Exception:
        raise SystemExit("Research request failed. Check research dependencies and provider configuration.") from None
