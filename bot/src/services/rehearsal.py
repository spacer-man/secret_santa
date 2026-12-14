"""The test midnight survives restarts. A new named database starts a clean run."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func
from sqlalchemy.exc import IntegrityError
from sqlmodel import col, select

import timezones
from configs import rehearsal
from db import new_db_session
from db.models import Delivery, Rehearsal, User
from services.delivery import current_season_year

WINDOW = timedelta(days=1)


def start_time(plan: Rehearsal) -> datetime:
    return datetime.fromtimestamp(plan.starts_at, UTC)


def parse_start(args: str, now: datetime) -> Rehearsal:
    parts = args.upper().split()
    if parts == ["NOW"]:
        start, tz = now, "UTC+0"
    elif len(parts) == 1 and parts[0].startswith("+") and parts[0][1:].isdigit():
        minutes = int(parts[0][1:])
        if not 1 <= minutes <= 1440:
            raise ValueError("Укажи от 1 до 1440 минут.")
        start, tz = now + timedelta(minutes=minutes), "UTC+0"
    else:
        if len(parts) != 3 or not timezones.is_valid(parts[2]):
            raise ValueError("Формат — /rehearse ДД.ММ.ГГГГ ЧЧ:ММ UTC+5")
        day, clock, tz = parts
        try:
            local = datetime.strptime(f"{day} {clock}", "%d.%m.%Y %H:%M")
            start = local.replace(tzinfo=timezones.tz_from_timeshift(tz)).astimezone(UTC)
        except (ValueError, OverflowError) as err:
            raise ValueError("Проверь дату и время.") from err
        if start <= now:
            raise ValueError("Это время уже прошло. Для старта сейчас напиши /rehearse now.")
    return Rehearsal(starts_at=int(start.timestamp()), timezone=tz, year=current_season_year(start))


async def scheduled() -> Rehearsal | None:
    if not rehearsal.NAME:
        return None
    async with new_db_session() as session:
        return await session.get(Rehearsal, 1)


async def schedule(plan: Rehearsal) -> bool:
    if not rehearsal.NAME:
        return False
    async with new_db_session() as session:
        session.add(plan)
        try:
            await session.commit()
        except IntegrityError:
            await session.rollback()
            if await session.get(Rehearsal, 1):
                return False
            raise
        return True


async def cancel(now: datetime) -> bool:
    if not rehearsal.NAME:
        return False
    async with new_db_session() as session:
        result = await session.scalar(
            delete(Rehearsal)
            .where(col(Rehearsal.starts_at) > int(now.timestamp()))
            .returning(col(Rehearsal.id))
        )
        await session.commit()
        return result is not None


async def progress() -> tuple[int, int, int]:
    async with new_db_session() as session:
        counts = await session.execute(
            select(
                func.count(col(User.id)),
                func.count(col(Delivery.id)),
                func.count(col(Delivery.opened_at)),
            )
            .select_from(User)
            .outerjoin(Delivery, col(Delivery.recipient_id) == User.id)
            .where(col(User.deleted_at).is_(None))
        )
        users, boxes, opened = counts.one()
        return users, boxes, opened
