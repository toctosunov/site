// Админ-панель: вход по email/паролю, редактирование дерева разделов
// и визуальный редактор текста (Quill). Всё хранится в Firestore
// и сразу видно на публичном сайте.
//
// Модель данных (подробнее в tree-utils.js):
//   site/tree        — структура разделов (без текстов), меняется ТРАНЗАКЦИЯМИ поверх
//                      свежих данных, поэтому правки двух авторов не затирают друг друга;
//   site/topic-<id>  — текст одной темы, у каждой свой документ (свой лимит 1 МБ).
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  onSnapshot,
  runTransaction,
  writeBatch,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  getStorage,
  ref as storageRef,
  uploadBytes,
  getDownloadURL,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";
import { firebaseConfig } from "./firebase-config.js";
import { SEED_TREE } from "./seed-data.js";
import { sanitizeRichText } from "./sanitize.js?v=4";
import { t, lang, locale, setLang, applyI18n } from "./i18n.js?v=14";
import { initAdminTests, resetAdminTests, showTestList } from "./admin-tests.js?v=14";
import { insertParagraph, moveBlock, normalizeForEditor } from "./editor-tools.js?v=6";
import {
  findIn,
  collectIds,
  isLeaf,
  isReservedId,
  hasLegacyContent,
  splitTree,
  topicDocId,
} from "./tree-utils.js?v=14";

applyI18n();

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);
const TREE_REF = doc(db, "site", "tree");
const topicRef = (id) => doc(db, "site", topicDocId(id));

const MAX_IMAGE_MB = 8;
const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
// Документ Firestore не может быть больше 1 МБ — оставляем запас.
const MAX_TOPIC_BYTES = 900 * 1024;
const BUILD = "2.0"; // версия админки: показывается в шапке, чтобы было видно, что загрузилась свежая

// --- DOM ---
const loginScreen = document.getElementById("login-screen");
const loginForm = document.getElementById("login-form");
const loginEmail = document.getElementById("login-email");
const loginPassword = document.getElementById("login-password");
const loginError = document.getElementById("login-error");

const adminApp = document.getElementById("admin-app");
const userEmailEl = document.getElementById("user-email");
const logoutBtn = document.getElementById("logout-btn");
const saveStatusEl = document.getElementById("save-status");

const treeEditorEl = document.getElementById("tree-editor");
const editorEmpty = document.getElementById("editor-empty");
const editorPanel = document.getElementById("editor-panel");
const editorBreadcrumb = document.getElementById("editor-breadcrumb");
const editorTitle = document.getElementById("editor-title");

const menuToggle = document.getElementById("menu-toggle");
const backdrop = document.getElementById("backdrop");
const saveNowBtn = document.getElementById("save-now-btn");
const uploadOverlay = document.getElementById("upload-overlay");

// --- Состояние ---
let tree = [];            // актуальная структура (обновляется из Firestore в реальном времени)
let booted = false;       // true, когда структура успешно загружена — до этого сохранять нельзя
let selectedId = null;
let quill = null;
let expanded = new Set();
let treeUnsub = null;
let editorMode = "none";  // "none" | "branch" | "leaf" — что сейчас показано справа
let openToken = 0;        // защита от гонки при быстром переключении тем

// Тексты тем, которые ещё не ушли в Firestore: id -> { html, has }
const pendingContent = new Map();
let flushTimer = null;
let flushChain = Promise.resolve();

// ===================== АВТОРИЗАЦИЯ =====================

loginForm.addEventListener("submit", (e) => {
  e.preventDefault();
  loginError.hidden = true;
  signInWithEmailAndPassword(auth, loginEmail.value.trim(), loginPassword.value)
    .catch((err) => {
      loginError.textContent = humanAuthError(err.code);
      loginError.hidden = false;
    });
});

logoutBtn.addEventListener("click", async () => {
  await flushContent(); // не теряем текст, который ещё не успел сохраниться
  signOut(auth);
});

