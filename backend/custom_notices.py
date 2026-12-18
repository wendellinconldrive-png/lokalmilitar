"""Avisos personalizados agendados pelo próprio usuário.

Módulo puro (sem banco/rede) para testar o agendamento com relógio
simulado. O CRUD e o envio push ficam em ``server.py``; aqui decidimos
se um aviso está vencido para disparo e qual é a chave da ocorrência
(usada para nunca enviar duas vezes a mesma ocorrência, mesmo se o
servidor reiniciar).

Regras:
- Horário sempre em America/Sao_Paulo, sem bloqueio de horário
  comercial: dispara no horário que o usuário definiu.
- Repetindo: dias da semana (0=segunda ... 6=domingo, padrão Python).
- Sem repetir: uma data única; depois de disparar, o servidor desativa.
- Se o servidor estava dormindo/desligado no horário, o aviso ainda sai
  no mesmo dia quando ele acordar (atrasado, mas sai); ocorrência de dia
  anterior não é reenviada no dia seguinte.
- Aviso criado/editado depois do horário de hoje não dispara hoje:
  a ocorrência precisa ser posterior à criação do aviso.
"""
import re
from datetime import date, datetime, time
from zoneinfo import ZoneInfo

LOCAL_TZ = ZoneInfo("America/Sao_Paulo")

_TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def normalize_custom_notice(payload):
    """Valida e normaliza o payload; levanta ValueError com mensagem pt-BR."""
    if not isinstance(payload, dict):
        raise ValueError("Informe os dados do aviso")
    title = str(payload.get("title") or "").strip()
    if not title:
        raise ValueError("Informe o título do aviso")
    if len(title) > 80:
        raise ValueError("O título do aviso deve ter no máximo 80 caracteres")
    message = str(payload.get("message") or "").strip()
    if len(message) > 240:
        raise ValueError("A mensagem do aviso deve ter no máximo 240 caracteres")
    time_value = str(payload.get("time") or "").strip()
    if not _TIME_RE.match(time_value):
        raise ValueError("Informe o horário do aviso no formato HH:MM")
    repeat = payload.get("repeat") is True
    enabled = payload.get("enabled") is not False

    weekdays = []
    notice_date = None
    if repeat:
        raw_weekdays = payload.get("weekdays")
        if not isinstance(raw_weekdays, list) or not raw_weekdays:
            raise ValueError("Escolha pelo menos um dia da semana para o aviso repetir")
        for day in raw_weekdays:
            if isinstance(day, bool) or not isinstance(day, int) or day < 0 or day > 6:
                raise ValueError("Dia da semana inválido no aviso")
            if day not in weekdays:
                weekdays.append(day)
        weekdays.sort()
    else:
        raw_date = str(payload.get("date") or "").strip()
        try:
            notice_date = date.fromisoformat(raw_date).isoformat()
        except ValueError:
            raise ValueError("Informe a data do aviso") from None

    return {
        "title": title,
        "message": message,
        "time": time_value,
        "repeat": repeat,
        "weekdays": weekdays,
        "date": notice_date,
        "enabled": enabled,
    }


def _parse_moment(value):
    if not value:
        return None
    if isinstance(value, datetime):
        moment = value
    else:
        try:
            moment = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except ValueError:
            return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=LOCAL_TZ)
    return moment.astimezone(LOCAL_TZ)


def due_occurrence(notice, now=None):
    """Chave da ocorrência vencida agora (ex.: '2026-12-18T18:30') ou None."""
    if not notice or notice.get("enabled") is False:
        return None
    match = _TIME_RE.match(str(notice.get("time") or ""))
    if not match:
        return None
    now_local = _parse_moment(now) if now is not None else datetime.now(LOCAL_TZ)
    if now_local is None:
        return None
    today = now_local.date()

    if notice.get("repeat"):
        weekdays = notice.get("weekdays") or []
        if today.weekday() not in weekdays:
            return None
    else:
        try:
            if date.fromisoformat(str(notice.get("date") or "")) != today:
                return None
        except ValueError:
            return None

    scheduled = datetime.combine(
        today,
        time(int(match.group(1)), int(match.group(2))),
        tzinfo=LOCAL_TZ,
    )
    if now_local < scheduled:
        return None
    created = _parse_moment(notice.get("created_at"))
    schedule_changed = _parse_moment(notice.get("schedule_updated_at"))
    reference = max(
        [moment for moment in (created, schedule_changed) if moment],
        default=None,
    )
    if reference and scheduled <= reference:
        # Criado (ou reagendado) depois do horário de hoje: só vale da
        # próxima ocorrência, não dispara na hora da edição.
        return None
    occurrence_key = scheduled.strftime("%Y-%m-%dT%H:%M")
    if notice.get("last_run_key") == occurrence_key:
        return None
    return occurrence_key


def custom_notice_notification(notice, occurrence_key):
    """Payload push do aviso personalizado vencido."""
    title = str(notice.get("title") or "Aviso").strip() or "Aviso"
    message = str(notice.get("message") or "").strip()
    return {
        "id": f"custom_notice:{notice.get('id')}:{occurrence_key}",
        "type": "custom_notice",
        "title": title,
        "body": message or "Lembrete do Lokal Militar.",
        "url": "/configuracoes",
    }
