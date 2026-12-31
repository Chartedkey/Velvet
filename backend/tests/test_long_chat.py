"""Synthetic long histories, real SQLite and loopback Ollama only."""
import json
import time

import pytest

from test_dialogue import API, MESSAGES, done, enable, lab as dialogue_lab, send, state
from test_lab021 import chats
from velvet import history, recall
from velvet.db import tables

lab = dialogue_lab
MEM = API + "/memories"
REVIEW = json.dumps({
    "summary": {"content": "Говорили о новом доме.", "keywords": "новоселье, квартира"},
    "facts": [{"category": "События", "source": 2, "content": "Переехал в Казань.", "keywords": "новоселье"}],
}, ensure_ascii=False)


def fill(lab, count):
    with lab.client.app.state.engine.begin() as conn:
        for start in range(0, count, 1000):
            messages, jobs = [], []
            for i in range(start, min(start + 1000, count)):
                key = f"1000-{i:06}"
                item = {"id": key, "role": "assistant" if i % 2 else "user", "provider": "ollama",
                        "_persona": lab.owner, "content": f"№{i:06} " + "Текст. " * 12}
                if i % 2:
                    item["source"] = f"1000-{i-1:06}"
                    jobs.append({"id": key, "data": {"id": key, "_persona": lab.owner, "status": "completed",
                                                      "params": {"request_id": f"long-{i}"}}})
                messages.append({"id": key, "data": item})
            conn.execute(tables["messages"].insert(), messages)
            conn.execute(tables["jobs"].insert(), jobs)


@pytest.mark.parametrize("count", (10000, 50000))
def test_long_chat_pages_and_payload(lab, count):
    enable(lab)
    fill(lab, count)
    start = time.monotonic()
    last = state(lab)
    assert last["older"] and not last["newer"] and len(last["messages"]) == history.PAGE
    assert len(json.dumps(last)) < 60000 and not last["jobs"]
    before = last["messages"][0]["id"]
    args = {"persona": lab.owner, "before": before}
    page = lab.client.get(MESSAGES, params=args).json()
    assert len(page["messages"]) == history.PAGE and page["older"] and page["newer"]
    assert page["messages"][-1]["id"] < before
    after = {"persona": lab.owner, "after": page["messages"][-1]["id"]}
    assert lab.client.get(MESSAGES, params=after).json()["messages"] == last["messages"]
    assert lab.client.get(MESSAGES, params={**args, "persona": "other"}).status_code == 409
    print(count, "state + navigation ms", round((time.monotonic() - start) * 1000), "page", len(last["messages"]))
    assert send(lab, key="long-1").endswith("1000-000001")
    done(lab, send(lab))
    body, = chats(lab)
    turns = [m for m in body["messages"] if m["role"] != "system"]
    assert len(turns) == 31 and body["options"]["num_ctx"] == 4096
    assert turns[0]["content"].startswith(f"№{count-30:06}")
    result = state(lab)["messages"][-1]
    assert result["usage"]["prompt"] == 9
    assert result["usage"]["history"] == 30
    assert result["usage"]["peak_ram"] > 0 and result["usage"]["peak_vram"] == 1288


def six(lab):
    lab.reply = "Ответ"
    for i in range(6):
        done(lab, send(lab, "Переехал в Казань" if i == 1 else f"Вопрос {i}", f"q-{i}"))
    assert not state(lab)["memories"]


