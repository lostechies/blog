#!/usr/bin/env node

// Unit tests for the page-structure rules in scripts/verify_html.mjs.
//
// Usage: node scripts/test_verify_html.mjs

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPage, verify } from "./verify_html.mjs";

let failed = false;

function expectProblems(html, count, label) {
  const problems = checkPage(html);
  if (problems.length === count) return;
  console.error(
    `FAIL ${label}: expected ${count} problem(s), got ${problems.length}: ${JSON.stringify(problems)}`,
  );
  failed = true;
}

// Mirrors layouts/_default/baseof.html with single.html or section.html inside.
const page = (main) =>
  `<!DOCTYPE html><html><body><div class="columns">` +
  `<div class="column is-8 main">${main}</div>` +
  `<div class="column is-4"><div class="sidebar"></div></div>` +
  `</div></body></html>`;
const post = (body, title = "A post") =>
  `<div class="box"><h1 class="post-title">${title}</h1>` +
  `<span class="post-meta">date</span><hr/><span class="post-text">${body}</span></div>`;
const single = (body) => page(post(body));
// single.html ends each post body with an inert boundary marker.
const marked = (body) => single(`${body}<template data-post-end></template>`);
const authorIndex = (...bodies) =>
  page(`<ul class="posts">${bodies.map((b, i) => post(b, `Post ${i}`)).join("")}</ul>`);

// Sound pages pass.
expectProblems(single("<p>hello <em>world</em></p>"), 0, "balanced post");
expectProblems(authorIndex("<p>one</p>", "<p>two</p>"), 0, "balanced author index");
expectProblems(single("<ul><li>one<li>two</ul><p>unclosed"), 0, "omitted end tags are legal");
expectProblems(single("<pre><code>&lt;files&gt;</code></pre>"), 0, "escaped tag text");
expectProblems(single("<svg><foo/></svg>"), 0, "unknown names inside svg are fine");
expectProblems(single("<my-widget></my-widget>"), 0, "custom elements are fine");
expectProblems(single("<p>stray</p></p>"), 0, "stray </p> stays inside the post");
expectProblems(page("<p>archive page without posts</p>"), 0, "page without posts");
expectProblems(
  page(`<div class="box"><h1 class="post-title">About</h1><hr/><div class="content"><span class="post-text"><p>hi</p></span></div></div>`),
  0,
  "simple layout wraps post text in div.content",
);
expectProblems(
  page(`<div class="box"><h1 class="post-title">About</h1><hr/><div class="content"><span class="post-text">hi</span></span><p>out</p></div></div>`),
  1,
  "simple layout post that closes its wrapper",
);
expectProblems("<html><body><p>no layout</p></body></html>", 0, "page outside the layout");

// Posts that break out of their wrappers fail.
expectProblems(authorIndex("<ul><li>a</li></ul></li></ul>", "<p>next</p>"), 1, "stray </ul> closes the posts list");
expectProblems(single("text</div><p>after</p>"), 1, "stray </div> closes the box");
expectProblems(single("text</span><p>after</p>"), 1, "stray </span> closes the post text");
expectProblems(single("<p>before</p></div></div><p>escaped</p>"), 1, "post closes the main column");

// Literal angle-bracket text that became elements fails.
expectProblems(single("<h2>Use the <files> element</h2>"), 1, "unescaped XML element");
expectProblems(single("<p>A List<T> and a Dictionary<TKey, TValue></p>"), 1, "unescaped generics");

// Marked single pages are also checked as they would render on an author index.
expectProblems(marked("<p>fine</p><ul><li>a</li></ul>"), 0, "sound post passes in index context");
expectProblems(marked("<ul><li>a</li></ul></ul><p>after</p>"), 1, "stray </ul> only breaks the author index");
expectProblems(marked("<ol><li>a</li></ol></ol>"), 0, "stray </ol> is ignored because ul.posts is not an ol");
expectProblems(marked("<p>a</p></li></ul><p>after</p>"), 1, "stray </li></ul> breaks the author index");
expectProblems(marked("text</div><p>after</p>"), 1, "a post broken on its own page is reported once");
expectProblems(single("<ul><li>a</li></ul></ul>"), 0, "unmarked pages skip the index check");

// A build where no page carries the marker fails, so removing it from
// single.html cannot silently disable the author-index check.
function verifySite(pages, expected, label) {
  const dir = mkdtempSync(join(tmpdir(), "verify-html-"));
  try {
    for (const [path, html] of Object.entries(pages)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), html);
    }
    const { errors } = verify(dir);
    if (errors.length === expected) return;
    console.error(`FAIL ${label}: expected ${expected} error(s), got ${JSON.stringify(errors)}`);
    failed = true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
verifySite({ "a/index.html": marked("<p>ok</p>"), "index.html": authorIndex("<p>x</p>") }, 0, "marked site");
verifySite({ "a/index.html": single("<p>ok</p>") }, 1, "site without the marker fails");
verifySite({ "a/index.html": marked("<ul></ul></ul>") }, 1, "marked site with a broken post");

if (failed) process.exit(1);
console.log("verify_html: all tests passed");
