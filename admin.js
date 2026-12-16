// Админ-панель: вход по email/паролю, редактирование дерева разделов
// и визуальный редактор текста (Quill). Всё хранится в Firestore,
// изменения автосохраняются и сразу видны на публичном сайте.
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
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  getStorage,
  ref as storageRef,
  uploadBytes,
  getDownloadURL,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";
import { firebaseConfig } from "./firebase-config.js";
import { SEED_TREE } from "./seed-data.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);
const TREE_REF = doc(db, "site", "tree");

const MAX_IMAGE_MB = 8;
const BUILD = "2"; // версия админки: показывается в шапке, чтобы было видно, что загрузилась свежая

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
let tree = [];
let selectedId = null;
let quill = null;
let expanded = new Set();
let saveTimer = null;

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

logoutBtn.addEventListener("click", () => signOut(auth));

function humanAuthError(code) {
  switch (code) {
    case "auth/invalid-email":
      return "Некорректный email.";
    case "auth/user-not-found":
    case "auth/invalid-credential":
    case "auth/wrong-password":
      return "Неверный email или пароль.";
    case "auth/too-many-requests":
      return "Слишком много попыток входа. Подождите немного и попробуйте снова.";
    default:
      return "Не удалось войти: " + code;
  }
}

onAuthStateChanged(auth, async (user) => {
  if (user) {
    loginScreen.hidden = true;
    adminApp.hidden = false;
    userEmailEl.textContent = user.email + " · v" + BUILD;
    await bootAdmin();
  } else {
    adminApp.hidden = true;
    loginScreen.hidden = false;
  }
});

// ===================== ЗАГРУЗКА / СОХРАНЕНИЕ ДЕРЕВА =====================

async function bootAdmin() {
  setSaveStatus("loading");
  const snap = await getDoc(TREE_REF);
  if (snap.exists()) {
    tree = snap.data().sections || [];
  } else {
    tree = structuredClone(SEED_TREE);
    await setDoc(TREE_REF, { sections: tree });
  }
  setSaveStatus("saved");
  renderTree();
  renderEditorForSelection();
}

function scheduleSave() {
  setSaveStatus("saving");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(doSave, 900);
}

saveNowBtn.addEventListener("click", () => {
  clearTimeout(saveTimer);
  saveTimer = null;
  doSave();
});

async function doSave() {
  saveTimer = null;
  try {
    await setDoc(TREE_REF, { sections: tree });
    setSaveStatus("saved");
  } catch (err) {
    setSaveStatus("error", err.message);
  }
}

function setSaveStatus(state, errMsg) {
  saveStatusEl.classList.remove("saving", "saved", "error");
  if (state === "loading") {
    saveStatusEl.textContent = "Загрузка…";
  } else if (state === "saving") {
    saveStatusEl.textContent = "Сохранение…";
    saveStatusEl.classList.add("saving");
  } else if (state === "saved") {
    const t = new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
    saveStatusEl.textContent = "Сохранено ✓ " + t;
    saveStatusEl.classList.add("saved");
  } else if (state === "error") {
    saveStatusEl.textContent = "Ошибка сохранения" + (errMsg ? ": " + errMsg : "");
    saveStatusEl.classList.add("error");
  }
}

// ===================== УТИЛИТЫ ДЛЯ ДЕРЕВА =====================

function findEntry(id, nodes = tree, path = [], parentArr = tree) {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.id === id) {
      return { node, index: i, siblings: nodes, path: path.concat([node]) };
    }
    if (node.children) {
      const found = findEntry(id, node.children, path.concat([node]), node.children);
      if (found) return found;
    }
  }
  return null;
}

function isLeaf(node) {
  return !node.children || node.children.length === 0;
}

const TRANSLIT = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z",
  и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
  с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

function slugify(title) {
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
  while (findEntry(id)) {
    id = base + "-" + n;
    n++;
  }
  return id;
}

function newNode(title) {
  return { id: slugify(title), title };
}

// ===================== РЕДАКТИРОВАНИЕ СТРУКТУРЫ =====================

function addRootSection() {
  const title = prompt("Название нового раздела верхнего уровня:");
  if (!title || !title.trim()) return;
  tree.push(newNode(title.trim()));
  renderTree();
  scheduleSave();
}

