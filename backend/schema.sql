-- Constellation schema
-- A note is a star. A [[wikilink]] in its body is an edge. Everything derived
-- from the body (links, tags, search index) is rebuilt on every save.

CREATE TABLE IF NOT EXISTS notes (
    id         INTEGER PRIMARY KEY,
    title      TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(trim(title)) > 0),
    body       TEXT NOT NULL DEFAULT '',
    pinned     INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Append-only history. Edits made within a short window are folded into the
-- latest snapshot so autosave does not flood the timeline.
CREATE TABLE IF NOT EXISTS note_revisions (
    id         INTEGER PRIMARY KEY,
    note_id    INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_revisions_note ON note_revisions(note_id, created_at);
CREATE INDEX IF NOT EXISTS idx_revisions_day  ON note_revisions(created_at);

-- Links point at a TITLE, not an id. A link to a note that does not exist yet
-- is a "ghost" and resolves the moment a note with that title appears.
CREATE TABLE IF NOT EXISTS links (
    src_id    INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    dst_title TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (src_id, dst_title)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_links_dst ON links(dst_title);

CREATE TABLE IF NOT EXISTS tags (
    id   INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS note_tags (
    note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id)  ON DELETE CASCADE,
    PRIMARY KEY (note_id, tag_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag_id);

-- Full-text index (external content, kept in sync by triggers).
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
    title, body, content='notes', content_rowid='id', tokenize='porter unicode61'
);
CREATE TRIGGER IF NOT EXISTS notes_ai AFTER INSERT ON notes BEGIN
    INSERT INTO notes_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;
CREATE TRIGGER IF NOT EXISTS notes_ad AFTER DELETE ON notes BEGIN
    INSERT INTO notes_fts(notes_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
END;
CREATE TRIGGER IF NOT EXISTS notes_au AFTER UPDATE OF title, body ON notes BEGIN
    INSERT INTO notes_fts(notes_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
    INSERT INTO notes_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;
CREATE TRIGGER IF NOT EXISTS notes_touch AFTER UPDATE OF title, body ON notes BEGIN
    UPDATE notes SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = new.id;
END;

-- Resolved edges only (ghost links have no destination row).
CREATE VIEW IF NOT EXISTS v_edges AS
    SELECT l.src_id, n.id AS dst_id
    FROM links l JOIN notes n ON n.title = l.dst_title
    WHERE n.id <> l.src_id;

CREATE VIEW IF NOT EXISTS v_note_stats AS
    SELECT n.id, n.title,
           (SELECT count(*) FROM links l WHERE l.src_id = n.id)                              AS out_degree,
           (SELECT count(*) FROM links l WHERE l.dst_title = n.title AND l.src_id <> n.id)  AS in_degree,
           (SELECT count(*) FROM note_revisions r WHERE r.note_id = n.id)                    AS revisions
    FROM notes n;
