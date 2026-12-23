// Раздел «Тесты» в админке: редактор, импорт из Excel, расписание, результаты.
import {
  doc, getDoc, getDocs, collection, query, where, writeBatch, deleteDoc, updateDoc,
  serverTimestamp, Timestamp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { t, locale } from "./i18n.js?v=15";
import { h } from "./dom.js?v=15";
import {
  grade, parseRows, toCsv, toMillis, deadlineOf, newId, MAX_OPTIONS,
} from "./tests-common.js?v=15";
import { findIn, isLeaf, topicDocId } from "./tree-utils.js?v=15";

let db = null;
let root = null;
let tests = [];
let draft = null;   // тест в редакторе
let dirty = false;
let token = 0;
let sections = [];
let wanted = 30;

export function initAdminTests(database, element) {
  db = database;
  root = element;
  window.addEventListener("beforeunload", (e) => {
    if (dirty) { e.preventDefault(); e.returnValue = ""; }
  });
}

export function resetAdminTests() {
  draft = null;
  dirty = false;
  token++;
  if (root) root.replaceChildren();
}

const leaveOk = () => !dirty || confirm(t("discard"));
const fail = (err) => { console.error(err); alert(t("loadFail", { e: err.message })); };
const btn = (label, onclick, cls = "t-btn t-btn-ghost") => h("button", { type: "button", class: cls, onclick }, label);
const fmt = (v) => v ? new Date(toMillis(v)).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" }) : "—";

async function loadTests() {
  const snap = await getDocs(collection(db, "tests"));
  tests = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => toMillis(b.updatedAt) - toMillis(a.updatedAt));
}

export async function showTestList() {
  const my = ++token;
  draft = null;
  dirty = false;
  root.replaceChildren(h("p", {}, t("loading")));
  try { await loadTests(); } catch (err) { return fail(err); }
  if (my !== token) return;
  root.replaceChildren(
    h("div", { class: "t-row" },
      btn(t("newTest"), () => openEditor(null), "t-btn"),
      btn(t("results"), () => showResults(""))),
    ...tests.map(testRow),
    ...(tests.length ? [] : [h("p", {}, t("noTests"))]),
  );
}

// Тест создаётся закрытым; открывают и закрывают его из списка, когда нужно.
function testRow(x) {
  const now = Date.now();
  const state = !x.published ? "draft" : now < toMillis(x.opensAt) ? "scheduled" : now < toMillis(x.closesAt) ? "openNow" : "closed";
  const live = state === "openNow" || state === "scheduled";
  const panel = h("div", {});
  const info = [t(state), t("questionsCount", { n: x.questionCount }), t("minutes", { n: x.durationMin })];
  if (x.published) info.push(fmt(x.opensAt) + " – " + fmt(x.closesAt));
  return h("div", { class: "card t-card" },
    h("h3", {}, x.title),
    h("p", { class: "t-meta" }, info.join(" · ")),
    h("div", { class: "t-row" },
      live
        ? btn(t("closeTest"), () => closeTest(x), "t-btn t-btn-danger")
        : btn(t("openTest"), () => showOpenForm(x, panel), "t-btn"),
      btn("✏️ " + t("questions"), () => openEditor(x.id)),
      btn(t("results"), () => showResults(x.id))),
    panel);
}

function showOpenForm(x, panel) {
  if (!x.questionCount) return alert(t("needQuestions"));
  const start = new Date();
  start.setSeconds(0, 0);
  const from = h("input", { type: "datetime-local", value: toLocalInput(start.getTime()) });
  const to = h("input", { type: "datetime-local", value: toLocalInput(start.getTime() + 2 * 3600000) });
  panel.replaceChildren(
    h("label", { class: "t-field" }, t("opensAt"), from),
    h("label", { class: "t-field" }, t("closesAt"), to),
    h("div", { class: "t-row" },
      btn(t("openTest"), async () => {
        const opensAt = new Date(from.value).getTime();
        const closesAt = new Date(to.value).getTime();
        if (!(closesAt > opensAt && closesAt > Date.now())) return alert(t("needDates"));
        await setSchedule(x.id, { published: true, opensAt: Timestamp.fromMillis(opensAt), closesAt: Timestamp.fromMillis(closesAt) });
      }, "t-btn"),
      btn(t("cancel"), () => panel.replaceChildren())));
}