function humanAuthError(code) {
  switch (code) {
    case "auth/invalid-email": return t("errEmail");
    case "auth/user-not-found":
    case "auth/invalid-credential":
    case "auth/wrong-password": return t("errCredentials");
    case "auth/too-many-requests": return t("errMany");
    default: return t("errGeneric", { code });
  }
}

// Студенты тоже имеют аккаунты, поэтому в админку пускаем только тех, кто есть в admins.
const deniedLogoutBtn = document.getElementById("denied-logout");
deniedLogoutBtn.addEventListener("click", () => signOut(auth));

onAuthStateChanged(auth, async (user) => {
  let isAuthor = false;
  let problem = "";
  if (user) {
    try {
      isAuthor = (await getDoc(doc(db, "admins", user.uid))).exists();
      if (!isAuthor) problem = t("notAuthor");
    } catch (err) {
      problem = t("loadFail", { e: err.message });
    }
  }
  loginScreen.hidden = isAuthor;
  adminApp.hidden = !isAuthor;
  loginError.textContent = problem;
  loginError.hidden = !problem;
  deniedLogoutBtn.hidden = !user || isAuthor;
  if (isAuthor) {
    userEmailEl.textContent = user.email + " · v" + BUILD;
    await bootAdmin();
  } else {
    stopAdmin();
    resetAdminTests();
    showTab("materials");
  }
});

// ===================== ВКЛАДКИ И ЯЗЫК =====================

initAdminTests(db, document.getElementById("tests-panel"));
const materialsLayout = adminApp.querySelector(".layout");

function showTab(name) {
  const testsOpen = name === "tests";
  materialsLayout.hidden = testsOpen;
  document.getElementById("tests-panel").hidden = !testsOpen;
  document.getElementById("tab-tests").classList.toggle("active", testsOpen);
  document.getElementById("tab-materials").classList.toggle("active", !testsOpen);
  menuToggle.style.visibility = testsOpen ? "hidden" : "";
}
document.getElementById("tab-materials").addEventListener("click", () => showTab("materials"));
let testsOpened = false;
document.getElementById("tab-tests").addEventListener("click", () => {
  showTab("tests");
  // Повторный клик по вкладке не должен стирать открытый редактор теста.
  if (!testsOpened || !document.getElementById("tests-panel").childElementCount) showTestList();
  testsOpened = true;
});

document.querySelectorAll(".lang-toggle").forEach((b) => b.addEventListener("click", async () => {
  await flushContent();
  setLang(lang === "ru" ? "en" : "ru");
  location.reload();
}));

// ===================== ЗАГРУЗКА / СОХРАНЕНИЕ =====================

function stopAdmin() {
  if (treeUnsub) treeUnsub();
  treeUnsub = null;
  booted = false;
  tree = [];
  selectedId = null;
  editorMode = "none";
  pendingContent.clear();
  clearTimeout(flushTimer);
  flushTimer = null;
}

async function bootAdmin() {
  stopAdmin();
  setSaveStatus("loading");
  try {
    const snap = await getDoc(TREE_REF);
    if (!snap.exists()) {
      await seedDatabase();
    } else if (hasLegacyContent(snap.data().sections || [])) {
      await migrateLegacyContent();
    }
  } catch (err) {
    // Важно: при ошибке загрузки НЕ включаем редактирование, иначе пустое дерево
    // могло бы быть записано поверх настоящих данных.
    console.error(err);
    setSaveStatus("error", t("dataLoadFail", { e: err.message }));
    return;
  }

  treeUnsub = onSnapshot(
    TREE_REF,
    (snap) => {
      tree = snap.exists() ? snap.data().sections || [] : [];
      booted = true;
      renderTree();

      const entry = selectedId ? findIn(tree, selectedId) : null;
      if (!entry) selectedId = null;
      const mode = !entry ? "none" : isLeaf(entry.node) ? "leaf" : "branch";
      if (mode !== "leaf" || mode !== editorMode) {
        renderEditorForSelection(); // сменился режим (тему удалили / в неё добавили подпункт)
      } else {
        updateEditorHeader(entry); // то же самое открытое поле — не трогаем текст, пока автор печатает
      }
    },
    (err) => {
      console.error(err);
      setSaveStatus("error", err.message);
    }
  );
  setSaveStatus("saved");
}

