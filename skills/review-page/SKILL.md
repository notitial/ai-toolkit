---
description: "Build one local review page that shows two or more real options as rendered previews side by side, with a recommendation, Pick buttons, notes and one JSON block to paste back. Run /review-page, or use it whenever the person should look at UI before it is built or changed: drafts to pick from, versions to compare, mockups before a build, a 'review page', an 'options page', 'show me the options side by side' for a screen, layout or flow."
disable-model-invocation: false
---

# Review Page

Write one HTML file that lets the person look at the real options, pick, comment and paste one JSON block back. The previews are the app's real markup in real frames, not drawings of it.

## The page is disposable

The page is made for one session and one decision. It has no tests; nobody maintains or reviews it; delete it freely. It is a local file opened in Chrome and is never published, uploaded or committed. Do not polish it beyond what the decision needs.

## When to use

- Two or more real options the person should see: screens, layouts, flows, wording in context.
- Not for a yes/no that fits one chat question, and not for a choice with nothing visual to compare.
- A brief or plan for a UI choice names `/review-page` and never describes a layout ("side by side"): the kit owns the layout, and a hand-written page drifts from it.

## Steps

1. Check that `.archive/` exists and is gitignored (`git check-ignore .archive`). If not, stop and ask where to write.
2. Get the home folder: `printf '%s\n' "$HOME"`. A browser does not expand `~` or `$HOME`, so the page names the kit by its full path.
3. Write the page with the Write tool, never `cp`: `.archive/review/<topic>-YYYY-MM-DD.html` (`-r2`, `-r3` for a later round; each round is a new file holding only what is still open). Use the page below exactly, and change only the `<title>`, the spec (including its `title`), and `<HOME>` in the kit path. Do not copy the kit into the page and do not edit `kit.js`: it draws everything and carries the export, so a page that rewrites it drifts. Start the spec from the app's real markup and stylesheets (below).
4. Open it: `open -a "Google Chrome" <absolute path>`. If that is blocked, give the person the bare absolute path.
5. Tell the person what to do in one line: pick, add notes, press "Copy the JSON" in the footer, paste it back.

## The page

The page is one small file: the kit loaded from the installed skill, and the spec. This is a complete page with a runnable example spec; replace the example's contents with the real questions.

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Example: which sign-in screen?</title>
<script src="file://<HOME>/.claude/skills/review-page/kit.js" onerror="document.addEventListener('DOMContentLoaded', function () { document.body.textContent = 'The review kit could not be loaded. This page needs the toolkit installed on this machine (~/.claude/skills/review-page/kit.js).'; })"></script>
</head>
<body>
<script>
const card = (c, inner) => `<style>
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.5 system-ui, sans-serif; background: var(--surface); color: var(--text); }
  main { padding: 24px 20px; } h1 { font-size: 22px; margin: 0 0 12px; }
  input { display: block; width: 100%; padding: 10px; margin: 0 0 10px; font: inherit; color: inherit; background: transparent; border: 1px solid #888; border-radius: 6px; }
  .btn { width: 100%; padding: 12px; font: inherit; color: #fff; background: var(--brand); border: 0; border-radius: 6px; }
  .err { color: #d93025; margin: 0 0 8px; }
</style><main>${inner}${c.form === 'error' ? '<p class="err">That password is not right.</p>' : ''}</main>`;