async function closeTest(x) {
  if (!confirm(t("closeConfirm", { title: x.title }))) return;
  // Ещё не начавшийся тест просто прячем; идущий закрываем текущим временем.
  await setSchedule(x.id, Date.now() < toMillis(x.opensAt)
    ? { published: false }
    : { closesAt: Timestamp.fromMillis(Date.now()) });
}

async function setSchedule(id, fields) {
  try {
    await updateDoc(doc(db, "tests", id), fields);
    showTestList();
  } catch (err) { fail(err); }
}

// ---------- Редактор ----------

async function openEditor(id) {
  const my = ++token;
  try {
    if (!id) {
      draft = {
        id: newId() + newId(), isNew: true, title: "", description: "", durationMin: 20,
        shuffle: true, showResult: "after_close", questions: [],
      };
    } else {
      const [m, q, k] = await Promise.all(["tests", "testQuestions", "testKeys"].map((c) => getDoc(doc(db, c, id))));
      if (my !== token) return;
      const meta = m.data();
      const key = k.exists() ? k.data().answers : {};
      draft = {
        ...meta, id, isNew: false,
        questions: (q.exists() ? q.data().questions : []).map((x) => ({ ...x, options: [...x.options], correct: [...(key[x.id] || [])] })),
      };
    }
    dirty = false;
    const tree = await getDoc(doc(db, "site", "tree"));
    if (my !== token) return;
    sections = tree.exists() ? tree.data().sections || [] : [];
    renderEditor();
  } catch (err) { fail(err); }
}

