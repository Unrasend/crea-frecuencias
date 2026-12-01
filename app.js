'use strict';

(() => {
  const DATA_URL = 'data/CREA_total.zip'; // put there by the deploy workflow (scripts/fetch-data.sh)
  const LIMIT = 200;
  const WILD_LIMIT = 500;
  const DB_NAME = 'crea-frecuencias';
  const DB_STORE = 'corpus';
  const DB_KEY = 'current';
  const SCHEMA = 1;
  const BANDS = [1000, 2000, 3000, 5000, 10000, 20000, 50000, 100000];

  const $ = (id) => document.getElementById(id);
  const ui = {
    win: $('window'), q: $('q'), clear: $('clear'), subtitle: $('subtitle'),
    placeholder: $('placeholder'), placeholderText: $('placeholder-text'),
    busy: $('busy'), busyText: $('busy-text'), progressbar: $('progressbar'), progress: $('progress'),
    paned: $('paned'), scroller: $('scroller'), rows: $('rows'), details: $('details'),
    statusL: $('status-left'), statusR: $('status-right'),
    infobar: $('infobar'), infobarText: $('infobar-text'),
    file: $('file'), menu: $('menu'), menuBtn: $('menu-button'),
  };

  const fmtInt = new Intl.NumberFormat('es-ES');
  const fmt2 = new Intl.NumberFormat('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtMB = new Intl.NumberFormat('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const fmtPct = new Intl.NumberFormat('es-ES', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtDate = new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeStyle: 'short' });

  let C = null;    // loaded corpus
  let rows = [];   // [{ i, q }]; i = entry index (rank order) or -1 when not found
  let sel = 0;
  let boldLen = 0; // prefix length to highlight in the word column

  const fold = (s) => (/^[a-z]*$/.test(s) ? s : s.normalize('NFD').replace(/[̀-ͯ]/g, ''));
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

  /* ---------------- file loading ---------------- */

  function isZip(b) {
    return b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
  }

  async function unzip(buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('El archivo ZIP está dañado.');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    let best = null;
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('El archivo ZIP está dañado.');
      const flags = dv.getUint16(p + 8, true);
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const usize = dv.getUint32(p + 24, true);
      const nlen = dv.getUint16(p + 28, true);
      const elen = dv.getUint16(p + 30, true);
      const clen = dv.getUint16(p + 32, true);
      const off = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nlen));
      if (/\.txt$/i.test(name) && (!best || usize > best.usize)) best = { flags, method, csize, usize, off, name };
      p += 46 + nlen + elen + clen;
    }
    if (!best) throw new Error('El ZIP no contiene ningún archivo .txt.');
    if (best.flags & 1) throw new Error('El ZIP está cifrado.');
    if (dv.getUint32(best.off, true) !== 0x04034b50) throw new Error('El archivo ZIP está dañado.');
    const start = best.off + 30 + dv.getUint16(best.off + 26, true) + dv.getUint16(best.off + 28, true);
    const data = buf.subarray(start, start + best.csize);
    const name = best.name.split('/').pop();
    if (best.method === 0) return { bytes: data, name };
    if (best.method !== 8) throw new Error('Método de compresión ZIP no soportado.');
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Este navegador no puede descomprimir ZIP. Descomprímelo y abre el .TXT.');
    }
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return { bytes: new Uint8Array(await new Response(stream).arrayBuffer()), name };
  }

  function decode(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { return new TextDecoder('windows-1252').decode(bytes); }
  }

  // RAE format: "     1.\tde\t9,999,518 \t 65545.55 " (rank, form, absolute, per million)
  function parse(text) {
    const lines = text.split('\n');
    let words = [];
    let rank = new Uint32Array(lines.length);
    let abs = new Uint32Array(lines.length);
    let topAbs = 0, topNorm = 0;
    for (const line of lines) {
      const f = line.split('\t');
      if (f.length < 4) continue;
      const r = parseInt(f[0], 10);
      const w = f[1].trim().toLowerCase();
      const a = parseInt(f[2].replace(/\D/g, ''), 10);
      if (!(r > 0) || !w || !(a >= 0)) continue;
      const n = words.length;
      words.push(w);
      rank[n] = r;
      abs[n] = a;
      if (a > topAbs) {
        const v = parseFloat(f[3].replace(/[^\d.]/g, ''));
        if (v > 0) { topAbs = a; topNorm = v; }
      }
    }
    const n = words.length;
    if (n < 10) {
      throw new Error('Formato no reconocido: se esperaba una lista de frecuencias de la RAE (columnas separadas por tabuladores).');
    }
    rank = rank.slice(0, n);
    abs = abs.slice(0, n);
    for (let i = 1; i < n; i++) {
      if (rank[i] < rank[i - 1]) {
        const p = Array.from({ length: n }, (_, k) => k).sort((x, y) => rank[x] - rank[y]);
        words = p.map((k) => words[k]);
        rank = Uint32Array.from(p, (k) => rank[k]);
        abs = Uint32Array.from(p, (k) => abs[k]);
        break;
      }
    }
    return { words, rank, abs, tokensEst: topNorm ? (topAbs * 1e6) / topNorm : 0 };
  }

  async function buildIndex(p, name) {
    const fk = p.words.map(fold);
    setBusy('Indexando…');
    await nextFrame();
    const order = new Uint32Array(fk.length);
    for (let i = 0; i < order.length; i++) order[i] = i;
    order.sort((a, b) => (fk[a] < fk[b] ? -1 : fk[a] > fk[b] ? 1 : a - b));
    return finish({ ...p, fk, order, name, loadedAt: Date.now() });
  }

  function finish(c) {
    const n = c.words.length;
    const cum = new Float64Array(n);
    let s = 0;
    for (let i = 0; i < n; i++) cum[i] = s += c.abs[i];
    c.n = n;
    c.cum = cum;
    // Full list: the sum is the corpus size. Partial list (e.g. top 1000): derive it from the per-million column.
    c.tokens = c.tokensEst && Math.abs(c.tokensEst - s) / s > 0.001 ? c.tokensEst : s;
    return c;
  }

  async function fetchData() {
    const mb = (n) => fmtMB.format(n / 1048576);
    setBusy('Descargando la lista de frecuencias…', 0);
    let res;
    try {
      res = await fetch(DATA_URL, { cache: 'no-cache' });
    } catch {
      throw new Error('No se pudo descargar la lista: sin conexión.');
    }
    if (!res.ok) throw new Error(`No se pudo descargar la lista (HTTP ${res.status}).`);
    const total = Number(res.headers.get('Content-Length')) || 0;
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      setBusy(
        `Descargando la lista de frecuencias… ${mb(got)}${total ? ` de ${mb(total)}` : ''} MB`,
        total ? got / total : null,
      );
    }
    const bytes = new Uint8Array(got);
    let o = 0;
    for (const c of chunks) { bytes.set(c, o); o += c.length; }
    return { bytes, name: DATA_URL.split('/').pop() };
  }

  async function readFile(file) {
    setBusy(`Leyendo ${file.name}…`);
    return { bytes: new Uint8Array(await file.arrayBuffer()), name: file.name };
  }

  const download = () => load(fetchData);
  const loadFile = (file) => load(() => readFile(file));

  async function load(read) {
    hideError();
    try {
      let { bytes, name } = await read();
      if (isZip(bytes)) {
        setBusy('Descomprimiendo…');
        ({ bytes, name } = await unzip(bytes));
      }
      setBusy('Procesando…');
      await nextFrame();
      const corpus = await buildIndex(parse(decode(bytes)), name);
      setCorpus(corpus);
      setBusy('Guardando en el navegador…');
      await nextFrame();
      try {
        await dbPut(toRecord(corpus));
        corpus.saved = true;
      } catch (err) {
        console.warn(err);
        corpus.saved = false;
      }
      updateInfo();
    } catch (err) {
      console.error(err);
      const msg = err.message || String(err);
      if (C) showError(msg);
      else ui.placeholderText.textContent = msg;
    } finally {
      setBusy(null);
      runSearch();
      ui.q.focus();
    }
  }

  /* ---------------- IndexedDB ---------------- */

  function db() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(DB_STORE);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }

  async function dbCall(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(DB_STORE, mode);
      const req = fn(tx.objectStore(DB_STORE));
      tx.oncomplete = () => { d.close(); resolve(req.result); };
      tx.onerror = tx.onabort = () => { d.close(); reject(tx.error); };
    });
  }

  const dbGet = () => dbCall('readonly', (s) => s.get(DB_KEY));
  const dbPut = (v) => dbCall('readwrite', (s) => s.put(v, DB_KEY));

  function toRecord(c) {
    return {
      schema: SCHEMA, name: c.name, loadedAt: c.loadedAt, tokensEst: c.tokensEst,
      words: c.words.join('\n'), fk: c.fk.join('\n'), rank: c.rank, abs: c.abs, order: c.order,
    };
  }

  function fromRecord(r) {
    return finish({
      name: r.name, loadedAt: r.loadedAt, tokensEst: r.tokensEst, saved: true,
      words: r.words.split('\n'), fk: r.fk.split('\n'), rank: r.rank, abs: r.abs, order: r.order,
    });
  }

  /* ---------------- search ---------------- */

  function lowerBound(key) {
    const { fk, order } = C;
    let lo = 0, hi = order.length;
    while (lo < hi) {
      const m = (lo + hi) >>> 1;
      if (fk[order[m]] < key) lo = m + 1; else hi = m;
    }
    return lo;
  }

  // Indices with the same accent-folded form, the exact spelling first, then by rank.
  function sameFolded(word) {
    const fq = fold(word);
    const out = [];
    for (let p = lowerBound(fq); p < C.n && C.fk[C.order[p]] === fq; p++) out.push(C.order[p]);
    return out.sort((a, b) => (C.words[b] === word) - (C.words[a] === word) || a - b);
  }

  function prefixSearch(q) {
    const fq = fold(q);
    const lo = lowerBound(fq);
    const hi = lowerBound(fq + '￿');
    let e = lo;
    while (e < hi && C.fk[C.order[e]] === fq) e++;
    const exact = sameFolded(q);
    const rest = C.order.slice(e, hi).sort();
    const list = exact.concat(Array.from(rest.subarray(0, Math.max(0, LIMIT - exact.length))));
    return { list, total: hi - lo };
  }

  function wildcardSearch(q) {
    const src = fold(q).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    const re = new RegExp(`^${src}$`);
    const list = [];
    let total = 0;
    for (let i = 0; i < C.n; i++) {
      if (re.test(C.fk[i])) {
        total++;
        if (list.length < WILD_LIMIT) list.push(i);
      }
    }
    return { list, total };
  }

  function plural(n, one, many) {
    return `${fmtInt.format(n)} ${n === 1 ? one : many}`;
  }

  function runSearch() {
    const raw = ui.q.value;
    const q = raw.trim().toLowerCase();
    ui.clear.hidden = !raw;
    syncHash(raw.trim());
    if (!C) return;

    let status;
    boldLen = 0;
    if (!q) {
      rows = Array.from({ length: Math.min(LIMIT, C.n) }, (_, i) => ({ i }));
      status = `Las ${fmtInt.format(rows.length)} formas más frecuentes`;
    } else if (/[\s,;]/.test(q)) {
      const terms = q.split(/[\s,;]+/).filter(Boolean);
      rows = terms.map((t) => ({ i: sameFolded(t)[0] ?? -1, q: t }));
      const found = rows.filter((r) => r.i >= 0).length;
      status = `${fmtInt.format(found)} de ${plural(terms.length, 'palabra encontrada', 'palabras encontradas')}`;
    } else {
      const { list, total } = /[*?]/.test(q) ? wildcardSearch(q) : prefixSearch(q);
      if (!/[*?]/.test(q)) boldLen = q.length;
      rows = list.map((i) => ({ i }));
      if (!total) {
        rows = [{ i: -1, q }];
        status = 'Sin coincidencias';
      } else {
        status = total > list.length
          ? `${fmtInt.format(list.length)} de ${plural(total, 'coincidencia', 'coincidencias')}`
          : plural(total, 'coincidencia', 'coincidencias');
      }
    }
    sel = 0;
    ui.statusL.textContent = status;
    renderRows();
    renderDetails();
  }

  /* ---------------- rendering ---------------- */

  // Truncated to 2 decimals, as in the RAE file.
  const perMillion = (i) => {
    const v = Math.floor((C.abs[i] / C.tokens) * 1e8 + 1e-6) / 100;
    return v > 0 ? fmt2.format(v) : '< 0,01';
  };
  const zipf = (i) => fmt2.format(Math.log10((C.abs[i] / C.tokens) * 1e9));

  function td(text, cls) {
    const c = document.createElement('td');
    if (cls) c.className = cls;
    c.textContent = text;
    return c;
  }

  function renderRows() {
    const frag = document.createDocumentFragment();
    rows.forEach((r, k) => {
      const tr = document.createElement('tr');
      tr.dataset.k = k;
      if (r.i < 0) {
        tr.className = 'missing';
        const msg = td('no aparece en la lista');
        msg.colSpan = 3;
        tr.append(td('—', 'num rank'), td(r.q, 'word'), msg);
      } else {
        const i = r.i;
        const w = C.words[i];
        const word = td('', 'word');
        if (boldLen && boldLen <= w.length) {
          const b = document.createElement('b');
          b.textContent = w.slice(0, boldLen);
          word.append(b, w.slice(boldLen));
        } else {
          word.textContent = w;
        }
        tr.append(
          td(fmtInt.format(C.rank[i]), 'num rank'),
          word,
          td(fmtInt.format(C.abs[i]), 'num'),
          td(perMillion(i), 'num col-pm'),
          td(zipf(i), 'num col-zipf'),
        );
      }
      if (k === sel) tr.classList.add('selected');
      frag.append(tr);
    });
    ui.rows.replaceChildren(frag);
    ui.scroller.scrollTop = 0;
  }

  function select(k) {
    if (!rows.length) return;
    k = Math.max(0, Math.min(rows.length - 1, k));
    const old = ui.rows.children[sel];
    if (old) old.classList.remove('selected');
    sel = k;
    const tr = ui.rows.children[sel];
    if (tr) {
      tr.classList.add('selected');
      tr.scrollIntoView({ block: 'nearest' });
    }
    renderDetails();
  }

  function band(rank) {
    const b = BANDS.find((x) => rank <= x);
    return b ? `top ${fmtInt.format(b)}` : `> ${fmtInt.format(BANDS[BANDS.length - 1])}`;
  }

  function el(tag, text, cls) {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }

  // Word as the heading, then optional extra content, then a link to the dictionary
  function detailsHead(word, extra) {
    const head = el('div', null, 'd-head');
    const a = el('a', 'DLE', 'button');
    a.href = `https://dle.rae.es/${encodeURIComponent(word)}`;
    a.target = '_blank';
    a.rel = 'noreferrer';
    a.title = 'Abrir en el Diccionario de la lengua española';
    head.append(el('h2', word));
    if (extra) head.append(extra);
    head.append(a);
    return head;
  }

  function renderDetails() {
    const d = ui.details;
    const r = rows[sel];
    d.replaceChildren();
    if (!r) return;
    if (r.i < 0) {
      d.append(detailsHead(r.q), el('p', 'No aparece en la lista.', 'dim'));
      return;
    }
    const i = r.i;
    const w = C.words[i];
    const list = el('div', null, 'listbox');
    const add = (k, v, title, tail) => {
      const row = el('div', null, 'row');
      if (title) row.title = title;
      const val = el('span', v, 'v');
      if (tail) val.append(el('span', tail, 'tail'));
      row.append(el('span', k, 'k'), val);
      list.append(row);
    };
    add('Rango', fmtInt.format(C.rank[i]), null, ` de ${fmtInt.format(C.n)}`);
    add('Frecuencia', fmtInt.format(C.abs[i]), 'Número de apariciones en el corpus');
    add('Por millón', perMillion(i), 'Apariciones por cada millón de palabras');
    add('Zipf', zipf(i), 'log10 de apariciones por cada mil millones de palabras: 1–3 rara, 4–5 común, 6–7 muy frecuente');
    add('Cobertura', fmtPct.format(C.cum[i] / C.tokens), `Parte del corpus que cubren las ${fmtInt.format(C.rank[i])} formas más frecuentes`);
    add('Banda', band(C.rank[i]));
    let box = null;
    const variants = sameFolded(w).filter((k) => k !== i);
    if (variants.length) {
      box = el('div', null, 'variants');
      box.title = 'Misma forma sin tildes';
      const chips = el('div', null, 'chips');
      for (const k of variants) {
        const b = el('button', `${C.words[k]} · ${fmtInt.format(C.rank[k])}`, 'button flat');
        b.type = 'button';
        b.addEventListener('click', () => setQuery(C.words[k]));
        chips.append(b);
      }
      box.append(el('h3', 'Misma forma sin tildes'), chips);
    }
    d.append(detailsHead(w, box), list);
  }

  function updateInfo() {
    if (!C) {
      ui.subtitle.textContent = 'Sin datos';
      ui.statusL.textContent = '';
      ui.statusR.textContent = '';
      return;
    }
    ui.subtitle.textContent = `${C.name} · ${fmtInt.format(C.n)} formas · ${fmtInt.format(Math.round(C.tokens))} palabras`;
    ui.statusR.textContent = C.saved === false
      ? 'No se pudo guardar en el navegador'
      : `Guardado en el navegador · ${fmtDate.format(C.loadedAt)}`;
  }

  /* ---------------- state ---------------- */

  let busyMsg = null;

  // frac: 0..1 for a determinate progress bar, null for a pulsing one
  function setBusy(msg, frac = null) {
    busyMsg = msg;
    ui.busyText.textContent = msg || '';
    ui.progressbar.classList.toggle('determinate', frac != null);
    ui.progress.style.width = frac != null ? `${Math.min(1, frac) * 100}%` : '';
    showState();
  }

  function showState() {
    ui.busy.hidden = !busyMsg;
    ui.placeholder.hidden = !!busyMsg || !!C;
    ui.paned.hidden = !!busyMsg || !C;
  }

  function setCorpus(c) {
    C = c;
    rows = [];
    sel = 0;
    updateInfo();
    showState();
  }

  function showError(msg) {
    ui.infobarText.textContent = msg;
    ui.infobar.hidden = false;
  }

  function hideError() {
    ui.infobar.hidden = true;
  }

  function setQuery(text) {
    ui.q.value = text;
    runSearch();
    ui.q.focus();
  }

  function focusSearch() {
    ui.q.focus();
    ui.q.select();
  }

  function syncHash(q) {
    const want = q ? `#${encodeURIComponent(q)}` : '';
    if (location.hash !== want) history.replaceState(null, '', want || location.pathname + location.search);
  }

  function readHash() {
    try { return decodeURIComponent(location.hash.slice(1)); } catch { return ''; }
  }

  /* ---------------- menu ---------------- */

  function setMenu(open) {
    ui.menu.hidden = !open;
    ui.menuBtn.classList.toggle('checked', open);
    ui.menuBtn.setAttribute('aria-expanded', String(open));
  }

  /* ---------------- interface size (multiplies --u, see style.css) ---------------- */

  const ZOOMS = [0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8];
  let zoom = 1;
  try { zoom = Number(localStorage.getItem('crea-zoom')) || 1; } catch { /* storage blocked */ }

  function setZoom(z) {
    zoom = z;
    document.documentElement.style.setProperty('--zoom', String(z));
    $('zoom-reset').textContent = `${Math.round(z * 100)} %`;
    try { localStorage.setItem('crea-zoom', String(z)); } catch { /* storage blocked */ }
  }

  $('zoom-in').addEventListener('click', () => setZoom(ZOOMS.find((z) => z > zoom + 1e-6) ?? zoom));
  $('zoom-out').addEventListener('click', () => setZoom([...ZOOMS].reverse().find((z) => z < zoom - 1e-6) ?? zoom));
  $('zoom-reset').addEventListener('click', () => setZoom(1));
  setZoom(zoom);

  /* ---------------- events ---------------- */

  let rafId = 0;
  ui.q.addEventListener('input', () => {
    if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; runSearch(); });
  });
  const flushSearch = () => {
    if (!rafId) return;
    cancelAnimationFrame(rafId);
    rafId = 0;
    runSearch();
  };

  ui.q.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[e.key];
    if (step && C) {
      e.preventDefault();
      flushSearch();
      select(sel + step);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      ui.q.select();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (ui.menu.hidden && ui.q.value) setQuery('');
    }
  });

  ui.clear.addEventListener('click', () => setQuery(''));

  ui.rows.addEventListener('click', (e) => {
    const tr = e.target.closest('tr');
    if (tr) select(Number(tr.dataset.k));
  });

  ui.rows.addEventListener('dblclick', (e) => {
    const tr = e.target.closest('tr');
    const r = tr && rows[Number(tr.dataset.k)];
    if (r && r.i >= 0) setQuery(C.words[r.i]);
  });

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape' && !ui.menu.hidden) { setMenu(false); return; }
    if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); ui.file.click(); return; }
    if (mod && (e.key.toLowerCase() === 'f' || e.key.toLowerCase() === 'k')) { e.preventDefault(); focusSearch(); return; }
    const t = e.target;
    if (t === ui.q || (t.closest && t.closest('input, textarea, select, [contenteditable]'))) return;
    if (e.key === '/') { e.preventDefault(); focusSearch(); return; }
    if (e.key.length === 1 && !mod && !e.altKey && e.key !== ' ') focusSearch(); // type-ahead, replaces the query
  });

  ui.menuBtn.addEventListener('click', () => setMenu(ui.menu.hidden));
  ui.menu.addEventListener('click', (e) => { if (e.target.closest('.modelbutton')) setMenu(false); });
  document.addEventListener('click', (e) => {
    if (!ui.menu.hidden && !ui.menu.contains(e.target) && !ui.menuBtn.contains(e.target)) setMenu(false);
  });

  $('menu-open').addEventListener('click', () => ui.file.click());
  $('menu-reload').addEventListener('click', download);
  $('open-button').addEventListener('click', () => ui.file.click());
  $('retry-button').addEventListener('click', download);
  $('infobar-close').addEventListener('click', hideError);

  ui.file.addEventListener('change', () => {
    const f = ui.file.files[0];
    ui.file.value = '';
    if (f) loadFile(f);
  });

  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    ui.win.classList.add('drop');
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    if (--dragDepth <= 0) { dragDepth = 0; ui.win.classList.remove('drop'); }
  });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    ui.win.classList.remove('drop');
    const f = e.dataTransfer.files[0];
    if (f) loadFile(f);
  });

  window.addEventListener('hashchange', () => {
    const h = readHash();
    if (h !== ui.q.value.trim()) setQuery(h);
  });

  /* ---------------- start ---------------- */

  (async () => {
    ui.q.value = readHash();
    setBusy('Cargando la lista guardada…');
    try {
      const rec = await dbGet();
      if (rec && rec.schema === SCHEMA) setCorpus(fromRecord(rec));
    } catch (err) {
      console.warn(err);
    }
    if (C) {
      setBusy(null);
      runSearch();
      ui.q.focus();
    } else {
      await download();
    }
  })();
})();