function addChild(parentId) {
  const entry = findEntry(parentId);
  if (!entry) return;
  if (entry.node.content) {
    const ok = confirm(
      "У темы «" + entry.node.title + "» уже есть текст. Если добавить в неё подпункт, " +
      "тема станет разделом, а её текст будет удалён. Продолжить?"
    );
    if (!ok) return;
  }
  const title = prompt("Название новой темы/подраздела:");
  if (!title || !title.trim()) return;
  if (!entry.node.children) entry.node.children = [];
  if (entry.node.content) delete entry.node.content;
  entry.node.children.push(newNode(title.trim()));
  expanded.add(parentId);
  renderTree();
  scheduleSave();
}

function renameNode(id) {
  const entry = findEntry(id);
  if (!entry) return;
  const title = prompt("Новое название:", entry.node.title);
  if (!title || !title.trim()) return;
  entry.node.title = title.trim();
  renderTree();
  renderEditorForSelection();
  scheduleSave();
}

function deleteNode(id) {
  const entry = findEntry(id);
  if (!entry) return;
  const count = isLeaf(entry.node) ? 1 : countDescendantLeaves(entry.node);
  const msg = isLeaf(entry.node)
    ? 'Удалить тему «' + entry.node.title + '»?'
    : 'Удалить раздел «' + entry.node.title + '» со всеми подпунктами (' + count + ')?';
  if (!confirm(msg)) return;
  entry.siblings.splice(entry.index, 1);
  if (selectedId === id) {
    selectedId = null;
    renderEditorForSelection();
  }
  renderTree();
  scheduleSave();
}

function countDescendantLeaves(node) {
  if (isLeaf(node)) return 1;
  return node.children.reduce((s, c) => s + countDescendantLeaves(c), 0);
}

function moveNode(id, direction) {
  const entry = findEntry(id);
  if (!entry) return;
  const newIndex = entry.index + direction;
  if (newIndex < 0 || newIndex >= entry.siblings.length) return;
  const [item] = entry.siblings.splice(entry.index, 1);
  entry.siblings.splice(newIndex, 0, item);
  renderTree();
  scheduleSave();
}

function selectNode(id) {
  selectedId = id;
  renderTree();
  renderEditorForSelection();
}

// ===================== РЕНДЕР ДЕРЕВА =====================

function renderTree() {
  treeEditorEl.innerHTML = "";

  const toolbar = document.createElement("div");
  toolbar.className = "tree-toolbar";
  const addRootBtn = document.createElement("button");
  addRootBtn.className = "btn-add-root";
  addRootBtn.textContent = "+ Добавить раздел верхнего уровня";
  addRootBtn.addEventListener("click", addRootSection);
  toolbar.appendChild(addRootBtn);
  treeEditorEl.appendChild(toolbar);

  tree.forEach((node, i) => {
    treeEditorEl.appendChild(renderTreeNode(node, 0, tree, i));
  });

  if (tree.length === 0) {
    const empty = document.createElement("div");
    empty.style.cssText = "padding:14px;color:var(--color-text-muted);font-size:13px;";
    empty.textContent = "Разделов пока нет — добавьте первый кнопкой выше.";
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
    ? "Раздел — выберите, чтобы раскрыть/посмотреть подпункты"
    : "Тема — нажмите, чтобы редактировать текст";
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
    badge.textContent = node.content ? "есть текст" : "пусто";
    badge.style.background = node.content ? "rgba(31,111,92,0.15)" : "rgba(196,87,42,0.15)";
    row.appendChild(badge);
  }

  const actions = document.createElement("div");
  actions.className = "tree-actions";

  actions.appendChild(iconBtn("↑", "Переместить вверх", () => moveNode(node.id, -1), idx === 0));
  actions.appendChild(iconBtn("↓", "Переместить вниз", () => moveNode(node.id, 1), idx === siblings.length - 1));
  actions.appendChild(iconBtn("+", "Добавить подраздел/тему внутрь", () => addChild(node.id)));
  actions.appendChild(iconBtn("✏️", "Переименовать", () => renameNode(node.id)));
  actions.appendChild(iconBtn("🗑️", "Удалить", () => deleteNode(node.id)));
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

  const modules = {
    toolbar: {
      container: [
        [{ header: [2, 3, false] }],
        [{ size: FONT_SIZES }],
        ["bold", "italic", "underline"],
        [{ list: "ordered" }, { list: "bullet" }],
        ["blockquote"],
        ["link", "image"],
        ["clean"],
      ],
      handlers: {
        image: handleImageUpload,
      },
    },
  };
  if (blotFormatterRegistered) {
    modules.blotFormatter = { align: { aligner: { applyStyle: false } } };
  }

  quill = new Quill("#quill-editor", { theme: "snow", modules });
  // Те же стили, что и у текста на публичном сайте (см. .rich-content в styles.css).
  quill.root.classList.add("rich-content");

  quill.on("text-change", (delta, oldDelta, source) => {
    if (source === "silent") return;
    const entry = findEntry(selectedId);
    if (!entry) return;
    entry.node.content = quill.root.innerHTML;
    scheduleSave();
  });
  return quill;
}

