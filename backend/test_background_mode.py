import asyncio

import pytest

import background_mode as bg


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    monkeypatch.delenv("BACKGROUND_JOBS", raising=False)


def test_default_is_all_so_nothing_changes():
    assert bg.mode() == "all"
    assert bg.jobs_enabled() and bg.warmers_enabled()


@pytest.mark.parametrize("value,jobs,warmers", [
    ("all", True, True), ("web", False, True), ("worker", True, False),
    ("WEB", False, True), (" Worker ", True, False),
    ("typo", True, True), ("", True, True),   # unknown value never switches jobs off
])
def test_modes(monkeypatch, value, jobs, warmers):
    monkeypatch.setenv("BACKGROUND_JOBS", value)
    assert bg.jobs_enabled() is jobs
    assert bg.warmers_enabled() is warmers


def test_spawn_job_runs_in_all_and_skips_in_web(monkeypatch):
    ran = []

    async def job():
        ran.append(1)

    async def scenario(mode_value):
        monkeypatch.setenv("BACKGROUND_JOBS", mode_value)
        task = bg.spawn_job(job())
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        return task

    t = asyncio.run(scenario("all"))
    assert ran == [1] and not isinstance(t, bg.NullTask)

    ran.clear()
    t = asyncio.run(scenario("web"))
    assert ran == [] and isinstance(t, bg.NullTask)
    assert t.cancel() is False and t.done() is True   # shutdown code can still call these


def test_spawn_warmer_skips_only_in_worker(monkeypatch):
    ran = []

    async def warm():
        ran.append(1)

    async def scenario(mode_value):
        monkeypatch.setenv("BACKGROUND_JOBS", mode_value)
        task = bg.spawn_warmer(warm())
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        return task

    asyncio.run(scenario("web"))
    assert ran == [1]
    ran.clear()
    t = asyncio.run(scenario("worker"))
    assert ran == [] and isinstance(t, bg.NullTask)


def test_start_job_and_warmer_thread(monkeypatch):
    calls = []
    monkeypatch.setenv("BACKGROUND_JOBS", "web")
    bg.start_job(lambda: calls.append("job"), "x")
    assert calls == []
    monkeypatch.setenv("BACKGROUND_JOBS", "worker")
    bg.start_job(lambda: calls.append("job"), "x")
    assert calls == ["job"]

    class FakeThread:
        name = "t"
        def start(self):
            calls.append("thread")

    bg.start_warmer_thread(FakeThread())          # worker: skipped
    assert calls == ["job"]
    monkeypatch.setenv("BACKGROUND_JOBS", "web")
    bg.start_warmer_thread(FakeThread())
    assert calls == ["job", "thread"]
