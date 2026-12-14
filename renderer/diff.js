// Visor de diferencias: parsea `git diff -U<todo>` y lo pinta lado a lado o unificado,
// con números de línea, líneas añadidas/borradas, cambios dentro de la línea y resaltado básico de sintaxis.
(function () {
  const escH = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- Parser ----------
  function parseDiff(text) {
    const out = [];
    let o = 0, n = 0;
    for (const raw of text.split('\n')) {
      if (raw.startsWith('@@')) {
        const m = raw.match(/@@ -(\d+)(?:,\d+)? \+(\d+)/);
        if (m) { o = +m[1]; n = +m[2]; }
        if (out.length) out.push({ type: 'hunk', text: raw });
        continue;
      }
      if (!raw || raw.startsWith('\\')) continue;
      const t = raw[0], s = raw.slice(1).replace(/\r$/, '');
      if (t === ' ') out.push({ type: 'ctx', o: o++, n: n++, text: s });
      else if (t === '-') out.push({ type: 'del', o: o++, text: s });
      else if (t === '+') out.push({ type: 'add', n: n++, text: s });
    }
    return out;
  }

  // ---------- Resaltado ----------
  const KW = 'abstract as async await base bool break byte case catch char class const continue decimal default delegate do double else enum event explicit export extends extern false finally fixed float for foreach from function get goto if implements implicit import in int interface internal is let lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed set short sizeof static string struct super switch this throw true try typeof uint ulong unchecked unsafe ushort using var virtual void volatile where while yield def elif except lambda None True False pass raise with self fn pub mut impl match mod use type val fun select insert update delete into values join on and or not null declare begin end then go nameof record init required';
  const KW_RE = KW.split(' ').join('|');
  const LANGS = {
    c: { comment: String.raw`\/\/.*$|\/\*.*?(?:\*\/|$)` },
    hash: { comment: String.raw`#.*$` },
    sql: { comment: String.raw`--.*$|\/\*.*?(?:\*\/|$)` },
    markup: { comment: String.raw`<!--.*?(?:-->|$)|@\*.*?(?:\*@|$)|\/\/.*$` },
    plain: { comment: String.raw`(?!)` },
  };
  const EXT = {
    js: 'c', jsx: 'c', ts: 'c', tsx: 'c', mjs: 'c', cjs: 'c', cs: 'c', java: 'c', kt: 'c', go: 'c', rs: 'c', c: 'c', h: 'c', cpp: 'c', hpp: 'c',
    swift: 'c', php: 'c', scss: 'c', less: 'c', css: 'c', json: 'c', dart: 'c',
    py: 'hash', sh: 'hash', bash: 'hash', yml: 'hash', yaml: 'hash', rb: 'hash', ps1: 'hash', toml: 'hash', ex: 'hash', exs: 'hash', dockerfile: 'hash',
    sql: 'sql', html: 'markup', htm: 'markup', xml: 'markup', cshtml: 'markup', razor: 'markup', vue: 'markup', svelte: 'markup', heex: 'markup', csproj: 'markup', config: 'markup', svg: 'markup',
    md: 'plain', txt: 'plain',
  };
  const reCache = {};
  function langRe(path) {
    const ext = (path.split('.').pop() || '').toLowerCase();
    const key = EXT[ext] || 'c';
    if (!reCache[key]) {
      reCache[key] = new RegExp(
        `(${LANGS[key].comment})|("(?:[^"\\\\]|\\\\.)*"?|'(?:[^'\\\\]|\\\\.)*'?|\`[^\`]*\`?)|(\\b\\d+(?:\\.\\d+)?\\b)|(<\\/?[A-Za-z][\\w.:-]*|\\/?>)|\\b(${KW_RE})\\b`, 'g');
    }
    return key === 'plain' ? null : reCache[key];
  }
  const CLS = ['', 'cm', 'st', 'nu', 'tg', 'kw'];
  function hl(text, re) {
    if (!re || !text) return escH(text);
    let out = '', last = 0, m;
    re.lastIndex = 0;
    while ((m = re.exec(text))) {
      if (!m[0]) { re.lastIndex++; continue; }
      let g = 1; while (g < 6 && m[g] === undefined) g++;
      out += escH(text.slice(last, m.index)) + `<span class="tk-${CLS[g]}">${escH(m[0])}</span>`;
      last = re.lastIndex;
    }
    return out + escH(text.slice(last));
  }

  // Resalta el tramo que cambia entre dos líneas emparejadas (prefijo y sufijo comunes fuera).
  function inlinePair(a, b, re) {
    let p = 0; const max = Math.min(a.length, b.length);
    while (p < max && a[p] === b[p]) p++;
    let s = 0;
    while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
    const mk = (t) => {
      const mid = t.slice(p, t.length - s);
      if (!mid || (p === 0 && s === 0)) return hl(t, re);
      return hl(t.slice(0, p), re) + `<span class="ichg">${hl(mid, re)}</span>` + hl(t.slice(t.length - s), re);
    };
    return [mk(a), mk(b)];
  }

  // ---------- Filas ----------
  function splitRows(lines) {
    const rows = [];
    let i = 0, blk = 0;
    while (i < lines.length) {
      const l = lines[i];
      if (l.type === 'ctx') { rows.push({ k: 'ctx', l, r: l }); i++; continue; }
      if (l.type === 'hunk') { rows.push({ k: 'hunk', text: l.text }); i++; continue; }
      const dels = [], adds = [];
      while (i < lines.length && lines[i].type === 'del') dels.push(lines[i++]);
      while (i < lines.length && lines[i].type === 'add') adds.push(lines[i++]);
      const n = Math.max(dels.length, adds.length);
      blk++;
      for (let j = 0; j < n; j++) rows.push({ k: 'chg', l: dels[j] || null, r: adds[j] || null, blk, first: j === 0 });
    }
    return rows;
  }
  function unifiedRows(lines) {
    const rows = [];
    let blk = 0, prev = 'ctx';
    for (const l of lines) {
      if (l.type === 'hunk') { rows.push({ k: 'hunk', text: l.text }); prev = 'hunk'; continue; }
      if (l.type === 'ctx') { rows.push({ k: 'ctx', l }); prev = 'ctx'; continue; }
      const first = prev === 'ctx' || prev === 'hunk';
      if (first) blk++;
      rows.push({ k: l.type, l, blk, first });
      prev = l.type;
    }
    return rows;
  }

  // Plegado de contexto en modo "solo cambios".
  function fold(rows, expanded, ctx = 3) {
    const out = [];
    let i = 0;
    while (i < rows.length) {
      if (rows[i].k !== 'ctx') { out.push(rows[i++]); continue; }
      let j = i; while (j < rows.length && rows[j].k === 'ctx') j++;
      const len = j - i, head = i === 0 ? 0 : ctx, tail = j === rows.length ? 0 : ctx;
      if (len > head + tail + 2 && !expanded.has(i)) {
        for (let k = i; k < i + head; k++) out.push(rows[k]);
        out.push({ k: 'fold', count: len - head - tail, id: i });
        for (let k = j - tail; k < j; k++) out.push(rows[k]);
      } else for (let k = i; k < j; k++) out.push(rows[k]);
      i = j;
    }
    return out;
  }

  // ---------- Pintado ----------
  function renderDiff(el, { text, binary, path, layout = 'split', onlyChanges = false, expanded = new Set(), onFold }) {
    if (binary) { el.innerHTML = '<div class="diff-msg">Archivo binario: no se puede mostrar la diferencia.</div>'; return { blocks: 0 }; }
    const lines = parseDiff(text || '');
    if (!lines.length) { el.innerHTML = '<div class="diff-msg">Sin cambios de contenido (puede ser un cambio de permisos o un archivo vacío).</div>'; return { blocks: 0 }; }
    const re = langRe(path || '');
    let rows = layout === 'split' ? splitRows(lines) : unifiedRows(lines);
    const blocks = rows.reduce((m, r) => Math.max(m, r.blk || 0), 0);
    if (onlyChanges) rows = fold(rows, expanded);
    const adds = lines.filter(l => l.type === 'add').length, dels = lines.filter(l => l.type === 'del').length;

    let html = '';
    if (layout === 'split') {
      html += '<table class="diff split"><colgroup><col class="no"><col class="sg"><col class="cd"><col class="no"><col class="sg"><col class="cd"></colgroup><tbody>';
      for (const r of rows) {
        if (r.k === 'fold') { html += `<tr class="fold" data-fold="${r.id}"><td colspan="6">⋯ ${r.count} líneas sin cambios · clic para mostrar</td></tr>`; continue; }
        if (r.k === 'hunk') { html += `<tr class="hunk"><td colspan="6">${escH(r.text)}</td></tr>`; continue; }
        if (r.k === 'ctx') {
          const c = hl(r.l.text, re);
          html += `<tr><td class="no">${r.l.o}</td><td class="sg"></td><td class="cd">${c}</td><td class="no">${r.l.n}</td><td class="sg"></td><td class="cd">${c}</td></tr>`;
          continue;
        }
        let lh = '', rh = '';
        if (r.l && r.r) [lh, rh] = inlinePair(r.l.text, r.r.text, re);
        else { if (r.l) lh = hl(r.l.text, re); if (r.r) rh = hl(r.r.text, re); }
        html += `<tr${r.first ? ` data-blk="${r.blk}"` : ''}>`
          + (r.l ? `<td class="no del">${r.l.o}</td><td class="sg del">−</td><td class="cd del">${lh}</td>` : '<td class="no blank"></td><td class="sg blank"></td><td class="cd blank"></td>')
          + (r.r ? `<td class="no add">${r.r.n}</td><td class="sg add">+</td><td class="cd add">${rh}</td>` : '<td class="no blank"></td><td class="sg blank"></td><td class="cd blank"></td>')
          + '</tr>';
      }
    } else {
      html += '<table class="diff unified"><colgroup><col class="no"><col class="no"><col class="sg"><col class="cd"></colgroup><tbody>';
      for (const r of rows) {
        if (r.k === 'fold') { html += `<tr class="fold" data-fold="${r.id}"><td colspan="4">⋯ ${r.count} líneas sin cambios · clic para mostrar</td></tr>`; continue; }
        if (r.k === 'hunk') { html += `<tr class="hunk"><td colspan="4">${escH(r.text)}</td></tr>`; continue; }
        const cls = r.k === 'ctx' ? '' : r.k;
        html += `<tr${r.first ? ` data-blk="${r.blk}"` : ''}><td class="no ${cls}">${r.l.o ?? ''}</td><td class="no ${cls}">${r.l.n ?? ''}</td>`
          + `<td class="sg ${cls}">${r.k === 'add' ? '+' : r.k === 'del' ? '−' : ''}</td><td class="cd ${cls}">${hl(r.l.text, re)}</td></tr>`;
      }
    }
    html += '</tbody></table>';
    el.innerHTML = html;
    el.querySelectorAll('tr.fold').forEach(tr => { tr.onclick = () => onFold && onFold(Number(tr.dataset.fold)); });
    return { blocks, adds, dels };
  }

  window.renderDiff = renderDiff;
}());
