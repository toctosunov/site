// Операции над блоками текста в редакторе Quill, которых нет «из коробки»:
// вставка пустого абзаца в любое место (в том числе перед списком, цитатой или
// картинкой в самом начале текста) и перестановка блоков вверх/вниз.
//
// «Блок» — это строка Quill: абзац, заголовок, пункт списка, цитата, строка
// с картинкой. Все изменения делаются через Delta, поэтому отмена (Ctrl+Z) работает.

// Строка (блок), в которой стоит курсор. Если курсора нет — первая строка.
function currentLine(quill) {
  const range = quill.getSelection(true) || { index: 0 };
  const index = Math.min(range.index, Math.max(quill.getLength() - 1, 0));
  return quill.getLine(index)[0];
}

// where: "start" — в самое начало текста, "end" — в самый конец,
//        "above" — над блоком с курсором, "below" — под ним.
// Вставляется обычный пустой абзац (без формата списка/цитаты/заголовка).
export function insertParagraph(quill, where) {
  const Delta = quill.constructor.import("delta");
  let at;
  if (where === "start") {
    at = 0;
  } else if (where === "end") {
    at = quill.getLength();
  } else {
    const line = currentLine(quill);
    const start = quill.getIndex(line);
    at = where === "above" ? start : start + line.length();
  }
  quill.updateContents(new Delta().retain(at).insert("\n"), "user");
  quill.setSelection(at, 0, "user");
  return at;
}

// direction: -1 — блок с курсором на одну позицию вверх, +1 — вниз.
// Возвращает false, если двигать некуда (блок уже первый/последний).
export function moveBlock(quill, direction) {
  const Delta = quill.constructor.import("delta");
  const line = currentLine(quill);
  const neighbor = direction < 0 ? line.prev : line.next;
  if (!neighbor) return false;

  const lineStart = quill.getIndex(line);
  const lineLen = line.length();
  const nStart = quill.getIndex(neighbor);
  const nLen = neighbor.length();

  const firstStart = Math.min(lineStart, nStart);
  const total = lineLen + nLen;
  const lineDelta = quill.getContents(lineStart, lineLen);
  const neighborDelta = quill.getContents(nStart, nLen);
  const [upper, lower] = direction < 0 ? [lineDelta, neighborDelta] : [neighborDelta, lineDelta];

  const change = new Delta().retain(firstStart).delete(total).concat(upper).concat(lower);
  quill.updateContents(change, "user");

  const newStart = direction < 0 ? firstStart : firstStart + nLen;
  quill.setSelection(newStart, 0, "user");
  return true;
}

// ---------------------------------------------------------------------------
// Подготовка HTML к загрузке в редактор.
//
// Quill понимает только свои «строки» (абзац, заголовок, пункт списка, цитата…).
// Всё остальное он молча выбрасывает ВМЕСТЕ С ТЕКСТОМ — например, <div class="clinical-note">,
// из-за чего при первом же редактировании пропали бы все клинические блоки.
// Поэтому перед загрузкой приводим HTML к виду, который Quill понимает без потерь:
//  - переносы строк и отступы между тегами (из кода) схлопываются — иначе Quill
//    превращает их в пустые абзацы;
//  - <div class="clinical-note">…<br><br>…</div> разбивается на строки-блоки;
//  - прочие <div> превращаются в абзацы; «голый» текст на верхнем уровне — в абзац.
const BLOCK_TAGS = new Set(["P", "UL", "OL", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "DIV", "PRE"]);
const WS = /[ \t\r\n\f]+/g;

function isBlank(node) {
  return node.nodeType === 3 && node.nodeValue.trim() === "";
}

// Разбивает содержимое блока на «строки» по <br> и вложенным блокам.
function splitIntoLines(box) {
  const groups = [[]];
  const cut = () => { if (groups[groups.length - 1].length) groups.push([]); };
  Array.from(box.childNodes).forEach((node) => {
    if (node.nodeName === "BR") return cut();
    if (node.nodeType === 1 && BLOCK_TAGS.has(node.nodeName)) {
      cut();
      groups[groups.length - 1].push(...Array.from(node.childNodes));
      return cut();
    }
    groups[groups.length - 1].push(node);
  });
  return groups.filter((g) => g.some((n) => !isBlank(n)));
}

