// Общие функции для работы с деревом разделов (используются и сайтом, и админкой).
//
// Модель данных в Firestore (коллекция "site"):
//   site/tree          — только СТРУКТУРА: { sections: [...], rev, updatedAt }.
//                        Узел: { id, title, children?, hasContent? }. Текста здесь нет,
//                        поэтому документ остаётся маленьким (лимит Firestore — 1 МБ).
//   site/topic-<id>    — ТЕКСТ одной темы: { content, updatedAt, updatedBy }.
//                        У каждой темы свой документ со своим лимитом 1 МБ, а два автора,
//                        правящие разные темы, больше не перезаписывают друг друга.
//
// Старый формат (текст прямо в узле дерева: node.content) по-прежнему читается сайтом,
// а админка при первом входе автоматически переносит его в новый формат.

// Эти id нельзя отдавать пользовательским разделам: "home" — главная страница сайта.
const RESERVED_IDS = new Set(["home", "tree"]);

export function isReservedId(id) {
  return RESERVED_IDS.has(id);
}

// Id документа с текстом темы внутри коллекции "site".
export function topicDocId(nodeId) {
  return "topic-" + nodeId;
}

// Поиск узла по id в произвольном массиве разделов.
export function findIn(nodes, id, path = []) {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.id === id) {
      return { node, index: i, siblings: nodes, path: path.concat([node]) };
    }
    if (node.children) {
      const found = findIn(node.children, id, path.concat([node]));
      if (found) return found;
    }
  }
  return null;
}

// Id узла и всех его потомков.
export function collectIds(node) {
  const ids = [node.id];
  (node.children || []).forEach((c) => ids.push(...collectIds(c)));
  return ids;
}

export function isLeaf(node) {
  return !node.children || node.children.length === 0;
}

// Остались ли в дереве тексты в старом формате (node.content у темы без подпунктов).
export function hasLegacyContent(sections) {
  return sections.some((n) =>
    isLeaf(n) ? typeof n.content === "string" && n.content !== "" : hasLegacyContent(n.children)
  );
}

// Делит дерево на структуру (без текстов) и Map id -> html.
// У темы с текстом в структуре ставится hasContent: true.
export function splitTree(sections) {
  const contents = new Map();
  const walk = (node) => {
    const out = { id: node.id, title: node.title };
    if (!isLeaf(node)) {
      out.children = node.children.map(walk);
    } else if (typeof node.content === "string" && node.content !== "") {
      contents.set(node.id, node.content);
      out.hasContent = true;
    } else if (node.hasContent) {
      out.hasContent = true; // уже перенесённая тема — сохраняем флаг (дерево может быть смешанным)
    }
    return out;
  };
  return { structure: sections.map(walk), contents };
}
