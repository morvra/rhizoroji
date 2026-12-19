# AGENTS.md

Rhizoroji — the publish pipeline for Rhizonote (morvra's digital garden). It fetches published notes from Dropbox and builds a static site for GitHub Pages at https://morvra.github.io/rhizoroji/. Plain Node scripts, no framework.

## Layout

- `scripts/fetch-notes.js` — downloads notes from Dropbox (only `isPublished: true` ones are built)
- `scripts/build.js` — renders Markdown to HTML pages, index, related links
- `.github/workflows/publish.yml` — Sundays 00:00 UTC + `workflow_dispatch`; Node 18, `npm install`, peaceiris/actions-gh-pages

## Rules that matter

- **Publishing is owner-triggered.** Pushing code does not update the site; a fresh `workflow_dispatch` run (or the Sunday run) does. "Re-run" of an old run reuses the original commit — always start a new dispatch for new code.
- CI runs Node 18. Check dependency `engines` before adding/upgrading (sanitize-html is pinned exact for this reason).
- Note URLs are ID-based (`<id>.html`); do not switch to slugs unasked. No RSS yet — deferred by the owner.
- The Top page is the note in folder `Rhizoroji` titled `Top`, rendered above the index card list and excluded from the list itself.
- Paragraph semantics are deliberate and must not change unasked: single newline = `<br>`, blank line = new paragraph, a lead-in paragraph sits tight above a following list/image, multi-line quotes render as written.
- Code fences: the language tag is dropped, contents escaped, no syntax highlighting anywhere.
- HTML sanitize policy must stay in sync with Rhizonote's preview (iframe/details/summary/img/input/ruby/figure/video/audio/source allowed; schemes http/https/mailto, img data, iframe http/https).
- Related links mirror Rhizonote: Direct in full, each note once across Direct + hubs, ghost headings are plain text. Related grid is 1 column on mobile (owner's choice), index grid 2 columns on mobile.
- Site font is LINE Seed JP with `palt`; palette is washi/matcha (light) — the same palettes as Rhizonote's Light/Dark themes.