// Первая загрузка: в базе пусто — записываем стартовое наполнение (структура + тексты тем).
async function seedDatabase() {
  const { structure, contents } = splitTree(structuredClone(SEED_TREE));
  await writeTopics(contents);
  await setDoc(TREE_REF, { sections: structure, rev: 1, updatedAt: serverTimestamp() });
}

// Перенос старого формата (тексты внутри site/tree) в отдельные документы тем.
// Сначала записываем тексты, и только потом убираем их из дерева — данные не теряются.
async function migrateLegacyContent() {
  const snap = await getDoc(TREE_REF);
  const { contents } = splitTree(snap.data().sections || []);
  await writeTopics(contents);
  await runTransaction(db, async (tx) => {
    const fresh = await tx.get(TREE_REF);
    const data = fresh.data();
    if (!hasLegacyContent(data.sections || [])) return;
    tx.set(TREE_REF, {
      sections: splitTree(data.sections).structure,
      rev: (data.rev || 0) + 1,
      updatedAt: serverTimestamp(),
    });
  });
  console.log("Тексты тем перенесены в отдельные документы:", contents.size);
}

async function writeTopics(contents) {
  const entries = Array.from(contents.entries());
  for (let i = 0; i < entries.length; i += 20) {
    const batch = writeBatch(db);
    entries.slice(i, i + 20).forEach(([id, html]) => {
      batch.set(topicRef(id), {
        content: html,
        updatedAt: serverTimestamp(),
        updatedBy: (auth.currentUser && auth.currentUser.email) || null,
      });
    });
    await batch.commit();
  }
}

async function deleteTopicDocs(ids) {
  for (let i = 0; i < ids.length; i += 400) {
    const batch = writeBatch(db);
    ids.slice(i, i + 400).forEach((id) => batch.delete(topicRef(id)));
    await batch.commit();
  }
}

// Изменение структуры: транзакция читает СВЕЖЕЕ дерево из базы, применяет к нему fn
// и записывает обратно. fn может вызываться повторно (при конфликте), поэтому в ней
// нельзя делать ничего, кроме правки переданного массива. Вернуть false — отменить запись.
async function mutateTree(fn) {
  if (!booted) {
    alert(t("notLoaded"));
    return false;
  }
  setSaveStatus("saving");
  try {
    let result = true;
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(TREE_REF);
      const data = snap.exists() ? snap.data() : {};
      const sections = structuredClone(data.sections || []);
      result = fn(sections);
      if (result === false) return;
      tx.set(TREE_REF, { sections, rev: (data.rev || 0) + 1, updatedAt: serverTimestamp() });
    });
    setSaveStatus("saved");
    return result;
  } catch (err) {
    console.error(err);
    setSaveStatus("error", err.message);
    return false;
  }
}

// --- Сохранение текстов тем (с задержкой, чтобы не писать на каждую букву) ---

function queueContent(id, html, has) {
  pendingContent.set(id, { html, has });
  setSaveStatus("saving");
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flushContent, 900);
}

// Все записи идут строго по очереди, чтобы более старый текст не обогнал новый.
function flushContent() {
  clearTimeout(flushTimer);
  flushTimer = null;
  flushChain = flushChain.then(doFlush, doFlush);
  return flushChain;
}

