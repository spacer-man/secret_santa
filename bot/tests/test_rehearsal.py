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
        "01.01.2027",
    ):
        with pytest.raises(ValueError):
            runs.parse_start(invalid, NOW)


@pytest.fixture
def isolated(monkeypatch):
    asyncio.set_event_loop(asyncio.new_event_loop())
    monkeypatch.setattr(rehearsal, "NAME", "test")
    monkeypatch.setattr(rehearsal, "ADMINS", {11, 101, 102, 103, 104, *range(201, 207), 301})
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
    assert client.get("/api/me", headers=headers).json()["rehearsal"]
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
        with monkeypatch.context() as revoked:
            revoked.setattr(rehearsal, "ADMINS", {102})
            assert client.get("/api/inbox", headers=headers).json() == []
            assert client.post(url, headers=headers, json={"reaction": "❤️"}).status_code == 422
        run(register_late())
        run(restarted.check_ny_and_send_wishes(start + runs.WINDOW))
        assert run(runs.progress()) == (3, 2, 1)
        with patch("api.app.datetime") as clock:
            clock.now.return_value = start + runs.WINDOW
            late_headers = {"Authorization": "tma " + init_data(104)}
            assert client.get("/api/gift", headers=late_headers).json() == {"status": "closed"}
            assert client.get("/api/gift", headers=headers).json()["status"] == "opened"


def test_local_start_for_each_timezone(isolated):
    # The same calendar date crosses two UTC dates, including fractional offsets.
    zones = {
        201: "UTC+14",
        202: "UTC+5:45",
        203: "UTC+5",
        204: "UTC+3",
        205: "UTC-3:30",
        206: "UTC-12",
    }
    starts = {
        201: datetime(2026, 12, 13, 5, 30, tzinfo=UTC),
        202: datetime(2026, 12, 13, 13, 45, tzinfo=UTC),
        203: datetime(2026, 12, 13, 14, 30, tzinfo=UTC),
        204: datetime(2026, 12, 13, 16, 30, tzinfo=UTC),
        205: datetime(2026, 12, 13, 23, tzinfo=UTC),
        206: datetime(2026, 12, 14, 7, 30, tzinfo=UTC),
    }

    async def seed():
        async with db.new_db_session() as session:
            session.add_all(
                [User(telegram_id=uid, timezone=tz, notify="telegram") for uid, tz in zones.items()]
            )
            await session.commit()

    run(seed())
    command = "13.12.2026 19:30"
    assert "UTC+14" in run(report("13.12.2026 05:30", NOW))
    assert run(runs.scheduled()) is None
    status = run(report(command, NOW))
    assert "по времени каждого" in status and "UTC+14" in status
    assert run(runs.cancel(starts[201] - timedelta(seconds=1)))
    run(report(command, NOW))
    assert not run(runs.cancel(starts[201]))

    bot = AsyncMock()
    client = TestClient(api.app)
    sent = []
    with patch("api.app.datetime") as clock:
        for uid, start in starts.items():
            headers = {"Authorization": "tma " + init_data(uid)}
            # Each worker reads the persisted plan, even after the first zone's window ends.
            mailer = MailerService(bot, delivery_service)
            clock.now.return_value = start - timedelta(seconds=1)
            run(mailer.check_ny_and_send_wishes(clock.now.return_value))
            assert bot.send_photo.await_count == len(sent)
            for path in ("/api/me", "/api/gift"):
                payload = client.get(path, headers=headers).json()
                assert payload["local_start"]
                assert datetime.fromisoformat(payload["new_year_at"]) == start
            assert client.post("/api/gift/open", headers=headers).status_code == 409
            clock.now.return_value = start
            run(mailer.check_ny_and_send_wishes(start))
            run(mailer.check_ny_and_send_wishes(start + timedelta(seconds=5)))
            sent.append(uid)
            assert [call.kwargs["chat_id"] for call in bot.send_photo.await_args_list] == sent
            assert client.get("/api/gift", headers=headers).json()["status"] == "ready"
            if uid == 201:
                assert "Ближайший старт · UTC+5:45" in run(report("", start))
    assert run(runs.progress()) == (6, 6, 0)


def test_local_rehearsal_follows_profile_until_delivery(isolated):
    client = TestClient(api.app)
    headers = {"Authorization": "tma " + init_data(301)}

    def move(zone):
        return client.put("/api/me", headers=headers, json={"timezone": zone}).json()

    move("UTC-3:30")
    # UTC has passed the requested clock time, but the participant has not.
    assert "по времени каждого" in run(report("12.12.2026 15:00", NOW))
    assert run(runs.cancel(NOW))
    run(report("12.12.2026 15:00", NOW))
    bot = AsyncMock()
    mailer = MailerService(bot, delivery_service)
    start = NOW + timedelta(hours=2, minutes=30)
    assert datetime.fromisoformat(move("UTC-5")["new_year_at"]) == start + timedelta(minutes=90)
    run(mailer.check_ny_and_send_wishes(start))
    bot.send_photo.assert_not_called()
    move("UTC-3:30")
    with patch("services.push.send", new_callable=AsyncMock):
        run(mailer.check_ny_and_send_wishes(start + timedelta(minutes=1)))
        move("UTC-5")
        run(mailer.check_ny_and_send_wishes(start + timedelta(minutes=90)))
    bot.send_photo.assert_awaited_once()


