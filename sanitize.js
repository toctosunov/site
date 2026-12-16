// Общая очистка HTML текста тем — используется и на сайте (app.js),
// и в админке (admin.js), чтобы они вели себя одинаково.
//
// 1) убирает опасное (скрипты, onerror=..., javascript: и т.п.);
// 2) добавляет rel="noopener noreferrer" ссылкам с target;
// 3) у картинок удаляет старые инлайн-стили выравнивания (float/display/margin),
//    которые остались от прежней версии редактора и перебивали бы выравнивание
//    по атрибуту data-align (оно задаётся в styles.css).

let hookAdded = false;

function ensureHook() {
  if (hookAdded || !window.DOMPurify) return;
  hookAdded = true;
  window.DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    // Ссылки, открывающиеся в новой вкладке, не должны получать доступ к window.opener.
    if (node.tagName === "A" && node.hasAttribute("target")) {
      node.setAttribute("rel", "noopener noreferrer");
    }
    if (node.tagName === "IMG" && node.hasAttribute("style")) {
      ["float", "display", "margin", "margin-top", "margin-right", "margin-bottom", "margin-left"]
        .forEach((prop) => node.style.removeProperty(prop));
      if (!(node.getAttribute("style") || "").trim()) node.removeAttribute("style");
    }
  });
}

// Возвращает очищенный HTML или null, если модуль очистки не загрузился.
export function sanitizeRichText(html) {
  if (!window.DOMPurify) return null;
  ensureHook();
  return window.DOMPurify.sanitize(html || "", {
    USE_PROFILES: { html: true },
    ADD_ATTR: ["target", "data-align"],
    FORBID_TAGS: ["style", "form", "input", "button", "iframe", "object", "embed"],
  });
}
