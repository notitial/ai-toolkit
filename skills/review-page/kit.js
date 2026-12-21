// review-page kit. Loaded by one script tag in a throwaway review page; it adds its own styles and markup and reads
// window.REVIEW, the spec that page sets inline. Edit it only when the skill changes; see SKILL.md.
(function () {
  'use strict';
  // The page loads this script before its spec runs, so a spec error is caught here and shown instead of a blank page.
  let specError = '';
  window.addEventListener('error', function (e) { if (!window.booted) specError = e.message; });
  const CSS = `  :root { color-scheme: light; --bg: #f6f6f4; --fg: #1c1c1c; --mut: #5c5c5c; --card: #fff; --line: #d4d4cf; --acc: #0b57d0; --accfg: #fff; --warn: #8a4b00; --warnbg: #fff1d6; }
  [data-theme=dark] { color-scheme: dark; --bg: #151515; --fg: #ececec; --mut: #a8a8a8; --card: #1f1f1f; --line: #3a3a3a; --acc: #8ab4f8; --accfg: #10203a; --warn: #ffcf85; --warnbg: #3a2a0a; }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; scroll-padding-bottom: var(--dock, 0px); }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; font-family: var(--font, system-ui, -apple-system, "Segoe UI", sans-serif); padding-bottom: var(--dock, 0px); }
  button, textarea { font: inherit; color: inherit; }
  button { cursor: pointer; background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 6px 12px; min-height: 36px; }
  button[aria-pressed=true] { background: var(--acc); color: var(--accfg); border-color: var(--acc); font-weight: 600; }
  :focus-visible { outline: 3px solid var(--acc); outline-offset: 2px; }
  textarea { width: 100%; min-height: 64px; padding: 8px; background: var(--card); border: 1px solid var(--line); border-radius: 8px; resize: vertical; }
  @media (prefers-reduced-motion: reduce) { html { scroll-behavior: auto; } }

  #bar { position: sticky; top: 0; z-index: 10; background: var(--card); border-bottom: 1px solid var(--line); padding: 8px 16px; display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; }
  #bar .groups { display: contents; }
  .grp { display: flex; align-items: center; gap: 4px; }
  .grp .lbl { color: var(--mut); font-size: 14px; margin-right: 4px; }
  .grp button { border-radius: 0; margin-left: -1px; }
  .grp button:first-of-type { border-radius: 8px 0 0 8px; margin-left: 0; }
  .grp button:last-of-type { border-radius: 0 8px 8px 0; }
  #fold { display: none; }
  @media (max-width: 640px) {
    #fold { display: inline-block; }
    #bar .groups { display: none; flex-direction: column; align-items: flex-start; width: 100%; gap: 8px; }
    #bar.open .groups { display: flex; }
    button { min-height: 44px; }
  }

  main { max-width: 1500px; margin: 0 auto; padding: 16px; }
  h1 { font-size: 26px; margin: 8px 0; }
  h2 { font-size: 20px; margin: 0 0 4px; }
  .intro p { max-width: 70ch; margin: 0 0 8px; }
  nav ol { display: flex; flex-wrap: wrap; gap: 6px; padding: 0; margin: 14px 0 24px; list-style: none; }
  nav a { display: inline-block; padding: 6px 12px; border: 1px solid var(--line); border-radius: 999px; background: var(--card); color: var(--fg); font-size: 13px; text-decoration: none; }
  nav .done::after { content: " \\2713"; }
  section { margin: 0 0 40px; scroll-margin-top: 80px; }
  section.q { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 16px; margin-bottom: 24px; }
  .rec { width: fit-content; max-width: 70ch; margin: 8px 0 14px; padding: 8px 12px; border-radius: 10px; border: 1px solid color-mix(in srgb, var(--acc) 55%, transparent); background: color-mix(in srgb, var(--acc) 10%, transparent); }
  .tag { display: inline-block; background: var(--acc); color: var(--accfg); border-radius: 999px; padding: 2px 8px; font-size: 11px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; margin-left: 6px; vertical-align: middle; }
  button[aria-pressed=true] .tag { background: var(--accfg); color: var(--acc); }
  .grid { display: grid; gap: 16px; align-items: start; }
  .card { background: var(--bg); border: 1px solid var(--line); border-radius: 12px; padding: 12px; min-width: 0; }
  .card.picked { border-color: var(--acc); box-shadow: 0 0 0 2px var(--acc); }
  .card h3 { font-size: 16px; margin: 0; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .ltr { display: inline-grid; place-items: center; min-width: 28px; height: 28px; padding: 0 6px; border-radius: 8px; background: var(--fg); color: var(--bg); font-size: 13px; font-weight: 600; }
  .blurb { color: var(--mut); margin: 2px 0 8px; font-size: 15px; }
  .pvwrap { position: relative; box-sizing: content-box; overflow: hidden; border: 1px solid var(--line); border-radius: 8px; }
  .pvwrap.full { overflow-x: auto; overflow-y: hidden; }
  .pvwrap iframe { position: absolute; left: 0; top: 0; border: 0; transform-origin: 0 0; background: Canvas; }
  .nopv { border: 2px dashed var(--line); border-radius: 8px; color: var(--mut); padding: 32px 12px; text-align: center; }
  .cap { color: var(--mut); font-size: 13px; margin: 4px 0 8px; word-break: break-all; }
  .sub { color: var(--mut); max-width: 70ch; margin: 0 0 8px; }
  .frames { display: grid; gap: 16px; align-items: start; }
  figure { margin: 0; min-width: 0; }
  section.q > .frames { margin: 12px 0; }
  @media (max-width: 420px) {
    section.q, .card, .pvwrap { margin-inline: -16px; border-radius: 0; border-inline: 0; }
    .card { padding-inline: 16px; }
  }
  .pick { width: 100%; margin-bottom: 8px; }
  .yn { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
  label.n { display: block; font-size: 14px; color: var(--mut); margin-bottom: 2px; }
  .banner { background: var(--warnbg); color: var(--warn); border: 1px solid var(--warn); border-radius: 8px; padding: 8px 12px; margin: 0 0 12px; }
  .picks { margin: 8px 0 24px; padding-left: 20px; }
  #out textarea { font: 13px/1.4 ui-monospace, Menlo, monospace; min-height: 220px; }
  #dock { position: fixed; left: 0; right: 0; bottom: 0; z-index: 10; background: var(--card); border-top: 1px solid var(--line); padding: 8px 16px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  #dock:empty { display: none; }
  #dock .info { display: flex; gap: 12px; align-items: baseline; margin-right: 4px; }
  #count { color: var(--mut); font-variant-numeric: tabular-nums; }
  #dock .reset { margin-left: auto; }
  @media (max-width: 640px) { #dock { padding: 8px 12px; } #dock .info { flex: 1 1 100%; margin: 0; } #dock button { flex: 1 1 auto; padding: 6px; font-size: 13px; white-space: nowrap; } #dock .reset { margin-left: 0; } }`;
  function boot() {
    const st = document.createElement('style');
    st.textContent = CSS;
    document.head.append(st);
    const WIDTHS = [[390, 'Phone'], [768, 'Tablet'], [1280, 'Laptop']];
    const HEIGHT = { 390: 780, 768: 1024, 1280: 800 };
    const PER_ROW = { 390: 4, 768: 2, 1280: 4 };
    const MIN_COL = 260, GAP = 16;
    const THEME_KEYS = ['--bg', '--fg', '--mut', '--card', '--line', '--acc', '--accfg'];
    const R = window.REVIEW;
    const mk = (tag, id, role, label) => { const e = document.createElement(tag); e.id = id; if (role) { e.setAttribute('role', role); e.setAttribute('aria-label', label); } document.body.append(e); return e; };
    const bar = mk('div', 'bar', 'toolbar', 'Page controls'), app = mk('main', 'app'), dock = mk('div', 'dock', 'region', 'Export');

    const h = (tag, attrs, ...kids) => {
      const e = document.createElement(tag);
      for (const n in attrs || {}) {
        const v = attrs[n];
        if (n === 'class') e.className = v;
        else if (n === 'value') e.value = v;
        else if (n.slice(0, 2) === 'on') e.addEventListener(n.slice(2), v);
        else if (v !== false && v != null) e.setAttribute(n, v === true ? '' : v);
      }
      e.append(...kids.flat().filter((x) => x != null && x !== false));
      return e;
    };
    const banner = (msg) => app.append(h('p', { class: 'banner', role: 'alert' }, msg));

    // Check the spec before drawing anything.
    const problems = [];
    if (!R || typeof R !== 'object') problems.push('The spec block is missing or has an error' + (specError ? ': ' + specError : '. Open the browser console.'));
    const secs = (R && R.sections) || [];
    const ctls = (R && R.controls) || [];
    const asked = secs.filter((s) => s.opts || !s.noPick);
    const okPick = (id, v) => { const s = asked.find((x) => x.id === id); return !!s && (s.opts ? s.opts.some((o) => o.k === v) : v === 'yes' || v === 'no'); };
    const seen = {};
    secs.forEach((s) => {
      [s.id].concat((s.opts || []).map((o) => o.k)).forEach((id) => { if (typeof id !== 'string' || id.includes('::')) problems.push('Bad id: ' + id); });
      if (seen[s.id]) problems.push('Duplicate section id: ' + s.id);
      seen[s.id] = 1;
      (s.opts || []).forEach((o) => { if (o.k === 'note') problems.push('"note" is reserved; rename option in ' + s.id); });
    });
    ctls.forEach((c) => { if (c.id === 'theme' || c.id === 'width') problems.push('Control id "' + c.id + '" is reserved'); });
    const th = (R && R.theme) || {};
    Object.keys(th).forEach((m) => {
      if (!['light', 'dark', 'font'].includes(m)) problems.push('Bad theme key: ' + m);
      else if (m !== 'font') Object.keys(th[m] && typeof th[m] === 'object' ? th[m] : { [m + ' is not an object']: 1 }).forEach((k) => { if (!THEME_KEYS.includes(k)) problems.push('Bad theme key in theme.' + m + ': ' + k); });
    });
    Object.keys((R && R.seed) || {}).forEach((id) => { if (!okPick(id, R.seed[id])) problems.push('Bad seed: ' + id); });
    if (problems.length) { problems.forEach(banner); return; }

    // State, kept per file path (file:// storage is shared by every local page).
    const KEY = 'review-page:' + decodeURIComponent(location.pathname);
    const PAGE = decodeURIComponent(location.pathname).split('/').pop().replace(/\.html?$/, '');
    const dflt = () => ({ picks: Object.assign({}, R.seed), notes: {}, general: '', zoom: 'fit', ctl: Object.assign({ theme: 'device', width: 390 }, ...ctls.map((c) => ({ [c.id]: c.values[0][0] }))) });
    let S = load(), noStore = false;
    function load() {
      const s = dflt();
      try {
        const r = JSON.parse(localStorage.getItem(KEY) || 'null');
        if (!r || typeof r !== 'object') return s;
        if (r.picks) s.picks = {};
        for (const id in r.picks || {}) if (okPick(id, r.picks[id])) s.picks[id] = r.picks[id];
        for (const k in r.notes || {}) if (typeof r.notes[k] === 'string') s.notes[k] = r.notes[k];
        if (typeof r.general === 'string') s.general = r.general;
        if (r.zoom === '100') s.zoom = '100';
        const c = r.ctl || {};
        if (['device', 'light', 'dark'].includes(c.theme)) s.ctl.theme = c.theme;
        if (HEIGHT[c.width]) s.ctl.width = c.width;
        ctls.forEach((x) => { if (x.values.some((v) => v[0] === c[x.id])) s.ctl[x.id] = c[x.id]; });
      } catch (e) { /* blocked or corrupt: start clean */ }
      return s;
    }
    function save() {
      try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { noStore = true; }
      if (noStore) notice.hidden = false;
    }

    // Theme: the resolved value drives the page chrome and every frame.
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const theme = () => (S.ctl.theme === 'device' ? (dark.matches ? 'dark' : 'light') : S.ctl.theme);
    const context = () => Object.assign({}, S.ctl, { theme: theme() });
    dark.addEventListener('change', () => { if (S.ctl.theme === 'device') refresh(); });

    // Previews: one iframe per option, real width, real color-scheme.
    const frames = [];
    const val = (v, c) => (typeof v === 'function' ? v(c) : v);
    const attr = (s) => String(s).replace(/"/g, '&quot;');
    function srcdoc(o, c) {
      const t = c.theme, pv = R.preview || {};
      let body;
      try { body = String(val(o.html, c) ?? ''); } catch (e) { body = '<pre>Preview error: ' + String(e.message).replace(/</g, '&lt;') + '</pre>'; }
      return '<!doctype html><html lang="en" data-theme="' + t + '" class="' + t + '"><head><meta charset="utf-8">' +
        '<meta name="color-scheme" content="' + t + '">' +
        (pv.css || []).map((u) => '<link rel="stylesheet" href="' + attr(u) + '">').join('') +
        '<style>:root{color-scheme:' + t + '}</style>' + (pv.head || '') + '</head><body>' + body + '</body></html>';
    }
    // The spec's optional app theme sets the kit variables on the page root; the kit palette is the fallback.
    function applyTheme() {
      document.documentElement.dataset.theme = theme();
      const t = R.theme || {}, set = t[theme()] || {}, st = document.documentElement.style;
      THEME_KEYS.forEach((k) => (set[k] ? st.setProperty(k, set[k]) : st.removeProperty(k)));
      if (t.font) st.setProperty('--font', t.font); else st.removeProperty('--font');
    }
    function refresh() {
      applyTheme();
      const c = context();
      frames.forEach(({ f, o }) => {
        f.style.colorScheme = c.theme;
        if (o.html != null) f.srcdoc = srcdoc(o, c);
        else {
          let u;
          try { u = String(val(o.src, c)); f.dataset.url = u; } catch (e) { u = 'about:blank'; f.dataset.url = 'Preview error: ' + e.message; }
          f.src = u;
        }
      });
      layout();
      sync();
    }
    function layout() {
      const w = S.ctl.width, hh = HEIGHT[w], per = PER_ROW[w], full = S.zoom === '100';
      // Columns: a row holds up to PER_ROW frames and each frame needs MIN_COL. An option with k frames counts as k.
      // At 100% a Phone or Tablet frame needs its real width plus its own 1 px borders so it is not cropped, and its card
      // needs 26 px more (12 px padding and 1 px border each side); a Laptop frame scrolls sideways.
      const real = full && w < WIDTHS[2][0];
      const need = real ? w + 2 : MIN_COL, chrome = real ? 26 : 0;
      const cols = (box, units, perRow, need) => {
        const n = Math.max(1, Math.min(units, perRow, Math.floor((box.clientWidth + GAP) / (need + GAP))));
        box.style.gridTemplateColumns = 'repeat(' + n + ', minmax(0, 1fr))';
      };
      document.querySelectorAll('.grid').forEach((g) => {
        const k = +g.dataset.k;
        cols(g, g.children.length, Math.floor(per / k), k * need + (k - 1) * GAP + chrome);
      });
      // Frames inside a card fill the card; frames directly in a section keep PER_ROW columns, so a lone one stays small.
      document.querySelectorAll('.frames').forEach((b) => cols(b, b.closest('.card') ? b.children.length : per, per, need));
      document.querySelectorAll('.pvwrap').forEach((p) => {
        // Fit scales the frame down to its column; 100% keeps the real width and scrolls sideways in the column.
        const s = full ? 1 : Math.min(1, p.clientWidth / w), f = p.firstChild;
        p.classList.toggle('full', full);
        p.style.height = Math.round(hh * s) + (full && p.clientWidth < w ? 16 : 0) + 'px';
        f.style.width = w + 'px';
        f.style.height = hh + 'px';
        f.style.transform = 'scale(' + s + ')';
        p.nextSibling.textContent = (f.dataset.cap ? f.dataset.cap + ': ' : '') + w + ' px, shown at ' + Math.round(s * 100) + '%' + (f.dataset.url ? ' - ' + f.dataset.url : '');
      });
    }
    // The footer is fixed: the page keeps bottom padding of its height so it covers nothing.
    new ResizeObserver(() => document.documentElement.style.setProperty('--dock', dock.offsetHeight + 'px')).observe(dock);
    let lastW = 0, raf = 0;
    new ResizeObserver(() => {
      if (app.clientWidth === lastW) return;
      lastW = app.clientWidth;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(layout);
    }).observe(app);

    // Export: always these six keys, in this order.
    function out() {
      const picks = {}, notes = {}, un = [];
      asked.forEach((s) => {
        if (S.picks[s.id]) picks[s.id] = S.picks[s.id]; else un.push(s.id);
        (s.opts ? s.opts.map((o) => o.k) : ['note']).forEach((k) => {
          const v = (S.notes[s.id + '::' + k] || '').trim();
          if (v) (notes[s.id] = notes[s.id] || {})[k] = v;
        });
      });
      const shown = Object.assign({}, S.ctl, { theme: theme() });
      return { page: PAGE, picks, notes, general: (S.general || '').trim(), unanswered: un, shownAt: shown };
    }

    // Page chrome.
    const notice = h('p', { class: 'banner', role: 'status', hidden: true }, 'Picks are not saved in this window.');
    const count = h('span', { id: 'count' });
    const json = h('textarea', { readonly: true, 'aria-label': 'Review result as JSON', rows: 14 });
    const copied = h('span', { 'aria-live': 'polite' });
    const heading = h('h2');
    const nav = h('ol');
    const picksList = h('ul', { class: 'picks' });
    const pickBtns = {};
    let LAB = [];

    function sync() {
      const o = out(), n = asked.length - o.unanswered.length;
      count.textContent = n + ' of ' + asked.length + ' answered';
      heading.textContent = 'Paste this back into the chat (' + n + ' of ' + asked.length + ' answered)';
      json.value = JSON.stringify(o, null, 2);
      nav.querySelectorAll('a').forEach((a, i) => a.classList.toggle('done', !!S.picks[secs[i].id]));
      picksList.replaceChildren(...asked.map((s) => {
        const k = o.picks[s.id], op = s.opts && s.opts.find((x) => x.k === k);
        return h('li', null, h('b', null, LAB[secs.indexOf(s)] + ': '), k ? (op ? k + ' (' + op.t + ')' : k) : 'not answered yet');
      }));
      for (const id in pickBtns) for (const k in pickBtns[id]) {
        const b = pickBtns[id][k], on = S.picks[id] === k;
        b.setAttribute('aria-pressed', String(on));
        if (b.classList.contains('pick')) { b.firstChild.nodeValue = (on ? 'Picked ' : 'Pick ') + k + (on ? ' \u2713' : ''); b.closest('.card').classList.toggle('picked', on); }
      }
    }
    const change = () => { save(); sync(); };

    function seg(label, vals, get, set) {
      const bs = vals.map(([v, l]) => h('button', {
        type: 'button', 'aria-pressed': String(get() === v),
        onclick: () => { set(v); bs.forEach((b, i) => b.setAttribute('aria-pressed', String(vals[i][0] === v))); }
      }, l));
      return h('div', { class: 'grp', role: 'group', 'aria-label': label }, h('span', { class: 'lbl' }, label), bs);
    }
    const ctl = (key) => (v) => { S.ctl[key] = v; save(); refresh(); };

    function noteBox(sid, k, label) {
      const id = 'n-' + sid + '-' + k;
      return h('div', null,
        h('label', { class: 'n', for: id }, label),
        h('textarea', { id, value: S.notes[sid + '::' + k] || '', oninput: (e) => { S.notes[sid + '::' + k] = e.target.value; change(); } }));
    }
    function pickBtn(s, k, text) {
      const b = h('button', { type: 'button', class: 'pick', 'aria-pressed': 'false', onclick: () => { if (S.picks[s.id] === k) delete S.picks[s.id]; else S.picks[s.id] = k; change(); } }, text);
      (pickBtns[s.id] = pickBtns[s.id] || {})[k] = b;
      return b;
    }
    const tag = () => h('span', { class: 'tag' }, 'recommended');

    // A preview is one frame ({ cap, html | src }); an option or section holds one (html / src) or a list (frames).
    const framesOf = (x) => x.frames || (x.html != null || x.src != null ? [x] : []);
    function frameSet(list, label) {
      if (!list.length) return null;
      return h('div', { class: 'frames' }, list.map((fr, i) => {
        const f = h('iframe', { title: 'Preview of ' + label + (fr.cap ? ': ' + fr.cap : list.length > 1 ? ' (' + (i + 1) + ')' : '') });
        f.dataset.cap = fr.cap || '';
        frames.push({ f, o: fr });
        return h('figure', null, h('div', { class: 'pvwrap' }, f), h('p', { class: 'cap' }));
      }));
    }

    function option(s, o) {
      return h('article', { class: 'card' },
        h('h3', null, h('span', { class: 'ltr' }, o.k), o.t, s.rec === o.k && tag()),
        o.b && h('p', { class: 'blurb' }, o.b),
        frameSet(framesOf(o), 'option ' + o.k + ', ' + o.t) || h('div', { class: 'nopv' }, 'No preview for this option'),
        pickBtn(s, o.k, 'Pick ' + o.k),
        noteBox(s.id, o.k, 'Notes on ' + o.k));
    }
    function section(s, i) {
      const yn = (k) => { const b = pickBtn(s, k, k === 'yes' ? 'Yes' : 'No'); if (s.rec === k) b.append(tag()); b.classList.remove('pick'); return b; };
      return h('section', { id: 's-' + s.id, class: 'q' },
        h('h2', null, LAB[i]),
        s.sub && h('p', { class: 'sub' }, s.sub),
        s.rec && h('p', { class: 'rec' }, h('b', null, 'Recommend ' + s.rec + ': '), s.why || ''),
        s.opts
          ? h('div', { class: 'grid', 'data-k': Math.max(1, ...s.opts.map((o) => framesOf(o).length)) }, s.opts.map((o) => option(s, o)))
          : [frameSet(framesOf(s), s.title), !s.noPick && h('div', { class: 'yn' }, yn('yes'), yn('no')), !s.noPick && noteBox(s.id, 'note', 'Notes')]);
    }

    function render() {
      applyTheme();
      frames.length = 0;
      for (const k in pickBtns) delete pickBtns[k];
      app.replaceChildren();
      const w = h('div', { class: 'groups' },
        seg('Theme', [['device', 'Device'], ['light', 'Light'], ['dark', 'Dark']], () => S.ctl.theme, ctl('theme')),
        seg('Width', WIDTHS, () => S.ctl.width, ctl('width')),
        seg('Zoom', [['fit', 'Fit'], ['100', '100%']], () => S.zoom, (v) => { S.zoom = v; save(); layout(); }),
        ctls.map((c) => seg(c.label, c.values, () => S.ctl[c.id], ctl(c.id))));
      bar.replaceChildren(h('button', { type: 'button', id: 'fold', 'aria-expanded': 'false', onclick: (e) => { bar.classList.toggle('open'); e.target.setAttribute('aria-expanded', String(bar.classList.contains('open'))); } }, 'Controls'), w);
      app.append(notice, h('h1', null, R.title || 'Review'), h('div', { class: 'intro' }, (R.intro || []).map((t) => h('p', null, t))));
      if (!secs.length) { app.append(h('p', null, 'This page has no questions.')); return; }
      let q = 0;
      LAB = secs.map((s) => (asked.includes(s) ? ++q + '. ' : '') + s.title);
      nav.replaceChildren(...secs.map((s, i) => h('li', null, h('a', { href: '#s-' + s.id }, LAB[i]))));
      app.append(h('nav', { 'aria-label': 'Questions' }, nav), ...secs.map(section),
        h('section', { id: 'out' },
          h('h2', null, 'Your picks'), picksList,
          h('h2', null, 'Notes on the whole page'),
          h('label', { class: 'n', for: 'general' }, 'Anything that does not belong to one question'),
          h('textarea', { id: 'general', placeholder: 'Anything about the page as a whole?', value: S.general, oninput: (e) => { S.general = e.target.value; change(); } }),
          heading, json));
      dock.replaceChildren(h('div', { class: 'info' }, count, copied),
        h('button', { type: 'button', onclick: copy }, 'Copy the JSON'),
        h('button', { type: 'button', onclick: download }, 'Download as file'),
        h('button', { type: 'button', class: 'reset', onclick: reset }, 'Reset page'));
      refresh();
    }

    function copy() {
      const fallback = () => { json.focus(); json.select(); copied.textContent = 'Press Ctrl+C or Cmd+C'; };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(json.value).then(() => { copied.textContent = 'Copied'; setTimeout(() => { copied.textContent = ''; }, 1500); }, fallback);
      else fallback();
    }
    function download() {
      const a = h('a', { href: URL.createObjectURL(new Blob([json.value], { type: 'application/json' })), download: PAGE + '.json' });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      copied.textContent = 'Saved ' + PAGE + '.json';
      setTimeout(() => { copied.textContent = ''; }, 2500);
    }
    function reset() {
      if (!confirm('Clear every pick, note and control on this page?')) return;
      S = dflt();
      save();
      render();
    }

    window.booted = true;
    render();
    save();
  }
  document.addEventListener('DOMContentLoaded', boot);
})();
