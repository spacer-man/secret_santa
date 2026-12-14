"""Real mailer, gift API and ledger, with external transports replaced."""

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest
from aiogram import Bot, Dispatcher
from aiogram.types import Update
from fastapi.testclient import TestClient

import db
from api import app as api
from configs import rehearsal
from db.models import User, ValidStatus, Wish
from handlers.depends import delivery_service
from handlers.rehearsal import report, router
from helpers import TOKEN, init_data, run
from services import mandarins
from services import rehearsal as runs
from services.mailer import MailerService

NOW = datetime(2026, 12, 12, 16, tzinfo=UTC)


def test_separate_databases():
    base = "sqlite+aiosqlite:////tmp/santa.db"
    assert rehearsal.database_url(base, "") == base
    assert rehearsal.database_url(base, "a") == base + ".rehearsal_a"
    pg = "postgresql+asyncpg://user:pass@db/santa"
    assert rehearsal.database_url(pg, "b") == pg + "_rehearsal_b"
    with pytest.raises(ValueError):
        rehearsal.database_url(base, "../santa")
    with pytest.raises(ValueError):
        rehearsal.database_url("sqlite+aiosqlite:///:memory:", "test")


def test_parse_start():
    assert runs.start_time(runs.parse_start("now", NOW)) == NOW
    assert runs.start_time(runs.parse_start("+2", NOW)) == NOW + timedelta(minutes=2)
    assert runs.start_time(runs.parse_start("12.12.2026 22:00 utc+5:45", NOW)) == NOW + timedelta(
        minutes=15
    )
    for invalid in (
        "+0",
        "+1441",
        "12.12.2026 21:00 UTC+5",
        "31.11.2026 11:00 UTC+3",
        "12.12.2026 22:00 UTC+27",
        "01.01.2027 23:00",
    ):
        with pytest.raises(ValueError):
            runs.parse_start(invalid, NOW)


@pytest.fixture
def isolated(monkeypatch):
    asyncio.set_event_loop(asyncio.new_event_loop())
    monkeypatch.setattr(rehearsal, "NAME", "test")
    monkeypatch.setattr(rehearsal, "ADMINS", {11})
    run(db.setup_relations(drop_if_exist=True))


def test_private_admin_command(isolated, monkeypatch):
    bot = Bot(TOKEN)
    dp = Dispatcher()
    dp.include_router(router)

    async def command(sender: int, chat: str = "private"):
        update = Update.model_validate(
            {
                "update_id": 1,
                "message": {
                    "message_id": 1,
                    "date": 1,
                    "chat": {"id": sender, "type": chat},
                    "from": {"id": sender, "is_bot": False, "first_name": "Test"},
                    "text": "/rehearse +2",
                },
            }
        )
        await dp.feed_update(bot, update)

    with patch("aiogram.types.Message.answer", new_callable=AsyncMock) as answer:
        run(command(12))
        run(command(11, "group"))
        assert not run(runs.scheduled())
        answer.assert_not_called()
        run(command(11))
        answer.assert_awaited_once()
        assert run(runs.scheduled())
        monkeypatch.setattr(rehearsal, "NAME", "")
        assert not run(runs.scheduled())
        assert not run(runs.schedule(runs.parse_start("now", NOW)))
        assert not run(runs.cancel(NOW))
        with pytest.raises(ValueError):
            run(delivery_service.pending_recipients(None, 2027))
        run(command(11))
        answer.assert_awaited_once()


def test_cancel_and_restart(isolated):
    assert "Время пока не выбрано" in run(report("", NOW))
    assert "22:30" in run(report("12.12.2026 22:30 UTC+5:30", NOW))
    assert "уже назначен" in run(report("now", NOW))
    assert "отменён" in run(report("cancel", NOW))
    assert run(runs.scheduled()) is None
    assert "Репетиция идёт" in run(report("now", NOW))
    assert not run(runs.cancel(NOW))