def test_private_review_approval_and_removal(lab):
    enable(lab)
    six(lab)
    lab.replies = [("Ответ 7", "stop"), (REVIEW, "stop")]
    result = done(lab, send(lab, "После эпизода"))
    assert result["text"] == "Ответ 7" and "новоселье" not in str(result)
    review = chats(lab)[-1]
    assert review["format"]["type"] == "object" and review["options"]["num_ctx"] == 4096
    assert "После эпизода" not in str(review) and "Переехал" in str(review)
    summary, fact = sorted(state(lab)["memories"], key=lambda row: row["category"] != "Резюме")
    assert fact["status"] == summary["status"] == "draft"
    sources = lab.client.get(MEM + "/" + summary["id"] + "/sources").json()
    assert len(sources) == 12 and sources[2]["content"] == "Переехал в Казань"
    lab.replies = [("Хорошо", "stop")] * 3
    done(lab, send(lab, "Дальше", "more"))
    assert "Факт из памяти" not in str(chats(lab)[-1])
    assert lab.client.delete(MEM + "/" + summary["id"]).is_success
    detail = MEM + "/" + fact["id"]
    saved = lab.client.put(detail, json={"content": "Живёт в Казани", "keywords": "переезд",
                                         "source": fact["source"]}).json()
    assert saved["status"] == "confirmed"
    assert lab.client.get(MEM, params={"query": "новоселье"}).json() == [saved]
    done(lab, send(lab, "Как обустроился?", "next"))
    assert "Живёт в Казани" in str(chats(lab)[-1])
    assert lab.client.delete(detail).is_success
    done(lab, send(lab, "Вечер", "end"))
    assert "Живёт в Казани" not in str(chats(lab)[-1]) and not state(lab)["memories"]


def test_bad_review_cannot_replace_answer(lab):
    enable(lab)
    six(lab)
    lab.replies = [("Готовый ответ", "stop"), (REVIEW.replace('"source": 2', '"source": 9'), "stop")]
    done(lab, send(lab))
    data = state(lab)
    assert data["messages"][-1]["content"] == "Готовый ответ"
    assert data["messages"][-1]["review_failed"] and not data["memories"]


def test_clear_forgets_unprocessed_episode(lab):
    enable(lab)
    six(lab)
    assert lab.client.delete(MEM).is_success
    done(lab, send(lab))
    assert len(chats(lab)) == 7


def test_only_confirmed_pinned_and_related_notes_rank_first():
    rows = [{"content": word, "id": str(i), "pinned": i == 1}
            for i, word in enumerate(("Переехал", "Имя", "Море", "Чай"))]
    assert recall.rank(rows, "Как новоселье?", 2) == [rows[1], rows[0]]
    assert recall.rank(rows, "Как новоселье?", 4, matching=True) == [rows[0]]


def test_skip_summary_keeps_finished_answer(lab, monkeypatch):
    enable(lab)
    six(lab)
    original = lab.rm.infer

    async def cancel_review(api, job, body, cancel, model):
        if isinstance(body, recall.ReviewRequest):
            cancel.set()
            return
        await original(api, job, body, cancel, model)

    monkeypatch.setattr(lab.rm, "infer", cancel_review)
    assert done(lab, send(lab))["text"] == "Ответ"
    assert not state(lab)["memories"]


def test_suggestions_off_still_keeps_history(lab):
    enable(lab, memory_config={"enabled": True, "suggest": False})
    six(lab)
    done(lab, send(lab))
    assert len(chats(lab)) == 7 and "Вопрос 0" in str(chats(lab)[-1])


def test_retry_hidden_across_pages_and_personas(lab):
    enable(lab)
    first = lab.owner
    fill(lab, 120)
    with lab.client.app.state.engine.begin() as conn:
        item = {"id": "1100", "role": "assistant", "provider": "ollama", "source": "1000-000118",
                "_persona": lab.owner, "content": "Замена", "supersedes": "1000-000119"}
        conn.execute(tables["messages"].insert().values(id=item["id"], data=item))
    data = state(lab)
    old = lab.client.get(MESSAGES, params={"persona": first, "before": data["messages"][0]["id"]}).json()
    assert "1000-000119" not in [m["id"] for m in old["messages"] + data["messages"]]
    done(lab, send(lab))
    assert "Замена" in str(chats(lab)[0]) and "№000119" not in str(chats(lab)[0])
    enable(lab)
    assert lab.owner != first
    assert len(state(lab)["messages"]) == 1
    assert lab.client.get(MESSAGES, params={"persona": first}).status_code == 409
