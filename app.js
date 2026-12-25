import { extractPackages, assess, pypiFacts, npmFacts, popularityRank } from "./core.js";

const $ = (sel, root = document) => root.querySelector(sel);

const SAMPLES = {
  python: `# AI answer: "Here's a script that pulls invoice tables out of PDFs
# and posts them to your API. Install the dependencies first:"
# pip install requests pandas pdf-table-scraper flask-jwt-guard python-dateutils

import os
import requests
import pandas as pd
from pdf_table_scraper import extract_tables
from flask_jwt_guard import require_token
from dateutil import parser
`,
  node: `// AI answer: "Here's an Express server with session protection and form checks.
// Run: npm install express axios express-session-guard react-form-validatorx lodahs"

import express from "express";
import axios from "axios";
import sessionGuard from "express-session-guard";
import { validate } from "react-form-validatorx";
import _ from "lodahs";
`,
  requirements: `# requirements.txt suggested by an AI assistant
requests==2.32.3
numpy>=1.26
beautifulsoup4
fastapi-ratelimiter-pro
openai-tools-kit
`,
};

const VERDICT = {
  phantom: { stamp: "Doesn't exist", rank: 0 },
  held: { stamp: "Name on hold", rank: 1 },
  suspicious: { stamp: "Look closer", rank: 2 },
  check: { stamp: "Check first", rank: 3 },
  ok: { stamp: "Looks fine", rank: 4 },
  error: { stamp: "Couldn't check", rank: 5 },
};

// ------------------------------------------------------------ registries

async function getJSON(url) {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}

async function lookup(pkg) {
  if (pkg.ecosystem === "pypi") {
    const json = await getJSON(`https://pypi.org/pypi/${encodeURIComponent(pkg.name)}/json`);
    if (!json) return { exists: false };
    return pypiFacts(json);
  }
  const path = pkg.name.startsWith("@") ? pkg.name.replace("/", "%2F") : encodeURIComponent(pkg.name);
  if (popularityRank(pkg.name, "npm")) {
    // Popular packages have huge registry documents; the latest version is enough.
    const latest = await getJSON(`https://registry.npmjs.org/${path}/latest`);
    if (!latest) return { exists: false };
    const repo = typeof latest.repository === "string" ? latest.repository : (latest.repository || {}).url;
    return { exists: true, hasSource: Boolean(repo), deprecated: latest.deprecated || null, summary: latest.description || "", url: `https://www.npmjs.com/package/${pkg.name}` };
  }
  const json = await getJSON(`https://registry.npmjs.org/${path}`);
  if (!json) return { exists: false };
  const facts = npmFacts(json);
  if (!facts.held) {
    try {
      const dl = await getJSON(`https://api.npmjs.org/downloads/point/last-week/${pkg.name}`);
      if (dl && typeof dl.downloads === "number") facts.weeklyDownloads = dl.downloads;
    } catch { /* downloads are a bonus signal */ }
  }
  return facts;
}

async function pool(items, size, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }));
  return results;
}

// --------------------------------------------------------------- render

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c) node.append(c);
  return node;
}

function renderRow(pkg, result, facts) {
  const v = VERDICT[result.verdict];
  const registry = pkg.ecosystem === "pypi" ? "PyPI" : "npm";
  const nameNode = facts && facts.exists && facts.url
    ? el("a", { href: facts.url, target: "_blank", rel: "noopener" , class: "pkg-name"}, pkg.name)
    : el("span", { class: "pkg-name" }, pkg.name);
  const how = pkg.via === "import" ? "imported in the code" : pkg.via === "requirements" ? "listed in requirements" : pkg.via === "package.json" ? "listed in package.json" : `in the ${pkg.via} line`;
  return el("li", { class: `parcel v-${result.verdict}` },
    el("div", { class: "parcel-head" },
      el("span", { class: "stamp", text: v.stamp }),
      el("div", {},
        nameNode,
        el("p", { class: "parcel-meta", text: `${registry}, ${how}${pkg.importedAs ? ` as ${pkg.importedAs}` : ""}` }),
        facts && facts.summary ? el("p", { class: "parcel-summary", text: facts.summary.slice(0, 160) }) : null,
      ),
    ),
    el("ul", { class: "signals" }, result.signals.map((s) => el("li", { class: `sig sig-${s.level}`, text: s.text }))),
  );
}

function summarize(rows) {
  const count = (k) => rows.filter((r) => r.result.verdict === k).length;
  const n = rows.length;
  const parts = [];
  const phantom = count("phantom"), held = count("held"), risky = count("suspicious"), check = count("check"), err = count("error");
  if (phantom) parts.push(`${phantom} ${phantom === 1 ? "doesn't" : "don't"} exist`);
  if (held) parts.push(`${held} ${held === 1 ? "is a name on hold" : "are names on hold"}`);
  if (risky) parts.push(`${risky} ${risky === 1 ? "needs" : "need"} a closer look`);
  if (check) parts.push(`${check} worth checking`);
  if (err) parts.push(`${err} couldn't be checked`);
  const head = `Checked ${n} package${n === 1 ? "" : "s"}`;
  if (!parts.length) return `${head}. All of them exist and look established. Still read what you install.`;
  return `${head}: ${parts.join(", ")}. Don't install anything marked "Doesn't exist" or "Name on hold".`;
}