// Разворачивает (возможно, вложенный) список в плоский массив пунктов с глубиной.
function collectListItems(list, depth, out) {
  Array.from(list.childNodes).forEach((node) => {
    if (node.nodeName === "LI") {
      const li = document.createElement("li");
      // Пункт, который редактор уже сохранял плоско, несёт свой отступ в классе — учитываем его.
      const own = parseInt((node.className.match(/ql-indent-(\d)/) || [])[1] || "0", 10);
      const level = Math.min(own + depth, 8);
      if (level > 0) li.className = "ql-indent-" + level;
      const nested = [];
      Array.from(node.childNodes).forEach((c) => {
        if (c.nodeName === "UL" || c.nodeName === "OL") nested.push(c);
        else if (c.nodeName === "P") li.append(...Array.from(c.childNodes), " ");
        else li.appendChild(c);
      });
      out.push({ tag: list.nodeName.toLowerCase(), li });
      nested.forEach((n) => collectListItems(n, depth + 1, out));
    } else if (node.nodeName === "UL" || node.nodeName === "OL") {
      collectListItems(node, depth + 1, out); // список прямо внутри списка (некорректный, но встречающийся HTML)
    }
  });
}

export function normalizeForEditor(html) {
  if (!html) return "";
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const root = tpl.content;

  // 0. Схлопываем пробельные символы (неразрывные пробелы не трогаем).
  const walker = document.createTreeWalker(root, 4 /* SHOW_TEXT */);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  texts.forEach((t) => { t.nodeValue = t.nodeValue.replace(WS, " "); });

  // 1. Клинические блоки: одна строка Quill = один абзац внутри рамки.
  Array.from(root.querySelectorAll("div.clinical-note")).forEach((box) => {
    const frag = document.createDocumentFragment();
    splitIntoLines(box).forEach((nodes) => {
      const line = document.createElement("div");
      line.className = "clinical-note";
      nodes.forEach((n) => line.appendChild(n));
      frag.appendChild(line);
    });
    box.replaceWith(frag);
  });

  // 1б. Вложенные списки. Quill хранит список «плоско»: пункт вложенного списка —
  // обычный <li> с классом ql-indent-N (N — глубина). Без этого вложенные пункты терялись.
  const isNested = (l) => !!(l.parentElement && l.parentElement.closest("li, ul, ol"));
  Array.from(root.querySelectorAll("ul, ol")).filter((l) => !isNested(l)).forEach((list) => {
    const items = [];
    collectListItems(list, 0, items);
    const frag = document.createDocumentFragment();
    let wrapper = null;
    items.forEach(({ tag, li }) => {
      if (!wrapper || wrapper.nodeName.toLowerCase() !== tag) {
        wrapper = document.createElement(tag);
        frag.appendChild(wrapper);
      }
      wrapper.appendChild(li);
    });
    list.replaceWith(frag);
  });

  // 2. Остальные <div>: если внутри есть блоки — снимаем обёртку, иначе делаем абзацем.
  Array.from(root.querySelectorAll("div:not(.clinical-note)")).reverse().forEach((div) => {
    if (Array.from(div.children).some((c) => BLOCK_TAGS.has(c.nodeName))) {
      div.replaceWith(...Array.from(div.childNodes));
    } else {
      const p = document.createElement("p");
      p.append(...Array.from(div.childNodes));
      div.replaceWith(p);
    }
  });

  // 3. Текст и строчные теги прямо на верхнем уровне — в абзац.
  let run = [];
  const flush = (before) => {
    if (run.some((n) => !isBlank(n))) {
      const p = document.createElement("p");
      run[0].before(p);
      run.forEach((n) => p.appendChild(n));
    } else {
      run.forEach((n) => n.remove());
    }
    run = [];
  };
  Array.from(root.childNodes).forEach((n) => {
    if (n.nodeType === 1 && BLOCK_TAGS.has(n.nodeName)) flush();
    else run.push(n);
  });
  flush();

  // 4. Пробелы по краям блоков и между блоками.
  root.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6, blockquote, div.clinical-note").forEach((el) => {
    while (el.firstChild && el.firstChild.nodeType === 3) {
      el.firstChild.nodeValue = el.firstChild.nodeValue.replace(/^ +/, "");
      if (el.firstChild.nodeValue) break;
      el.firstChild.remove();
    }
    while (el.lastChild && el.lastChild.nodeType === 3) {
      el.lastChild.nodeValue = el.lastChild.nodeValue.replace(/ +$/, "");
      if (el.lastChild.nodeValue) break;
      el.lastChild.remove();
    }
  });
  [root, ...root.querySelectorAll("ul, ol")].forEach((container) => {
    Array.from(container.childNodes).forEach((n) => { if (isBlank(n)) n.remove(); });
  });

  return tpl.innerHTML;
}