// <input type="datetime-local"> работает в местном времени браузера.
function toLocalInput(ms) {
  const d = new Date(ms);
  return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function renderEditor() {
  const bind = (label, key, props, read = (el) => el.value) =>
    h("label", { class: "t-field" }, label,
      h("input", { ...props, oninput: (e) => { draft[key] = read(e.target); dirty = true; } }));
  const check = (label, key) => h("label", { class: "t-option" },
    h("input", { type: "checkbox", checked: draft[key], onchange: (e) => { draft[key] = e.target.checked; dirty = true; } }),
    h("span", {}, label));
  const message = h("div", { id: "t-message", role: "status" });

  const file = h("input", { type: "file", accept: ".xlsx", hidden: true, onchange: () => importFile(file.files[0]) });

  root.replaceChildren(
    h("div", { class: "t-row" }, btn("← " + t("tests"), () => { if (leaveOk()) showTestList(); })),
    h("div", { class: "card t-card" },
      bind(t("testTitle"), "title", { type: "text", value: draft.title, maxLength: 150 }),
      bind(t("testDesc"), "description", { type: "text", value: draft.description, maxLength: 500 }),
      bind(t("duration"), "durationMin", { type: "number", min: 1, max: 600, value: draft.durationMin }, (el) => Number(el.value)),
      h("label", { class: "t-field" }, t("showResult"),
        h("select", { onchange: (e) => { draft.showResult = e.target.value; dirty = true; } },
          [["never", "showNever"], ["after_close", "showClose"], ["after_submit", "showSubmit"]]
            .map(([v, k]) => h("option", { value: v, selected: draft.showResult === v }, t(k))))),
      check(t("shuffle"), "shuffle")),
    generatorCard(),
    h("h3", {}, t("questions") + " (" + draft.questions.length + ")"),
    h("div", { class: "t-row" },
      btn(t("importExcel"), () => file.click()),
      h("a", { class: "t-link", href: "test-template.xlsx", download: "test-template.xlsx" }, t("template")),
      file),
    message,
    ...draft.questions.map(questionEditor),
    h("div", { class: "t-row" }, btn(t("addQuestion"), () => {
      draft.questions.push({ id: newId(), text: "", options: ["", "", "", ""], correct: [] });
      dirty = true;
      renderEditor();
    })),
    h("div", { class: "t-row" },
      btn(t("saveTest"), saveTest, "t-btn"),
      draft.isNew ? null : btn(t("deleteTest"), removeTest, "t-btn t-btn-danger")),
  );
}

// ---------- Текст раздела и задание для чата с ИИ ----------

async function copy(text, status, fallback) {
  try {
    await navigator.clipboard.writeText(text);
    status.textContent = t("copied");
    fallback.hidden = true;
  } catch (err) {
    // Браузер не дал доступ к буферу — показываем текст, чтобы скопировать вручную.
    console.error(err);
    status.textContent = t("copyManual");
    fallback.hidden = false;
    fallback.value = text;
    fallback.select();
  }
}

function generatorCard() {
  const current = draft;
  const flat = [];
  const walk = (nodes, depth) => nodes.forEach((n) => {
    flat.push([n, depth]);
    if (!isLeaf(n)) walk(n.children, depth + 1);
  });
  walk(sections, 0);

  let source = "";
  let request = 0;
  const status = h("p", { class: "t-meta", role: "status" });
  const fallback = h("textarea", { rows: 6, readOnly: true, hidden: true });
  const count = h("input", { type: "number", min: 1, max: 100, value: wanted, oninput: () => { wanted = Number(count.value); } });
  const copyText = btn(t("copySource"), () => copy(source, status, fallback), "t-btn");
  copyText.disabled = true;
  const copyPrompt = btn(t("copyPrompt"), () => copy(t("chatPrompt", { n: wanted >= 1 ? Math.round(wanted) : 30 }), status, fallback), "t-btn");

  // Текст загружается сразу при выборе: некоторые браузеры разрешают копировать только по самому клику.
  const load = async () => {
    const my = ++request;
    source = "";
    copyText.disabled = true;
    fallback.hidden = true;
    status.textContent = "";
    if (!select.value) return;
    status.textContent = t("loading");
    try {
      const text = await sectionText(findIn(sections, select.value).node);
      if (my !== request || current !== draft) return;
      source = text;
      copyText.disabled = !text;
      status.textContent = text ? t("sourceSize", { n: text.length }) : t("noSourceText");
    } catch (err) {
      console.error(err);
      if (my === request) status.textContent = t("loadFail", { e: err.message });
    }
  };
  const select = h("select", { onchange: () => { current.topicId = select.value; dirty = true; load(); } },
    h("option", { value: "" }, t("pickSection")),
    flat.map(([n, depth]) => h("option", { value: n.id }, "\u00a0\u00a0".repeat(depth) + n.title)));
  select.value = current.topicId && findIn(sections, current.topicId) ? current.topicId : "";
  load();

  return h("div", { class: "card t-card" },
    h("h3", {}, t("chatTitle")),
    h("p", { class: "t-meta" }, t("chatHelp")),
    h("label", { class: "t-field" }, t("section"), select),
    h("label", { class: "t-field" }, t("howMany"), count),
    h("div", { class: "t-row" }, copyText, copyPrompt),
    status,
    fallback);
}

// Тексты самого раздела и всех вложенных тем, без разметки.
async function sectionText(node) {
  const leaves = [];
  const walk = (n) => (isLeaf(n) ? leaves.push(n) : n.children.forEach(walk));
  walk(node);
  const parts = await Promise.all(leaves.map(async (n) => {
    let html = n.content || "";
    if (!html && n.hasContent) {
      const snap = await getDoc(doc(db, "site", topicDocId(n.id)));
      html = snap.exists() ? snap.data().content || "" : "";
    }
    // DOMParser не выполняет скрипты и не грузит картинки.
    const spaced = html.replace(/<\/(p|li|h[1-6]|div|blockquote)>|<br\s*\/?>/gi, "$&\n");
    const text = new DOMParser().parseFromString(spaced, "text/html").body.textContent.trim();
    return text ? "## " + n.title + "\n" + text : "";
  }));
  return parts.filter(Boolean).join("\n\n");
}

function questionEditor(q, qi) {
  const change = (fn) => { fn(); dirty = true; renderEditor(); };
  return h("fieldset", { class: "card t-card" },
    h("legend", {}, (qi + 1) + "."),
    h("textarea", { value: q.text, rows: 2, placeholder: t("questionText"), oninput: (e) => { q.text = e.target.value; dirty = true; } }),
    q.options.map((option, oi) => h("div", { class: "t-option" },
      h("input", {
        type: "checkbox", checked: q.correct.includes(oi), title: t("markCorrect"), "aria-label": t("markCorrect"),
        onchange: (e) => {
          q.correct = e.target.checked ? [...q.correct, oi].sort() : q.correct.filter((c) => c !== oi);
          dirty = true;
        },
      }),
      h("input", { type: "text", value: option, placeholder: t("option", { n: oi + 1 }), oninput: (e) => { q.options[oi] = e.target.value; dirty = true; } }),
      btn("✕", () => change(() => {
        q.options.splice(oi, 1);
        q.correct = q.correct.filter((c) => c !== oi).map((c) => (c > oi ? c - 1 : c));
      })))),
    h("div", { class: "t-row" },
      q.options.length < MAX_OPTIONS ? btn(t("addOption"), () => change(() => q.options.push(""))) : null,
      btn(t("remove"), () => change(() => draft.questions.splice(qi, 1)))));
}

async function importFile(file) {
  if (!file) return;
  const current = draft;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error("> 5 MB");
    const result = await window.readXlsxFile(file);
    // В разных версиях библиотеки: массив строк или массив листов [{ sheet, data }].
    const rows = result[0] && result[0].data ? result[0].data : result;
    if (current !== draft) return;
    const { questions, key, errors } = parseRows(rows);
    if (errors.length || !questions.length) {
      document.getElementById("t-message").replaceChildren(
        h("p", { class: "t-error" }, t("importErrors")),
        h("ul", {}, (errors.length ? errors : [{ row: 2, code: "noText" }]).slice(0, 20)
          .map((e) => h("li", {}, t("rowError", { row: e.row, msg: t(e.code) })))));
      return;
    }
    draft.questions.push(...questions.map((q) => ({ id: q.id, text: q.text, options: q.options, correct: key[q.id] })));
    dirty = true;
    renderEditor();
    document.getElementById("t-message").textContent = t("imported", { n: questions.length });
  } catch (err) { fail(err); }
}