async function doFlush() {
  const items = Array.from(pendingContent.entries());
  pendingContent.clear();
  let hadError = false;

  for (const [id, item] of items) {
    const entry = findIn(tree, id);
    if (!entry || !isLeaf(entry.node)) continue; // тему уже удалили или превратили в раздел

    if (new Blob([item.html]).size > MAX_TOPIC_BYTES) {
      setSaveStatus("error", t("tooBig"));
      hadError = true;
      continue;
    }

    try {
      await setDoc(topicRef(id), {
        content: item.html,
        updatedAt: serverTimestamp(),
        updatedBy: (auth.currentUser && auth.currentUser.email) || null,
      });
      // Флаг «есть текст» в структуре меняем только когда он действительно изменился.
      if (!!entry.node.hasContent !== item.has) {
        await mutateTree((sections) => {
          const e = findIn(sections, id);
          if (!e || !isLeaf(e.node)) return false;
          if (item.has) e.node.hasContent = true;
          else delete e.node.hasContent;
          return true;
        });
      }
    } catch (err) {
      console.error(err);
      if (!pendingContent.has(id)) pendingContent.set(id, item); // вернём в очередь
      setSaveStatus("error", err.message);
      return;
    }
  }
  if (!hadError && pendingContent.size === 0) setSaveStatus("saved");
}

saveNowBtn.addEventListener("click", () => flushContent());

function setSaveStatus(state, errMsg) {
  saveStatusEl.classList.remove("saving", "saved", "error");
  if (state === "loading") {
    saveStatusEl.textContent = t("loading");
  } else if (state === "saving") {
    saveStatusEl.textContent = t("saving");
    saveStatusEl.classList.add("saving");
  } else if (state === "saved") {
    const time = new Date().toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
    saveStatusEl.textContent = t("savedAt", { t: time });
    saveStatusEl.classList.add("saved");
  } else if (state === "error") {
    saveStatusEl.textContent = t("saveError") + (errMsg ? ": " + errMsg : "");
    saveStatusEl.classList.add("error");
  }
}

// ===================== УТИЛИТЫ ДЛЯ ДЕРЕВА =====================

const TRANSLIT = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z",
  и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
  с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

// Уникальный id внутри переданного дерева (не совпадает с зарезервированными, например "home").
function slugify(sections, title) {
  const translit = title
    .toLowerCase()
    .split("")
    .map((ch) => (TRANSLIT[ch] !== undefined ? TRANSLIT[ch] : ch))
    .join("");
  const base = translit
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "section";
  let id = base;
  let n = 2;
  while (isReservedId(id) || findIn(sections, id)) {
    id = base + "-" + n;
    n++;
  }
  return id;
}

function newNode(sections, title) {
  return { id: slugify(sections, title), title };
}

// ===================== РЕДАКТИРОВАНИЕ СТРУКТУРЫ =====================

async function addRootSection() {
  const title = prompt(t("newSectionPrompt"));
  if (!title || !title.trim()) return;
  await mutateTree((sections) => {
    sections.push(newNode(sections, title.trim()));
    return true;
  });
}

async function addChild(parentId) {
  const entry = findIn(tree, parentId);
  if (!entry) return;
  const hadContent = !!entry.node.hasContent || pendingContent.has(parentId);
  if (hadContent) {
    const ok = confirm(t("childConfirm", { title: entry.node.title }));
    if (!ok) return;
  }
  const title = prompt(t("newChildPrompt"));
  if (!title || !title.trim()) return;

  expanded.add(parentId);
  pendingContent.delete(parentId);
  const ok = await mutateTree((sections) => {
    const e = findIn(sections, parentId);
    if (!e) return false;
    if (!e.node.children) e.node.children = [];
    delete e.node.hasContent;
    e.node.children.push(newNode(sections, title.trim()));
    return true;
  });
  if (ok && hadContent) {
    try {
      await deleteTopicDocs([parentId]);
    } catch (err) {
      console.error(err);
    }
  }
}

async function renameNode(id) {
  const entry = findIn(tree, id);
  if (!entry) return;
  const title = prompt(t("renamePrompt"), entry.node.title);
  if (!title || !title.trim()) return;
  await mutateTree((sections) => {
    const e = findIn(sections, id);
    if (!e) return false;
    e.node.title = title.trim();
    return true;
  });
}

