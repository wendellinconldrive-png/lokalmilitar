import os
import sys
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import custom_notices as notices
import push_notifications as push

TZ = ZoneInfo("America/Sao_Paulo")


def moment(value):
    return datetime.fromisoformat(value).replace(tzinfo=TZ)


def test_normalize_repeat_and_one_time():
    repeated = notices.normalize_custom_notice({
        "title": "  Fechamento  ",
        "message": " Conferir o caixa ",
        "time": "18:30",
        "repeat": True,
        "weekdays": [4, 0, 0, 2],
        "date": "2026-12-20",
    })
    assert repeated == {
        "title": "Fechamento",
        "message": "Conferir o caixa",
        "time": "18:30",
        "repeat": True,
        "weekdays": [0, 2, 4],
        "date": None,
        "enabled": True,
    }
    one_time = notices.normalize_custom_notice({
        "title": "Contagem do estoque",
        "time": "08:00",
        "repeat": False,
        "weekdays": [1],
        "date": "2026-12-20",
        "enabled": False,
    })
    assert one_time["weekdays"] == []
    assert one_time["date"] == "2026-12-20"
    assert one_time["enabled"] is False


@pytest.mark.parametrize("payload", [
    {"title": "", "time": "18:30", "repeat": True, "weekdays": [0]},
    {"title": "X", "time": "25:00", "repeat": True, "weekdays": [0]},
    {"title": "X", "time": "18:30", "repeat": True, "weekdays": []},
    {"title": "X", "time": "18:30", "repeat": True, "weekdays": [7]},
    {"title": "X", "time": "18:30", "repeat": False, "date": ""},
    {"title": "X", "time": "18:30", "repeat": False, "date": "20/12/2026"},
])
def test_normalize_rejects_invalid(payload):
    with pytest.raises(ValueError):
        notices.normalize_custom_notice(payload)


def _notice(**overrides):
    base = {
        "id": "n1",
        "title": "Horário de fechamento",
        "message": "Fechar a loja",
        "time": "18:30",
        # 2026-12-18 é sexta-feira (weekday 4).
        "repeat": True,
        "weekdays": [0, 1, 2, 3, 4],
        "date": None,
        "enabled": True,
        "created_at": "2026-12-01T09:00:00-03:00",
        "last_run_key": None,
    }
    base.update(overrides)
    return base


def test_due_only_at_or_after_time_on_selected_weekday():
    notice = _notice()
    assert notices.due_occurrence(notice, moment("2026-12-18T18:29")) is None
    assert notices.due_occurrence(notice, moment("2026-12-18T18:30")) == "2026-12-18T18:30"
    # Sábado não está nos dias escolhidos.
    assert notices.due_occurrence(notice, moment("2026-12-19T18:30")) is None
    # Segunda seguinte volta a vencer.
    assert notices.due_occurrence(notice, moment("2026-12-21T18:31")) == "2026-12-21T18:30"


def test_due_outside_business_hours_and_late_same_day():
    early = _notice(time="06:15", weekdays=[4])
    assert notices.due_occurrence(early, moment("2026-12-18T06:15")) == "2026-12-18T06:15"
    late_night = _notice(time="23:45", weekdays=[4])
    assert notices.due_occurrence(late_night, moment("2026-12-18T23:46")) == "2026-12-18T23:45"
    # Servidor dormiu no horário e acordou depois: ainda sai no mesmo dia.
    assert notices.due_occurrence(_notice(), moment("2026-12-18T21:05")) == "2026-12-18T18:30"


def test_no_duplicate_after_restart_and_disabled_never_due():
    notice = _notice(last_run_key="2026-12-18T18:30")
    assert notices.due_occurrence(notice, moment("2026-12-18T18:31")) is None
    assert notices.due_occurrence(
        _notice(enabled=False), moment("2026-12-18T18:31")
    ) is None


def test_created_or_rescheduled_after_todays_time_waits_next_occurrence():
    created_late = _notice(created_at="2026-12-18T19:00:00-03:00")
    assert notices.due_occurrence(created_late, moment("2026-12-18T19:01")) is None
    assert notices.due_occurrence(created_late, moment("2026-12-21T18:30")) == "2026-12-21T18:30"
    rescheduled = _notice(schedule_updated_at="2026-12-18T19:00:00-03:00")
    assert notices.due_occurrence(rescheduled, moment("2026-12-18T19:01")) is None


def test_one_time_notice_only_on_its_date():
    notice = _notice(repeat=False, weekdays=[], date="2026-12-20", time="08:00")
    assert notices.due_occurrence(notice, moment("2026-12-19T08:00")) is None
    assert notices.due_occurrence(notice, moment("2026-12-20T07:59")) is None
    assert notices.due_occurrence(notice, moment("2026-12-20T08:00")) == "2026-12-20T08:00"
    # Dia seguinte não reenvia ocorrência vencida.
    assert notices.due_occurrence(notice, moment("2026-12-21T08:00")) is None


def test_notification_payload_and_preference_type():
    notification = notices.custom_notice_notification(_notice(), "2026-12-18T18:30")
    assert notification["id"] == "custom_notice:n1:2026-12-18T18:30"
    assert notification["type"] == "custom_notice"
    assert notification["title"] == "Horário de fechamento"
    assert notification["body"] == "Fechar a loja"
    assert "custom_notice" in push.NOTIFICATION_TYPES
    assert push.preference_allows(None, "custom_notice") is True
    assert push.preference_allows({"custom_notice": False}, "custom_notice") is False
