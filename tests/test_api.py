import os
import sys
import tempfile
from pathlib import Path

tmp = tempfile.mkdtemp()
os.environ["CONSTELLATION_DB"] = str(Path(tmp) / "test.db")
os.environ["CONSTELLATION_REVISION_WINDOW"] = "0"
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))

import pytest
from fastapi.testclient import TestClient

from main import app


@pytest.fixture(scope="module")
def c():
    with TestClient(app) as client:
        yield client


def titles(res):
    return {n["title"] for n in res.json()}


def test_seeded_on_first_run(c):
    assert "Welcome" in titles(c.get("/api/notes"))
    g = c.get("/api/graph").json()
    assert any(n["ghost"] and n["title"] == "Sleep and consolidation" for n in g["nodes"])
    assert len(g["edges"]) > 8


def test_links_tags_and_ghost_resolution(c):
    a = c.post("/api/notes", json={"title": "Alpha", "body": "See [[Beta]] and [[beta|again]] #one #Two"}).json()
    assert a["tags"] == ["one", "Two"]
    assert a["outgoing"] == [{"title": "Beta", "id": None}]  # deduped, still a ghost
    b = c.post("/api/notes", json={"title": "beta", "body": "back to [[Alpha]]"}).json()
    a = c.get(f"/api/notes/{a['id']}").json()
    assert a["outgoing"][0]["id"] == b["id"]  # ghost resolved by creation, case-insensitive
    assert [x["title"] for x in a["backlinks"]] == ["beta"]


def test_rename_rewrites_links(c):
    ids = {n["title"]: n["id"] for n in c.get("/api/notes").json()}
    c.put(f"/api/notes/{ids['Alpha']}", json={"title": "Alpha Prime"})
    beta = c.get(f"/api/notes/{ids['beta']}").json()
    assert "[[Alpha Prime]]" in beta["body"]
    assert beta["outgoing"][0]["id"] == ids["Alpha"]


def test_title_conflict(c):
    ids = {n["title"]: n["id"] for n in c.get("/api/notes").json()}
    r = c.put(f"/api/notes/{ids['beta']}", json={"title": "ALPHA PRIME"})
    assert r.status_code == 409
    assert c.post("/api/notes", json={"title": "welcome"}).status_code == 409


def test_blank_title_gets_unique_name(c):
    t1 = c.post("/api/notes", json={}).json()["title"]
    t2 = c.post("/api/notes", json={}).json()["title"]
    assert t1 == "Untitled" and t2 == "Untitled 2"


def test_search_stems_and_highlights(c):
    r = c.get("/api/notes", params={"q": "repetition"}).json()
    assert r and r[0]["title"] == "Spaced repetition"  # title hits rank first
    r = c.get("/api/notes", params={"q": "interval"}).json()  # stems to "intervals" in the body
    assert r and r[0]["title"] == "How memory works"
    assert "\u2039" in r[0]["snippet"]
    assert c.get("/api/notes", params={"q": 'weird "" ( * query'}).status_code == 200


def test_tag_filter(c):
    r = c.get("/api/notes", params={"tag": "memory"}).json()
    assert {n["title"] for n in r} == {"How memory works", "Spaced repetition", "Memory palace"}
    assert any(t["name"] == "memory" and t["count"] == 3 for t in c.get("/api/tags").json())


def test_history_and_restore(c):
    n = c.post("/api/notes", json={"title": "Draft", "body": "v1"}).json()
    c.put(f"/api/notes/{n['id']}", json={"body": "v2"})
    c.put(f"/api/notes/{n['id']}", json={"body": "v3"})
    revs = c.get(f"/api/notes/{n['id']}/revisions").json()
    assert len(revs) == 3
    assert c.get(f"/api/notes/{n['id']}/revisions/{revs[0]['id']}").json()["body"] == "v1"
    restored = c.post(f"/api/notes/{n['id']}/revisions/{revs[0]['id']}/restore").json()
    assert restored["body"] == "v1"
    assert len(c.get(f"/api/notes/{n['id']}/revisions").json()) == 4  # restore is itself a snapshot


def test_pin_orders_first(c):
    ids = {n["title"]: n["id"] for n in c.get("/api/notes").json()}
    c.patch(f"/api/notes/{ids['Memory palace']}/pin", json={"pinned": True})
    assert c.get("/api/notes").json()[0]["title"] == "Memory palace"


def test_delete_cascades(c):
    n = c.post("/api/notes", json={"title": "Temp", "body": "[[Nowhere]] #tmp"}).json()
    assert c.delete(f"/api/notes/{n['id']}").status_code == 204
    assert c.get(f"/api/notes/{n['id']}").status_code == 404
    assert "Nowhere" not in {g["title"] for g in c.get("/api/graph").json()["nodes"]}
    assert "tmp" not in {t["name"] for t in c.get("/api/tags").json()}


def test_activity(c):
    a = c.get("/api/activity").json()
    assert a["stats"]["notes"] >= 7 and sum(a["days"].values()) > 10
