// Вкладка тестов для студентов: регистрация, список тестов, прохождение.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  sendPasswordResetEmail, signOut,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore, doc, getDoc, getDocFromServer, getDocs, setDoc, updateDoc,
  collection, query, where, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { t, lang, locale, setLang, applyI18n } from "./i18n.js?v=15";
import { h } from "./dom.js?v=15";
import { grade, seededShuffle, deadlineOf, toMillis } from "./tests-common.js?v=15";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const root = document.getElementById("tests-root");

let user = null;
let profile = null;
let pendingProfile = null; // имя и группа из формы регистрации
let rerender = () => {};
let run = null;            // идущая попытка
let viewToken = 0;         // чтобы медленный ответ не перерисовал уже другой экран

function show(...nodes) { root.replaceChildren(...nodes.filter(Boolean)); }
const card = (...c) => h("div", { class: "card t-card" }, ...c);
const note = (text) => h("div", { class: "placeholder-card" }, text);
const fmt = (v) => new Date(toMillis(v)).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" });
const attemptRef = (testId) => doc(db, "attempts", testId + "_" + user.uid);

function authError(err) {
  const map = {
    "auth/email-already-in-use": "errEmailUsed",
    "auth/invalid-credential": "errCredentials",
    "auth/wrong-password": "errCredentials",
    "auth/user-not-found": "errCredentials",
    "auth/weak-password": "errWeak",
    "auth/invalid-email": "errEmail",
    "auth/too-many-requests": "errMany",
  };
  return map[err.code] ? t(map[err.code]) : t("errGeneric", { code: err.code || err.message });
}

function field(label, props) {
  const input = h("input", { required: true, ...props });
  return { input, el: h("label", { class: "t-field" }, label, input) };
}

// ---------- Вход и регистрация ----------

function authView(registering) {
  rerender = () => authView(registering);
  const email = field(t("email"), { type: "email", autocomplete: "username" });
  const pass = field(t("password"), { type: "password", minLength: 6, autocomplete: registering ? "new-password" : "current-password" });
  const name = registering ? field(t("fullName"), { maxLength: 100, autocomplete: "name" }) : null;
  const group = registering ? field(t("group"), { maxLength: 40 }) : null;
  const message = h("p", { class: "t-error", role: "alert" });
  const submit = h("button", { type: "submit", class: "t-btn" }, t(registering ? "register" : "signIn"));

  const form = h("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      message.textContent = "";
      submit.disabled = true;
      try {
        if (registering) {
          pendingProfile = { name: name.input.value.trim(), group: group.input.value.trim() };
          await createUserWithEmailAndPassword(auth, email.input.value.trim(), pass.input.value);
        } else {
          await signInWithEmailAndPassword(auth, email.input.value.trim(), pass.input.value);
        }
      } catch (err) {
        pendingProfile = null;
        message.textContent = authError(err);
        submit.disabled = false;
      }
    },
  }, name && name.el, group && group.el, email.el, pass.el, submit, message);

  show(card(
    h("h2", {}, t(registering ? "register" : "signIn")),
    form,
    h("button", { type: "button", class: "t-link", onclick: () => authView(!registering) }, t(registering ? "haveAccount" : "noAccount")),
    !registering && h("button", {
      type: "button", class: "t-link",
      onclick: async () => {
        const value = email.input.value.trim();
        if (!value) { message.textContent = t("enterEmail"); return; }
        try { await sendPasswordResetEmail(auth, value); message.textContent = t("resetSent"); }
        catch (err) { message.textContent = authError(err); }
      },
    }, t("forgot")),
  ));
}

async function saveProfile(data) {
  await setDoc(doc(db, "users", user.uid), { ...data, email: user.email, updatedAt: serverTimestamp() });
  profile = data;
}

function profileView() {
  rerender = profileView;
  const name = field(t("fullName"), { maxLength: 100, value: profile ? profile.name : "" });
  const group = field(t("group"), { maxLength: 40, value: profile ? profile.group : "" });
  const message = h("p", { class: "t-error" });
  show(card(
    h("h2", {}, t("completeProfile")),
    h("form", {
      onsubmit: async (e) => {
        e.preventDefault();
        const data = { name: name.input.value.trim(), group: group.input.value.trim() };
        if (!data.name || !data.group) return;
        try { await saveProfile(data); listView(); }
        catch (err) { message.textContent = t("loadFail", { e: err.message }); }
      },
    }, name.el, group.el, h("button", { type: "submit", class: "t-btn" }, t("save")), message),
    h("button", { type: "button", class: "t-link", onclick: () => signOut(auth) }, t("signOut")),
  ));
}

