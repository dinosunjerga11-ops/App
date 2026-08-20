// Document model -> Markdown.

import { tableToMarkdown } from "./tables.js";

const PAGE_MARKERS = {
  heading: (n) => `## Page ${n}`,
  comment: (n) => `<!-- page ${n} -->`,
  rule: (n, first) => (first ? "" : "---"),
  none: () => "",
};

export function toMarkdown(pages, options = {}) {
  const { pageMarker = "comment", rtlWrap = false } = options;
  const marker = PAGE_MARKERS[pageMarker] || PAGE_MARKERS.comment;
  const out = [];

  pages.forEach((page, i) => {
    const head = marker(page.number, i === 0);
    if (head) out.push(head);
    let ordinal = 0;
    let previousWasList = false;

    for (const node of page.nodes) {
      const isList = node.type === "listitem";
      if (!isList) ordinal = 0;
      if (previousWasList && !isList) out.push("");
      previousWasList = isList;

      switch (node.type) {
        case "heading":
          out.push("", `${"#".repeat(Math.min(6, node.level))} ${inline(node, rtlWrap)}`, "");
          break;
        case "paragraph":
          out.push(inline(node, rtlWrap, true), "");
          break;
        case "listitem": {
          const depth = Math.min(3, Math.floor((node.indent || 0) / 18));
          const bullet = node.ordered ? `${++ordinal}.` : "-";
          out.push(`${"  ".repeat(depth)}${bullet} ${escapeInline(node.text)}`);
          break;
        }
        case "table":
          out.push("", tableToMarkdown(node.table), "");
          break;
        case "image":
          out.push(`![${node.alt || ""}](${node.href})`, "");
          break;
        case "pagescan":
          out.push(
            `<!-- text layer unusable (${node.reason}); page rendered as an image -->`,
            `![Page ${page.number}](${node.href})`,
            "",
          );
          break;
        case "band":
          out.push(`![](${node.href})`, "");
          break;
        default:
          break;
      }
    }
    out.push("");
  });

  return out
    .join("\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim() + "\n";
}

function inline(node, rtlWrap, block = false) {
  const text = escapeInline(node.text);
  if (rtlWrap && node.rtl) {
    return block ? `<div dir="rtl">\n\n${text}\n\n</div>` : `<span dir="rtl">${text}</span>`;
  }
  return text;
}

// Only neutralise the few leading characters that would silently change the
// document's structure; escaping everything makes the output unreadable.
function escapeInline(text) {
  return text.replace(/^(\s*)([#>])/, "$1\\$2");
}
