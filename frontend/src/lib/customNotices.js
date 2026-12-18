// Avisos personalizados (Configurações > Avisos).
// Dias da semana no padrão do backend: 0=segunda ... 6=domingo.

export const WEEKDAY_OPTIONS = [
  { value: 0, short: "Seg", label: "segunda" },
  { value: 1, short: "Ter", label: "terça" },
  { value: 2, short: "Qua", label: "quarta" },
  { value: 3, short: "Qui", label: "quinta" },
  { value: 4, short: "Sex", label: "sexta" },
  { value: 5, short: "Sáb", label: "sábado" },
  { value: 6, short: "Dom", label: "domingo" },
];

export const blankCustomNotice = (today = new Date()) => {
  const pad = (value) => String(value).padStart(2, "0");
  return {
    id: null,
    title: "",
    message: "",
    time: "18:30",
    repeat: true,
    weekdays: [0, 1, 2, 3, 4],
    date: `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`,
    enabled: true,
  };
};

export const customNoticeFormFrom = (notice) => ({
  id: notice.id,
  title: notice.title || "",
  message: notice.message || "",
  time: notice.time || "18:30",
  repeat: Boolean(notice.repeat),
  weekdays: Array.isArray(notice.weekdays) ? [...notice.weekdays] : [],
  date: notice.date || blankCustomNotice().date,
  enabled: notice.enabled !== false,
});

export const customNoticePayload = (form) => ({
  title: form.title.trim(),
  message: form.message.trim(),
  time: form.time,
  repeat: Boolean(form.repeat),
  weekdays: form.repeat ? [...form.weekdays].sort((a, b) => a - b) : [],
  date: form.repeat ? null : form.date,
  enabled: form.enabled !== false,
});

export const validateCustomNoticeForm = (form) => {
  if (!form.title.trim()) return "Informe o título do aviso";
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(form.time || "")) {
    return "Informe o horário do aviso";
  }
  if (form.repeat && form.weekdays.length === 0) {
    return "Escolha pelo menos um dia da semana para o aviso repetir";
  }
  if (!form.repeat && !form.date) return "Informe a data do aviso";
  return "";
};

const formatNoticeDate = (value) => {
  const [year, month, day] = String(value || "").split("-");
  return year && month && day ? `${day}/${month}/${year}` : value;
};

export const describeCustomNoticeSchedule = (notice) => {
  if (!notice.repeat) {
    return `Uma vez em ${formatNoticeDate(notice.date)} às ${notice.time}`;
  }
  const days = [...(notice.weekdays || [])].sort((a, b) => a - b);
  if (days.length === 7) return `Todos os dias às ${notice.time}`;
  if (days.join(",") === "0,1,2,3,4") return `Seg a sex às ${notice.time}`;
  const labels = days
    .map((day) => WEEKDAY_OPTIONS.find((option) => option.value === day)?.short)
    .filter(Boolean)
    .join(", ");
  return `${labels} às ${notice.time}`;
};
