"""Private commands on the dedicated rehearsal bot."""

from datetime import UTC, datetime

from aiogram import F, Router
from aiogram.filters import Command, CommandObject
from aiogram.types import Message

import timezones
from configs import rehearsal
from services import rehearsal as runs

router = Router(name="rehearsal")

HELP = """🌍 По местному времени каждого участника
/rehearse ДД.ММ.ГГГГ ЧЧ:ММ

🎄 Одновременно для всех
/rehearse ДД.ММ.ГГГГ ЧЧ:ММ UTC+5
⏳ /rehearse +2 — через две минуты
🎁 /rehearse now — сейчас
✖️ /rehearse cancel — отменить до старта
📊 /rehearse — обновить статус"""


async def report(args: str, now: datetime) -> str:
    zones = await runs.participant_zones() or ["UTC+0"]
    note = ""
    if args.lower() == "cancel":
        note = "Старт отменён." if await runs.cancel(now) else "Нет будущего старта для отмены."
    elif args:
        try:
            plan = runs.parse_start(args, now, first_zone=zones[0])
        except ValueError as err:
            return f"{err}\n\n{HELP}"
        if not await runs.schedule(plan):
            note = "Старт уже назначен. Расписание сохранено без изменений."

    plan = await runs.scheduled()
    users, boxes, opened = await runs.progress()
    lines = [f"🎄 Репетиция · {rehearsal.NAME}"]
    if note:
        lines.append(note)
    started = False
    if not plan:
        lines.append("Время пока не выбрано.")
    else:
        if plan.timezone == runs.LOCAL:
            lines.append(
                f"🌍 {runs.start_time(plan):%d.%m.%Y в %H:%M} по времени каждого участника."
            )
            upcoming = [tz for tz in zones if runs.start_time(plan, tz) > now]
            if users and upcoming:
                tz = upcoming[0]
                lines.append(
                    f"Ближайший старт · {tz} ({runs.start_time(plan, tz):%d.%m в %H:%M} UTC)"
                )
        else:
            local = timezones.local_now(plan.timezone, runs.start_time(plan))
            lines.append(f"Общий старт {local:%d.%m.%Y в %H:%M:%S} {plan.timezone}.")
        started = bool(boxes) or now >= runs.start_time(plan, zones[0])
        if started:
            ended = now >= runs.start_time(plan, zones[-1]) + runs.WINDOW
            lines.append("Рассылка завершена." if ended else "Репетиция идёт.")
    lines.append(f"Участников — {users} · Коробок — {boxes} · Открыто — {opened}")
    lines.append(
        "Для следующей репетиции запусти стенд с новым именем REHEARSAL."
        if started
        else "\n" + HELP
    )
    return "\n".join(lines)


@router.message(Command("rehearse"), F.chat.type == "private")
async def rehearse(message: Message, command: CommandObject) -> None:
    if not rehearsal.NAME or not message.from_user or message.from_user.id not in rehearsal.ADMINS:
        return
    await message.answer(
        await report((command.args or "").strip(), datetime.now(UTC)), parse_mode=None
    )
