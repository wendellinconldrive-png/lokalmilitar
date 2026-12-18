import {
  blankCustomNotice,
  customNoticeFormFrom,
  customNoticePayload,
  describeCustomNoticeSchedule,
  validateCustomNoticeForm,
} from "./customNotices";

describe("customNotices", () => {
  test("novo aviso nasce seg a sex, ativo, repetindo", () => {
    const form = blankCustomNotice(new Date(2026, 11, 18));
    expect(form.weekdays).toEqual([0, 1, 2, 3, 4]);
    expect(form.repeat).toBe(true);
    expect(form.enabled).toBe(true);
    expect(form.date).toBe("2026-12-18");
  });

  test("payload de repetição descarta data e ordena dias", () => {
    const payload = customNoticePayload({
      title: " Fechamento ",
      message: " Conferir caixa ",
      time: "18:30",
      repeat: true,
      weekdays: [4, 0],
      date: "2026-12-20",
      enabled: true,
    });
    expect(payload).toEqual({
      title: "Fechamento",
      message: "Conferir caixa",
      time: "18:30",
      repeat: true,
      weekdays: [0, 4],
      date: null,
      enabled: true,
    });
  });

  test("payload de data única descarta dias da semana", () => {
    const payload = customNoticePayload({
      title: "Contagem",
      message: "",
      time: "08:00",
      repeat: false,
      weekdays: [1, 2],
      date: "2026-12-20",
      enabled: false,
    });
    expect(payload.weekdays).toEqual([]);
    expect(payload.date).toBe("2026-12-20");
    expect(payload.enabled).toBe(false);
  });

  test("validação aponta título, horário, dias e data", () => {
    const base = blankCustomNotice();
    expect(validateCustomNoticeForm({ ...base, title: " " })).toMatch(/título/);
    expect(validateCustomNoticeForm({ ...base, title: "X", time: "" })).toMatch(/horário/);
    expect(validateCustomNoticeForm({ ...base, title: "X", weekdays: [] })).toMatch(/dia da semana/);
    expect(validateCustomNoticeForm({
      ...base, title: "X", repeat: false, date: "",
    })).toMatch(/data/);
    expect(validateCustomNoticeForm({ ...base, title: "Fechamento" })).toBe("");
  });

  test("descrição do agendamento para a lista", () => {
    expect(describeCustomNoticeSchedule({
      repeat: true, weekdays: [0, 1, 2, 3, 4], time: "18:30",
    })).toBe("Seg a sex às 18:30");
    expect(describeCustomNoticeSchedule({
      repeat: true, weekdays: [0, 1, 2, 3, 4, 5, 6], time: "07:00",
    })).toBe("Todos os dias às 07:00");
    expect(describeCustomNoticeSchedule({
      repeat: true, weekdays: [5], time: "09:00",
    })).toBe("Sáb às 09:00");
    expect(describeCustomNoticeSchedule({
      repeat: false, date: "2026-12-20", time: "08:00",
    })).toBe("Uma vez em 20/12/2026 às 08:00");
  });

  test("formulário a partir do aviso salvo", () => {
    const form = customNoticeFormFrom({
      id: "n1", title: "Fechamento", message: "", time: "18:30",
      repeat: true, weekdays: [0, 4], date: null, enabled: false,
    });
    expect(form.id).toBe("n1");
    expect(form.weekdays).toEqual([0, 4]);
    expect(form.enabled).toBe(false);
  });
});