async function deleteNode(id) {
  const entry = findIn(tree, id);
  if (!entry) return;
  const count = isLeaf(entry.node) ? 1 : countDescendantLeaves(entry.node);
  const msg = isLeaf(entry.node)
    ? t("deleteTopic", { title: entry.node.title })
    : t("deleteSection", { title: entry.node.title, n: count });
  if (!confirm(msg)) return;

  const removedIds = collectIds(entry.node);
  removedIds.forEach((rid) => pendingContent.delete(rid));
  const ok = await mutateTree((sections) => {
    const e = findIn(sections, id);
    if (!e) return false;
    e.siblings.splice(e.index, 1);
    return true;
  });
  if (ok) {
    try {
      await deleteTopicDocs(removedIds); // убираем тексты удалённых тем, чтобы не копился мусор
    } catch (err) {
      console.error(err);
    }
  }
}

function countDescendantLeaves(node) {
  if (isLeaf(node)) return 1;
  return node.children.reduce((s, c) => s + countDescendantLeaves(c), 0);
}

async function moveNode(id, direction) {
  await mutateTree((sections) => {
    const e = findIn(sections, id);
    if (!e) return false;
    const newIndex = e.index + direction;
    if (newIndex < 0 || newIndex >= e.siblings.length) return false;
    const [item] = e.siblings.splice(e.index, 1);
    e.siblings.splice(newIndex, 0, item);
    return true;
  });
}

function selectNode(id) {
  selectedId = id;
  renderTree();
  renderEditorForSelection();
  // На телефоне после выбора темы закрываем выдвижное меню, чтобы сразу был виден редактор.
  const entry = findIn(tree, id);
  if (entry && isLeaf(entry.node)) closeMobileSidebar();
}

// ===================== РЕНДЕР ДЕРЕВА =====================

function renderTree() {
  treeEditorEl.innerHTML = "";

  const toolbar = document.createElement("div");
  toolbar.className = "tree-toolbar";
  const addRootBtn = document.createElement("button");
  addRootBtn.className = "btn-add-root";
  addRootBtn.textContent = t("addRoot");
  addRootBtn.addEventListener("click", addRootSection);
  toolbar.appendChild(addRootBtn);
  treeEditorEl.appendChild(toolbar);

  tree.forEach((node, i) => {
    treeEditorEl.appendChild(renderTreeNode(node, 0, tree, i));
  });

  if (tree.length === 0) {
    const empty = document.createElement("div");
    empty.style.cssText = "padding:14px;color:var(--color-text-muted);font-size:13px;";
    empty.textContent = t("noSections");
    treeEditorEl.appendChild(empty);
  }
}

function renderTreeNode(node, depth, siblings, idx) {
  const wrap = document.createElement("div");
  wrap.className = "tree-node";

  const row = document.createElement("div");
  row.className = "tree-row" + (node.id === selectedId ? " selected" : "");

  const hasChildren = node.children && node.children.length > 0;
  const isOpen = expanded.has(node.id);

  const toggle = document.createElement("button");
  toggle.className = "tree-toggle" + (isOpen ? " open" : "") + (hasChildren ? "" : " invisible");
  toggle.textContent = "▸";
  toggle.addEventListener("click", () => {
    if (!hasChildren) return;
    if (expanded.has(node.id)) expanded.delete(node.id);
    else expanded.add(node.id);
    renderTree();
  });
  row.appendChild(toggle);

  const titleBtn = document.createElement("button");
  titleBtn.className = "tree-title";
  titleBtn.textContent = node.title;
  titleBtn.title = hasChildren
    ? t("branchHint")
    : t("leafHint");
  titleBtn.addEventListener("click", () => {
    if (hasChildren) {
      if (expanded.has(node.id)) expanded.delete(node.id);
      else expanded.add(node.id);
    }
    selectNode(node.id);
  });
  row.appendChild(titleBtn);

  if (!hasChildren) {
    const badge = document.createElement("span");
    badge.className = "tree-badge-mini";
    badge.textContent = node.hasContent ? t("hasText") : t("empty");
    badge.style.background = node.hasContent ? "rgba(31,111,92,0.15)" : "rgba(196,87,42,0.15)";
    row.appendChild(badge);
  }

  const actions = document.createElement("div");
  actions.className = "tree-actions";

  actions.appendChild(iconBtn("↑", t("moveUp"), () => moveNode(node.id, -1), idx === 0));
  actions.appendChild(iconBtn("↓", t("moveDown"), () => moveNode(node.id, 1), idx === siblings.length - 1));
  actions.appendChild(iconBtn("+", t("addInside"), () => addChild(node.id)));
  actions.appendChild(iconBtn("✏️", t("rename"), () => renameNode(node.id)));
  actions.appendChild(iconBtn("🗑️", t("remove"), () => deleteNode(node.id)));
  row.appendChild(actions);

  wrap.appendChild(row);

  if (hasChildren && isOpen) {
    const childrenWrap = document.createElement("div");
    childrenWrap.className = "tree-children";
    node.children.forEach((child, i) => {
      childrenWrap.appendChild(renderTreeNode(child, depth + 1, node.children, i));
    });
    wrap.appendChild(childrenWrap);
  }

  return wrap;
}

