"""Database layer: connection, schema, parsing of [[links]] and #tags, note operations."""
import os
import re
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = Path(os.environ.get("CONSTELLATION_DB", ROOT / "data" / "constellation.db"))
REVISION_WINDOW = int(os.environ.get("CONSTELLATION_REVISION_WINDOW", "120"))  # seconds

WIKILINK = re.compile(r"\[\[([^\[\]\n|]{1,120}?)(?:\|[^\[\]\n]*)?\]\]")
TAG = re.compile(r"(?<![\w#/\[])#([A-Za-z][\w-]{0,39})")


class Conflict(Exception):
    pass


class Missing(Exception):
    pass


def connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


def init_db() -> None:
    conn = connect()
    try:
        conn.executescript((Path(__file__).parent / "schema.sql").read_text())
        if conn.execute("SELECT count(*) FROM notes").fetchone()[0] == 0:
            from seed import seed
            seed(conn)
    finally:
        conn.close()


# ---------- parsing ----------

def extract_links(body: str, own_title: str) -> list[str]:
    seen, out = set(), []
    for m in WIKILINK.finditer(body):
        t = " ".join(m.group(1).split())
        key = t.lower()
        if t and key != own_title.lower() and key not in seen:
            seen.add(key)
            out.append(t)
    return out


def extract_tags(body: str) -> list[str]:
    seen, out = set(), []
    for m in TAG.finditer(body):
        t = m.group(1)
        if t.lower() not in seen:
            seen.add(t.lower())
            out.append(t)
    return out


def sync_derived(conn, note_id: int, title: str, body: str) -> None:
    conn.execute("DELETE FROM links WHERE src_id = ?", (note_id,))
    conn.executemany(
        "INSERT OR IGNORE INTO links(src_id, dst_title) VALUES (?, ?)",
        [(note_id, t) for t in extract_links(body, title)],
    )
    conn.execute("DELETE FROM note_tags WHERE note_id = ?", (note_id,))
    for name in extract_tags(body):
        conn.execute("INSERT OR IGNORE INTO tags(name) VALUES (?)", (name,))
        tag_id = conn.execute("SELECT id FROM tags WHERE name = ?", (name,)).fetchone()[0]
        conn.execute("INSERT OR IGNORE INTO note_tags(note_id, tag_id) VALUES (?, ?)", (note_id, tag_id))
    conn.execute("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM note_tags)")


def record_revision(conn, note_id: int, title: str, body: str, force_new: bool = False) -> None:
    if not force_new and REVISION_WINDOW > 0:
        total = conn.execute("SELECT count(*) FROM note_revisions WHERE note_id = ?", (note_id,)).fetchone()[0]
        recent = conn.execute(
            """SELECT id FROM note_revisions WHERE note_id = ?
               AND created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)
               ORDER BY id DESC LIMIT 1""",
            (note_id, f"-{REVISION_WINDOW} seconds"),
        ).fetchone()
        if recent and total >= 2:
            conn.execute(
                "UPDATE note_revisions SET title = ?, body = ?, created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
                (title, body, recent["id"]),
            )
            return
    conn.execute("INSERT INTO note_revisions(note_id, title, body) VALUES (?, ?, ?)", (note_id, title, body))


# ---------- note operations ----------

def unique_title(conn, base: str = "Untitled") -> str:
    title, n = base, 1
    while conn.execute("SELECT 1 FROM notes WHERE title = ?", (title,)).fetchone():
        n += 1
        title = f"{base} {n}"
    return title


def create_note(conn, title: str | None, body: str = "") -> int:
    title = (title or "").strip()
    if not title:
        title = unique_title(conn)
    elif conn.execute("SELECT 1 FROM notes WHERE title = ?", (title,)).fetchone():
        raise Conflict(f"A note called “{title}” already exists.")
    with conn:
        cur = conn.execute("INSERT INTO notes(title, body) VALUES (?, ?)", (title, body))
        nid = cur.lastrowid
        sync_derived(conn, nid, title, body)
        record_revision(conn, nid, title, body, force_new=True)
    return nid


def _rewrite_links(body: str, old: str, new: str) -> str:
    pat = re.compile(r"\[\[\s*" + re.escape(old) + r"\s*(\|[^\[\]\n]*)?\]\]", re.I)
    return pat.sub(lambda m: f"[[{new}{m.group(1) or ''}]]", body)


def update_note(conn, note_id: int, title: str | None, body: str | None, force_revision: bool = False) -> None:
    row = conn.execute("SELECT title, body FROM notes WHERE id = ?", (note_id,)).fetchone()
    if not row:
        raise Missing()
    new_title = row["title"] if title is None else title.strip()
    new_body = row["body"] if body is None else body
    if not new_title:
        raise Conflict("A note needs a title.")
    clash = conn.execute("SELECT id FROM notes WHERE title = ? AND id <> ?", (new_title, note_id)).fetchone()
    if clash:
        raise Conflict(f"A note called “{new_title}” already exists.")
    if new_title == row["title"] and new_body == row["body"]:
        return
    with conn:
        if new_title != row["title"]:
            # Keep the graph intact: rewrite [[Old title]] in every note that links here.
            srcs = conn.execute("SELECT src_id FROM links WHERE dst_title = ?", (row["title"],)).fetchall()
            for s in srcs:
                other = conn.execute("SELECT title, body FROM notes WHERE id = ?", (s["src_id"],)).fetchone()
                rewritten = _rewrite_links(other["body"], row["title"], new_title)
                conn.execute("UPDATE notes SET body = ? WHERE id = ?", (rewritten, s["src_id"]))
                sync_derived(conn, s["src_id"], other["title"], rewritten)
                record_revision(conn, s["src_id"], other["title"], rewritten)
        conn.execute("UPDATE notes SET title = ?, body = ? WHERE id = ?", (new_title, new_body, note_id))
        sync_derived(conn, note_id, new_title, new_body)
        record_revision(conn, note_id, new_title, new_body, force_new=force_revision)


def words(body: str) -> int:
    return len(body.split())


def note_detail(conn, note_id: int) -> dict:
    n = conn.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
    if not n:
        raise Missing()
    tags = [r[0] for r in conn.execute(
        "SELECT t.name FROM note_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.note_id = ? ORDER BY t.name", (note_id,))]
    outgoing = [
        {"title": r["dst_title"], "id": r["dst_id"]}
        for r in conn.execute(
            """SELECT l.dst_title, n.id AS dst_id FROM links l
               LEFT JOIN notes n ON n.title = l.dst_title
               WHERE l.src_id = ? ORDER BY l.dst_title""", (note_id,))
    ]
    backlinks = [
        {"id": r["id"], "title": r["title"]}
        for r in conn.execute(
            """SELECT n.id, n.title FROM links l JOIN notes n ON n.id = l.src_id
               WHERE l.dst_title = ? AND l.src_id <> ? ORDER BY n.title""", (n["title"], note_id))
    ]
    return {
        "id": n["id"], "title": n["title"], "body": n["body"], "pinned": bool(n["pinned"]),
        "created_at": n["created_at"], "updated_at": n["updated_at"], "words": words(n["body"]),
        "tags": tags, "outgoing": outgoing, "backlinks": backlinks,
    }
