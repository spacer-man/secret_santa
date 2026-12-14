"""Private commands on the dedicated rehearsal bot."""

from datetime import UTC, datetime

from aiogram import F, Router
from aiogram.filters import Command, CommandObject
from aiogram.types import Message

import timezones
from configs import rehearsal
from services import rehearsal as runs

router = Router(name="rehearsal")

HELP = """Один старт для всех участников тестового бота.
⏳ /rehearse +2 — через две минуты
📅 /rehearse ДД.ММ.ГГГГ ЧЧ:ММ UTC+5
🎁 /rehearse now — сейчас
✖️ /rehearse cancel — отменить до старта
📊 /rehearse — обновить статус"""


async def report(args: str, now: datetime) -> str:
    note = ""
    if args.lower() == "cancel":
        note = "Старт отменён." if await runs.cancel(now) else "Нет будущего старта для отмены."
    elif args:
        try:
            plan = runs.parse_start(args, now)
        except ValueError as err:
            return f"{err}\n\n{HELP}"
        if not await runs.schedule(plan):
            note = "Старт уже назначен. Расписание сохранено без изменений."

    plan = await runs.scheduled()
    users, boxes, opened = await runs.progress()
    status = "Время пока не выбрано."
    if plan:
        start = runs.start_time(plan)
        local = timezones.local_now(plan.timezone, start)
        status = f"Старт {local:%d.%m.%Y в %H:%M:%S} {plan.timezone}."
        if now >= start:
            status += " Рассылка завершена." if now >= start + runs.WINDOW else " Репетиция идёт."
    return "\n".join(
        filter(
            None,
            (
                f"🎄 Репетиция · {rehearsal.NAME}",
                note,
                status,
                f"Участников — {users} · Коробок — {boxes} · Открыто — {opened}",
                "\n" + HELP
                if not plan or now < runs.start_time(plan)
                else "Для следующей репетиции запусти стенд с новым именем REHEARSAL.",
            ),
        )
    )


@router.message(Command("rehearse"), F.chat.type == "private")
async def rehearse(message: Message, command: CommandObject) -> None:
    if not rehearsal.NAME or not message.from_user or message.from_user.id not in rehearsal.ADMINS:
        return
    await message.answer(
        await report((command.args or "").strip(), datetime.now(UTC)), parse_mode=None
    )