function iconBtn(symbol, title, onClick, disabled) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = symbol;
  b.title = title;
  b.setAttribute("aria-label", title);
  if (disabled) {
    b.disabled = true;
  }
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

// ===================== РЕДАКТОР КОНТЕНТА (QUILL) =====================

let blotFormatterRegistered = false;
let quillFormatsRegistered = false;

// Доступные размеры текста. «Обычный» размер задаётся в styles.css
// (--content-font-size); эти значения сохраняются в тексте как font-size: Npx
// и одинаково выглядят в редакторе и на сайте.
const FONT_SIZES = ["12px", "14px", "18px", "20px", "24px", "28px", "32px"];

function registerQuillFormats() {
  if (quillFormatsRegistered) return;
  quillFormatsRegistered = true;

  // 1) Размер шрифта: инлайн-стиль font-size с ограниченным набором значений.
  const SizeStyle = Quill.import("attributors/style/size");
  SizeStyle.whitelist = FONT_SIZES;
  Quill.register(SizeStyle, true);

  // 1б) Выравнивание абзацев (по левому краю / центру / правому / по ширине):
  // инлайн-стиль text-align, как и размер шрифта.
  Quill.register(Quill.import("attributors/style/align"), true);

  // 1в) «Красная строка» — отступ первой строки абзаца (text-indent).
  // Работает на нескольких абзацах сразу: выделите их (или Ctrl+A) и нажмите кнопку.
  const Parchment = Quill.import("parchment");
  const TextIndent = new Parchment.Attributor.Style("textIndent", "text-indent", {
    scope: Parchment.Scope.BLOCK,
    whitelist: ["1.5em"],
  });
  Quill.register({ "formats/textIndent": TextIndent }, true);

  // 1г) Блок «Клинический пример» (рамка с оранжевой полосой, как .clinical-note на сайте).
  // Раньше он существовал только в коде, а Quill такие блоки не знает и удалял.
  const BlockBlot = Quill.import("blots/block");
  class ClinicalNote extends BlockBlot {}
  ClinicalNote.blotName = "clinical";
  ClinicalNote.tagName = "div";
  ClinicalNote.className = "clinical-note";
  Quill.register(ClinicalNote, true);

  // 2) Картинка, у которой выравнивание (data-align) — полноценный формат
  // редактора, как ширина и высота. Без этого Quill «не замечал» смену
  // выравнивания: изменение не вызывало сохранение и терялось.
  const BaseImage = Quill.import("formats/image");
  const IMAGE_ATTRS = ["alt", "height", "width", "data-align"];
  class AlignedImage extends BaseImage {
    static formats(domNode) {
      return IMAGE_ATTRS.reduce((formats, attr) => {
        if (domNode.hasAttribute(attr)) formats[attr] = domNode.getAttribute(attr);
        return formats;
      }, {});
    }
    format(name, value) {
      if (IMAGE_ATTRS.includes(name)) {
        if (value) this.domNode.setAttribute(name, value);
        else this.domNode.removeAttribute(name);
      } else {
        super.format(name, value);
      }
    }
  }
  Quill.register(AlignedImage, true);
}

