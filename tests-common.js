// Общая логика тестов (без Firebase и DOM): проверка ответов, импорт, CSV.

export const MAX_OPTIONS = 8;

export function newId() {
  return Math.random().toString(36).slice(2, 10);
}

export function toMillis(v) {
  if (!v) return 0;
  return typeof v.toMillis === "function" ? v.toMillis() : new Date(v).getTime();
}

// Крайний срок попытки: конец отведённого времени или закрытие теста — что раньше.
export function deadlineOf(test, attempt) {
  return Math.min(toMillis(attempt.startedAt) + test.durationMin * 60000, toMillis(test.closesAt));
}

// Вопрос засчитан, только если набор выбранных вариантов точно совпадает с ключом.
export function grade(questions, key, answers) {
  const perQuestion = questions.map((q) => {
    const right = [...(key[q.id] || [])].sort().join(",");
    const given = [...((answers || {})[q.id] || [])].sort().join(",");
    return right !== "" && right === given;
  });
  const correct = perQuestion.filter(Boolean).length;
  const total = questions.length;
  return { correct, total, percent: total ? Math.round((correct / total) * 100) : 0, perQuestion };
}

// Перемешивание, одинаковое для одного и того же seed (после перезагрузки порядок тот же).
export function seededShuffle(items, seed) {
  let h = 2166136261;
  for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) + i;
    const j = (h >>> 0) % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const CORRECT_HEADERS = ["correct", "answer", "правильный", "правильные", "правильный ответ", "ответ"];

// Строки таблицы -> вопросы. Первая строка — заголовки:
// Question | A | B | C | ... | Correct   (Correct: "B", "A,C" или "2")
// Возвращает { questions, key, errors: [{ row, code }] }.
export function parseRows(rows) {
  const questions = [];
  const key = {};
  const errors = [];
  const cell = (v) => (v === null || v === undefined ? "" : String(v).trim());
  const header = (rows[0] || []).map((v) => cell(v).toLowerCase());
  const correctCol = header.findIndex((h) => CORRECT_HEADERS.includes(h));
  if (correctCol < 2) return { questions, key, errors: [{ row: 1, code: "noHeader" }] };

  rows.slice(1).forEach((row, i) => {
    const rowNo = i + 2;
    const cells = (row || []).map(cell);
    if (cells.every((c) => c === "")) return;
    const text = cells[0] || "";
    const options = [];
    const position = new Map(); // номер столбца варианта -> индекс после удаления пустых
    for (let c = 1; c < correctCol; c++) {
      if (cells[c]) {
        position.set(c - 1, options.length);
        options.push(cells[c]);
      }
    }
    if (!text) return errors.push({ row: rowNo, code: "noText" });
    if (options.length < 2) return errors.push({ row: rowNo, code: "fewOptions" });
    if (options.length > MAX_OPTIONS) return errors.push({ row: rowNo, code: "manyOptions" });

    const tokens = (cells[correctCol] || "").toUpperCase().split(/[,;\s]+/).filter(Boolean);
    const picked = tokens.map((tok) => {
      if (/^\d+$/.test(tok)) return position.get(Number(tok) - 1);
      if (/^[A-Z]$/.test(tok)) return position.get(tok.charCodeAt(0) - 65);
      return undefined; // в том числе русские буквы: «В» неоднозначна (B или третий вариант)
    });
    if (!picked.length || picked.includes(undefined)) return errors.push({ row: rowNo, code: "badCorrect" });

    const id = newId();
    const correct = [...new Set(picked)].sort();
    questions.push({ id, text, options, multi: correct.length > 1 });
    key[id] = correct;
  });
  return { questions, key, errors };
}

// Ответ модели -> вопросы редактора. Негодные пропускаются, варианты перемешиваются
// (модели часто ставят правильный ответ на одно и то же место).
export function fromGenerated(list) {
  if (!Array.isArray(list)) return [];
  return list.flatMap((q) => {
    const text = String((q && q.text) || "").trim();
    const options = q && Array.isArray(q.options) ? q.options.map((o) => String(o).trim()) : [];
    if (!text || options.length < 2 || options.length > MAX_OPTIONS || options.some((o) => !o)
      || new Set(options).size !== options.length
      || !Number.isInteger(q.correct) || q.correct < 0 || q.correct >= options.length) return [];
    const id = newId();
    const order = seededShuffle(options.map((_, i) => i), id);
    return [{ id, text, options: order.map((i) => options[i]), correct: [order.indexOf(q.correct)] }];
  });
}

// CSV для Excel. Значения, похожие на формулы, экранируются апострофом:
// имя и группу вводят сами студенты.
export function toCsv(rows) {
  const esc = (v) => {
    let s = String(v === null || v === undefined ? "" : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  return "\ufeff" + rows.map((r) => r.map(esc).join(";")).join("\r\n");
}