def test_mini_app_admin_controls(isolated, monkeypatch):
    client = TestClient(api.app)
    admin = {"Authorization": "tma " + init_data(11)}
    moderator = {"Authorization": "tma " + init_data(1)}
    url = "/api/rehearsal"
    assert client.get(url).status_code == 401
    client.put("/api/me", headers=admin, json={"timezone": "UTC+3"})
    client.put("/api/me", headers=moderator, json={"timezone": "UTC+14"})
    assert client.get("/api/me", headers=admin).json()["manage_rehearsal"]
    me = client.get("/api/me", headers=moderator).json()
    assert not me["manage_rehearsal"] and not me["rehearsal"]
    for method in ["GET", "POST", "DELETE"]:
        assert (
            client.request(method, url, headers=moderator, json={"mode": "now"}).status_code == 404
        )
    assert client.get(url, headers=admin).json()["state"] == "idle"
    with patch("api.rehearsal.datetime") as clock:
        clock.now.return_value = NOW
        body = {"mode": "scheduled", "local_time": "2026-12-12T19:30", "timezone": "local"}
        for invalid in [
            dict(body, timezone="UTC+99"),
            dict(body, local_time="2026-12-12T18:00"),
            dict(body, local_time="2026-12-12T19:30Z"),
            {"mode": "now", "recipients": "all"},
        ]:
            assert client.post(url, headers=admin, json=invalid).status_code == 422
        past = client.post(url, headers=admin, json=dict(body, local_time="2026-12-12T18:00"))
        assert past.json()["detail"] == "past:UTC+3"
        plan = client.post(url, headers=admin, json=body).json()
        assert plan["state"] == "scheduled" and plan["participants"] == 1
        assert plan["next_zone"] == "UTC+3"
        assert "19:30" in run(report("", NOW))
        assert client.get("/api/me", headers=moderator).json()["new_year_at"] is None
        assert client.post(url, headers=admin, json=body).status_code == 409
        assert client.delete(url, headers=admin).json()["state"] == "idle"
        assert (
            client.post(url, headers=admin, json=dict(body, timezone="UTC+0")).json()["timezone"]
            == "UTC+0"
        )
        assert "отменён" in run(report("cancel", NOW))
        assert client.post(url, headers=admin, json={"mode": "now"}).json()["state"] == "running"
        assert client.delete(url, headers=admin).status_code == 409
    monkeypatch.setattr(rehearsal, "NAME", "")
    assert client.get(url, headers=admin).status_code == 404
    assert not client.get("/api/me", headers=admin).json()["manage_rehearsal"]


@pytest.mark.parametrize("local", [False, True])
def test_admin_only_mail_and_old_boxes(isolated, monkeypatch, local):
    admin = User(
        telegram_id=11, timezone="UTC+3", notify="telegram,push,email", email="admin@example.com"
    )
    other = User(telegram_id=1, timezone="UTC+3", email="other@example.com")
    unlinked = User(timezone="UTC+14", email="unlinked@example.com")

    async def seed():
        async with db.new_db_session() as session:
            session.add_all([admin, other, unlinked])
            await session.flush()
            session.add(
                Wish(
                    author_id=other.id,
                    timestamp=NOW,
                    text="Письмо участника",
                    valid_status=ValidStatus.APPROVED,
                )
            )
            await session.commit()

    run(seed())
    assert run(runs.participant_zones()) == ["UTC+3"]
    plan = runs.parse_start("12.12.2026 19:30" if local else "now", NOW)
    assert run(runs.schedule(plan))
    bot = AsyncMock()
    with (
        patch("services.push.send", new_callable=AsyncMock) as push,
        patch("services.email.send", new_callable=AsyncMock) as email,
    ):
        run(
            MailerService(bot, delivery_service).check_ny_and_send_wishes(
                NOW + timedelta(minutes=31)
            )
        )
        bot.send_photo.assert_awaited_once()
        assert bot.send_photo.await_args.kwargs["chat_id"] == 11
        push.assert_awaited_once()
        assert push.await_args and push.await_args.args[0] == admin.id
        email.assert_awaited_once()
        assert email.await_args and email.await_args.args[0] == admin.email
    assert run(runs.progress()) == (1, 1, 0)
    assert not run(delivery_service.mark_notified(other.id, plan.year))
    assert not run(delivery_service.mark_notified(unlinked.id, plan.year))
    client = TestClient(api.app)
    for uid in (1, 11):
        headers = {"Authorization": "tma " + init_data(uid)}
        if uid == 11:
            assert (
                client.post("/api/gift/open", headers=headers).json()["delivery"]["letters"] == []
            )
            monkeypatch.setattr(rehearsal, "ADMINS", frozenset())
        assert client.get("/api/gift", headers=headers).json() == {"status": "closed"}
        assert client.post("/api/gift/open", headers=headers).status_code == 409
        assert client.get("/api/inbox", headers=headers).json() == []
        assert run(delivery_service.open(uid)) is None
