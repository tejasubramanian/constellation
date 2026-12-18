"""First-run demo notes so the sky is not empty. Delete data/constellation.db to reseed."""
from db import create_note, update_note

NOTES = [
    ("Welcome", 41,
     "Welcome to Constellation. Every note is a star.",
     "Welcome to Constellation. Every note is a star.\n\n"
     "Link notes with double brackets, like [[Zettelkasten]], and the link becomes a line in the sky. "
     "Link to a note that does not exist yet, like [[Sleep and consolidation]], and it appears as a faint ghost star. "
     "Click the ghost to write it.\n\n"
     "Add #tags anywhere in the text to colour a star. Rename a note and every link to it follows.\n\n"
     "Start with [[How memory works]] or peek at [[Under the hood]].\n\n#start #meta"),
    ("Zettelkasten", 33,
     "A slip-box of small, linked notes.",
     "A slip-box of small, linked notes. Niklas Luhmann used one to write more than seventy books.\n\n"
     "The trick is not the box, it is the links. Each note should say one thing ([[Atomic notes]]) and point at its neighbours. "
     "Over time the links become a map you did not plan, which is where surprising ideas come from.\n\n"
     "Related: [[How memory works]].\n\n#method #writing"),
    ("Atomic notes", 27,
     "One idea per note.",
     "One idea per note.\n\nIf a note needs a heading to separate two thoughts, it is two notes. "
     "Small notes are easier to title, easier to link, and easier to reuse in a [[Zettelkasten]].\n\n#method #writing"),
    ("How memory works", 19,
     "Memory is rebuilt every time it is recalled.",
     "Memory is rebuilt every time it is recalled, not played back.\n\n"
     "Two habits help most: reviewing at growing intervals ([[Spaced repetition]]) and attaching facts to places "
     "([[Memory palace]]). Both lean on [[Sleep and consolidation]], which we have not written about yet.\n\n#memory #science"),
    ("Spaced repetition", 12,
     "Review just before you would forget.",
     "Review just before you would forget.\n\nEach successful recall pushes the next review further out: "
     "a day, three days, a week, a month. Cards that fail come back sooner.\n\n"
     "It pairs well with [[Atomic notes]], since a card tests exactly one fact.\n\n#memory #method"),
    ("Memory palace", 5,
     "Walk a familiar route and leave facts along it.",
     "Walk a familiar route in your head and leave one vivid image at each stop. Recalling the facts is then just walking the route again.\n\n"
     "It is the oldest technique in [[How memory works]] and the one [[Spaced repetition]] cannot replace.\n\n#memory"),
    ("Under the hood", 0,
     "How this app stores everything.",
     "Notes live in SQLite. Links point at titles, so ghost links resolve by themselves when a note is created. "
     "Tags and links are rebuilt from the text on every save. Search uses FTS5 with stemming, so \"remembering\" finds \"remember\".\n\n"
     "Every save is a snapshot in the revision history. Drag the history slider under a note to travel back, then restore.\n\n"
     "Back to [[Welcome]].\n\n#meta"),
]


def seed(conn) -> None:
    for title, days_ago, draft, full in NOTES:
        nid = create_note(conn, title, draft)
        update_note(conn, nid, None, full, force_revision=True)
        revs = [r["id"] for r in conn.execute("SELECT id FROM note_revisions WHERE note_id = ? ORDER BY id", (nid,))]
        for rid, d in zip(revs, [days_ago + 3, days_ago]):
            conn.execute(
                "UPDATE note_revisions SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now',?) WHERE id = ?",
                (f"-{d} days", rid),
            )
        conn.execute(
            "UPDATE notes SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now',?), "
            "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now',?) WHERE id = ?",
            (f"-{days_ago + 3} days", f"-{days_ago} days", nid),
        )
    conn.commit()