function ensureQuill() {
  if (quill) return quill;

  registerQuillFormats();

  // Модуль для ресайза (маркеры по углам) и выравнивания картинок
  // (влево / по центру / вправо) прямо в тексте. applyStyle: false — модуль
  // ставит только атрибут data-align, а как именно выглядит выравнивание,
  // описано в CSS (styles.css), поэтому на сайте оно выглядит так же, как в редакторе.
  if (!blotFormatterRegistered && window.QuillBlotFormatter) {
    const BlotFormatter = window.QuillBlotFormatter.default || window.QuillBlotFormatter;
    Quill.register("modules/blotFormatter", BlotFormatter);
    blotFormatterRegistered = true;
  }

  // Панель инструментов описана в admin.html (#editor-toolbar), чтобы все кнопки
  // были в ОДНОЙ панели и сгруппированы по смыслу. Кнопки с обычными форматами
  // (жирный, список, красная строка, клинический блок…) Quill подключает сам,
  // для остальных здесь заданы обработчики.
  const guard = (fn) => function (...args) { if (this.quill.isEnabled()) fn(this.quill, ...args); };
  const modules = {
    // userOnly: в историю отмены попадают только правки автора, а не загрузка темы в редактор.
    history: { delay: 800, maxStack: 200, userOnly: true },
    toolbar: {
      container: "#editor-toolbar",
      handlers: {
        image: handleImageUpload,
        undo: guard((q) => q.history.undo()),
        redo: guard((q) => q.history.redo()),
        moveUp: guard((q) => moveBlock(q, -1)),
        moveDown: guard((q) => moveBlock(q, 1)),
        paraAbove: guard((q) => insertParagraph(q, "above")),
        paraBelow: guard((q) => insertParagraph(q, "below")),
      },
    },
  };
  if (blotFormatterRegistered) {
    modules.blotFormatter = { align: { aligner: { applyStyle: false } } };
  }

  quill = new Quill("#quill-editor", { theme: "snow", modules });
  setupKeyboardShortcuts(quill);
  // Те же стили, что и у текста на публичном сайте (см. .rich-content в styles.css).
  quill.root.classList.add("rich-content");

  quill.on("text-change", (delta, oldDelta, source) => {
    if (source === "silent" || !selectedId) return;
    queueContent(selectedId, quill.root.innerHTML, editorHasContent());
  });
  return quill;
}

// Есть ли в редакторе что-то кроме пустого абзаца (текст или картинка).
function editorHasContent() {
  return quill.getText().trim().length > 0 || !!quill.root.querySelector("img");
}

// Чистим HTML перед загрузкой в редактор: в базе мог оказаться «грязный» код,
// а админка работает под вашим входом.
function cleanForEditor(html) {
  if (!html) return "";
  return normalizeForEditor(sanitizeRichText(html) || "");
}

function handleImageUpload() {
  const input = document.createElement("input");
  input.setAttribute("type", "file");
  input.setAttribute("accept", ALLOWED_IMAGE_TYPES.join(","));
  input.click();

  input.onchange = async () => {
    const file = input.files && input.files[0];
    if (!file) return;

    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      alert(t("imageTypes"));
      return;
    }
    if (file.size > MAX_IMAGE_MB * 1024 * 1024) {
      alert(t("imageTooBig", { n: MAX_IMAGE_MB }));
      return;
    }

    // Запоминаем тему и место вставки заранее. Сам редактор НЕ отключаем
    // через quill.enable(false) — это мешает модулю blotFormatter
    // корректно вставить картинку. От кликов во время загрузки
    // защищает полупрозрачный оверлей поверх редактора (см. CSS).
    const topicId = selectedId;
    const range = quill.getSelection(true) || { index: quill.getLength() };
    uploadOverlay.hidden = false;

    try {
      const safeName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, "_");
      const path = "images/" + Date.now() + "-" + safeName;
      const fileRef = storageRef(storage, path);
      await uploadBytes(fileRef, file);
      const url = await getDownloadURL(fileRef);

      if (selectedId !== topicId) {
        alert(t("imageSkipped"));
        return;
      }
      quill.insertEmbed(range.index, "image", url, "user");
      quill.setSelection(range.index + 1, 0, "user");

      // insertEmbed иногда не поднимает text-change синхронно в связке
      // с blotFormatter — досохраняем содержимое явно, на всякий случай.
      queueContent(topicId, quill.root.innerHTML, true);
    } catch (err) {
      console.error("Ошибка загрузки изображения:", err);
      alert(t("imageFail", { e: err.message }));
    } finally {
      uploadOverlay.hidden = true;
      quill.focus();
    }
  };
}