window.REVIEW = {
  title: 'Example: which sign-in screen?',
  // Two short lines: what is decided and what to do. Nothing more.
  intro: [
    'Example spec. Question 2 starts with Yes carried over.',
    'Pick, add notes, then press Copy the JSON in the footer.'
  ],
  // Optional app theme for the page chrome (not the previews): the kit variables per mode, and a font. Leave it out and
  // the kit keeps its own look. Allowed keys: --bg --fg --mut --card --line --acc --accfg. A mode may set only some.
  // theme: { font: 'Georgia, serif',
  //   light: { '--bg': '#fbf7f2', '--acc': '#b4410f', '--accfg': '#fff' },
  //   dark: { '--bg': '#1a1512', '--acc': '#f0a070', '--accfg': '#2a1608' } },
  // Picks carried over from an earlier round, as { section id: option letter, or yes / no }. Reset restores them.
  seed: { back: 'yes' },
  // Linked stylesheets (relative to this file) and one raw head string. Tokens written here are "proposed", not the app's own.
  preview: {
    css: [],
    head: '<style>:root { --brand: #0b57d0; --surface: #fff; --text: #1c1c1c; } [data-theme=dark] { --surface: #1b1b1b; --text: #f1f1f1; --brand: #4c8dff; }</style>'
  },
  controls: [{ id: 'form', label: 'Form', values: [['empty', 'Empty'], ['error', 'With error']] }],
  sections: [
    // noPick: a display-only section. It has no question, no notes and is not counted; it can still show frames.
    { id: 'context', title: 'Where this screen sits', noPick: true, sub: 'Already decided, shown for reference. Nothing to pick here.',
      frames: [{ cap: 'The screen after sign-in', html: (c) => card(c, '<h1>Today</h1><p>Welcome back.</p>') }] },
    { id: 'layout', title: 'Sign-in layout', sub: 'Three ways to lay out the same form. Switch Width to see the real media queries run.', rec: 'B', why: 'Keeps one column on a phone and uses the space on a laptop, at the cost of one more rule to maintain.',
      opts: [
        { k: 'A', t: 'Stacked', b: 'One centered column at every width.',
          html: (c) => card(c, '<h1>Sign in</h1><input placeholder="Email"><input placeholder="Password" type="password"><button class="btn">Sign in</button>') },
        { k: 'B', t: 'Split', b: 'One column on a phone, a brand panel beside the form from 800 px.',
          html: (c) => `<style>.wrap { display: block; } .panel { display: none; } @media (min-width: 800px) { .wrap { display: grid; grid-template-columns: 1fr 1fr; min-height: 100vh; } .panel { display: block; background: linear-gradient(135deg, var(--brand), #7a3df0); } }</style>
            <div class="wrap"><div class="panel"></div><div>${card(c, '<h1>Welcome back</h1><input placeholder="Email"><input placeholder="Password" type="password"><button class="btn">Sign in</button>')}</div></div>` },
        { k: 'C', t: 'Email link', b: 'One field, no password.',
          html: (c) => card(c, '<h1>Sign in</h1><input placeholder="Email"><button class="btn">Email me a link</button>') }
      ] },
    // A yes/no item (no opts) can carry frames too.
    { id: 'back', title: 'Keep the back link on the sign-in screen?', rec: 'yes', why: 'People who opened it by mistake have no other way out.',
      frames: [{ cap: 'With the back link', html: (c) => card(c, '<p><a href="#">&larr; Back</a></p><h1>Sign in</h1><input placeholder="Email">') }] },
    { id: 'tone', title: 'Wording of the error', rec: 'A', why: 'It says what happened without blaming the person.',
      // A running app can be shown as it is: src is a URL, or a function of the controls. A server must be up for it.
      // opts: [{ k: 'A', t: 'Live app', src: (c) => `http://localhost:5173/signin?form=${c.form}` }]
      opts: [
        // An option with several frames: each has its own caption.
        { k: 'A', t: 'Plain', b: '"That password is not right."', frames: [
          { cap: 'Before', html: () => card({}, '<h1>Sign in</h1><input placeholder="Email">') },
          { cap: 'After a wrong password', html: () => card({ form: 'error' }, '<h1>Sign in</h1><input placeholder="Email">') }] },
        { k: 'B', t: 'No preview yet', b: 'An option without html or src shows a dashed box.' }
      ] }
  ]
};
</script>
</body>
</html>
```

The kit script comes first so it can catch an error in the spec and show it instead of a blank page; if the kit itself cannot load, the page says so.

## The spec

The spec is the `window.REVIEW` object in the page above.

- A section with `opts` is a choice. Without `opts` it is a yes/no item (`rec` is `yes` or `no`), or, with `noPick: true`, a display-only section: no question, no notes, not counted as answered, and not in the export. `rec` and `why` give the visible recommendation; every question gets one, with its cost. Never pre-pick an option.
- `intro` is two short lines: what is being decided and what to do. Nothing else goes above the questions.
- `theme` is optional and styles the page chrome (bar, cards, buttons, footer), never the previews. `light` and `dark` set the kit variables `--bg --fg --mut --card --line --acc --accfg` for that mode (the page's resolved theme); a variable left out keeps the kit value, and `font` is a CSS `font-family` list. Copy the app's own tokens so the page matches the app. An unknown key or variable shows an error banner. With no `theme` the kit look is unchanged.
- `sub` is an optional short description under a section's title: what is being decided, not the recommendation.
- A preview is one frame. An option has exactly one of: `html` (a string, or a function of the controls), `src` (a URL, or a function), or `frames`, a list of captioned frames `{ cap, html | src }` for the same option in several states (3-day and 4-day week, folded and opened). A yes/no or display-only section may carry `frames` too. With no preview, the page shows a dashed "No preview for this option" box.
- `seed` carries picks over from an earlier round, as `{ sectionId: 'B' | 'yes' | 'no' }`. They start as picked and appear in `picks`; the person can change or clear them, and Reset restores them. A bad seed id or value shows an error banner. Say in the intro that a pick was carried over.
- The function argument is `{ theme, width, ...page controls }`: `theme` is the resolved `light` or `dark`, `width` is 390, 768 or 1280.
- Ids are plain words: no `::`; `note` is reserved as an option key; `theme` and `width` are reserved control ids.
- Escaping, all together: inside a template string write `` \` `` for a backtick, `\${` for a literal `${`, and `<\/script>` for a closing script tag. A real closing script tag ends the whole spec.
- Paths in `preview.css` and in markup are relative to the page file. Moving the page breaks them.

## Real markup, in this order

Previews must show what the app would actually render. Use the first that fits:

1. `src`: the app's own dev server on localhost. The real app, only sized by the kit.
2. Built output: the app's compiled stylesheet linked in `preview.css`, with the markup using its real class names.
3. Static HTML using the app's real class names with the app's real stylesheet linked.
4. A screen not built yet: write the proposed tokens once in `preview.head` and label them "proposed" in a comment.

Screenshots go in as `<img>` inside `html`. Never invent a look in place of the app's own, and never re-draw the app's components with made-up classes.

## What the page does

- Toolbar: Theme (Device, Light, Dark), Width (Phone 390x780, Tablet 768x1024, Laptop 1280x800), Zoom (Fit, 100%), and the spec's own controls. Light and dark apply to the page and to every frame; Width switches every frame at once.
- Frames sit side by side, up to four per row on Phone and Laptop and two on Tablet; an option with several frames counts each one. Fit scales each frame down to its column; 100% shows it at its real width and scrolls sideways inside the column. The caption under each preview shows its `cap`, the real width and the scale ("After a wrong password: 1280 px, shown at 30%"); a `src` caption also shows the URL.
- "Your picks" above the notes lists every question with its pick so far.
- A footer is pinned to the bottom of the window at every width: the answered count, "Copy the JSON", "Download as file" (saves the same JSON as `<page>.json`) and "Reset page". The page keeps bottom padding of its height, so it covers nothing. The JSON itself sits in a box at the end of the page.
- In a window about phone width (420 px or less) the previews run edge to edge with no panel padding.
- Picks, notes, controls and the zoom are saved per file path in `localStorage` and survive a reload. Reset clears them after a confirm.

## Before it reaches the person

The author, and the lead who passes the page on, check it. The one who sends the page must have opened it themselves.

- Screenshot it headless at 1440 px wide, once in Phone and once in Laptop mode, and read both: `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --screenshot=<out.png> --window-size=1440,3000 file://<page>`. The window is tall so the option columns are in the shot. A fresh page opens in Phone; for Laptop (or dark) screenshot a scratch copy of the page, never the page you send, with one more script line in the head before the kit tag: `<script>localStorage.setItem('review-page:' + decodeURIComponent(location.pathname), '{"ctl":{"width":1280,"theme":"dark"}}')</script>`. The kit reads the saved width and theme on load.
- In those shots confirm the versions of each question sit in columns, each a full device frame (not stacked, not cropped), and the previews show the app's real tokens, components and icons, and whole screens.
- Then open the page in Chrome (`open -a "Google Chrome" <page>`), a real window, because headless cannot click: confirm the Width buttons switch every frame, Light and Dark both work, and Zoom changes Fit to 100%.
- Scroll to the end: the footer stays in view, covers no section, and its buttons copy and download.
- With a `theme`, check Light and Dark both: the chrome should match the app, with readable text on every button.

## Limits

State these to the person when one applies.

- Each frame is set up with the iframe's own `color-scheme` style, plus a `<meta name="color-scheme">`, a root `color-scheme` and `data-theme` / `dark` / `light` hooks inside. The iframe element's style is required: a frame with only the meta tag and root style follows the device scheme instead of the control. A spike in Chrome on `file://` confirmed width media queries, `prefers-color-scheme`, and relative stylesheets, images and `@font-face` all work this way.
- A `file://` page runs no ES modules and no `fetch` of local files, so an `html` preview is static markup, CSS, assets and classic inline scripts. A framework app's runtime does not run; use `src`.
- CSS that needs a build (utility frameworks, Sass, CSS modules) must be linked from the built output.
- `src` frames are cross-origin: theme reaches them only through `color-scheme`, page controls only through the URL, and an app that forbids framing shows blank.
- An app themed by a hook other than `data-theme`, a `dark` / `light` class or the media query needs that hook written into `preview.head`.
- Every frame has the fixed viewport height, with scrolling inside it; a sticky bottom bar shows where it really sits.
- Any control change rebuilds the frames, so in-frame state (an open pop-up) resets.
- Web screens only. Native-app screens are out of scope: show them as an `<img>` inside `html`.
- An `html` preview is not sandboxed: a script in it shares the page's storage and can clear or change the saved review.
- A page opens properly only on a machine with the toolkit installed: it loads `kit.js` from `~/.claude/skills/review-page/`, and with no kit it says so instead of drawing.
- A later change to `kit.js` also changes how older pages of this kind look and behave.

## The export

"Copy the JSON" and "Download as file" give one object, always these six keys in this order:

```json
{
  "page": "start-page-2026-11-21-r2",
  "picks": { "start": "B", "back": "yes" },
  "notes": { "start": { "A": "too tall", "B": "yes, but keep the icon" }, "back": { "note": "only on Android" } },
  "general": "",
  "unanswered": ["loading"],
  "shownAt": { "theme": "dark", "width": 390, "signal": "down" }
}
```

`page` is the file's base name. `picks` holds only answered sections (an option letter, or `yes` / `no`), including seeded ones the person left alone. `unanswered` lists questions only, never display-only sections. `notes` holds only non-empty trimmed notes, keyed by section then option (`note` for a yes/no item). `shownAt.theme` is the resolved `light` or `dark`, not `device`.

## Reading it back

- Check that `page` matches the file you wrote; a paste from an older round names that round.
- `picks` are decisions. `notes` are change requests: read them on unpicked options too.
- For `unanswered` or a structural gap, ask one blocking question.
- Quote the notes you act on in the decision record. The next round is a new file holding only what is still open.

## Don't

- Publish, upload or commit the page, or load anything from the network except a `src` on localhost.
- Pre-pick an option, or add progress strips, identity tags or explanation banners inside the previews.
- Copy the kit into a page, change `kit.js` to suit one page, or add a test or a build step for it.
- Let a page grow slow: when it does, split it by question.