function validate() {
  if (!draft.title.trim()) return t("needTitle");
  if (!Number.isInteger(draft.durationMin) || draft.durationMin < 1 || draft.durationMin > 600) return t("needDuration");
  if (!draft.questions.length) return t("needQuestions");
  const bad = draft.questions.findIndex((q) =>
    !q.text.trim() || q.options.length < 2 || q.options.some((o) => !o.trim()) || !q.correct.length);
  return bad >= 0 ? t("badQuestion", { n: bad + 1 }) : "";
}

async function saveTest() {
  const problem = validate();
  if (problem) return alert(problem);
  const current = draft;
  try {
    if (!current.isNew) {
      const used = await getDocs(query(collection(db, "attempts"), where("testId", "==", current.id)));
      if (!used.empty && !confirm(t("hasAttempts"))) return;
    }
    // Расписание меняется только кнопками в списке — берём его из базы как есть.
    const saved = current.isNew ? null : (await getDoc(doc(db, "tests", current.id))).data();
    const batch = writeBatch(db);
    batch.set(doc(db, "tests", current.id), {
      title: current.title.trim(), description: current.description.trim(), durationMin: current.durationMin,
      opensAt: saved ? saved.opensAt : Timestamp.fromMillis(0),
      closesAt: saved ? saved.closesAt : Timestamp.fromMillis(0),
      published: saved ? saved.published : false, shuffle: current.shuffle, showResult: current.showResult,
      questionCount: current.questions.length, topicId: current.topicId || "", updatedAt: serverTimestamp(),
    });
    // Правильные ответы лежат отдельно от вопросов: студенту их не отдают.
    batch.set(doc(db, "testQuestions", current.id), {
      questions: current.questions.map((q) => ({ id: q.id, text: q.text.trim(), options: q.options.map((o) => o.trim()), multi: q.correct.length > 1 })),
    });
    batch.set(doc(db, "testKeys", current.id), {
      answers: Object.fromEntries(current.questions.map((q) => [q.id, q.correct])),
    });
    await batch.commit();
    current.isNew = false;
    dirty = false;
    alert(t("testSaved"));
    showTestList();
  } catch (err) { fail(err); }
}

