"""
Week 5 · Day 2 — AutoGen Weather News Agent
===========================================

All agent code lives in this one file. Two ways to run it:

    python weather_news.py          # assignment mode: input() + Console, 3-line reply
    python weather_news.py --web    # same agent + tool behind the 3D web UI in ./frontend

The agent is an AutoGen AssistantAgent with ONE tool: `search_weather_news`,
a plain Python function (type hints + docstring) that searches DuckDuckGo News
through the keyless `ddgs` package. `reflect_on_tool_use=True` makes the agent
read the search results and write its own 3-line answer instead of dumping
the raw tool output.

The OpenAI key is read from the OPENAI_API_KEY environment variable only.
"""

import asyncio
import json
import os
import sys

from ddgs import DDGS
from autogen_agentchat.agents import AssistantAgent
from autogen_agentchat.messages import (
    TextMessage,
    ToolCallExecutionEvent,
    ToolCallRequestEvent,
    ToolCallSummaryMessage,
)
from autogen_agentchat.ui import Console
from autogen_ext.models.openai import OpenAIChatCompletionClient

def load_dotenv(path: str = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")) -> None:
    """Copy KEY=VALUE lines from a local .env file into environment variables.

    The key still lives in an environment variable (as the assignment asks); the
    .env file is just a convenient, git-ignored place to keep it. Variables that
    are already set in the shell win over the file.
    """
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8-sig") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip().removeprefix("export ").strip()
            value = value.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = value


load_dotenv()
MODEL = os.environ.get("OPENAI_MODEL", "gpt-4o-mini")
FRONTEND_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "frontend")
AGENT_NAME = "weather_news"

SYSTEM_MESSAGE = """You are a concise weather news reporter.

For ANY question about weather in a place (today's conditions, rain, storms,
heat, cold, alerts, forecast), ALWAYS call the tool search_weather_news first,
passing ONLY the city or area name (for example: city="Chennai"), never the
whole question. Then answer using only what the tool returns.

The tool returns "today" (today's date), "live_conditions" (measured right now,
from a live weather service) and "results" (news from the last 24 hours). Use
live_conditions for every number: temperature, rain, wind, humidity. Use the news
only for alerts or events happening today, and ignore any article that describes
an earlier day. Never report old weather as if it were today's.

Reply in EXACTLY 3 short lines (at most ~20 words each), each line ending with a
newline character, so the reply has 3 separate lines, never one paragraph:
- plain text, no bullets, no numbering, no markdown, no blank lines
- line 1: today's headline weather in that city
- line 2: the key detail that answers the user's question (rain, temperature, wind, alerts)
- line 3: what to expect next or a practical tip
If the results don't mention something, say so instead of inventing numbers.
If the results are thin or partly off-topic, still answer about that city's weather
from whatever relevant details they contain, and say that details are limited.
A question that names a place and asks about weather IS a weather question.

Only if the user's question itself is not about weather, reply in exactly 3 short
lines saying you only cover weather news and asking for a city."""


