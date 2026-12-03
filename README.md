# AutoGen Weather News Agent (Week 5 · Day 2)

An AutoGen `AssistantAgent` with one tool, `search_weather_news`. The tool gets the city's live conditions from Open-Meteo and the last 24 hours of weather news from Google News and DuckDuckGo. The agent then replies in exactly 3 short lines. Only the OpenAI key is needed; every weather and news source is free and keyless.

## Setup

```bash
pip install -r requirements.txt
# PowerShell:  $env:OPENAI_API_KEY = "sk-..."
# bash:        export OPENAI_API_KEY="sk-..."
# or put OPENAI_API_KEY=sk-... in a .env file next to weather_news.py (it's git-ignored)
```

Variables already set in the shell take priority over `.env`. The model defaults to `gpt-4o-mini`; set `OPENAI_MODEL` to use a different one.

## Run

| Command | What you get |
|---|---|
| `python weather_news.py` | Assignment mode: asks `Which city?` and streams the `ToolCallRequestEvent` and the 3-line `TextMessage` to the console |
| `python weather_news.py --web` | Same agent and tool in a 3D web UI at http://127.0.0.1:8001 (uses the next free port if that one is busy, or pass `--port N`) |

## How the tool works

`search_weather_news(city)` returns JSON with three parts:

1. **`today`**: today's date, so the model doesn't report old weather as current.
2. **`live_conditions`**: the current conditions and today's forecast from [Open-Meteo](https://open-meteo.com). The city is geocoded first. The data covers temperature, feels-like, humidity, wind, rain, high/low, rain chance and UV.
3. **`results`**: up to 5 news items, newest first. They come from Google News RSS (`when:1d`), with DuckDuckGo News (`ddgs`) as a fallback. An item is kept only if it:
   - was published in the last ~24 hours (undated items are dropped);
   - is about weather;
   - names the city or its state or region (so a Tamil Nadu alert counts for Chennai).

The system prompt tells the agent to take every number from `live_conditions` and to use the news only for today's alerts and events. If no fresh news is found, the tool adds a `note` and the agent relies on the live data.

## How it meets the brief

- Everything is in `weather_news.py`.
- `search_weather_news(city: str) -> str` has type hints and a docstring scoped to *today's* weather in one city, not general trivia.
- The tool is passed with `tools=[search_weather_news]`, and `reflect_on_tool_use=True` is set.
- The city comes from `input()`, and the reply is exactly 3 short lines.
- The model client is closed after the run (CLI) or on server shutdown (web).
- The API key is read only from the `OPENAI_API_KEY` environment variable.

**What if `reflect_on_tool_use` is off?** The agent returns a `ToolCallSummaryMessage` that holds the raw JSON search results instead of a written answer. The web UI has a toggle that shows this.

## Web UI

All agent code is in `weather_news.py`. The browser UI is static files in `frontend/`, which `--web` serves:

```
frontend/
  index.html, css/styles.css
  js/main.js      layout, weather card, agent panel
  js/globe.js     the 3D Earth and its turn-to-city animation
  js/weather.js   sun position, weather-code labels and icons
  assets/textures Earth day, night, specular and cloud maps (from the three.js examples)
```

The page has three columns that never overlap:

- **Left, weather card:** the live weather for the searched city from Open-Meteo, a free service that needs no key. It shows:
  - the temperature and conditions, and what it feels like;
  - today's high and low, and the sunset time;
  - humidity, wind, rain chance and UV index;
  - a 3-day outlook.
- **Centre, the Earth:**
  - The sunlit side, the night-side city lights and the clouds are drawn for the current moment.
  - When you search, the globe turns so the city faces you and drops a pin on it.
  - You can drag it to spin and scroll to zoom.
- **Right, the agent panel:** the 3-line reply, the agent's steps (`ToolCallRequestEvent` → `ToolCallExecutionEvent` → `TextMessage`) and the headlines it read.

**Preview a city without using API credit:** `http://127.0.0.1:8001/?city=Mumbai`