def test_rehearsal_flow(isolated, monkeypatch):
    alice = User(telegram_id=101, timezone="UTC+5", notify="telegram")
    bob = User(telegram_id=102, timezone="UTC-3:30", notify="email,push", email="bob@example.com")
    deleted = User(telegram_id=103, timezone="UTC+5", deleted_at=NOW)
    late = User(telegram_id=104, timezone="UTC+1", notify="telegram")

    async def seed():
        async with db.new_db_session() as session:
            session.add_all([alice, bob, deleted])
            await session.flush()
            session.add(
                Wish(
                    author_id=bob.id,
                    timestamp=NOW,
                    text="Праздник к нам приходит!",
                    valid_status=ValidStatus.APPROVED,
                )
            )
            await session.commit()

    async def balances():
        async with db.new_db_session() as session:
            return await mandarins.balance(session, alice.id), await mandarins.balance(
                session, bob.id
            )

    async def register_late():
        async with db.new_db_session() as session:
            session.add(late)
            await session.commit()

    run(seed())
    bot = AsyncMock()
    monkeypatch.setitem(api.state, "bot", bot)
    mailer = MailerService(bot, delivery_service)
    client = TestClient(api.app)
    headers = {"Authorization": "tma " + init_data(101)}
    assert client.get("/api/config").json()["rehearsal"]
    assert client.get("/api/gift", headers=headers).json()["new_year_at"] is None
    run(mailer.check_ny_and_send_wishes(datetime(2027, 1, 1, tzinfo=UTC)))
    assert run(runs.progress()) == (2, 0, 0)
    assert run(runs.schedule(runs.parse_start("+2", NOW)))
    start = NOW + timedelta(minutes=2)
    run(mailer.check_ny_and_send_wishes(start - timedelta(seconds=1)))
    assert client.post("/api/gift/open", headers=headers).status_code == 409
    with patch("api.app.datetime") as clock:
        clock.now.return_value = NOW
        waiting = client.get("/api/gift", headers=headers).json()
        assert datetime.fromisoformat(waiting["new_year_at"]) == start
    assert run(runs.progress()) == (2, 0, 0)

    with (
        patch("services.push.send", new_callable=AsyncMock) as push,
        patch("services.email.send", new_callable=AsyncMock) as email,
    ):
        run(mailer.check_ny_and_send_wishes(start))
        # Another process starts up later. Already notified users stay out of its queue.
        restarted = MailerService(bot, delivery_service)
        run(restarted.check_ny_and_send_wishes(start + timedelta(minutes=1)))
        assert not run(delivery_service.mark_notified(alice.id, 2027))
        bot.send_photo.assert_awaited_once()
        assert bot.send_photo.await_args.kwargs["chat_id"] == 101
        push.assert_awaited_once()
        email.assert_awaited_once()
        assert email.await_args and email.await_args.args[0] == bob.email
        assert run(runs.progress()) == (2, 2, 0)
        assert client.get("/api/gift", headers=headers).json()["status"] == "ready"
        gift = client.post("/api/gift/open", headers=headers).json()["delivery"]
        (letter,) = gift["letters"]
        assert letter["wish"]["text"] == "Праздник к нам приходит!"
        assert client.post("/api/gift/open", headers=headers).json()["delivery"] == gift
        assert run(balances()) == (50, 20)
        url = f"/api/inbox/{letter['id']}/react"
        for _ in range(2):
            assert (
                client.post(
                    url, headers=headers, json={"reaction": "🔥", "reply": "Спасибо!"}
                ).status_code
                == 200
            )
        assert run(balances()) == (50, 35)
        assert run(runs.progress()) == (2, 2, 1)
        run(register_late())
        run(restarted.check_ny_and_send_wishes(start + runs.WINDOW))
        assert run(runs.progress()) == (3, 2, 1)
        with patch("api.app.datetime") as clock:
            clock.now.return_value = start + runs.WINDOW
            late_headers = {"Authorization": "tma " + init_data(104)}
            assert client.get("/api/gift", headers=late_headers).json() == {"status": "closed"}
            assert client.get("/api/gift", headers=headers).json()["status"] == "opened"