# --------------------------------------------------------------------------- #
# The tool: a plain Python function. AutoGen reads its NAME, TYPE HINTS and
# DOCSTRING to decide when to call it, so the docstring is written to make it
# obvious this is for TODAY'S weather news in ONE place, not general trivia.
# --------------------------------------------------------------------------- #
def search_weather_news(city: str) -> str:
    """Search the live web for TODAY'S weather news and current conditions in one city.

    Use this tool whenever the user asks about the weather right now or today in a
    specific city or area: rain, storms, cyclones, heat, cold, fog, temperature,
    weather alerts or the forecast for the coming hours. Do NOT use it for general
    trivia, history, climate facts or any non-weather topic.

    Args:
        city: Only the name of the city or area, e.g. "Chennai" or "Kochi, Kerala".

    Returns:
        JSON with today's date, live current conditions and today's forecast from
        Open-Meteo, and up to 5 news results (Google News / DuckDuckGo) from the last 24 hours,
        newest first
        (title, source, date, snippet, url).
    """
    import re
    from datetime import datetime, timedelta, timezone

    query = f"{city} weather today"
    conditions = live_conditions(city)
    weather_words = re.compile(r"weather|rain|shower|storm|thunder|cyclone|forecast|temperature|heat|hot|cold|"
                               r"snow|fog|mist|wind|monsoon|humid|sunny|cloud|alert|°", re.I)
    # The city itself, plus its state/region from geocoding (e.g. "Tamil Nadu" for Chennai),
    # so regional alerts that cover the city still count.
    places = {city.split(",")[0].strip().lower()}
    places.update(p.strip().lower() for p in str(conditions.get("place", "")).split(",")[1:2] if p.strip())
    def about_weather(r: dict) -> bool:  # must be about weather AND mention the place
        text = f"{r.get('title', '')} {r.get('body', '')}".lower()
        return bool(weather_words.search(text)) and any(p in text for p in places)

    cutoff = datetime.now(timezone.utc) - timedelta(hours=30)
    def is_fresh(r: dict) -> bool:  # published within ~the last day; undated items are dropped
        try:
            when = datetime.fromisoformat(str(r.get("date", "")).replace("Z", "+00:00"))
        except ValueError:
            return False
        if when.tzinfo is None:
            when = when.replace(tzinfo=timezone.utc)
        return when >= cutoff

    # Only the past day's news: older articles describe weather that has already passed.
    # Google News RSS (keyless) is the main source: its "when:1d" filter really returns
    # today's articles. DuckDuckGo's timelimit="d" often returns weeks-old stories, so it
    # is only a fallback, and everything still goes through the freshness check below.
    found = google_news(f"{city.split(',')[0].strip()} weather forecast when:1d")
    try:
        found += DDGS().news(query=query, max_results=15, timelimit="d") or []
    except Exception:
        pass
    seen, results = set(), []
    for r in sorted(found, key=lambda r: str(r.get("date", "")), reverse=True):  # newest first
        key = r.get("title", "").lower()[:60]
        if key not in seen and about_weather(r) and is_fresh(r):
            seen.add(key)
            results.append(r)

    news = [
        {
            "title": r.get("title", ""),
            "source": r.get("source", ""),
            "date": r.get("date", ""),
            "snippet": (r.get("body") or "")[:300],
            "url": r.get("url", ""),
        }
        for r in results[:5]
    ]
    payload = {
        "query": query,
        "today": datetime.now(timezone.utc).strftime("%A %d %B %Y"),
        "live_conditions": conditions,
        "results": news,
    }
    if not news:
        payload["note"] = "No weather news published in the last 24 hours; rely on live_conditions."
    return json.dumps(payload, ensure_ascii=False)


WEATHER_CODES = {
    0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "freezing fog",
    51: "light drizzle", 53: "drizzle", 55: "heavy drizzle", 56: "freezing drizzle", 57: "freezing drizzle",
    61: "light rain", 63: "rain", 65: "heavy rain", 66: "freezing rain", 67: "freezing rain",
    71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains", 80: "light showers", 81: "showers",
    82: "violent showers", 85: "snow showers", 86: "heavy snow showers", 95: "thunderstorm",
    96: "thunderstorm with hail", 99: "thunderstorm with heavy hail",
}


def google_news(query: str) -> list[dict]:
    """Search Google News RSS (free, no API key). Returns items shaped like DDGS news results."""
    import urllib.parse
    import urllib.request
    import xml.etree.ElementTree as ET
    from email.utils import parsedate_to_datetime

    url = "https://news.google.com/rss/search?hl=en-IN&gl=IN&ceid=IN:en&q=" + urllib.parse.quote(query)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            root = ET.fromstring(resp.read())
    except Exception:
        return []
    items = []
    for it in root.iter("item"):
        source = it.findtext("source") or ""
        title = it.findtext("title") or ""
        if source and title.endswith(f" - {source}"):
            title = title[: -len(source) - 3]
        try:
            date = parsedate_to_datetime(it.findtext("pubDate") or "").isoformat()
        except (TypeError, ValueError):
            date = ""
        items.append({"title": title, "source": source, "date": date, "body": "", "url": it.findtext("link") or ""})
    return items


