# Phantom Deps

**Catch the packages your AI made up, before you install them.**

### [Try it live: tharungunapati.github.io/phantom-deps](https://tharungunapati.github.io/phantom-deps/)

AI coding assistants regularly recommend software packages that don't exist. Attackers can register those names on PyPI or npm, fill them with malware, and wait for the next developer to copy the AI's install command. This attack is called **slopsquatting**.

Phantom Deps lets you paste code an AI wrote for you and checks every dependency live against PyPI and npm. [Watch the 50-second demo](assets/phantom-deps-demo.mp4).

![Phantom Deps flagging two made-up npm packages and a name npm has put on hold](assets/results.png)

## What it checks

| Verdict | Meaning |
| --- | --- |
| **Doesn't exist** | No package with that name. The AI made it up. Don't install it. |
| **Name on hold** | npm has taken over the name, usually after removing malware. It holds no code. |
| **Look closer** | A look-alike of a popular package, published in the last 30 days, or several warning signs together. |
| **Check first** | One warning sign, such as very few releases, no link to source code or a deprecation notice. |
| **Looks fine** | Exists and has a track record. That means it passed these checks, not that it's safe. |

It understands Python and JavaScript/TypeScript imports, `pip install` / `npm install` / `yarn add` / `pnpm add` lines (also inside comments and prose), `requirements.txt` and `package.json`. It maps Python import names to their install names (`cv2` → `opencv-python`, `sklearn` → `scikit-learn`, `PIL` → `pillow`) and skips the standard library and Node built-ins.

**Privacy:** your code never leaves your browser. Only package names are sent, straight to `pypi.org` and `registry.npmjs.org`.

## Why this matters

The numbers come from the research the tool is built on:

- 16 code-writing models wrote 576,000 programs. **19.7%** of the 2.23 million packages they used didn't exist: **205,474** different made-up names. ([Spracklen et al., USENIX Security 2025](https://arxiv.org/abs/2406.10279))
- When the same prompts were repeated ten times, **43%** of made-up names came back every time, so attackers can predict them. (same study)
- Only **13.4%** were one or two letters off a real package, so typo checkers miss most of them. (same study)
- 2026 frontier models still invent packages **4.62–6.10%** of the time. 127 made-up names came from all five models tested, and 53 were still free to register. ([Socket, July 2026](https://socket.dev/blog/slopsquatting-targets-across-frontier-llms))

![205,474 dots, one per made-up package name](assets/field.png)

### What fixes it

The study found that giving models a list of real packages, letting them check their own answers, and retraining them all reduce made-up packages, but none removes them, and retraining cut code quality roughly in half for one model. So the practical defence is on the developer's side: treat every AI-suggested dependency as unverified until you've checked its name, publisher and history. Checking that a name exists isn't enough, because an attacker may already have registered it. That's why Phantom Deps also looks at age, releases, source links and look-alike names.

## Run it yourself

It's a static site with no build step and no dependencies.

```bash
git clone https://github.com/TharunGunapati/phantom-deps
cd phantom-deps
python3 -m http.server 8000   # then open http://localhost:8000
node --test tests/*.test.mjs   # run the tests (Node 20+)
```

| File | What it does |
| --- | --- |
| `core.js` | Finding packages in code, look-alike detection and verdicts. No DOM, no network, fully tested. |
| `app.js` | Registry lookups and the page. |
| `data.js` | Top 3,000 PyPI and 2,000 npm package names, the Python standard library list and import-name mappings. |

## Limits

- A clean result is not a security review. A long-established package can still be compromised.
- Python import names that differ from their install names are only mapped for common libraries. An unmapped one may show as "Doesn't exist" with a note to check the docs.
- Registries can rate-limit very large checks.

## Licence

MIT. Popular-package data from [hugovk/top-pypi-packages](https://github.com/hugovk/top-pypi-packages) and the npm registry.

Made by [Tharun Kumar Gunapati](https://github.com/TharunGunapati). Also see [Leash](https://github.com/TharunGunapati/leash), which keeps AI coding agents inside the files you allow.