// Чистим HTML перед загрузкой в редактор: в базе мог оказаться «грязный» код,
// а админка работает под вашим входом.
function cleanForEditor(html) {
  if (!html) return "";
  if (!window.DOMPurify) return "";
  return window.DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    ADD_ATTR: ["target", "data-align"],
    FORBID_TAGS: ["style", "form", "input", "button", "iframe", "object", "embed"],
  });
}

function handleImageUpload() {
  const input = document.createElement("input");
  input.setAttribute("type", "file");
  input.setAttribute("accept", "image/*");
  input.click();

  input.onchange = async () => {
    const file = input.files && input.files[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      alert("Можно загружать только файлы изображений.");
      return;
    }
    if (file.size > MAX_IMAGE_MB * 1024 * 1024) {
      alert("Файл слишком большой — максимум " + MAX_IMAGE_MB + " МБ.");
      return;
    }

    // Запоминаем место вставки заранее. Сам редактор НЕ отключаем
    // через quill.enable(false) — это мешает модулю blotFormatter
    // корректно вставить картинку. От кликов во время загрузки
    // защищает полупрозрачный оверлей поверх редактора (см. CSS).
    const range = quill.getSelection(true) || { index: quill.getLength() };
    uploadOverlay.hidden = false;

    try {
      const safeName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, "_");
      const path = "images/" + Date.now() + "-" + safeName;
      const fileRef = storageRef(storage, path);
      await uploadBytes(fileRef, file);
      const url = await getDownloadURL(fileRef);

      quill.insertEmbed(range.index, "image", url, "user");
      quill.setSelection(range.index + 1, 0, "user");

      // insertEmbed иногда не поднимает text-change синхронно в связке
      // с blotFormatter — досохраняем содержимое явно, на всякий случай.
      const entry = findEntry(selectedId);
      if (entry) {
        entry.node.content = quill.root.innerHTML;
        scheduleSave();
      }
    } catch (err) {
      console.error("Ошибка загрузки изображения:", err);
      alert("Не удалось загрузить изображение: " + err.message);
    } finally {
      uploadOverlay.hidden = true;
      quill.focus();
    }
  };
}

function renderEditorForSelection() {
  const entry = selectedId ? findEntry(selectedId) : null;

  if (!entry) {
    editorEmpty.hidden = false;
    editorPanel.hidden = true;
    return;
  }

  if (!isLeaf(entry.node)) {
    editorEmpty.hidden = false;
    editorEmpty.querySelector("div:last-child").innerHTML =
      "У раздела «" + escapeHtml(entry.node.title) + "» есть подпункты, поэтому текст на сайте не показывается. " +
      "Добавляйте материал в сами подпункты, либо удалите их, чтобы превратить раздел в тему с текстом.";
    editorPanel.hidden = true;
    return;
  }

  editorEmpty.hidden = true;
  editorPanel.hidden = false;

  const crumbs = entry.path.slice(0, -1).map((n) => escapeHtml(n.title)).join(" &rsaquo; ");
  editorBreadcrumb.innerHTML = crumbs || "&nbsp;";
  editorTitle.textContent = entry.node.title;

  const q = ensureQuill();
  // Подставляем текст и сразу «тихо» синхронизируем модель редактора,
  // чтобы простой выбор темы не запускал сохранение.
  q.root.innerHTML = cleanForEditor(entry.node.content);
  q.update("silent");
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
  if (saveTimer) {
    // Есть несохранённые изменения, ожидающие debounce — предупреждаем.
    e.preventDefault();
    e.returnValue = "";
  }
});