// Горячие клавиши: Alt+↑ / Alt+↓ — переставить блок с курсором.
function setupKeyboardShortcuts(q) {
  // В Quill 1.x клавиши задаются кодами (38 — ↑, 40 — ↓); имён вроде "ArrowUp" он не знает.
  q.keyboard.addBinding({ key: 38, altKey: true }, () => { moveBlock(q, -1); return false; });
  q.keyboard.addBinding({ key: 40, altKey: true }, () => { moveBlock(q, 1); return false; });
}

function updateEditorHeader(entry) {
  const crumbs = entry.path.slice(0, -1).map((n) => escapeHtml(n.title)).join(" &rsaquo; ");
  editorBreadcrumb.innerHTML = crumbs || "&nbsp;";
  editorTitle.textContent = entry.node.title;
}

async function renderEditorForSelection() {
  const token = ++openToken;
  const entry = selectedId ? findIn(tree, selectedId) : null;

  if (!entry) {
    editorMode = "none";
    editorEmpty.querySelector("div:last-child").textContent = t("pickTopic");
    editorEmpty.hidden = false;
    editorPanel.hidden = true;
    return;
  }

  if (!isLeaf(entry.node)) {
    editorMode = "branch";
    editorEmpty.hidden = false;
    editorEmpty.querySelector("div:last-child").textContent = t("branchNote", { title: entry.node.title });
    editorPanel.hidden = true;
    return;
  }

  editorMode = "leaf";
  editorEmpty.hidden = true;
  editorPanel.hidden = false;
  updateEditorHeader(entry);

  const q = ensureQuill();
  const id = entry.node.id;

  // Пока текст загружается, редактор заблокирован — иначе набранное
  // в это время могло бы перезаписать настоящий текст пустотой.
  q.enable(false);
  let html = "";
  const pending = pendingContent.get(id);
  if (pending) {
    html = pending.html;
  } else if (entry.node.hasContent) {
    try {
      const snap = await getDoc(topicRef(id));
      html = snap.exists() ? snap.data().content || "" : "";
    } catch (err) {
      console.error(err);
      setSaveStatus("error", t("loadFail", { e: err.message }));
      return; // редактор остаётся заблокированным
    }
  }
  if (token !== openToken) return; // за это время выбрали другую тему

  // Подставляем текст и сразу «тихо» синхронизируем модель редактора,
  // чтобы простой выбор темы не запускал сохранение.
  q.root.innerHTML = cleanForEditor(html);
  q.update("silent");
  q.history.clear(); // Ctrl+Z не должен возвращать текст предыдущей темы
  q.enable(true);
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

// ===================== МОБИЛЬНОЕ МЕНЮ =====================

function openMobileSidebar() {
  treeEditorEl.classList.add("open");
  backdrop.classList.add("show");
}
function closeMobileSidebar() {
  treeEditorEl.classList.remove("open");
  backdrop.classList.remove("show");
}
menuToggle.addEventListener("click", () => {
  if (treeEditorEl.classList.contains("open")) closeMobileSidebar();
  else openMobileSidebar();
});
backdrop.addEventListener("click", closeMobileSidebar);

window.addEventListener("beforeunload", (e) => {
  if (flushTimer || pendingContent.size > 0) {
    // Есть несохранённые изменения, ожидающие отправки, — предупреждаем.
    e.preventDefault();
    e.returnValue = "";
  }
});