// ---------- Список тестов ----------

async function listView() {
  run = null;
  rerender = listView;
  const token = ++viewToken;
  show(note(t("loading")));
  try {
    const [testSnap, attemptSnap] = await Promise.all([
      getDocs(query(collection(db, "tests"), where("published", "==", true))),
      getDocs(query(collection(db, "attempts"), where("uid", "==", user.uid))),
    ]);
    const attempts = new Map(attemptSnap.docs.map((d) => [d.data().testId, d.data()]));
    const tests = testSnap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => toMillis(b.opensAt) - toMillis(a.opensAt));
    const cards = await Promise.all(tests.map((test) => testCard(test, attempts.get(test.id))));
    if (token !== viewToken) return;
    show(
      h("div", { class: "t-user" },
        h("span", {}, profile.name + " · " + profile.group),
        h("button", { type: "button", class: "t-link", onclick: profileView }, t("editProfile")),
        h("button", { type: "button", class: "t-link", onclick: () => signOut(auth) }, t("signOut"))),
      ...(cards.length ? cards : [note(t("noTests"))]),
    );
  } catch (err) {
    console.error(err);
    if (token === viewToken) show(note(t("loadFail", { e: err.message })));
  }
}

async function testCard(test, attempt) {
  const now = Date.now();
  const el = card(
    h("h3", {}, test.title),
    test.description ? h("p", {}, test.description) : null,
    h("p", { class: "t-meta" }, [
      t("questionsCount", { n: test.questionCount }), t("minutes", { n: test.durationMin }),
      t("opens", { d: fmt(test.opensAt) }), t("closes", { d: fmt(test.closesAt) }),
    ].join(" · ")),
  );
  const running = attempt && attempt.status === "in_progress" && now < deadlineOf(test, attempt);

  if (running || (!attempt && now >= toMillis(test.opensAt) && now < toMillis(test.closesAt))) {
    el.append(h("button", {
      type: "button", class: "t-btn",
      onclick: (e) => {
        if (!running && !confirm(t("startConfirm"))) return;
        e.target.disabled = true;
        takeTest(test, running);
      },
    }, t(running ? "resume" : "start")));
  } else if (attempt) {
    el.append(h("p", { class: "t-status" }, t(attempt.status === "submitted" ? "completed" : "timeOver")));
    el.append(h("p", {}, await resultText(test, attempt)));
  } else {
    el.append(h("p", { class: "t-status" }, t(now < toMillis(test.opensAt) ? "notOpen" : "closed")));
  }
  return el;
}

// Балл считается только если правила базы отдают ключ (см. firestore.rules).
async function resultText(test, attempt) {
  const allowed = (test.showResult === "after_submit" && attempt.status === "submitted")
    || (test.showResult === "after_close" && Date.now() >= toMillis(test.closesAt));
  if (!allowed) return t(test.showResult === "after_close" ? "resultLater" : "resultHidden");
  try {
    const [q, k] = await Promise.all([
      getDoc(doc(db, "testQuestions", test.id)), getDoc(doc(db, "testKeys", test.id)),
    ]);
    const r = grade(q.data().questions, k.data().answers, attempt.answers);
    return t("score", { c: r.correct, t: r.total, p: r.percent });
  } catch (err) {
    console.error(err);
    return t("resultHidden");
  }
}

// ---------- Прохождение ----------

async function takeTest(test, resuming) {
  const token = ++viewToken;
  show(note(t("loading")));
  try {
    const ref = attemptRef(test.id);
    if (!resuming) {
      await setDoc(ref, {
        testId: test.id, uid: user.uid, name: profile.name, group: profile.group, email: user.email,
        status: "in_progress", answers: {}, startedAt: serverTimestamp(), seenAt: serverTimestamp(),
      });
    }
    // Отметка времени сервера: часы на телефоне студента могут быть неверными.
    await updateDoc(ref, { seenAt: serverTimestamp() });
    const attempt = (await getDocFromServer(ref)).data();
    const offset = toMillis(attempt.seenAt) - Date.now();
    const questions = (await getDoc(doc(db, "testQuestions", test.id))).data().questions;
    if (token !== viewToken) return;
    run = {
      test, ref, offset,
      deadline: deadlineOf(test, attempt),
      questions: test.shuffle ? seededShuffle(questions, user.uid + test.id) : questions,
      answers: { ...(attempt.answers || {}) },
      saveTimer: null, status: "", sending: false,
    };
    runView();
  } catch (err) {
    console.error(err);
    if (token === viewToken) show(note(t("loadFail", { e: err.message })), backButton());
  }
}

