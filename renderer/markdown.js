// Markdown mínimo y seguro para descripciones de pull requests.
// Todo el texto se escapa antes; solo se generan etiquetas conocidas. Los enlaces se abren fuera con data-href.
(function () {
  const escM = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function inline(raw) {
    const codes = [];
    let s = escM(raw).replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
    s = s.replace(/!\[([^\]]*)\]\((https:\/\/[^)\s]+)\)/g, '<img src="$2" alt="$1"/>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a data-href="$2">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+?)(?=&lt;|&gt;|&quot;|[\s)]|$)/g, '$1<a data-href="$2">$2</a>')
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/__(.+?)__/g, '<b>$1</b>')
      .replace(/(^|[^\w*])\*(?!\s)(.+?)\*(?!\w)/g, '$1<i>$2</i>').replace(/(^|[^\w])_(?!\s)(.+?)_(?!\w)/g, '$1<i>$2</i>')
      .replace(/~~(.+?)~~/g, '<s>$1</s>')
      .replace(/(^|\s)@([\w-]+)/g, '$1<span class="md-mention">@$2</span>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
  }

  function markdown(src) {
    const lines = String(src || '').replace(/\r/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\[\/\/\]: #.*$/gm, '').split('\n');
    let html = '', para = [], list = null;
    const flushPara = () => {
      if (!para.length) return;
      const isTag = l => /^\s*<\/?[a-z]/i.test(l) || /<\/?[a-z][^>]*>\s*$/i.test(l);
      const body = para.map((l, i) => (i && (isTag(l) || isTag(para[i - 1])) ? '\n' : i ? '<br>' : '') + inline(l)).join('');
      html += isTag(para[0]) ? `<div class="mdp">${body}</div>` : `<p>${body}</p>`;
      para = [];
    };
    const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      let m;
      if ((m = line.match(/^\s*(```|~~~)/))) {
        flushPara(); closeList();
        const fence = m[1], code = [];
        while (++i < lines.length && !lines[i].trim().startsWith(fence)) code.push(lines[i]);
        html += `<pre><code>${escM(code.join('\n'))}</code></pre>`;
        continue;
      }
      if (!line.trim()) { flushPara(); closeList(); continue; }
      if ((m = line.match(/^(#{1,6})\s+(.*)$/))) { flushPara(); closeList(); html += `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flushPara(); closeList(); html += '<hr>'; continue; }
      if ((m = line.match(/^\s*>\s?(.*)$/))) { flushPara(); closeList(); html += `<blockquote>${inline(m[1])}</blockquote>`; continue; }
      if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
        flushPara(); closeList();
        const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
        html += `<table><thead><tr>${cells(line).map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>`;
        i++;
        while (i + 1 < lines.length && /^\s*\|.*\|\s*$/.test(lines[i + 1])) html += `<tr>${cells(lines[++i]).map(c => `<td>${inline(c)}</td>`).join('')}</tr>`;
        html += '</tbody></table>';
        continue;
      }
      if ((m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/))) {
        flushPara();
        const kind = /\d/.test(m[2]) ? 'ol' : 'ul';
        if (list !== kind) { closeList(); html += `<${kind}>`; list = kind; }
        let text = m[3];
        const task = text.match(/^\[([ xX])\]\s+(.*)$/);
        if (task) text = `<span class="md-task">${task[1].trim() ? '☑' : '☐'}</span> ${inline(task[2])}`; else text = inline(text);
        html += `<li style="margin-left:${Math.floor(m[1].length / 2) * 16}px">${text}</li>`;
        continue;
      }
      closeList();
      para.push(line);
    }
    flushPara(); closeList();
    return allowHtml(html);
  }

  // HTML en línea permitido (GitHub lo admite en descripciones): solo nombres de etiqueta conocidos, sin atributos,
  // salvo href/src https ya escapados. Todo lo demás sigue escapado.
  const NOT_GT = '(?:(?!&gt;).)*?';
  function allowHtml(html) {
    return html
      .replace(new RegExp(`&lt;a\\s${NOT_GT}href=&quot;(https?:\\/\\/(?:(?!&quot;).)+)&quot;${NOT_GT}&gt;`, 'gi'), '<a data-href="$1">')
      .replace(/&lt;\/a&gt;/gi, '</a>')
      .replace(new RegExp(`&lt;img\\s${NOT_GT}src=&quot;(https:\\/\\/(?:(?!&quot;).)+)&quot;${NOT_GT}\\/?&gt;`, 'gi'), '<img src="$1" alt=""/>')
      .replace(new RegExp(`&lt;(\\/?)(details|summary|p|br|em|strong|b|i|u|s|del|ins|code|pre|ul|ol|li|h[1-6]|blockquote|sub|sup|hr|kbd|table|thead|tbody|tr|td|th|div|span|dl|dt|dd)(?:\\s${NOT_GT})?\\s*\\/?&gt;`, 'gi'), '<$1$2>');
  }

  window.markdown = markdown;
}());
