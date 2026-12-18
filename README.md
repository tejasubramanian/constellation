# Constellation

A linked-notes app. Every note is a star, every `[[wikilink]]` is a line between stars,
and a live force-directed graph shows how your ideas connect. Vanilla JS front end,
FastAPI back end, SQLite on disk. No build step, no Node.

## Run it

Requires Python 3.10+.

**macOS / Linux**

    unzip constellation.zip && cd constellation
    ./run.sh

**Windows**

    run.bat

**Or by hand**

    python3 -m venv .venv
    source .venv/bin/activate        # Windows: .venv\Scripts\activate
    pip install -r requirements.txt
    cd backend
    python -m uvicorn main:app --reload --port 8000

Open http://127.0.0.1:8000. First launch creates `data/constellation.db` and seeds seven
demo notes. Delete that file to start over. API docs are at http://127.0.0.1:8000/docs.

## Test it

    source .venv/bin/activate
    python -m pytest -q tests        # uses a throwaway database

## Things to try

- Click a star, or a note in the list. Drag stars around, scroll to zoom, drag the sky to pan.
- Type `[[Anything new]]` in a note. A dashed ghost star appears. Click it to write it.
- Rename a note. Every `[[link]]` pointing at it is rewritten automatically.
- Add `#tags`. Tag chips filter the list and colour the stars.
- Search (Ctrl/Cmd + K). Search is stemmed full text, and the graph dims non-matches.
- Edit a note, then drag the History slider to travel back and restore a version.

## Why the schema isn't plain CRUD

| Table / object | What it does |
|---|---|
| `notes` | Unique, case-insensitive titles. |
| `links(src_id, dst_title)` | Links point at a *title*, not an id, so a link to an unwritten note is a "ghost" that resolves the moment a note with that title exists. Rebuilt from the text on each save. |
| `tags`, `note_tags` | Derived from `#tags` in the text. Orphaned tags are pruned. |
| `note_revisions` | Append-only history. Edits within 120 s fold into the latest snapshot so autosave doesn't flood the timeline. Also feeds the activity heatmap. |
| `notes_fts` (FTS5) | External-content full-text index with Porter stemming, kept in sync by triggers. Ranked with `bm25`, title weighted 6x. |
| `v_edges`, `v_note_stats` | Views for resolved edges, degree, and revision counts. These drive node size in the graph. |
| Triggers | Maintain the FTS index and `updated_at`. |

## Layout

    backend/schema.sql   tables, FTS5, triggers, views
    backend/db.py        parsing, link/tag sync, revisions, rename rewrite
    backend/main.py      FastAPI routes (also serves the front end)
    backend/seed.py      first-run demo notes
    frontend/            index.html, style.css (liquid glass), app.js (graph + UI)
    tests/test_api.py    11 API tests

## Notes

- The glass effect uses `backdrop-filter`. It looks best in Chrome, Edge, Safari and recent Firefox.
- Config via env vars: `CONSTELLATION_DB` (database path), `CONSTELLATION_REVISION_WINDOW` (seconds).
