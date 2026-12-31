"""Long intermediate descriptions on a loopback Ollama, no user images."""
import json

import pytest

import test_lab
from test_lab021 import DIRECT, FULL, MODEL, PAIR, begin, chats, finish, setup_series
from test_lab022 import SAME
from test_lab023 import configure
from velvet.ai_lab import ollama, reactions

lab = test_lab.lab


@pytest.mark.parametrize("stage", ["vision", "interpret"])
@pytest.mark.parametrize("draft,reason,issue", [("Начало без конца", "length", "limit"),
                                                ("д"*4001, "stop", "characters")])
def test_short_retry_replaces_original(lab, stage, draft, reason, issue):
    setup_series(lab)
    configure(lab)
    n = 0 if stage == "vision" else 1
    lab.replies.insert(n, (draft, reason))
    result = finish(lab, begin(lab, routes=[SAME]))
    assert result["status"] == "completed" and not lab.loaded
    assert draft not in str(result) and draft not in str(chats(lab))
    messages = chats(lab)
    assert len(messages) == 4
    first, retry = messages[n:n+2]
    assert first["messages"][1:] == retry["messages"][1:]
    assert "одно законченное предложение" in retry["messages"][0]["content"]
    assert retry["options"] == first["options"] and first["options"]["num_gpu"] > 0
    assert bool(retry["messages"][-1].get("images")) == (stage == "vision")
    assert "images" not in str(messages[-1])
    answer, = result["answers"]
    assert answer["observation"] == "Ужин" and answer["summary"] == "После спорта"
    stats = answer["steps"][n]
    assert stats["tokens"] == 10 and stats["tokens_s"] == 10 and not stats["limited"]
    assert stats["brief_attempts"] == [{"tokens": 5, "chars": len(draft), "issue": issue},
                                       {"tokens": 5, "chars": len(answer["summary" if n else "observation"]), "issue": None}]


def test_character_boundary(lab):
    setup_series(lab)
    lab.replies[0] = ("а"*4000, "stop")
    result = finish(lab, begin(lab, routes=[PAIR]))
    assert len(result["answers"][0]["observation"]) == 4000 and len(chats(lab)) == 2


@pytest.mark.parametrize("retry,reason,expected", [("В кафе тепло! хвост", "length", "В кафе тепло!"),
                                                    ("", "length", "На столе кофе."),
                                                    ("я"*4001 + ".", "stop", "На столе кофе.")])
def test_partial_is_explicit_and_never_forwards_unfinished_text(lab, retry, reason, expected):
    setup_series(lab)
    lab.replies = [("На столе кофе. хвост", "length"), (retry, reason), ("Ответ", "stop")]
    result = finish(lab, begin(lab, routes=[PAIR]))
    answer, = result["answers"]
    assert answer["observation"] == expected and answer["steps"][0]["partial"]
    assert json.loads(chats(lab)[2]["messages"][-1]["content"])["observation"] == expected
    assert "хвост" not in str(result) and not lab.loaded


def test_no_sentences_retry_keeps_only_validated_step(lab):
    setup_series(lab)
    lab.replies = [("На столе кофе.", "stop"), ("черновик", "length"), ("б"*4001, "stop")]
    result = finish(lab, begin(lab, routes=[FULL]))
    assert result["stage"] == "interpret" and len(chats(lab)) == 3 and not lab.loaded
    assert "лимит токенов" in result["error"] and "4001 симв." in result["error"]
    assert "черновик" not in str(result)
    lab.replies = [("Завтрак.", "stop"), ("Доброе утро!", "stop")]
    resumed = finish(lab, begin(lab, routes=[FULL], retry=result["retry"]))
    assert resumed["answers"][0]["steps"][0]["reused"]
    assert "images" not in str(chats(lab)[3:])


def test_one_shared_description_for_blind_series(lab):
    setup_series(lab)
    lab.replies = [("в"*4002, "stop"), ("Кафе.", "stop"), ("Один", "stop"), ("Два", "stop")]
    job = finish(lab, begin(lab, mode="compare", blind=True, shared=True, routes=[PAIR, dict(PAIR, reply=MODEL)]))
    assert len(chats(lab)) == 4 and len(job["shared_metrics"]["brief_attempts"]) == 2
    assert [a["observation"] for a in job["answers"]] == ["Кафе."]*2


def test_review_only_retries_intermediate(lab):
    setup_series(lab)
    lab.replies = [("Долго", "length"), ("Кадр.", "stop"),
                   (json.dumps({"reply": "Готово", "positive": "a cafe"}), "stop")]
    result = finish(lab, begin(lab, mode="review", routes=[PAIR]))
    assert result["answers"][0]["positive"] == "a cafe"
    assert ["format" in m for m in chats(lab)] == [False, False, True]


def test_direct_keeps_continuation(lab):
    setup_series(lab)
    lab.replies = [("Это", "length"), (" кафе.", "stop")]
    result = finish(lab, begin(lab, routes=[DIRECT]))
    assert result["answers"][0]["text"] == "Это кафе."
    assert "Продолжи" in chats(lab)[1]["messages"][-1]["content"]


def test_cancel_before_short_retry(lab, monkeypatch):
    setup_series(lab)
    lab.replies = [("Начало", "length")]
    original = ollama.complete

    async def cancel_after_first(api, request, keep, job, start, before_retry, cancel, layers):
        await original(api, request, keep, job, start, before_retry, cancel, layers)
        cancel.set()

    monkeypatch.setattr(ollama, "complete", cancel_after_first)
    result = finish(lab, begin(lab, routes=[PAIR]))
    assert result["status"] == "cancelled" and len(chats(lab)) == 1 and not lab.loaded


def test_complete_sentences_before_cutoff():
    assert reactions.complete_sentences("А. «Б!» ещё") == "А. «Б!»"
    assert reactions.complete_sentences("Кофе. " + "в"*4010 + ".") == "Кофе."
    assert not reactions.complete_sentences("в"*4000 + ".")
    assert not reactions.complete_sentences("... !!!")