async function removeTest() {
  if (!confirm(t("deleteTestConfirm"))) return;
  const id = draft.id;
  try {
    const used = await getDocs(query(collection(db, "attempts"), where("testId", "==", id)));
    for (let i = 0; i < used.docs.length; i += 400) {
      const batch = writeBatch(db);
      used.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    const batch = writeBatch(db);
    ["tests", "testQuestions", "testKeys"].forEach((c) => batch.delete(doc(db, c, id)));
    await batch.commit();
    dirty = false;
    showTestList();
  } catch (err) { fail(err); }
}

// ---------- Результаты ----------

async function showResults(testId) {
  const my = ++token;
  draft = null;
  dirty = false;
  root.replaceChildren(h("p", {}, t("loading")));
  let rows;
  try {
    await loadTests();
    const source = testId ? query(collection(db, "attempts"), where("testId", "==", testId)) : collection(db, "attempts");
    const attempts = (await getDocs(source)).docs.map((d) => ({ docId: d.id, ...d.data() }));
    const byId = new Map(tests.map((x) => [x.id, x]));
    const content = new Map();
    await Promise.all([...new Set(attempts.map((a) => a.testId))].filter((id) => byId.has(id)).map(async (id) => {
      const [q, k] = await Promise.all([getDoc(doc(db, "testQuestions", id)), getDoc(doc(db, "testKeys", id))]);
      content.set(id, { questions: q.data().questions, key: k.data().answers });
    }));
    rows = attempts.filter((a) => content.has(a.testId)).map((a) => {
      const test = byId.get(a.testId);
      const c = content.get(a.testId);
      // Балл считается здесь, из ответов и ключа: присланному студентом числу доверять нельзя.
      const r = grade(c.questions, c.key, a.answers);
      const state = a.status === "submitted" ? "stSubmitted" : Date.now() > deadlineOf(test, a) ? "stExpired" : "stInProgress";
      return { ...a, testTitle: test.title, state, ...r };
    }).sort((a, b) => toMillis(b.startedAt) - toMillis(a.startedAt));
  } catch (err) { return fail(err); }
  if (my !== token) return;

  const filter = { group: "", state: "", text: "" };
  const visible = () => rows.filter((r) =>
    (!filter.group || r.group === filter.group)
    && (!filter.state || r.state === filter.state)
    && (!filter.text || (r.name + " " + r.email).toLowerCase().includes(filter.text)));
  const table = h("div", { class: "t-table-wrap" });
  const columns = ["fullName", "group", "email", "test", "result", "percent", "status", "started", "finished"];
  const values = (r) => [r.name, r.group, r.email, r.testTitle, r.correct + "/" + r.total, r.percent,
    t(r.state), fmt(r.startedAt), fmt(r.submittedAt)];

  const draw = () => {
    const list = visible();
    const average = list.length ? Math.round(list.reduce((s, r) => s + r.percent, 0) / list.length) : 0;
    table.replaceChildren(
      h("p", { class: "t-meta" }, list.length ? t("shown", { n: list.length, p: average }) : t("noResults")),
      h("table", { class: "t-table" },
        h("thead", {}, h("tr", {}, columns.map((c) => h("th", {}, t(c))), h("th", {}))),
        h("tbody", {}, list.map((r) => h("tr", {},
          values(r).map((v) => h("td", {}, String(v))),
          h("td", {}, btn(t("allowRetake"), async () => {
            if (!confirm(t("retakeConfirm", { name: r.name }))) return;
            try { await deleteDoc(doc(db, "attempts", r.docId)); showResults(testId); }
            catch (err) { fail(err); }
          })))))));
  };
  const select = (first, options, onchange) => h("select", { onchange },
    h("option", { value: "" }, first), options.map(([v, label]) => h("option", { value: v }, label)));

  const testSelect = select(t("allTests"), tests.map((x) => [x.id, x.title]), (e) => showResults(e.target.value));
  testSelect.value = testId;

  root.replaceChildren(
    h("div", { class: "t-row" }, btn("← " + t("tests"), showTestList), btn(t("refresh"), () => showResults(testId))),
    h("div", { class: "t-row" },
      testSelect,
      select(t("allGroups"), [...new Set(rows.map((r) => r.group))].sort().map((g) => [g, g]), (e) => { filter.group = e.target.value; draw(); }),
      select(t("allStatuses"), ["stSubmitted", "stInProgress", "stExpired"].map((s) => [s, t(s)]), (e) => { filter.state = e.target.value; draw(); }),
      h("input", { type: "search", placeholder: t("searchStudent"), oninput: (e) => { filter.text = e.target.value.trim().toLowerCase(); draw(); } }),
      btn(t("exportCsv"), () => {
        const csv = toCsv([columns.map((c) => t(c)), ...visible().map(values)]);
        const a = h("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv" })), download: "results.csv" });
        a.click();
        URL.revokeObjectURL(a.href);
      })),
    table,
  );
  draw();
}
