// Phantom Deps: pure logic (no DOM, no network), so it can be tested in Node.
import { TOP_PYPI, TOP_NPM, PY_STDLIB, NODE_BUILTINS, PY_IMPORT_TO_DIST } from "./data.js";

const PY_STD = new Set(PY_STDLIB);
const NODE_STD = new Set(NODE_BUILTINS);

export const normalizePypi = (n) => n.trim().toLowerCase().replace(/[-_.]+/g, "-");

const TOP_PYPI_RANK = new Map(TOP_PYPI.map((n, i) => [normalizePypi(n), i + 1]));
const TOP_NPM_RANK = new Map(TOP_NPM.map((n, i) => [n.toLowerCase(), i + 1]));

// ---------------------------------------------------------------- parsing

const NPM_NAME = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;
const PYPI_NAME = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/;

/** "lodash/fp" -> "lodash", "@scope/pkg/sub" -> "@scope/pkg". */
export function npmRoot(spec) {
  const s = spec.trim();
  if (s.startsWith("@")) return s.split("/").slice(0, 2).join("/");
  return s.split("/")[0];
}

/** "requests[socks]>=2.0 ; python_version>'3'" -> "requests" */
export function stripPySpec(spec) {
  return spec.split(/[\s;\[<>=!~@,]/)[0].trim();
}

/** "react@18.2.0" -> "react", "@types/node@^20" -> "@types/node" */
export function stripNpmSpec(spec) {
  const s = spec.trim();
  const at = s.indexOf("@", s.startsWith("@") ? 1 : 0);
  return at > 0 ? s.slice(0, at) : s;
}

function isLocalJs(spec) {
  return /^(\.|\/|~|#|node:|bun:|https?:|data:|virtual:)/.test(spec) || spec === "";
}

/**
 * Find every package a piece of code depends on.
 * Returns [{ name, ecosystem: "pypi"|"npm", via, importedAs? }]
 */
export function extractPackages(text, hint = "auto") {
  const found = new Map();
  const add = (name, ecosystem, via, importedAs) => {
    if (!name) return;
    const key = ecosystem + ":" + (ecosystem === "pypi" ? normalizePypi(name) : name.toLowerCase());
    if (!found.has(key)) found.set(key, { name, ecosystem, via, importedAs });
  };

  // package.json
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    try {
      const pkg = JSON.parse(trimmed);
      for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
        for (const name of Object.keys(pkg[field] || {})) add(name, "npm", "package.json");
      }
      if (found.size) return [...found.values()];
    } catch { /* not JSON, carry on */ }
  }

  const lines = text.split(/\r?\n/);
  const looksLikeRequirements =
    hint === "requirements" ||
    (lines.filter((l) => l.trim() && !l.trim().startsWith("#")).length > 0 &&
      lines.every((l) => {
        const t = l.trim();
        return !t || t.startsWith("#") || t.startsWith("-") || /^[A-Za-z0-9][A-Za-z0-9._\-\[\],]*\s*([<>=!~]=?.*)?(;.*)?$/.test(t);
      }) &&
      !/\b(import|require|from|def|function|const|let)\b/.test(text));

  const cleanTok = (tok) => tok.replace(/^["'`(]+|["'`).,;:]+$/g, "");
  // Install commands can sit anywhere: a shell line, "# pip install x" in a comment,
  // "Run: npm install y" in prose, or "!pip install z" in a notebook.
  const PIP_CMD = /(?:^|[\s:`$>!%(])(?:sudo\s+)?(?:python3?\s+-m\s+)?(?:pip3?|uv\s+pip|uv|poetry|pipenv|pdm)\s+(?:install|add)\s+([^`;&|]+)/i;
  const NPM_CMD = /(?:^|[\s:`$>(])(?:npm\s+(?:install|i|add)|yarn\s+(?:global\s+)?add|pnpm\s+(?:add|install|i)|bun\s+(?:add|install|i))\s+([^`;&|]+)/i;

  for (const raw of lines) {
    const pip = raw.match(PIP_CMD);
    if (pip) {
      for (let tok of pip[1].trim().split(/\s+/)) {
        tok = cleanTok(tok);
        if (!tok || tok.startsWith("-") || tok.includes("/") || tok.endsWith(".txt") || tok === "." || tok === "#") continue;
        const n = stripPySpec(tok);
        if (PYPI_NAME.test(n)) add(n, "pypi", "pip install");
      }
      continue;
    }
    const npm = raw.match(NPM_CMD);
    if (npm) {
      for (let tok of npm[1].trim().split(/\s+/)) {
        tok = cleanTok(tok);
        if (!tok || tok.startsWith("-")) continue;
        const n = stripNpmSpec(tok);
        if (NPM_NAME.test(n)) add(n, "npm", "npm install");
      }
      continue;
    }

    const line = raw.replace(/\s+#.*$/, "");
    const t = line.trim();
    if (!t) continue;

    if (looksLikeRequirements) {
      if (t.startsWith("#") || t.startsWith("-")) continue;
      const n = stripPySpec(t);
      if (PYPI_NAME.test(n)) add(n, "pypi", "requirements");
      continue;
    }

    // JavaScript / TypeScript
    const jsPatterns = [
      /\brequire\(\s*["'`]([^"'`]+)["'`]\s*\)/g,
      /\bimport\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g,
      /\bfrom\s+["']([^"']+)["']/g,
      /^\s*import\s+["']([^"']+)["']/g,
      /^\s*export\s+[^;]*?\bfrom\s+["']([^"']+)["']/g,
    ];
    let jsHit = false;
    for (const re of jsPatterns) {
      for (const m of line.matchAll(re)) {
        jsHit = true;
        const spec = m[1];
        if (isLocalJs(spec)) continue;
        const root = npmRoot(spec);
        if (NODE_STD.has(root)) continue;
        if (NPM_NAME.test(root)) add(root, "npm", "import");
      }
    }
    if (jsHit) continue;

    // Python
    let m = t.match(/^from\s+([A-Za-z_][\w.]*)\s+import\b/);
    const mods = [];
    if (m) mods.push(m[1]);
    m = t.match(/^import\s+(.+)$/);
    if (m && !/["']/.test(m[1])) {
      for (const part of m[1].split(",")) {
        const mod = part.trim().split(/\s+as\s+/)[0].trim();
        if (/^[A-Za-z_][\w.]*$/.test(mod)) mods.push(mod);
      }
    }
    for (const mod of mods) {
      if (mod.startsWith(".")) continue;
      const top = mod.split(".")[0];
      if (PY_STD.has(top) || top === "__future__") continue;
      // Try the most specific known mapping first (e.g. google.cloud.storage).
      const parts = mod.split(".");
      let dist = null;
      for (let i = parts.length; i > 0 && !dist; i--) dist = PY_IMPORT_TO_DIST[parts.slice(0, i).join(".")] || null;
      if (top === "google" && !dist) continue; // namespace package: can't tell which one
      const name = dist || top;
      add(name, "pypi", "import", name.toLowerCase() !== top.toLowerCase() ? top : undefined);
    }
  }
  return [...found.values()];
}

// ------------------------------------------------------------- look-alikes

/** Optimal string alignment distance (Damerau-Levenshtein, adjacent swaps). */
export function editDistance(a, b, max = 3) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      rowMin = Math.min(rowMin, d[i][j]);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length][b.length];
}

const squash = (s) => s.toLowerCase().replace(/[-_.\d]/g, "").replace(/^(python|py|node|js)/, "");

/** Popularity rank (1 = most downloaded) or null. */
export function popularityRank(name, ecosystem) {
  return ecosystem === "pypi" ? TOP_PYPI_RANK.get(normalizePypi(name)) ?? null : TOP_NPM_RANK.get(name.toLowerCase()) ?? null;
}

/** If `name` is a near-miss of a popular package, return that package. */
export function lookalikeOf(name, ecosystem) {
  if (popularityRank(name, ecosystem)) return null;
  const list = ecosystem === "pypi" ? TOP_PYPI.slice(0, 1500) : TOP_NPM.slice(0, 1500);
  const norm = ecosystem === "pypi" ? normalizePypi(name) : name.toLowerCase();
  const bare = norm.replace(/^@[^/]+\//, "");
  if (bare.length < 4) return null;
  let best = null;
  for (const cand of list) {
    const c = ecosystem === "pypi" ? normalizePypi(cand) : cand.toLowerCase();
    const cb = c.replace(/^@[^/]+\//, "");
    if (cb === bare || cb.length < 4) continue;
    const limit = cb.length >= 8 ? 2 : 1;
    const dist = editDistance(bare, cb, limit);
    const squashed = squash(bare) === squash(cb) && squash(cb).length >= 4;
    if (dist <= limit || squashed) {
      const score = squashed ? 0.5 : dist;
      if (!best || score < best.score) best = { name: cand, score };
    }
  }
  return best ? best.name : null;
}

// ----------------------------------------------------------------- scoring

const DAY = 86400000;

/**
 * Turn registry facts into a verdict.
 * facts: { exists, held, firstRelease, lastRelease, releaseCount, hasSource,
 *          deprecated, yanked, weeklyDownloads }
 */
export function assess(pkg, facts, now = Date.now()) {
  const signals = [];
  const rank = popularityRank(pkg.name, pkg.ecosystem);
  const lookalike = lookalikeOf(pkg.name, pkg.ecosystem);
  const registry = pkg.ecosystem === "pypi" ? "PyPI" : "npm";

  if (!facts.exists) {
    signals.push({ level: "bad", text: `There's no package called ${pkg.name} on ${registry}. Anyone could register this name and fill it with malware.` });
    if (pkg.importedAs) signals.push({ level: "info", text: `It's imported as "${pkg.importedAs}". Check the library's docs for its real install name.` });
    else if (pkg.via === "import" && pkg.ecosystem === "pypi") signals.push({ level: "info", text: "Some libraries install under a different name than they import as. Check the docs before trusting either name." });
    if (lookalike) signals.push({ level: "info", text: `Did the AI mean ${lookalike}? That's a popular package with a very similar name.` });
    return { verdict: "phantom", signals, rank, lookalike };
  }

  if (facts.held) {
    signals.push({ level: "bad", text: pkg.ecosystem === "npm"
      ? "npm has taken over this name, usually after removing a malicious package. It holds no code."
      : "This name is registered on PyPI but has nothing to install. Don't depend on it." });
    if (lookalike) signals.push({ level: "info", text: `You probably want ${lookalike}.` });
    return { verdict: "held", signals, rank, lookalike };
  }

  if (rank) signals.push({ level: "good", text: `One of the most downloaded packages on ${registry} (rank ${rank.toLocaleString("en-GB")}).` });
  if (lookalike) signals.push({ level: "warn", text: `The name is one or two letters away from ${lookalike}, a popular package. Typos like this are a classic attack.` });

  let warns = lookalike ? 1 : 0;
  let veryNew = false;
  if (facts.firstRelease) {
    const ageDays = Math.floor((now - facts.firstRelease) / DAY);
    if (ageDays < 30) {
      veryNew = true; warns++;
      signals.push({ level: "warn", text: `First published only ${ageDays <= 1 ? "a day" : ageDays + " days"} ago. Brand-new packages with names an AI suggests deserve extra care.` });
    } else if (ageDays < 180 && !rank) {
      warns++;
      signals.push({ level: "warn", text: `First published ${Math.round(ageDays / 30)} months ago, so it has little track record.` });
    } else {
      const years = ageDays / 365;
      signals.push({ level: "good", text: `Published for ${years >= 1 ? years.toFixed(1).replace(/\.0$/, "") + " years" : Math.round(ageDays / 30) + " months"}.` });
    }
  }
  if (typeof facts.releaseCount === "number") {
    if (facts.releaseCount <= 2 && !rank) {
      warns++;
      signals.push({ level: "warn", text: `Only ${facts.releaseCount} release${facts.releaseCount === 1 ? "" : "s"} ever.` });
    } else if (facts.releaseCount > 2) {
      signals.push({ level: "good", text: `${facts.releaseCount} releases.` });
    }
  }
  if (facts.hasSource === false && !rank) {
    warns++;
    signals.push({ level: "warn", text: "No link to its source code, so you can't easily see what it does." });
  }
  if (facts.deprecated) {
    warns++;
    signals.push({ level: "warn", text: `Marked as deprecated: ${String(facts.deprecated).slice(0, 140)}` });
  }
  if (facts.yanked) {
    warns++;
    signals.push({ level: "warn", text: "Its latest release was pulled (yanked) by the maintainer." });
  }
  if (typeof facts.weeklyDownloads === "number" && !rank) {
    if (facts.weeklyDownloads < 100) {
      warns++;
      signals.push({ level: "warn", text: `Only ${facts.weeklyDownloads.toLocaleString("en-GB")} downloads last week.` });
    } else {
      signals.push({ level: "good", text: `${facts.weeklyDownloads.toLocaleString("en-GB")} downloads last week.` });
    }
  }

  let verdict = "ok";
  if (lookalike || veryNew || warns >= 2) verdict = "suspicious";
  else if (warns === 1) verdict = "check";
  return { verdict, signals, rank, lookalike };
}

// ------------------------------------------------------- registry adapters

/** Facts from a PyPI JSON API response (https://pypi.org/pypi/<name>/json). */
export function pypiFacts(json) {
  const info = json.info || {};
  const releases = json.releases || {};
  const versions = Object.keys(releases).filter((v) => (releases[v] || []).length > 0);
  const times = versions.flatMap((v) => releases[v].map((f) => Date.parse(f.upload_time_iso_8601 || f.upload_time))).filter(Number.isFinite);
  const urls = Object.values(info.project_urls || {}).concat(info.home_page || []).join(" ");
  const latestFiles = (json.urls || []);
  return {
    exists: true,
    held: versions.length === 0,
    firstRelease: times.length ? Math.min(...times) : null,
    lastRelease: times.length ? Math.max(...times) : null,
    releaseCount: versions.length,
    hasSource: /github\.com|gitlab\.com|bitbucket\.org|codeberg\.org|sr\.ht|sourceforge\.net/i.test(urls),
    yanked: latestFiles.length > 0 && latestFiles.every((f) => f.yanked),
    summary: info.summary || "",
    url: info.package_url || `https://pypi.org/project/${info.name}/`,
  };
}

/** Facts from an npm registry document (https://registry.npmjs.org/<name>). */
export function npmFacts(json) {
  const time = json.time || {};
  const versions = Object.keys(json.versions || {});
  const latest = (json["dist-tags"] || {}).latest;
  const latestDoc = (json.versions || {})[latest] || {};
  const repo = typeof json.repository === "string" ? json.repository : (json.repository || {}).url || "";
  const held = /npm\/security-holder/.test(repo) || /^security holding package$/i.test(json.description || "");
  return {
    exists: true,
    held,
    firstRelease: time.created ? Date.parse(time.created) : null,
    lastRelease: time.modified ? Date.parse(time.modified) : null,
    releaseCount: versions.length,
    hasSource: Boolean(repo),
    deprecated: latestDoc.deprecated || null,
    summary: json.description || "",
    url: `https://www.npmjs.com/package/${json.name}`,
  };
}
