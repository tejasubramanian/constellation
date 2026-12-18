"""Constellation API. Run:  uvicorn main:app --reload   (from the backend folder)"""
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from fastapi import Depends, FastAPI, HTTPException, Query
from pydantic import BaseModel

import db

app = FastAPI(title="Constellation")


@app.on_event("startup")
def _startup() -> None:
    db.init_db()


def get_conn():
    conn = db.connect()
    try:
        yield conn
    finally:
        conn.close()


class NoteIn(BaseModel):
    title: str | None = None
    body: str | None = None


class PinIn(BaseModel):
    pinned: bool


def _guard(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except db.Conflict as e:
        raise HTTPException(409, str(e))
    except db.Missing:
        raise HTTPException(404, "Note not found.")


def _preview(body: str, n: int = 140) -> str:
    text = re.sub(r"\[\[([^\]|]+)(?:\|[^\]]*)?\]\]", r"\1", body)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:n]


@app.get("/api/notes")
def list_notes(q: str = "", tag: str = "", conn=Depends(get_conn)):
    tokens = re.findall(r"\w+", q)
    params: list = []
    where = ""
    if tag:
        where = """ AND EXISTS (SELECT 1 FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
                               WHERE nt.note_id = n.id AND t.name = ?)"""
        params.append(tag)
    if tokens:
        match = " ".join(f'"{t}"*' for t in tokens)
        rows = conn.execute(
            f"""SELECT n.id, n.title, n.body, n.pinned, n.updated_at,
                       snippet(notes_fts, 1, '‹', '›', '…', 14) AS snip
                FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid
                WHERE notes_fts MATCH ? {where}
                ORDER BY bm25(notes_fts, 6.0, 1.0)""",
            [match, *params],
        ).fetchall()
    else:
        rows = conn.execute(
            f"""SELECT n.id, n.title, n.body, n.pinned, n.updated_at, NULL AS snip
                FROM notes n WHERE 1=1 {where}
                ORDER BY n.pinned DESC, n.updated_at DESC""",
            params,
        ).fetchall()
    out = []
    for r in rows:
        tags = [x[0] for x in conn.execute(
            "SELECT t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = ? ORDER BY t.name", (r["id"],))]
        has_mark = r["snip"] and "‹" in r["snip"]
        out.append({
            "id": r["id"], "title": r["title"], "pinned": bool(r["pinned"]), "updated_at": r["updated_at"],
            "snippet": r["snip"] if has_mark else _preview(r["body"]), "tags": tags,
        })
    return out


@app.post("/api/notes", status_code=201)
def create_note(data: NoteIn, conn=Depends(get_conn)):
    nid = _guard(db.create_note, conn, data.title, data.body or "")
    return db.note_detail(conn, nid)


@app.get("/api/notes/{note_id}")
def get_note(note_id: int, conn=Depends(get_conn)):
    return _guard(db.note_detail, conn, note_id)


@app.put("/api/notes/{note_id}")
def update_note(note_id: int, data: NoteIn, conn=Depends(get_conn)):
    _guard(db.update_note, conn, note_id, data.title, data.body)
    return db.note_detail(conn, note_id)


@app.patch("/api/notes/{note_id}/pin")
def pin_note(note_id: int, data: PinIn, conn=Depends(get_conn)):
    with conn:
        cur = conn.execute("UPDATE notes SET pinned = ? WHERE id = ?", (int(data.pinned), note_id))
    if cur.rowcount == 0:
        raise HTTPException(404, "Note not found.")
    return db.note_detail(conn, note_id)


@app.delete("/api/notes/{note_id}", status_code=204)
def delete_note(note_id: int, conn=Depends(get_conn)):
    with conn:
        cur = conn.execute("DELETE FROM notes WHERE id = ?", (note_id,))
        conn.execute("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM note_tags)")
    if cur.rowcount == 0:
        raise HTTPException(404, "Note not found.")


@app.get("/api/notes/{note_id}/revisions")
def revisions(note_id: int, conn=Depends(get_conn)):
    _guard(db.note_detail, conn, note_id)
    rows = conn.execute(
        "SELECT id, created_at FROM note_revisions WHERE note_id = ? ORDER BY created_at, id", (note_id,)
    ).fetchall()
    return [dict(r) for r in rows]


@app.get("/api/notes/{note_id}/revisions/{rev_id}")
def revision(note_id: int, rev_id: int, conn=Depends(get_conn)):
    r = conn.execute(
        "SELECT id, title, body, created_at FROM note_revisions WHERE id = ? AND note_id = ?", (rev_id, note_id)
    ).fetchone()
    if not r:
        raise HTTPException(404, "Revision not found.")
    return dict(r)


@app.post("/api/notes/{note_id}/revisions/{rev_id}/restore")
def restore(note_id: int, rev_id: int, conn=Depends(get_conn)):
    r = conn.execute(
        "SELECT title, body FROM note_revisions WHERE id = ? AND note_id = ?", (rev_id, note_id)
    ).fetchone()
    if not r:
        raise HTTPException(404, "Revision not found.")
    _guard(db.update_note, conn, note_id, r["title"], r["body"], True)
    return db.note_detail(conn, note_id)


@app.get("/api/graph")
def graph(conn=Depends(get_conn)):
    nodes = [
        {"id": r["id"], "title": r["title"], "degree": r["degree"], "tag": r["tag"], "pinned": bool(r["pinned"]), "ghost": False}
        for r in conn.execute(
            """SELECT n.id, n.title, n.pinned, s.in_degree + s.out_degree AS degree,
                      (SELECT t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
                       WHERE nt.note_id = n.id ORDER BY t.name LIMIT 1) AS tag
               FROM notes n JOIN v_note_stats s ON s.id = n.id""")
    ]
    edges = [{"source": r["src_id"], "target": r["dst_id"]} for r in conn.execute("SELECT src_id, dst_id FROM v_edges")]
    ghosts: dict[str, dict] = {}
    for r in conn.execute(
        """SELECT l.src_id, l.dst_title FROM links l
           WHERE NOT EXISTS (SELECT 1 FROM notes n WHERE n.title = l.dst_title)"""
    ):
        key = "g:" + r["dst_title"].lower()
        g = ghosts.setdefault(key, {"id": key, "title": r["dst_title"], "degree": 0, "tag": None, "pinned": False, "ghost": True})
        g["degree"] += 1
        edges.append({"source": r["src_id"], "target": key})
    return {"nodes": nodes + list(ghosts.values()), "edges": edges}


@app.get("/api/tags")
def tags(conn=Depends(get_conn)):
    return [
        {"name": r["name"], "count": r["c"]}
        for r in conn.execute(
            """SELECT t.name, count(*) AS c FROM note_tags nt JOIN tags t ON t.id = nt.tag_id
               GROUP BY t.id ORDER BY c DESC, t.name""")
    ]


@app.get("/api/activity")
def activity(days: int = Query(98, ge=7, le=365), conn=Depends(get_conn)):
    rows = conn.execute(
        """SELECT date(created_at) AS day, count(*) AS c FROM note_revisions
           WHERE created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)
           GROUP BY day ORDER BY day""",
        (f"-{days} days",),
    ).fetchall()
    stats = conn.execute(
        """SELECT (SELECT count(*) FROM notes) AS notes,
                  (SELECT count(*) FROM v_edges) AS links,
                  (SELECT count(DISTINCT dst_title) FROM links l
                    WHERE NOT EXISTS (SELECT 1 FROM notes n WHERE n.title = l.dst_title)) AS ghosts"""
    ).fetchone()
    return {"days": {r["day"]: r["c"] for r in rows}, "stats": dict(stats)}

