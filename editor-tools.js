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