const backButton = () => h("button", { type: "button", class: "t-btn", onclick: listView }, t("back"));

function setRunStatus(key) {
  if (run) run.status = key;
  const el = document.getElementById("t-save");
  if (el) el.textContent = key ? t(key) : "";
}

function queueSave() {
  const current = run;
  setRunStatus("saving");
  clearTimeout(current.saveTimer);
  current.saveTimer = setTimeout(async () => {
    current.saveTimer = null;
    try {
      await updateDoc(current.ref, { answers: current.answers, seenAt: serverTimestamp() });
      if (run === current && !current.saveTimer) setRunStatus("saved");
    } catch (err) {
      console.error(err);
      if (run === current) setRunStatus("saveFail");
    }
  }, 1200);
}

function runView() {
  rerender = runView;
  const questions = run.questions.map((q, i) =>
    h("fieldset", { class: "card t-card" },
      h("legend", {}, (i + 1) + "."),
      h("p", { class: "t-question" }, q.text),
      q.multi ? h("p", { class: "t-meta" }, t("chooseSeveral")) : null,
      q.options.map((option, oi) => h("label", { class: "t-option" },
        h("input", {
          type: q.multi ? "checkbox" : "radio", name: q.id,
          checked: (run.answers[q.id] || []).includes(oi),
          onchange: (e) => {
            const picked = new Set(q.multi ? run.answers[q.id] || [] : []);
            if (e.target.checked) picked.add(oi); else picked.delete(oi);
            run.answers[q.id] = [...picked].sort();
            queueSave();
          },
        }),
        h("span", {}, option)))));

  show(
    h("div", { class: "t-timer" },
      h("span", {}, t("timeLeft") + ": ", h("b", { id: "t-clock" })),
      h("span", { id: "t-save", class: "t-meta" }, run.status ? t(run.status) : "")),
    h("h2", {}, run.test.title),
    ...questions,
    h("button", {
      type: "button", class: "t-btn",
      onclick: () => {
        const unanswered = run.questions.filter((q) => !(run.answers[q.id] || []).length).length;
        if (confirm(t("submitConfirm", { n: unanswered }))) submit();
      },
    }, t("submit")),
  );
  tick();
}

async function submit() {
  const current = run;
  if (!current || current.sending) return;
  current.sending = true;
  clearTimeout(current.saveTimer);
  show(note(t("saving")));
  try {
    await updateDoc(current.ref, {
      answers: current.answers, status: "submitted",
      submittedAt: serverTimestamp(), seenAt: serverTimestamp(),
    });
    run = null;
    show(note(t("submitted")), backButton());
    rerender = listView;
  } catch (err) {
    console.error(err);
    current.sending = false;
    const over = Date.now() + current.offset >= current.deadline;
    show(
      note(over ? t("timeOver") : t("submitFail", { e: err.message })),
      over ? backButton() : h("button", { type: "button", class: "t-btn", onclick: runView }, t("resume")),
    );
    if (over) run = null;
  }
}

function tick() {
  if (!run || run.sending) return;
  const left = Math.max(0, Math.ceil((run.deadline - Date.now() - run.offset) / 1000));
  const clock = document.getElementById("t-clock");
  if (clock) {
    const s = String(left % 60).padStart(2, "0");
    clock.textContent = Math.floor(left / 60) + ":" + s;
  }
  if (left === 0) submit();
}
setInterval(tick, 500);

window.addEventListener("beforeunload", (e) => {
  if (run && (run.saveTimer || run.sending)) { e.preventDefault(); e.returnValue = ""; }
});

document.getElementById("lang-btn").addEventListener("click", () => {
  setLang(lang === "ru" ? "en" : "ru");
  // Экран перерисовывается заново — переносим то, что уже набрано в полях формы.
  const typed = [...root.querySelectorAll("form input")].map((el) => el.value);
  rerender();
  root.querySelectorAll("form input").forEach((el, i) => { el.value = typed[i] || ""; });
});

applyI18n();
show(note(t("loading")));
onAuthStateChanged(auth, async (next) => {
  user = next;
  profile = null;
  run = null;
  viewToken++;
  if (!user) return authView(false);
  try {
    if (pendingProfile) {
      const data = pendingProfile;
      pendingProfile = null;
      await saveProfile(data);
    } else {
      const snap = await getDoc(doc(db, "users", user.uid));
      profile = snap.exists() ? snap.data() : null;
    }
    if (profile) listView(); else profileView();
  } catch (err) {
    console.error(err);
    show(note(t("loadFail", { e: err.message })));
  }
});