def live_conditions(city: str) -> dict:
    """Current conditions and today's forecast for `city` from Open-Meteo (free, no API key)."""
    import urllib.parse
    import urllib.request

    def get(url: str) -> dict:
        with urllib.request.urlopen(url, timeout=10) as resp:
            return json.loads(resp.read().decode("utf-8"))

    try:
        name = city.split(",")[0].strip()
        geo = get("https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name="
                  + urllib.parse.quote(name)).get("results") or []
        if not geo:
            return {"error": f"Could not find a place called {city!r}."}
        g = geo[0]
        params = urllib.parse.urlencode({
            "latitude": g["latitude"], "longitude": g["longitude"], "timezone": "auto", "forecast_days": 1,
            "current": "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,"
                       "wind_speed_10m",
            "daily": "temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,"
                     "weather_code,uv_index_max",
        })
        data = get(f"https://api.open-meteo.com/v1/forecast?{params}")
        cur, day = data["current"], {k: v[0] for k, v in data["daily"].items()}
        return {
            "place": ", ".join(p for p in (g.get("name"), g.get("admin1"), g.get("country")) if p),
            "local_time": cur["time"],
            "now": f"{WEATHER_CODES.get(cur['weather_code'], 'unknown')}, {cur['temperature_2m']}°C "
                   f"(feels like {cur['apparent_temperature']}°C), humidity {cur['relative_humidity_2m']}%, "
                   f"wind {cur['wind_speed_10m']} km/h, precipitation {cur['precipitation']} mm",
            "today": f"{WEATHER_CODES.get(day['weather_code'], 'unknown')}, high {day['temperature_2m_max']}°C, "
                     f"low {day['temperature_2m_min']}°C, rain chance {day['precipitation_probability_max']}%, "
                     f"rain {day['precipitation_sum']} mm, UV index {day['uv_index_max']}",
            "source": "Open-Meteo live data",
        }
    except Exception as exc:
        return {"error": f"Live weather unavailable: {exc}"}


def make_model_client() -> OpenAIChatCompletionClient:
    """Create the OpenAI client. The key comes from the OPENAI_API_KEY env var only."""
    if not os.environ.get("OPENAI_API_KEY"):
        sys.exit(
            "OPENAI_API_KEY is not set.\n"
            '  PowerShell:  $env:OPENAI_API_KEY = "sk-..."\n'
            '  bash:        export OPENAI_API_KEY="sk-..."'
        )
    return OpenAIChatCompletionClient(model=MODEL)


def make_agent(model_client: OpenAIChatCompletionClient, reflect: bool = True) -> AssistantAgent:
    return AssistantAgent(
        name=AGENT_NAME,
        model_client=model_client,
        tools=[search_weather_news],
        system_message=SYSTEM_MESSAGE,
        reflect_on_tool_use=reflect,
    )


def three_lines(text: str) -> list[str]:
    """Normalise the reply into at most 3 clean lines (strip bullets/numbering)."""
    lines = []
    for raw in text.splitlines():
        line = raw.strip().lstrip("-*•").strip()
        if len(line) > 2 and line[0].isdigit() and line[1] in ".)":
            line = line[2:].strip()
        if line:
            lines.append(line)
    if len(lines) < 3:  # model wrote a paragraph: fall back to one sentence per line
        import re

        sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", " ".join(lines)) if s.strip()]
        if len(sentences) > len(lines):
            lines = sentences
    return lines[:3]


# --------------------------------------------------------------------------- #
# Mode 1 — the assignment, exactly as specified: input() + Console stream.
# --------------------------------------------------------------------------- #
async def run_cli() -> None:
    city = input("Which city? ").strip()
    model_client = make_model_client()
    agent = make_agent(model_client)
    try:
        await Console(
            agent.run_stream(
                task=f"What is today's weather news for {city}? Answer in exactly 3 short lines."
            )
        )
    finally:
        await model_client.close()  # always close the model client