// ---------------------------------------------------------------- check

async function runCheck() {
  const input = $("#code").value;
  const out = $("#results");
  const status = $("#status");
  const button = $("#check");
  out.replaceChildren();
  const pkgs = extractPackages(input);
  if (!pkgs.length) {
    status.textContent = "No packages found. Paste code with imports, a pip or npm install line, a requirements.txt or a package.json.";
    return;
  }
  button.disabled = true;
  status.textContent = `Checking ${pkgs.length} package${pkgs.length === 1 ? "" : "s"} against the live registries…`;

  const rows = await pool(pkgs, 6, async (pkg) => {
    try {
      const facts = await lookup(pkg);
      return { pkg, facts, result: assess(pkg, facts) };
    } catch (e) {
      return { pkg, facts: null, result: { verdict: "error", signals: [{ level: "info", text: `The registry didn't answer (${e.message}). Try again in a moment.` }] } };
    }
  });
  rows.sort((a, b) => VERDICT[a.result.verdict].rank - VERDICT[b.result.verdict].rank);
  out.replaceChildren(...rows.map((r) => renderRow(r.pkg, r.result, r.facts)));
  status.textContent = summarize(rows);
  button.disabled = false;
  const box = status.getBoundingClientRect();
  if (box.top > window.innerHeight - 120) {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    status.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }
}

function setup() {
  const code = $("#code");
  code.value = SAMPLES.python;
  document.querySelectorAll("[data-sample]").forEach((b) => b.addEventListener("click", () => {
    code.value = SAMPLES[b.dataset.sample];
    document.querySelectorAll("[data-sample]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    runCheck();
  }));
  $("#check").addEventListener("click", runCheck);
  code.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") runCheck();
  });
  drawField();
}

// ------------------------------------------------- 205,474 phantom names

function drawField() {
  const canvas = $("#field");
  if (!canvas) return;
  const TOTAL = 205474;
  // Shares from the study's repeat test: 43% came back in all 10 runs, 39% never came back.
  const shares = [
    { share: 0.43, color: [179, 38, 30] },
    { share: 0.18, color: [96, 112, 126] },
    { share: 0.39, color: [159, 177, 188] },
  ];
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let drawn = false;

  function paint(animated) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext("2d");
    const img = ctx.createImageData(canvas.width, canvas.height);
    const data = img.data;
    // Deterministic shuffle so the picture is the same on every visit.
    let seed = 20240614;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const colors = new Uint8Array(TOTAL);
    let i = 0;
    shares.forEach((s, k) => { const n = k === shares.length - 1 ? TOTAL - i : Math.round(TOTAL * s.share); colors.fill(k, i, i + n); i += n; });
    for (let j = TOTAL - 1; j > 0; j--) { const r = Math.floor(rand() * (j + 1)); const t = colors[j]; colors[j] = colors[r]; colors[r] = t; }
    // Each group gets its own band, in proportion to its share, with soft ragged edges.
    const bands = [];
    let start = 0;
    shares.forEach((s) => { bands.push([start, start + s.share]); start += s.share; });
    const edge = 0.012;
    const xs = new Uint16Array(TOTAL), ys = new Uint16Array(TOTAL);
    for (let j = 0; j < TOTAL; j++) {
      const [a, b] = bands[colors[j]];
      let f = a + rand() * (b - a);
      f += (rand() + rand() - 1) * edge;
      xs[j] = Math.max(0, Math.min(canvas.width - 1, Math.floor(f * canvas.width)));
      ys[j] = Math.floor(rand() * canvas.height);
    }
    const size = dpr >= 2 ? 2 : 1;
    const plot = (from, to) => {
      for (let j = from; j < to; j++) {
        const [r, g, b] = shares[colors[j]].color;
        for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) {
          const x = xs[j] + dx, y = ys[j] + dy;
          if (x >= canvas.width || y >= canvas.height) continue;
          const p = (y * canvas.width + x) * 4;
          data[p] = r; data[p + 1] = g; data[p + 2] = b; data[p + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    };
    if (!animated) { plot(0, TOTAL); return; }
    let done = 0;
    const counter = $("#field-count");
    const step = () => {
      const next = Math.min(TOTAL, done + 4500);
      plot(done, next);
      done = next;
      if (counter) counter.textContent = done.toLocaleString("en-GB");
      if (done < TOTAL) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  const io = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting) && !drawn) {
      drawn = true;
      paint(!reduce);
      io.disconnect();
    }
  }, { threshold: 0.3 });
  io.observe(canvas);
  let t;
  window.addEventListener("resize", () => { if (!drawn) return; clearTimeout(t); t = setTimeout(() => paint(false), 200); });
}

setup();
