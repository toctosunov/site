// Публичный сайт: читает структуру разделов и тексты тем из Firestore
// в реальном времени (onSnapshot) — любое изменение в админке появляется
// на сайте сразу, без пересборки и без пуша в GitHub.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getFirestore, doc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { sanitizeRichText } from "./sanitize.js?v=4";
import { t, lang, setLang, applyI18n } from "./i18n.js?v=15";
import { topicDocId } from "./tree-utils.js?v=15";

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

applyI18n();
document.title = t("siteName");
document.getElementById("lang-btn").addEventListener("click", () => {
  setLang(lang === "ru" ? "en" : "ru");
  try { sessionStorage.setItem("search", document.getElementById("search-input").value); } catch (e) { /* не критично */ }
  location.reload();
});

(function () {
  "use strict";

  const sidebarEl = document.getElementById("sidebar");
  const contentEl = document.getElementById("content");
  const searchInput = document.getElementById("search-input");
  const menuToggle = document.getElementById("menu-toggle");
  const backdrop = document.getElementById("backdrop");

  let SITE = [];
  let index = new Map();
  let loaded = false;

  // Текст темы лежит в отдельном документе site/topic-<id>. Подписываемся только
  // на ту тему, которая сейчас открыта, и отписываемся при уходе с неё.
  let topicUnsub = null;
  let topicSubId = null;
  const topicCache = new Map(); // id -> последний полученный html (для мгновенной отрисовки)

  function stopTopicSub() {
    if (topicUnsub) topicUnsub();
    topicUnsub = null;
    topicSubId = null;
  }

  document.getElementById("year").textContent = new Date().getFullYear();

  function rebuildIndex() {
    index = new Map();
    function walk(nodes, path) {
      nodes.forEach((node) => {
        const fullPath = path.concat([node]);
        index.set(node.id, { node, path: fullPath });
        if (node.children) walk(node.children, fullPath);
      });
    }
    walk(SITE, []);
  }

  function isLeaf(node) {
    return !node.children || node.children.length === 0;
  }

  function nodeHasContent(node) {
    return !!(node.hasContent || node.content);
  }

  function countLeaves(node) {
    if (isLeaf(node)) return nodeHasContent(node) ? 1 : 0;
    return node.children.reduce((sum, c) => sum + countLeaves(c), 0);
  }
  function countTotal(node) {
    if (isLeaf(node)) return 1;
    return node.children.reduce((sum, c) => sum + countTotal(c), 0);
  }

  // --- Sidebar rendering ---
  function renderSidebar(filterText) {
    sidebarEl.innerHTML = "";
    const query = (filterText || "").trim().toLowerCase();

    SITE.forEach((section) => {
      const matches = !query || nodeMatchesQuery(section, query);
      if (!matches) return;
      const groupEl = document.createElement("div");
      groupEl.className = "nav-group";
      groupEl.appendChild(renderNavNode(section, query, 0));
      sidebarEl.appendChild(groupEl);
    });

    if (sidebarEl.children.length === 0) {
      const empty = document.createElement("div");
      empty.style.cssText = "padding:16px;color:var(--color-text-muted);font-size:13px;";
      empty.textContent = loaded ? t("nothingFound") : t("loading");
      sidebarEl.appendChild(empty);
    }
  }

  function nodeMatchesQuery(node, query) {
    if (node.title.toLowerCase().includes(query)) return true;
    if (node.children) return node.children.some((c) => nodeMatchesQuery(c, query));
    return false;
  }

  function renderNavNode(node, query, depth) {
    const wrapper = document.createElement("div");

    const btn = document.createElement("button");
    btn.className = "nav-item" + (depth === 0 ? "" : " nav-leaf");
    btn.dataset.id = node.id;

    const hasChildren = node.children && node.children.length > 0;
    const forceOpen = !!query;

    if (hasChildren) {
      const caret = document.createElement("span");
      caret.className = "caret";
      caret.textContent = "▸";
      btn.appendChild(caret);
    } else {
      const dot = document.createElement("span");
      dot.className = "caret";
      dot.textContent = "";
      btn.appendChild(dot);
    }

    const label = document.createElement("span");
    label.textContent = node.title;
    btn.appendChild(label);

    btn.addEventListener("click", () => {
      if (hasChildren) {
        const childrenEl = wrapper.querySelector(":scope > .nav-children");
        const nowOpen = !childrenEl.classList.contains("open");
        childrenEl.classList.toggle("open", nowOpen);
        btn.classList.toggle("expanded", nowOpen);
        // Пользователь сам свернул/развернул раздел: при переходе на него
        // не раскрываем его автоматически обратно (см. setActiveNav).
        skipAutoOpenId = node.id;
      }
      navigateTo(node.id);
      closeMobileSidebar();
    });

    wrapper.appendChild(btn);

    if (hasChildren) {
      const childrenEl = document.createElement("div");
      childrenEl.className = "nav-children" + (forceOpen ? " open" : "");
      if (forceOpen) btn.classList.add("expanded");
      node.children.forEach((child) => {
        if (query && !nodeMatchesQuery(child, query)) return;
        childrenEl.appendChild(renderNavNode(child, query, depth + 1));
      });
      wrapper.appendChild(childrenEl);
    }

    return wrapper;
  }

  // id раздела, который пользователь только что кликнул в меню: его открытое
  // или закрытое состояние уже выставлено кликом, и переход по хэшу не должен
  // раскрывать его обратно (иначе раскрытый раздел нельзя было свернуть).
  let skipAutoOpenId = null;

  function setActiveNav(id) {
    document.querySelectorAll(".nav-item").forEach((el) => {
      el.classList.toggle("active", el.dataset.id === id);
    });
    const skipId = skipAutoOpenId;
    skipAutoOpenId = null;
    const entry = index.get(id);
    if (!entry) return;
    entry.path.forEach((ancestor) => {
      if (ancestor.id === skipId) return;
      const btn = sidebarEl.querySelector('.nav-item[data-id="' + ancestor.id + '"]');
      if (btn) {
        const wrapper = btn.parentElement;
        const childrenEl = wrapper.querySelector(":scope > .nav-children");
        if (childrenEl) {
          childrenEl.classList.add("open");
          btn.classList.add("expanded");
        }
      }
    });
  }

  // --- Content rendering ---
  function renderBreadcrumb(path) {
    const crumbs = ['<a href="#home" data-link>' + t("home") + "</a>"];
    path.forEach((n) => {
      crumbs.push('<a href="#' + escapeAttr(n.id) + '" data-link>' + escapeHtml(n.title) + "</a>");
    });
    return '<div class="breadcrumb">' + crumbs.join(" &rsaquo; ") + "</div>";
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  // Для значений внутри атрибутов (href="...", data-id="...") — экранируем и кавычки.
  function escapeAttr(str) {
    return escapeHtml(String(str)).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // Текст тем приходит из базы как готовый HTML — перед показом чистим его
  // (см. sanitize.js). null означает, что модуль очистки не загрузился.
  function sanitizeContent(html) {
    return sanitizeRichText(html);
  }

  function renderHome() {
    if (!loaded) {
      contentEl.innerHTML = '<div class="placeholder-card"><div class="icon">&#8987;</div><div>' + t("loadingSite") + '</div></div>';
      return;
    }

    if (SITE.length === 0) {
      contentEl.innerHTML = '<div class="placeholder-card"><div class="icon">&#128214;</div>' +
        "<div><b>" + t("noMaterials") + "</b></div></div>";
      return;
    }

    const totalLeaves = SITE.reduce((sum, s) => sum + countTotal(s), 0);
    const doneLeaves = SITE.reduce((sum, s) => sum + countLeaves(s), 0);

    let html = '<div class="hero">' +
      "<h2>" + escapeHtml(t("siteName")) + "</h2>" +
      "<p>" + t("siteIntro") + "</p>" +
      '<div class="stats-row">' +
      '<div class="stat"><b>' + SITE.length + "</b>" + t("sections") + "</div>" +
      '<div class="stat"><b>' + totalLeaves + "</b>" + t("topicsTotal") + "</div>" +
      '<div class="stat"><b>' + doneLeaves + "</b>" + t("topicsDone") + "</div>" +
      "</div></div>";

    SITE.forEach((section) => {
      html += '<div class="card">' +
        "<h3 style=\"margin-top:0\">" + escapeHtml(section.title) + "</h3>" +
        '<div class="topic-grid">' +
        (section.children || []).map(tileFor).join("") +
        "</div></div>";
    });

    contentEl.innerHTML = html;
  }

  function tileFor(node) {
    const total = countTotal(node);
    const done = countLeaves(node);
    const badge = done >= total
      ? '<span class="badge">' + t("ready") + "</span>"
      : done > 0
        ? '<span class="badge todo">' + t("partial", { done, total }) + "</span>"
        : '<span class="badge todo">' + t("inProgressBadge") + "</span>";
    return '<a class="topic-tile" href="#' + escapeAttr(node.id) + '" data-link>' +
      '<div class="tile-title">' + escapeHtml(node.title) + "</div>" +
      '<div class="tile-meta">' + badge + "</div>" +
      "</a>";
  }

  function renderBranch(entry) {
    const node = entry.node;
    let html = renderBreadcrumb(entry.path.slice(0, -1));
    html += '<div class="article"><h2>' + escapeHtml(node.title) + "</h2>";
    html += '<div class="topic-grid">' + node.children.map(tileFor).join("") + "</div></div>";
    contentEl.innerHTML = html;
  }

  const PLACEHOLDER_SOON = '<div class="placeholder-card">' +
    '<div class="icon">&#128214;</div>' +
    "<div><b>" + t("soon") + "</b></div>" +
    "</div>";

  function richContentHtml(html) {
    const clean = sanitizeContent(html);
    if (clean === null) {
      return '<div class="placeholder-card"><div class="icon">&#9888;</div>' +
        "<div><b>" + t("sanitizerFail") + "</b></div></div>";
    }
    return '<div class="card rich-content">' + clean + "</div>";
  }

  function fillTopicBody(html) {
    const body = document.getElementById("topic-body");
    if (!body) return;
    body.innerHTML = html ? richContentHtml(html) : PLACEHOLDER_SOON;
  }

  function renderLeaf(entry) {
    const node = entry.node;
    let html = renderBreadcrumb(entry.path.slice(0, -1));
    html += '<div class="article"><h2>' + escapeHtml(node.title) + "</h2>";

    // Старый формат: текст прямо в дереве (до переноса админкой в отдельные документы).
    if (node.content) {
      stopTopicSub();
      html += richContentHtml(node.content) + "</div>";
      contentEl.innerHTML = html;
      return;
    }

    if (!node.hasContent) {
      stopTopicSub();
      html += PLACEHOLDER_SOON + "</div>";
      contentEl.innerHTML = html;
      return;
    }

    // Новый формат: текст в документе site/topic-<id>.
    const id = node.id;
    html += '<div id="topic-body">' +
      (topicCache.has(id)
        ? ""
        : '<div class="placeholder-card"><div class="icon">&#8987;</div><div>' + t("loadingText") + '</div></div>') +
      "</div></div>";
    contentEl.innerHTML = html;
    if (topicCache.has(id)) fillTopicBody(topicCache.get(id));

    if (topicSubId !== id) {
      stopTopicSub();
      topicSubId = id;
      topicUnsub = onSnapshot(
        doc(db, "site", topicDocId(id)),
        (snap) => {
          const text = snap.exists() ? snap.data().content || "" : "";
          topicCache.set(id, text);
          if (topicSubId === id) fillTopicBody(text);
        },
        (err) => {
          const body = document.getElementById("topic-body");
          if (topicSubId === id && body) {
            body.innerHTML = '<div class="placeholder-card"><div class="icon">&#9888;</div>' +
              "<div><b>" + t("topicLoadFail") + "</b><br>" + escapeHtml(err.message) + "</div></div>";
          }
        }
      );
    }
  }

  function render404() {
    contentEl.innerHTML = '<div class="placeholder-card"><div class="icon">&#10060;</div>' +
      "<div><b>" + t("notFound") + "</b><br><a href=\"#home\" data-link>" + t("home") + "</a></div></div>";
  }

  function navigateTo(id) {
    if (location.hash.slice(1) !== id) {
      location.hash = id;
    } else {
      route();
    }
  }

  function route() {
    const id = location.hash.replace(/^#/, "") || "home";
    if (id === "home") {
      stopTopicSub();
      renderHome();
      setActiveNav(null);
      return;
    }
    if (!loaded) return;
    const entry = index.get(id);
    if (!entry) {
      stopTopicSub();
      render404();
      return;
    }
    if (isLeaf(entry.node)) {
      renderLeaf(entry);
    } else {
      stopTopicSub();
      renderBranch(entry);
    }
    setActiveNav(id);
  }

  // --- Mobile sidebar ---
  function openMobileSidebar() {
    sidebarEl.classList.add("open");
    backdrop.classList.add("show");
  }
  function closeMobileSidebar() {
    sidebarEl.classList.remove("open");
    backdrop.classList.remove("show");
  }
  menuToggle.addEventListener("click", () => {
    if (sidebarEl.classList.contains("open")) closeMobileSidebar();
    else openMobileSidebar();
  });
  backdrop.addEventListener("click", closeMobileSidebar);

  // --- Search ---
  let searchTimer = null;
  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      renderSidebar(searchInput.value);
      const currentId = location.hash.replace(/^#/, "") || "home";
      setActiveNav(currentId);
    }, 120);
  });

  // --- Global link handling (delegated) ---
  document.addEventListener("click", (e) => {
    const link = e.target.closest("[data-link]");
    if (!link) return;
    e.preventDefault();
    const href = link.getAttribute("href") || "";
    const id = href.replace(/^#/, "");
    navigateTo(id || "home");
  });

  window.addEventListener("hashchange", route);

  // --- Init: подписка на Firestore в реальном времени ---
  try {
    searchInput.value = sessionStorage.getItem("search") || "";
    sessionStorage.removeItem("search");
  } catch (e) { /* не критично */ }
  renderSidebar(searchInput.value);
  route();

  const treeRef = doc(db, "site", "tree");
  onSnapshot(
    treeRef,
    (snap) => {
      SITE = snap.exists() ? snap.data().sections || [] : [];
      loaded = true;
      rebuildIndex();
      renderSidebar(searchInput.value);
      const currentId = location.hash.replace(/^#/, "") || "home";
      setActiveNav(currentId);
      route();
    },
    (err) => {
      contentEl.innerHTML = '<div class="placeholder-card"><div class="icon">&#9888;</div>' +
        "<div><b>" + t("dbFail") + "</b><br>" + escapeHtml(err.message) +
        "</div></div>";
    }
  );
})();
