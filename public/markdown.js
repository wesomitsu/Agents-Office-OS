// A small, safe Markdown renderer for agent output. Everything is HTML-escaped
// first, so model output can never inject markup or scripts.
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// A bare address like https://example.com/pricing becomes a link too. Trailing
// punctuation ("see https://example.com.") and an unmatched ")" stay outside it.
const BARE_URL = /https?:\/\/(?:(?!&quot;|&#39;|&lt;|&gt;)[^\s<])+/g;
function bareUrl(url) {
  let tail = '';
  for (;;) {
    const m = url.match(/(?:[.,;:!?*_~]|&amp;)$/) ?? (url.endsWith(')') && (url.match(/\(/g)?.length ?? 0) < (url.match(/\)/g)?.length ?? 0) ? [')'] : null);
    if (!m) break;
    tail = m[0] + tail;
    url = url.slice(0, -m[0].length);
  }
  return { url, tail };
}

// A backslash before a Markdown mark (\*, \_, \#...) shows the mark itself, as in
// "5 \* 3" or "\_draft\_". The mark is swapped for a private-use character so no
// other rule sees it, and comes back (HTML-escaped) at the end.
const ESCAPED = /\\([\\*_~[\]#.!+\-(){}<>])/g;
const hide = (s) => s.replace(ESCAPED, (_, c) => String.fromCharCode(0xe000 + c.charCodeAt(0)));
const unhide = (s, escape = esc) => s.replace(/[\ue000-\ue07f]/g, (c) => escape(String.fromCharCode(c.charCodeAt(0) - 0xe000)));
// Hides escapes outside `inline code`, where a backslash is just a backslash.
const hideOutsideCode = (s) => s.split(/(`[^`]+`)/).map((seg, i) => (i % 2 ? seg : hide(seg))).join('');

const ANGLE_URL = /&lt;(https?:\/\/(?:(?!&lt;|&gt;)\S)+)&gt;/g;

// A bare email address (support@example.com) becomes a mailto: link, so a support
// reply or outreach draft can be answered in one click.
const EMAIL = /(^|[^\p{L}\p{N}._%+\-/@:])([\p{L}\p{N}._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,})(?![\p{L}\p{N}_@-]|\.[\p{L}\p{N}])/gu;

const linkTo = (href, label) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;

// __bold__ and _italic_, as some models write them. Like CommonMark, an underscore
// inside a word (snake_case, file_name.txt) is left alone.
const STRONG_UNDERSCORE = /(^|[^\p{L}\p{N}_])__(?=[^\s_])([^_]*[^\s_])__(?![\p{L}\p{N}_])/gu;
const EM_UNDERSCORE = /(^|[^\p{L}\p{N}_])_(?=[^\s_])([^_]*[^\s_])_(?![\p{L}\p{N}_])/gu;

const emphasis = (s) =>
  s
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    // ~~old~~ is struck through, as in "~~$49~~ $39".
    .replace(/~~(?=\S)([^~]*\S)~~/g, '<del>$1</del>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(STRONG_UNDERSCORE, '$1<strong>$2</strong>')
    .replace(EM_UNDERSCORE, '$1<em>$2</em>');

function inline(text) {
  const codes = [];
  const links = [];
  const keep = (html) => `\u0001${links.push(html) - 1}\u0001`;
  let s = esc(hideOutsideCode(text)).replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  // Links are set aside before emphasis, so a * or ~~ in an address can't break
  // it, and the address of a [label](address) isn't linked a second time.
  s = s
    // <https://example.com> is a link without its angle brackets.
    .replace(ANGLE_URL, (match, url) => (/^https?:\/\/[^/?#]/.test(url) ? keep(linkTo(url, url)) : match))
    // ![alt](address) is an image. The office only shows its own images, so it
    // becomes a link to the picture, marked 🖼, rather than a stray "!" before a link.
    .replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, (_, alt, href) => keep(linkTo(href, `🖼 ${alt ? emphasis(alt) : 'image'}`)))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, href) => keep(linkTo(href, emphasis(label))))
    .replace(BARE_URL, (match) => {
      const { url, tail } = bareUrl(match);
      return /^https?:\/\/[^/?#]/.test(url) ? keep(linkTo(url, url)) + tail : match;
    })
    .replace(EMAIL, (_, pre, addr) => pre + keep(`<a href="mailto:${addr}">${addr}</a>`));
  s = emphasis(s).replace(/\u0001(\d+)\u0001/g, (_, i) => links[i]);
  return unhide(s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`));
}

// A table row's cells: "| a | b |" or "a | b", with \| for a pipe inside a cell.
const cells = (line) => line.trim().replace(/^\|/, '').replace(/(^|[^\\])\|$/, '$1').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
const isDivider = (line) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line) && line.includes('-');

// A GitHub-style table: a header row, a |---|:---:| divider, then rows. Column
// alignment is written inline so it survives copying into docs and email.
function table(head, divider, rows) {
  const align = cells(divider).map((c) => (c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : c.startsWith(':') ? 'left' : ''));
  // Rows are cut or padded to the header's width, as GitHub does.
  const row = (values, tag) =>
    `<tr>${head.map((_, i) => `<${tag}${align[i] ? ` style="text-align:${align[i]}"` : ''}>${inline(values[i] ?? '')}</${tag}>`).join('')}</tr>`;
  return `<table><thead>${row(head, 'th')}</thead>${rows.length ? `<tbody>${rows.map((r) => row(r, 'td')).join('')}</tbody>` : ''}</table>`;
}

// "- [ ] Book the venue" and "- [x] Draft the post" are a checklist item, shown with a box
// (as characters, so they survive copying into docs, email and plain text).
const CHECK = /^\[([ xX])\]\s+(.*)$/;
function item(text, children = '') {
  const check = text.match(CHECK);
  if (!check) return `<li>${inline(text)}${children}</li>`;
  const done = check[1] !== ' ';
  return `<li class="check${done ? ' done' : ''}">${done ? '☑' : '☐'} ${inline(check[2])}${children}</li>`;
}

// List lines { indent, tag, start, text } as nested lists: a line indented more
// than the one before it belongs to that item, like "1. Launch" then "   - Email".
// A numbered list split by a paragraph ("1. Step", text, "2. Step") keeps counting from its first number.
function lists(items, from = 0, to = items.length) {
  const level = items[from].indent;
  let html = '';
  let i = from;
  while (i < to) {
    const { tag, start } = items[i];
    let lis = '';
    while (i < to && items[i].tag === tag) {
      let j = i + 1;
      while (j < to && items[j].indent > level) j++;
      lis += item(items[i].text, j > i + 1 ? lists(items, i + 1, j) : '');
      i = j;
    }
    html += `<${tag}${start !== 1 ? ` start="${start}"` : ''}>${lis}</${tag}>`;
  }
  return html;
}

// One line of a diff, marked as added, removed or a hunk header (@@ -1,3 +1,4 @@).
// The "+++ b/file" and "--- a/file" headers are left plain. The text itself is unchanged.
function diffLine(line) {
  const kind = /^(\+\+\+|---)( |$)/.test(line) ? '' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@@') ? 'hunk' : '';
  return kind ? `<span class="diff-${kind}">${esc(line)}</span>` : esc(line);
}

export function renderMarkdown(src) {
  const out = [];
  const lines = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
  let list = null;
  let para = [];
  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(lists(list));
    list = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // A code block is fenced with ``` or ~~~, and only the same mark closes it.
    const fence = line.match(/^(```|~~~)/);
    if (fence) {
      flushPara();
      flushList();
      const code = [];
      while (++i < lines.length && !lines[i].startsWith(fence[1])) code.push(lines[i]);
      // A ```diff (or ```patch) block, like a bug fix, colours added and removed lines.
      const lang = line.slice(3).trim().split(/\s/)[0].toLowerCase();
      out.push(`<pre><code>${lang === 'diff' || lang === 'patch' ? code.map(diffLine).join('\n') : esc(code.join('\n'))}</code></pre>`);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isDivider(lines[i + 1]) && cells(line).length === cells(lines[i + 1]).length) {
      flushPara();
      flushList();
      const head = cells(line);
      const divider = lines[++i];
      const rows = [];
      while (i + 1 < lines.length && lines[i + 1].includes('|') && lines[i + 1].trim()) rows.push(cells(lines[++i]));
      out.push(table(head, divider, rows));
      continue;
    }
    // A line of three or more -, * or _ (spaces allowed) is a divider; agents put them between sections.
    if (/^ {0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushPara();
      flushList();
      out.push('<hr>');
      continue;
    }
    // > lines are a quote, e.g. a customer's message the reply answers.
    if (/^\s*>/.test(line)) {
      flushPara();
      flushList();
      const quote = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*> ?/, ''));
      i--;
      out.push(`<blockquote>${renderMarkdown(quote.join('\n'))}</blockquote>`);
      continue;
    }
    // Results sit under the card title, so # starts at h3; ##### and ###### share h6 with ####.
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    // Bullets start with -, * or +, as in CommonMark.
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    const numbered = line.match(/^\s*(\d{1,9})[.)]\s+(.*)$/);
    if (heading) {
      flushPara();
      flushList();
      const level = Math.min(heading[1].length + 2, 6);
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
    } else if (bullet || numbered) {
      flushPara();
      const tag = bullet ? 'ul' : 'ol';
      const indent = line.match(/^\s*/)[0].replace(/\t/g, '    ').length;
      list ??= [];
      list.push({ indent, tag, start: numbered ? Number(numbered[1]) : 1, text: bullet ? bullet[1] : numbered[2] });
    } else if (!line.trim()) {
      flushPara();
      flushList();
    } else if (para.length === 1 && /^ {0,3}=+\s*$/.test(line)) {
      // "Title" underlined with ===== is a top heading (a setext heading); "---"
      // under text stays a divider, as agents use it between sections.
      out.push(`<h3>${inline(para[0])}</h3>`);
      para = [];
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return out.join('\n');
}

// The same text without Markdown marks, for pasting where formatting isn't
// understood (a social post, a form field): **bold** becomes bold, links keep their address.
export function plainText(src) {
  let inCode = false;
  return String(src ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .flatMap((line, i, all) => {
      const mark = line.match(/^(```|~~~)/)?.[1];
      if (mark && (!inCode || mark === inCode)) {
        inCode = inCode ? false : mark;
        return [];
      }
      if (inCode) return [line];
      // The ===== under a heading goes, as the # of a heading does.
      if (/^ {0,3}=+\s*$/.test(line) && all[i - 1]?.trim() && !all[i - 2]?.trim()) return [];
      return [
        unhide(hideOutsideCode(line)
          .replace(/^#{1,6}\s+/, '')
          .replace(/^\s*>\s?/, '')
          .replace(/^(\s*)[*+](\s+)/, '$1-$2')
          .replace(/^(\s*)[-*+]\s+\[([ xX])\]\s+/, (_, pad, c) => `${pad}${c === ' ' ? '☐' : '☑'} `)
          // Underscores in code and addresses (`__init__`, https://x.com/_a_) are kept.
          .split(/(`[^`]+`|https?:\/\/\S+)/)
          .map((seg, i) => (i % 2 ? seg : seg.replace(STRONG_UNDERSCORE, '$1$2').replace(EM_UNDERSCORE, '$1$2')))
          .join('')
          .replace(/<(https?:\/\/[^\s<>]+)>/g, '$1')
          .replace(/`([^`]+)`/g, '$1')
          .replace(/\*\*([^*]+)\*\*/g, '$1')
          // Struck-through text keeps its line (U+0336 on each character), so "~~$49~~ $39" doesn't read as two prices.
          .replace(/~~(?=\S)([^~]*\S)~~/g, (_, t) => [...t].map((c) => `${c}\u0336`).join(''))
          .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1$2')
          .replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, (_, alt, href) => (alt ? `${alt} (${href})` : href))
          .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)'), (c) => c),
      ];
    })
    .join('\n');
}
