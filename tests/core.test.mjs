import { test } from "node:test";
import assert from "node:assert/strict";
import { extractPackages, lookalikeOf, assess, pypiFacts, npmFacts, editDistance, normalizePypi } from "../core.js";

const names = (pkgs) => pkgs.map((p) => `${p.ecosystem}:${p.name}`).sort();

test("python imports skip the standard library and map import names", () => {
  const code = `
import os, sys, json
import numpy as np
from sklearn.model_selection import train_test_split
from PIL import Image
import cv2
from . import local
from flask_jwt_guard import protect
from google.cloud import storage
import google.cloud.storage
`;
  assert.deepEqual(names(extractPackages(code)), [
    "pypi:flask_jwt_guard", "pypi:google-cloud-storage", "pypi:numpy", "pypi:opencv-python", "pypi:pillow", "pypi:scikit-learn",
  ]);
  const cv = extractPackages(code).find((p) => p.name === "opencv-python");
  assert.equal(cv.importedAs, "cv2");
});

test("pip install lines, with versions, extras and flags", () => {
  const pkgs = extractPackages("!pip install -q requests[socks]==2.31 'pandas>=2' -U --upgrade git+https://x/y.git\npython -m pip install fastapi-ratelimiter-pro");
  assert.deepEqual(names(pkgs), ["pypi:fastapi-ratelimiter-pro", "pypi:pandas", "pypi:requests"]);
});

test("install commands inside comments and prose", () => {
  const py = extractPackages("# pip install requests python-dateutils.\nimport requests");
  assert.deepEqual(names(py), ["pypi:python-dateutils", "pypi:requests"]);
  const js = extractPackages("// Run: npm install express lodahs\nimport express from 'express'");
  assert.deepEqual(names(js), ["npm:express", "npm:lodahs"]);
  const md = extractPackages("First run `pip install fastapi uvicorn` and then start the server.");
  assert.deepEqual(names(md), ["pypi:fastapi", "pypi:uvicorn"]);
});

test("requirements.txt", () => {
  const pkgs = extractPackages("# deps\nDjango>=4.2\nrequests==2.31.0 ; python_version > '3.8'\n-r other.txt\npdf-table-scraper\n");
  assert.deepEqual(names(pkgs), ["pypi:Django", "pypi:pdf-table-scraper", "pypi:requests"]);
});

test("javascript imports, requires, subpaths, scopes and builtins", () => {
  const code = `
import express from "express";
import { z } from 'zod';
import fp from "lodash/fp";
import "./styles.css";
const fs = require("fs");
const path = require('node:path');
const guard = require("express-session-guard");
import type { Foo } from "@acme/types/sub";
const lazy = await import("chalk-colors-pro");
export { x } from "react-form-validatorx";
`;
  assert.deepEqual(names(extractPackages(code)), [
    "npm:@acme/types", "npm:chalk-colors-pro", "npm:express", "npm:express-session-guard", "npm:lodash", "npm:react-form-validatorx", "npm:zod",
  ]);
});

test("npm / yarn / pnpm install lines", () => {
  const pkgs = extractPackages("npm i -D typescript@5 @types/node\nyarn add axios\npnpm add left-pad");
  assert.deepEqual(names(pkgs), ["npm:@types/node", "npm:axios", "npm:left-pad", "npm:typescript"]);
});

test("package.json", () => {
  const pkgs = extractPackages(JSON.stringify({ name: "x", dependencies: { react: "^18" }, devDependencies: { vite: "^5" } }));
  assert.deepEqual(names(pkgs), ["npm:react", "npm:vite"]);
});

test("look-alikes of popular packages", () => {
  assert.equal(lookalikeOf("reqeusts", "pypi"), "requests");
  assert.equal(lookalikeOf("python-dateutils", "pypi"), "python-dateutil");
  assert.equal(lookalikeOf("lodahs", "npm"), "lodash");
  assert.equal(lookalikeOf("requests", "pypi"), null);
  assert.equal(lookalikeOf("flask-jwt-guard", "pypi"), null);
  assert.equal(editDistance("abcd", "abdc"), 1);
  assert.equal(normalizePypi("Typing_Extensions"), "typing-extensions");
});

test("verdicts", () => {
  const now = Date.parse("2026-12-25");
  const phantom = assess({ name: "flask-jwt-guard", ecosystem: "pypi", via: "import" }, { exists: false }, now);
  assert.equal(phantom.verdict, "phantom");

  const popular = assess({ name: "requests", ecosystem: "pypi" },
    { exists: true, firstRelease: Date.parse("2011-02-14"), releaseCount: 150, hasSource: true }, now);
  assert.equal(popular.verdict, "ok");

  const fresh = assess({ name: "some-new-thing", ecosystem: "pypi" },
    { exists: true, firstRelease: now - 3 * 86400000, releaseCount: 1, hasSource: false }, now);
  assert.equal(fresh.verdict, "suspicious");

  const oneFlag = assess({ name: "some-old-thing", ecosystem: "npm" },
    { exists: true, firstRelease: Date.parse("2018-01-01"), releaseCount: 12, hasSource: false }, now);
  assert.equal(oneFlag.verdict, "check");

  const held = assess({ name: "lodahs", ecosystem: "npm" }, { exists: true, held: true }, now);
  assert.equal(held.verdict, "held");
});

test("registry adapters", () => {
  const p = pypiFacts({
    info: { name: "demo", project_urls: { Source: "https://github.com/a/b" } },
    releases: { "1.0": [{ upload_time_iso_8601: "2020-01-01T00:00:00Z" }], "2.0": [{ upload_time_iso_8601: "2021-01-01T00:00:00Z" }], "3.0": [] },
    urls: [{ yanked: false }],
  });
  assert.equal(p.releaseCount, 2);
  assert.equal(p.hasSource, true);
  assert.equal(p.firstRelease, Date.parse("2020-01-01T00:00:00Z"));

  const n = npmFacts({ name: "lodahs", description: "security holding package", repository: { url: "git+https://github.com/npm/security-holder.git" }, versions: { "0.0.1-security": {} }, time: { created: "2019-11-25" }, "dist-tags": { latest: "0.0.1-security" } });
  assert.equal(n.held, true);
});
