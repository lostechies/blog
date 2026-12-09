#!/usr/bin/env node

// Post-markup verification: fails the build when a post's HTML breaks the page.
//
// Posts render raw HTML (goldmark runs with unsafe: true), and many archived
// posts came from WordPress/Live Writer imports with malformed markup. Two
// failure modes matter:
//
//   1. Escaping its wrappers. A stray </ul> or </div> in a post closes the
//      layout's containers early. On author index pages, which render the full
//      body of each recent post, the remaining posts spill out of the main
//      column and render as side-by-side columns.
//   2. Literal angle-bracket text (List<T>, <files>) that the browser parses as
//      an unknown element, silently hiding that text.
//
// Each page is parsed with parse5, which follows the HTML spec's error recovery
// exactly as browsers do, and checked against the structure the layouts emit:
//
//   div.columns > div.column.main + one sidebar column
//   div.main > div.box (single post) or div.main > ul.posts > div.box (index)
//   div.box ends with span.post-text (or div.content > span.post-text)
//
// A post can be sound on its own page and still break an author index: a stray
// </ul> is ignored when no list is open, but on the index it closes ul.posts.
// Only an author's newest posts reach the index, so single.html ends each body
// with an inert <template data-post-end> marker. The raw body between
// span.post-text and the marker is re-checked inside a synthetic author index.
//
// Usage: node scripts/verify_html.mjs [public-dir]   (default: public)

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "parse5";

const HERE = dirname(fileURLToPath(import.meta.url));

// Elements a browser renders as known HTML. Anything else inside a post that is
// not a custom element (name contains "-") or SVG/MathML content is literal
// text that lost its escaping.
const KNOWN = new Set(
  `a abbr acronym address area article aside audio b base basefont bdi bdo big
  blockquote body br button canvas caption center cite code col colgroup data
  datalist dd del details dfn dialog dir div dl dt em embed fieldset figcaption
  figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr
  html i iframe img input ins kbd label legend li link main map mark marquee menu
  meta meter nav nobr noframes noscript object ol optgroup option output p param
  picture pre progress q rp rt ruby s samp script search section select slot
  small source span strike strong style sub summary sup table tbody td template
  textarea tfoot th thead time title tr track tt u ul var video wbr math svg`.split(/\s+/),
);

const classes = (node) =>
  (node.attrs ?? []).find((a) => a.name === "class")?.value.split(/\s+/) ?? [];
const hasClass = (node, name) => classes(node).includes(name);
const elements = (node) => (node.childNodes ?? []).filter((c) => c.tagName);

function* walk(node) {
  yield node;
  for (const child of node.childNodes ?? []) yield* walk(child);
}

function title(box) {
  const h1 = elements(box).find((el) => hasClass(el, "post-title"));
  const text = h1 ? [...walk(h1)].filter((n) => n.nodeName === "#text").map((n) => n.value).join("") : "";
  return text.trim() || "(untitled)";
}

function structureProblem(doc) {
  const nodes = [...walk(doc)];
  const main = nodes.find((n) => n.tagName === "div" && hasClass(n, "main") && hasClass(n, "column"));
  if (!main) return null;

  const columns = main.parentNode;
  const [first, sidebar, ...rest] = elements(columns);
  const intact =
    hasClass(columns, "columns") &&
    first === main &&
    sidebar?.tagName === "div" &&
    hasClass(sidebar, "column") &&
    hasClass(sidebar, "is-4") &&
    rest.length === 0;
  if (!intact) {
    return "content escaped the main column (layout columns split)";
  }

  for (const box of nodes.filter((n) => n.tagName === "div" && hasClass(n, "box"))) {
    const parent = box.parentNode;
    const placed =
      parent === main ||
      (parent.tagName === "ul" && hasClass(parent, "posts") && parent.parentNode === main);
    if (!placed) return `post "${title(box)}" sits outside the main column`;

    // simple.html wraps the body as div.content > span.post-text.
    let last = elements(box).at(-1);
    if (last && hasClass(last, "content")) last = elements(last).at(-1);
    if (!last || !hasClass(last, "post-text")) {
      return `post "${title(box)}" closes its post-text wrapper early`;
    }
  }
  return null;
}

function unknownElements(doc) {
  const names = new Set();
  const visit = (node, foreign) => {
    if (node.tagName && !foreign && !KNOWN.has(node.tagName) && !node.tagName.includes("-")) {
      names.add(node.tagName);
    }
    const inForeign = foreign || node.tagName === "svg" || node.tagName === "math";
    for (const child of node.childNodes ?? []) visit(child, inForeign);
  };
  for (const node of walk(doc)) {
    if (node.tagName === "span" && hasClass(node, "post-text")) visit(node, false);
  }
  return [...names];
}

const BODY_START = '<span class="post-text">';
const BODY_END = "<template data-post-end></template>";

// The raw HTML of a single post's body, or null when the page has no marker.
function markedBody(html) {
  const start = html.indexOf(BODY_START);
  const end = html.indexOf(BODY_END, start);
  if (start === -1 || end === -1) return null;
  return html.slice(start + BODY_START.length, end);
}

// Renders a post body the way section.html does, followed by another post.
function asAuthorIndex(body) {
  const post = (text) =>
    `<div class="box"><h1 class="post-title">post</h1><span class="post-meta"></span><hr/>` +
    `<span class="post-text">${text}</span></div>`;
  return (
    `<!DOCTYPE html><html><body><div class="columns"><div class="column is-8 main">` +
    `<ul class="posts">${post(body)}${post("<p>next</p>")}</ul></div>` +
    `<div class="column is-4"></div></div></body></html>`
  );
}

// Returns a list of human-readable problems; empty when the page is sound.
export function checkPage(html) {
  const doc = parse(html);
  const problems = [];
  const structure = structureProblem(doc);
  if (structure) problems.push(structure);

  const body = structure ? null : markedBody(html);
  if (body !== null && structureProblem(parse(asAuthorIndex(body)))) {
    problems.push("post body would break the author index page (stray closing tag)");
  }
  const unknown = unknownElements(doc);
  if (unknown.length > 0) {
    problems.push(`unescaped text parsed as elements: ${unknown.map((n) => `<${n}>`).join(", ")}`);
  }
  return problems;
}

function htmlFiles(dir) {
  const found = [];
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.name.endsWith(".html")) found.push(full);
    }
  };
  visit(dir);
  return found.sort();
}

// Checks every page under dir. Returns { pages, errors }; errors is empty when
// the build is sound.
export function verify(dir) {
  const files = htmlFiles(dir);
  const errors = [];
  let marked = 0;
  for (const path of files) {
    const html = readFileSync(path, "utf8");
    if (markedBody(html) !== null) marked++;
    for (const problem of checkPage(html)) errors.push(`${relative(dir, path)}: ${problem}`);
  }
  // Without the marker the author-index check silently stops running.
  if (files.length > 0 && marked === 0) {
    errors.push(`no page contains ${BODY_END}; keep it at the end of span.post-text in layouts/_default/single.html`);
  }
  return { pages: files.length, errors };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { pages, errors } = verify(resolve(process.argv[2] ?? join(HERE, "../public")));
  for (const error of errors) console.error(error);
  console.log(`checked ${pages} pages, ${errors.length} problem(s) with post markup`);
  process.exit(errors.length === 0 ? 0 : 1);
}