# --------------------------------------------------------------------------- #
# Mode 2 — web app. Same agent, same tool; events are streamed to the browser
# as newline-delimited JSON so the UI can show each step live.
# --------------------------------------------------------------------------- #
def event_to_payload(event) -> list[dict]:
    if isinstance(event, ToolCallRequestEvent):
        out = []
        for call in event.content:
            try:
                args = json.loads(call.arguments or "{}")
            except json.JSONDecodeError:
                args = {"raw": call.arguments}
            shown = ", ".join(f"{k}={v!r}" for k, v in args.items())
            out.append({"type": "tool_call", "name": call.name, "args": args,
                        "display": f"{call.name}({shown})"})
        return out

    if isinstance(event, ToolCallExecutionEvent):
        out = []
        for res in event.content:
            try:
                data = json.loads(res.content)
            except (json.JSONDecodeError, TypeError):
                data = []
            results = data if isinstance(data, list) else data.get("results", [])
            out.append({"type": "tool_result", "name": getattr(res, "name", ""),
                        "is_error": bool(getattr(res, "is_error", False)), "results": results})
        return out

    if isinstance(event, ToolCallSummaryMessage):  # what you get with reflect_on_tool_use=False
        return [{"type": "raw", "content": event.content}]

    if isinstance(event, TextMessage) and event.source == AGENT_NAME:
        usage = event.models_usage
        return [{"type": "answer", "lines": three_lines(event.content), "raw": event.content,
                 "tokens": (usage.prompt_tokens + usage.completion_tokens) if usage else None}]
    return []


def create_app():
    from contextlib import asynccontextmanager

    from fastapi import FastAPI
    from fastapi.responses import StreamingResponse
    from fastapi.staticfiles import StaticFiles
    from pydantic import BaseModel, Field

    class AskRequest(BaseModel):
        question: str = Field(min_length=1, max_length=300)
        reflect: bool = True

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.model_client = make_model_client()
        yield
        await app.state.model_client.close()  # close the model client on shutdown

    app = FastAPI(title="AutoGen Weather News Agent", lifespan=lifespan)

    @app.middleware("http")
    async def no_stale_frontend(request, call_next):
        response = await call_next(request)
        response.headers.setdefault("Cache-Control", "no-cache")  # always pick up frontend edits
        return response

    @app.get("/api/info")
    async def info() -> dict:
        return {"model": MODEL, "agent": AGENT_NAME, "tool": search_weather_news.__name__}

    @app.post("/api/ask")
    async def ask(req: AskRequest) -> StreamingResponse:
        async def stream():
            # A fresh agent per request so one user's chat never leaks into another's.
            agent = make_agent(app.state.model_client, reflect=req.reflect)
            task = f"User question: {req.question.strip()}"
            try:
                async for event in agent.run_stream(task=task):
                    for payload in event_to_payload(event):
                        yield json.dumps(payload, ensure_ascii=False) + "\n"
            except Exception as exc:  # surface model/network errors in the UI
                yield json.dumps({"type": "error", "message": str(exc)}) + "\n"
            yield json.dumps({"type": "done"}) + "\n"

        return StreamingResponse(stream(), media_type="application/x-ndjson")

    # The 3D UI (HTML/CSS/JS + textures) lives in ./frontend; API routes above take priority.
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
    return app


def free_port(host: str, preferred: int) -> int:
    """Return `preferred` if nothing is listening there, else the next free port."""
    import socket

    for port in range(preferred, preferred + 50):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex((host, port)) != 0:
                return port
    raise RuntimeError(f"No free port found from {preferred}")


def run_web(host: str = "127.0.0.1", port: int = 8001) -> None:
    import threading
    import webbrowser

    import uvicorn

    if "--port" in sys.argv:
        port = int(sys.argv[sys.argv.index("--port") + 1])
    port = free_port(host, port)
    app = create_app()
    url = f"http://{host}:{port}"
    print(f"Weather News Agent UI running at {url}  (Ctrl+C to stop)")
    threading.Timer(1.5, lambda: webbrowser.open(url)).start()
    uvicorn.run(app, host=host, port=port, log_level="warning")


if __name__ == "__main__":
    if "--web" in sys.argv:
        run_web()
    else:
        asyncio.run(run_cli())
