# LiteDoc

A PDF → Markdown converter that runs entirely in the browser. No server, no
upload, no API key. Open the page, drop a PDF, get a `.md` file and a folder of
extracted images in a ZIP.

The point is token cost. Handing a PDF to an LLM makes it rasterise every page
(on the order of **850 tokens per page**, before any of the text is understood).
Handing it clean Markdown costs roughly `characters / 4`. For a text-heavy
document that is usually a 5–15× reduction, and the model gets structure —
headings, tables, lists — instead of pictures of structure.

```
npm install     # also vendors pdf.js + JSZip into vendor/
npm start       # http://127.0.0.1:8080
npm test        # unit tests + a real Chromium end-to-end run
```

It must be served over HTTP (ES modules and the pdf.js worker do not load from
`file://`). Any static host works — the whole thing is files.

## What it does

**Rebuilds lines from glyph runs.** pdf.js reports positioned runs, not lines; a
single visual line often arrives as a dozen fragments. Joining them with `''`
gives `thelossfunction`, joining with `' '` gives `Mark down`. LiteDoc measures
the x-gap between runs against the font size and inserts a space only where one
was actually drawn.

**Segments the page before reading it.** A recursive XY-cut splits each page at
whitespace valleys — vertical valleys are columns, horizontal ones are section
breaks — and reads the resulting tree in visual order, so a two-column paper
does not come out interleaved. The cut operates on text *segments* rather than
lines, because two columns frequently share a baseline and a merged line would
hide the gutter. Section breaks are cut before columns so a banner heading is
not filed under whichever column it starts in; ordinary paragraph gaps are cut
last, inside each column, so an aligned gap cannot chop an article into
left-right-left-right ribbons.

**Derives the heading hierarchy from the document's own typography.** Body size
is the size the most *characters* are set in; distinct sizes above it map onto
H1–H6, largest first. A line only becomes a heading if it also reads like one —
short, not sentence-final, not one of three-plus same-size lines in a block —
which keeps a large opening paragraph from becoming a stack of headings.

**Strips running heads and folios.** Text in the top and bottom slivers of each
page is fingerprinted with digits normalised away; anything recurring across
the document is furniture, not content.

**Reconstructs tables** from the vertical whitespace channels that are clear on
every row, which handles left-, right- and centre-aligned columns and unruled
tables alike. Drawn rules are used to confirm the shape and spot a header row.
A header row is only promoted when the document says so (bold, or a rule
underneath) — guessing wrong silently deletes a row of data.

**Extracts embedded images** as separate assets, re-encoded to WebP at about
twice their printed size, de-duplicated by fingerprint so a logo on every page
is stored once, and placed in the text flow at the right point.

**Detects PDFs whose text layer is a lie.** Subsetted fonts with a broken or
missing `ToUnicode` map still draw correctly but extract as glyph indices,
private-use codepoints, or an impossible mix of scripts. Every font is scored;
pages that fail are rendered to an image instead, and pages that fail only in
places have just those bands replaced with images. Confident gibberish is worse
than an image.

**Handles right-to-left text.** Arabic and Hebrew lines arrive in visual order
and are re-read right-to-left to recover logical order.

## Options

| Option | Default | Notes |
| --- | --- | --- |
| Page markers | `comment` | `<!-- page 3 -->`. `## Page 3` is available but outranks real H2s. |
| Max image width | 1400 | Hard cap; images are already scaled to ~2× printed size. |
| Image quality | 0.72 | WebP quality, JPEG fallback where WebP is unavailable. |
| Pages per chunk | 10 | Parsed pages are released between chunks. |
| Extract images | on | Off gives text only. |
| Reconstruct tables | on | |
| Strip headers/footers | on | |
| `dir="rtl"` wrapper | off | Wraps RTL blocks for renderers that need the hint. |

## Safety

The threat here is a PDF you did not write, opened in a page that then has your
document in memory. Three properties, each covered by a test in `tests/e2e.mjs`:

- **Nothing leaves the machine.** A `Content-Security-Policy` of
  `default-src 'none'` with `connect-src 'self'` and `form-action 'none'` means
  the page cannot open a socket to anywhere but its own origin. The test stands
  up a server on a second port and confirms the page cannot reach it — by fetch
  or by image — and that it is the CSP doing the refusing. `npm start` sends the
  same policy as a response header, which additionally carries `frame-ancestors`
  (ignored in a `<meta>` tag).
- **PDF text is never markup.** Extracted text reaches the DOM only through
  `textContent`. A fixture page carrying `<img src=x onerror=…><script>…` is
  checked to survive into the Markdown verbatim while adding zero elements to
  the page.
- **No evaluator.** pdf.js runs with `isEvalSupported: false`, and the app uses
  no `eval`, `new Function`, or `innerHTML`. The CSP has no `unsafe-inline` or
  `unsafe-eval`.

Bounds against a hostile file: images over 40 MP are skipped, at most 40 images
per page are decoded, unresolved image objects time out, and page parsing is
chunked. ZIP entry names are generated, never taken from the document.

Two things worth knowing: **the Markdown is untrusted output** — it contains
whatever the PDF said, so sanitise it before rendering it as HTML somewhere
else. And pdf.js is a large parser handling hostile input; keep it current
(`npm update pdfjs-dist && npm run vendor`).

## Layout

```
index.html          page shell + CSP
styles.css
src/
  main.js           UI wiring
  pipeline.js       three-pass orchestration, chunking, stats
  textlayer.js      glyph runs -> segments -> lines
  xycut.js          recursive page segmentation, reading order
  structure.js      headings, paragraphs, lists, running text
  tables.js         column channels -> GFM tables
  fonts.js          text-layer trustworthiness scoring
  oplist.js         operator-list walk: image placement + rules
  images.js         decode, downscale, re-encode, de-duplicate
  render.js         canvas fallback for pages and bands
  markdown.js       document model -> Markdown
scripts/            vendor step, dev server
tests/              unit tests, generated PDF fixtures, Chromium e2e
vendor/             pdf.js + JSZip, generated by `npm run vendor`
```

`vendor/` is generated, not committed. The legacy pdf.js build is used
deliberately: it carries polyfills the modern build assumes the browser already
has.

## Limits

- Math is **not** recovered as LaTeX. A PDF stores formulae as positioned
  glyphs, and there is no reliable way back to source without OCR or a model.
  Math set in symbol fonts trips the encoding audit and is preserved as an
  image; inline math already present as text passes through as text.
- Reading order is geometric. Heavily designed pages — magazine spreads,
  posters, floating callouts — will not always match how a person reads them.
- Scanned pages have no text to extract; they are rendered as images rather than
  OCR'd.
- Tables spanning a page break become two tables.
