/**
 * The import check behind `npm run check:probes` (CRIT-5): every export of the
 * system that a probe reaches has to still exist.
 *
 * Probes reach module code from inside the browser, two ways: an
 * `await import("/systems/air-bladder/module/x.js")` inside a page.evaluate,
 * and game.cairn's namespaces (`game.cairn.characterGenerator.generate`). Move
 * or rename one of those exports and nothing offline notices. The probe breaks
 * on the fleet, minutes into a run, as "undefined is not a function" inside a
 * page.evaluate. Later survey batches split character-generator.js, utils.js,
 * gear.js and cairn.js's migrations, so this has to exist before they start,
 * and when a split leaves something behind, the FAIL lines are the list of
 * what it has to re-export.
 *
 * How it works. Every tools/dev/*.mjs is parsed with acorn. Each `import()`
 * whose path resolves to a file under module/ is a site, and the names the
 * probe takes from it are collected: a destructure (`const { a, b: c } =
 * await import(X)`), every `ns.member` read off a namespace binding, one
 * alias of it (`const g = ns`) and a destructure of either,
 * `(await import(X)).member`, `import(X).then((m) => m.x)`, a `let` that's
 * assigned the import later (`mod = await import(X)`), an import settled
 * through `.catch(…)` or `.finally(…)`, and `"name" in ns`. A use that reads
 * no member (`if (!mod)`, `typeof mod`, `mod && …`) needs nothing. A path
 * resolves from a string, a template literal whose holes are
 * `game.system.id` or same-file string constants, a `+` of those, an
 * identifier bound to one in the same file, `new URL("…", import.meta.url)`,
 * and a page.evaluate parameter, when the call passes the constant in its
 * argument (`page.evaluate(async ({ GEN }) => import(GEN), { GEN })`, or the
 * single-argument form). Each name is checked against the exports of that
 * file, following `export { … } from` and `export *`. game.cairn reads
 * (`game.cairn`, `globalThis.game.cairn` and its `window.`/`self.` and
 * `["cairn"]` spellings, optional chains, one alias of `game`, of game.cairn
 * or of a namespace on it, destructures, defaults) are checked against the
 * object module/cairn.js assembles in `init`, its `import * as` members
 * against the files they come from.
 *
 * Nothing it can see is skipped quietly. An `import()` whose path it can't
 * resolve might be a module file nobody checks, so it fails unless the
 * caller's allowlist names it with a reason. So does every read it can't
 * follow: a computed read, a namespace or `game` passed or exported somewhere
 * whole, a name declared twice, a binding named `game`, `game` off an object
 * it doesn't know (`top.game`), and page code handed to evaluate,
 * evaluateHandle or waitForFunction as a string (written out, in a constant,
 * or built with `+`). A miss is passed only by an allowlist needle with a
 * `#`, so an entry for an unreadable site never passes a real miss. It reads
 * the code as written, so a spelling that never names `game`, an `import()`
 * or a binding holding one (`Reflect.get`, `eval`, a `new Function` body, a
 * key computed from a variable on a global, a string given to addScriptTag,
 * addInitScript or $eval) is outside it. `probeImportsSelfTest` runs on
 * every check:probes from in-memory fixtures: a planted miss for each kind of
 * name it judges (a module export, a game.cairn namespace member, a plain
 * game.cairn member) must be caught, a read it can't follow for each kind it
 * reports must be reported, and a clean fixture with one name per shape must
 * check exactly the names it lists (so a shape that stops being followed
 * shows) and flag none of them.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "acorn";

const PARSE = { ecmaVersion: "latest", sourceType: "module", locations: true };
const PARENT = Symbol("parent");
const SCOPE = Symbol("scope");
const NOT_CHILDREN = new Set(["type", "start", "end", "loc", "range"]);
const EVALUATE = new Set(["evaluate", "evaluateHandle", "waitForFunction"]);

/** Every child node of `node`. Symbol keys (PARENT, SCOPE) aren't listed by Object.keys. */
function* children(node) {
  for (const key of Object.keys(node)) {
    if (NOT_CHILDREN.has(key)) continue;
    const v = node[key];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === "string") yield c; }
    else if (v && typeof v.type === "string") yield v;
  }
}

/** The identifiers a declaration pattern binds. */
const boundIds = (p, out = []) => {
  if (!p) return out;
  if (p.type === "Identifier") out.push(p);
  else if (p.type === "ObjectPattern") for (const q of p.properties) boundIds(q.type === "RestElement" ? q.argument : q.value, out);
  else if (p.type === "ArrayPattern") for (const q of p.elements) boundIds(q, out);
  else if (p.type === "AssignmentPattern") boundIds(p.left, out);
  else if (p.type === "RestElement") boundIds(p.argument, out);
  return out;
};

const stringKey = (k) => (k.type === "Literal" && typeof k.value === "string" ? k.value : null);
/** A property's name, or null when it's computed from something that isn't a string literal. */
const keyName = (prop) => (prop.computed ? stringKey(prop.key) : prop.key.type === "Identifier" ? prop.key.name : stringKey(prop.key));
/** `obj.name` or `obj["name"]`; null for any other computed read. */
const memberName = (m) => (m.computed ? stringKey(m.property) : m.property.name ?? null);
const exportedName = (n) => (n.type === "Identifier" ? n.name : String(n.value));
/** `game`, or `globalThis.game` (`window.`, `self.`): lib.mjs's dismissChrome asks `globalThis.game?.cairn?.welcomeDue?.()`. */
const isGame = (o) => (o.type === "Identifier" && o.name === "game")
  || (o.type === "MemberExpression" && memberName(o) === "game"
    && o.object.type === "Identifier" && ["globalThis", "window", "self"].includes(o.object.name));
const isGameCairn = (n) => n.type === "MemberExpression" && memberName(n) === "cairn" && isGame(n.object);
/**
 * A use of `n` (under parent `p`) that reads no member of it: a truthiness or
 * null test, `typeof`, `void`, the left of an `&&`. `"x" in n` is a member
 * test, so callers check `x` before asking this.
 */
const testsOnly = (n, p) => (p.type === "UnaryExpression" && ["!", "typeof", "void"].includes(p.operator))
  || (p.type === "BinaryExpression" && /^[!=]==?$/.test(p.operator))
  || (p.type === "LogicalExpression" && p.operator === "&&" && p.left === n)
  || (/^(If|While|DoWhile)Statement$|^ConditionalExpression$/.test(p.type) && p.test === n);
/** `"name" in n`: the literal name it tests for, or null. */
const inTest = (n, p) => (p.type === "BinaryExpression" && p.operator === "in" && p.right === n ? stringKey(p.left) : null);
const isImportMetaUrl = (n) => n.type === "MemberExpression" && memberName(n) === "url"
  && n.object.type === "MetaProperty" && n.object.meta.name === "import";

/** Is this identifier a READ of a binding, rather than a key, a property name or a label? */
const isRef = (id, p) => {
  if (!p) return true;
  switch (p.type) {
    case "MemberExpression": return p.object === id || p.computed;
    case "Property": case "MethodDefinition": case "PropertyDefinition":
      return p.value === id || (p.computed && p.key === id);
    case "LabeledStatement": case "BreakStatement": case "ContinueStatement": case "MetaProperty":
    case "ImportSpecifier": case "ImportDefaultSpecifier": case "ImportNamespaceSpecifier":
      return false;
    // `export { gen }` reads gen; `export { gen } from "./x.js"` names x's.
    case "ExportSpecifier": return p.local === id && p[PARENT]?.source == null;
    default: return true;
  }
};

/** The names module/<rel> exports, following `export … from` and `export *`; `error` says why it couldn't be read. */
function exportsOf(rel, env) {
  if (env.exportCache.has(rel)) return env.exportCache.get(rel);
  const result = { names: new Set(), error: null };
  env.exportCache.set(rel, result);
  const src = env.readModule(rel);
  if (src == null) { result.error = "doesn't exist"; return result; }
  let ast;
  try { ast = parse(src, PARSE); } catch (e) { result.error = `doesn't parse (${e.message})`; return result; }
  for (const node of ast.body) {
    if (node.type === "ExportDefaultDeclaration") result.names.add("default");
    else if (node.type === "ExportNamedDeclaration") {
      const d = node.declaration;
      if (d?.type === "VariableDeclaration") for (const decl of d.declarations) for (const id of boundIds(decl.id)) result.names.add(id.name);
      else if (d?.id) result.names.add(d.id.name);
      for (const s of node.specifiers) result.names.add(exportedName(s.exported));
    } else if (node.type === "ExportAllDeclaration") {
      if (node.exported) { result.names.add(exportedName(node.exported)); continue; }
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), node.source.value));
      const sub = target.startsWith("../") ? { names: new Set(), error: "is outside module/" } : exportsOf(target, env);
      if (sub.error) result.error ??= `re-exports everything from ${node.source.value}, which ${sub.error}`;
      for (const n of sub.names) if (n !== "default") result.names.add(n);
    }
  }
  return result;
}

/**
 * What module/cairn.js puts on game.cairn: every member, and which of them are
 * `import * as` namespaces (member -> module file). A member assigned later
 * (`game.cairn.x = …`, anywhere in module/) counts too. Anything else that
 * builds it (a spread, a computed key, `Object.assign(game.cairn, …)`) is an
 * error, because the member list would no longer be exact.
 */
function cairnAssembly(env) {
  const src = env.readModule("cairn.js");
  if (src == null) return { error: "module/cairn.js doesn't exist" };
  let ast;
  try { ast = parse(src, PARSE); } catch (e) { return { error: `module/cairn.js doesn't parse (${e.message})` }; }
  const nsImports = new Map();
  for (const node of ast.body) {
    if (node.type !== "ImportDeclaration") continue;
    for (const s of node.specifiers) {
      if (s.type === "ImportNamespaceSpecifier") nsImports.set(s.local.name, path.posix.normalize(node.source.value));
    }
  }
  const assemblies = [];
  const find = (n) => {
    if (n.type === "AssignmentExpression" && n.operator === "=" && isGameCairn(n.left)) assemblies.push(n.right);
    for (const c of children(n)) find(c);
  };
  find(ast);
  if (assemblies.length !== 1 || assemblies[0].type !== "ObjectExpression") {
    return { error: `module/cairn.js assigns game.cairn ${assemblies.length} time(s), not once from an object literal, so its members can't be read` };
  }
  const members = new Set();
  const namespaces = new Map();
  for (const prop of assemblies[0].properties) {
    const name = prop.type === "Property" ? keyName(prop) : null;
    if (name == null) return { error: "game.cairn's object literal has a spread or a computed key, so its members can't be read" };
    members.add(name);
    if (prop.value.type === "Identifier" && nsImports.has(prop.value.name)) namespaces.set(name, nsImports.get(prop.value.name));
  }
  for (const rel of env.moduleFiles) {
    const text = env.readModule(rel) ?? "";
    if (/Object\.assign\(\s*game\.cairn\b|game\.cairn\s*\[/.test(text)) {
      return { error: `module/${rel} adds to game.cairn in a way this check can't read` };
    }
    for (const m of text.matchAll(/\bgame\.cairn\.([\w$]+)\s*=(?!=)/g)) members.add(m[1]);
  }
  return { members, namespaces };
}

/** One probe file: its import sites, the names it takes, its game.cairn reads, and what it couldn't follow. */
function scanProbe(file, src, env, out) {
  const ast = parse(src, PARSE);
  const probeUrl = pathToFileURL(path.join(env.probeDir, file)).href;
  const bindingOf = new Map(); // a declaring Identifier node -> its binding
  const refs = new Map(); // binding -> the Identifier nodes that read it
  const imports = [];
  const idents = [];
  const cairnRoots = [];
  const gameUses = []; // `game` itself, and `globalThis.game` (`window.`, `self.`)
  const otherGames = []; // `X.game` off any other X: `top.game`, a handle's `w.game`
  const pageCode = []; // the first argument of each page.evaluate / evaluateHandle / waitForFunction
  const seenIdent = new WeakSet(); // acorn shares one node between a shorthand specifier's two names
  const newScope = (parent, fn) => ({ parent, fn, vars: new Map() });
  const declare = (scope, id, binding) => { scope.vars.set(id.name, binding); bindingOf.set(id, binding); };
  const fnScope = (s) => { while (!s.fn) s = s.parent; return s; };
  const at = (n) => `${file}:${n.loc.start.line}`;
  const text = (n) => src.slice(n.start, n.end).replace(/\s+/g, " ");
  const cannot = (n, why) => out.unresolved.push({ site: at(n), file, text: text(n), why });
  let fallback = new Set(); // keys the current import's `.catch(() => ({ … }))` falls back to
  const need = (n, name, rel) => (fallback.has(name)
    ? cannot(n, `${name} is a key of this import's .catch() fallback, so a read of it can't be told from a missing export of module/${rel}`)
    : out.checks.push({ site: at(n), file, name, rel }));

  // page.evaluate(fn, arg) runs fn with arg as its one parameter, so a name in
  // that parameter is bound to the matching expression at the call.
  const argFor = (param, id, arg) => {
    if (!arg) return undefined;
    if (param === id) return arg;
    if (param.type !== "ObjectPattern" || arg.type !== "ObjectExpression") return undefined;
    const prop = param.properties.find((q) => q.type === "Property"
      && (q.value === id || (q.value.type === "AssignmentPattern" && q.value.left === id)));
    const name = prop ? keyName(prop) : null;
    const given = name == null ? null : arg.properties.find((q) => q.type === "Property" && keyName(q) === name);
    return given?.value;
  };

  const visit = (node, parent, scope) => {
    node[PARENT] = parent;
    node[SCOPE] = scope;
    let inner = scope;
    switch (node.type) {
      case "Program": inner = newScope(null, true); break;
      case "FunctionDeclaration": case "FunctionExpression": case "ArrowFunctionExpression": {
        if (node.type === "FunctionDeclaration" && node.id) declare(scope, node.id, { kind: "function" });
        inner = newScope(scope, true);
        if (node.type === "FunctionExpression" && node.id) declare(inner, node.id, { kind: "function" });
        const call = parent?.type === "CallExpression" && parent.arguments[0] === node
          && parent.callee.type === "MemberExpression" && EVALUATE.has(memberName(parent.callee)) ? parent : null;
        node.params.forEach((p, i) => {
          for (const id of boundIds(p)) declare(inner, id, { kind: "param", arg: call && i === 0 ? argFor(p, id, call.arguments[1]) : undefined });
        });
        break;
      }
      case "BlockStatement": case "ForStatement": case "ForInStatement": case "ForOfStatement":
      case "SwitchStatement": case "CatchClause": case "StaticBlock":
        inner = newScope(scope, false);
        if (node.type === "CatchClause") for (const id of boundIds(node.param)) declare(inner, id, { kind: "let" });
        break;
      case "VariableDeclaration": {
        const target = node.kind === "var" ? fnScope(scope) : scope;
        for (const d of node.declarations) for (const id of boundIds(d.id)) declare(target, id, { kind: node.kind, declarator: d, id });
        break;
      }
      case "ClassDeclaration": if (node.id) declare(scope, node.id, { kind: "class" }); break;
      case "ImportDeclaration": for (const s of node.specifiers) declare(scope, s.local, { kind: "import" }); break;
      case "ImportExpression": imports.push(node); break;
      case "Identifier": if (!seenIdent.has(node)) { seenIdent.add(node); idents.push(node); } break;
      case "MemberExpression":
        if (isGameCairn(node)) cairnRoots.push(node);
        if (isGame(node)) gameUses.push(node);
        else if (memberName(node) === "game") otherGames.push(node);
        break;
      case "CallExpression":
        // An XPath `document.evaluate("…")` is never page code.
        if (node.callee.type === "MemberExpression" && EVALUATE.has(memberName(node.callee)) && node.arguments[0]
          && !(node.callee.object.type === "Identifier" && node.callee.object.name === "document")) pageCode.push(node.arguments[0]);
        break;
      case "ObjectPattern":
        // `const { game } = window`, `const { game: G } = globalThis`: game taken off an object, not followed.
        for (const q of node.properties) if (q.type === "Property" && keyName(q) === "game") cannot(q, "game taken by a destructure this check doesn't follow");
        break;
    }
    for (const c of children(node)) visit(c, node, inner);
  };
  visit(ast, null, null);

  const lookup = (name, scope) => {
    for (let s = scope; s; s = s.parent) if (s.vars.has(name)) return s.vars.get(name);
    return null;
  };
  for (const id of idents) {
    if (bindingOf.has(id) || !isRef(id, id[PARENT])) continue;
    const b = lookup(id.name, id[SCOPE]);
    if (!b) continue;
    if (!refs.has(b)) refs.set(b, []);
    refs.get(b).push(id);
  }
  // A name `game` bound anywhere hides the global this check follows, and the
  // scope walk can't tell a page function's free `game` (always the browser's)
  // from a Node-side one of that name.
  for (const id of bindingOf.keys()) if (id.name === "game") cannot(id, "a binding named game, which hides the global game this check follows");
  // The global `game`, not a local of that name.
  for (const id of idents) {
    if (id.name === "game" && !bindingOf.has(id) && isRef(id, id[PARENT]) && !lookup("game", id[SCOPE])) gameUses.push(id);
  }
  /** A declaring id another declaration took over (`var x; var x;`, a catch parameter, a block function). */
  const takenOver = (id) => lookup(id.name, id[SCOPE]) !== bindingOf.get(id);
  /** A binding `export const …` / `export let …` declares, whose readers in other files this check doesn't follow. */
  const exportedBinding = (b) => b?.declarator?.[PARENT]?.[PARENT]?.type === "ExportNamedDeclaration";
  /** Does function `f` itself (not a function inside it) read `arguments`? An arrow has none of its own. */
  const readsArguments = (f) => idents.some((id) => {
    if (id.name !== "arguments" || !isRef(id, id[PARENT])) return false;
    let q = id[PARENT];
    while (q && !/^Function(Declaration|Expression)$/.test(q.type)) q = q[PARENT];
    return q === f;
  });

  /**
   * The string an expression always evaluates to, or null. Past a `?` or `#`
   * (a cache-busting `?v=${Date.now()}`), a part it can't evaluate is dropped:
   * moduleTarget drops everything from there anyway.
   */
  const resolve = (e, seen = new Set()) => {
    switch (e.type) {
      case "Literal": return typeof e.value === "string" ? e.value : null;
      case "TemplateLiteral": {
        let s = e.quasis[0].value.cooked;
        for (let i = 0; i < e.expressions.length; i++) {
          const v = resolve(e.expressions[i], seen);
          if (v == null) return /[?#]/.test(s) ? s : null;
          s += v + e.quasis[i + 1].value.cooked;
        }
        return s;
      }
      case "BinaryExpression": {
        if (e.operator !== "+") return null;
        const l = resolve(e.left, seen);
        const r = l == null ? null : resolve(e.right, seen);
        if (r == null) return l != null && /[?#]/.test(l) ? l : null;
        return l + r;
      }
      case "Identifier": {
        const b = lookup(e.name, e[SCOPE]);
        if (!b || seen.has(b)) return null;
        seen.add(b);
        if (b.kind === "const" && b.declarator.id === b.id && b.declarator.init) return resolve(b.declarator.init, seen);
        if (b.kind === "param" && b.arg) return resolve(b.arg, seen);
        return null;
      }
      case "ChainExpression": return resolve(e.expression, seen);
      case "MemberExpression": {
        const o = e.object;
        if (memberName(e) === "id" && o.type === "MemberExpression" && memberName(o) === "system"
          && o.object.type === "Identifier" && o.object.name === "game") return env.systemId;
        if (memberName(e) === "href" && o.type === "NewExpression") return resolve(o, seen);
        return null;
      }
      case "NewExpression": {
        if (e.callee.type !== "Identifier" || e.callee.name !== "URL" || e.arguments.length !== 2) return null;
        if (!isImportMetaUrl(e.arguments[1])) return null;
        const spec = resolve(e.arguments[0], seen);
        return spec == null ? null : new URL(spec, probeUrl).href;
      }
      default: return null;
    }
  };

  // page.evaluate("…"): code in a string, written out, held in a constant or
  // built with `+`. Only code that names game or calls import() can reach
  // module code.
  for (const a of pageCode) {
    const written = a.type === "TemplateLiteral" || typeof a.value === "string" ? text(a)
      : a.type === "TaggedTemplateExpression" ? text(a.quasi) : "";
    if (/\bgame\b|\bimport\s*\(/.test(`${written}\n${resolve(a) ?? ""}`)) cannot(a, "page code passed as a string, which this check can't read");
  }

  // `let mod = null; try { mod = await import(X); } catch …` (dev:shield reads
  // two migrations out of migrations.js that way). The write itself isn't a read, so
  // readsOf steps over it; any other write to the binding is reported.
  const sites = [];
  const assignedImport = new Map(); // the assigned Identifier node -> module file
  /** import(X), stepped out through `.catch(…)`/`.finally(…)`: they settle to the same namespace, or a fallback. */
  const settled = (imp) => {
    let node = imp;
    for (let p = node[PARENT]; p.type === "MemberExpression" && p.object === node && ["catch", "finally"].includes(memberName(p))
      && p[PARENT].type === "CallExpression" && p[PARENT].callee === p; p = node[PARENT]) node = p[PARENT];
    return node;
  };
  for (const imp of imports) {
    const spec = resolve(imp.source);
    if (spec == null) { cannot(imp.source, "an import() whose path can't be resolved, so it might be a module file nobody checks"); continue; }
    const rel = env.moduleTarget(spec, file);
    if (!rel) {
      // `./systems/…/module/x.js`, `/systems/…/./module/x.js` and an http:// form all load module code too.
      // A JSON file under module/ has no named exports to check.
      if (/(^|\/)module\//.test(spec) && !/\.json$/i.test(spec.replace(/[?#].*$/, ""))) {
        cannot(imp.source, "an import() of a path under a module/ folder that doesn't map to a module file");
      }
      continue;
    }
    const s = settled(imp);
    const node = s[PARENT].type === "AwaitExpression" ? s[PARENT] : s;
    const p = node[PARENT];
    if (p.type === "AssignmentExpression" && p.operator === "=" && p.right === node && p.left.type === "Identifier") assignedImport.set(p.left, rel);
    sites.push([imp, rel]);
  }

  /** Collect what is read off a namespace binding: members, an alias's members, destructures. */
  const readsOf = (binding, rel, depth) => {
    for (const ref of refs.get(binding) ?? []) {
      const p = ref[PARENT];
      if (assignedImport.get(ref) === rel) continue;
      if (p.type === "MemberExpression" && p.object === ref) {
        const name = memberName(p);
        if (name == null) cannot(p, "a computed read of a module namespace");
        else need(p, name, rel);
      } else if (p.type === "VariableDeclarator" && p.init === ref) takeFrom(p.id, rel, depth + 1);
      else if (inTest(ref, p) != null) need(p, inTest(ref, p), rel);
      else if (!testsOnly(ref, p)) cannot(p, "a module namespace passed or used whole, so the names it needs can't be read");
    }
  };
  /** A pattern that receives a module namespace. */
  const takeFrom = (pattern, rel, depth) => {
    if (pattern.type === "AssignmentPattern") return takeFrom(pattern.left, rel, depth);
    if (pattern.type === "Identifier") {
      if (depth > 1) cannot(pattern, "an alias of an alias of a module namespace");
      else if (exportedBinding(bindingOf.get(pattern))) cannot(pattern, "a module namespace exported from this file, so its readers elsewhere can't be followed");
      else if (takenOver(pattern)) cannot(pattern, "a module namespace bound to a name that's declared again");
      else readsOf(bindingOf.get(pattern), rel, depth);
    } else if (pattern.type === "ObjectPattern") {
      for (const q of pattern.properties) {
        const name = q.type === "Property" ? keyName(q) : null;
        if (name == null) cannot(q, "a rest element or computed key in a destructure of a module namespace");
        else need(q, name, rel);
      }
    } else cannot(pattern, "a module namespace taken by a pattern this check can't read");
  };

  const assignedDone = new Set();
  for (const [imp, rel] of sites) {
    out.sites++;
    let node = settled(imp);
    fallback = new Set();
    for (let c = imp; c !== node; c = c[PARENT][PARENT]) {
      const h = c[PARENT][PARENT].arguments[0];
      if (memberName(c[PARENT]) !== "catch" || !h || !/Function/.test(h.type)) continue;
      // The handler's concise body, or an object a `return` in it (not in a function inside it) gives.
      const objs = h.body.type === "ObjectExpression" ? [h.body] : [];
      const walk = (n) => {
        if (n.type === "ReturnStatement" && n.argument?.type === "ObjectExpression") objs.push(n.argument);
        for (const k of children(n)) if (!/Function/.test(k.type)) walk(k);
      };
      if (h.body.type === "BlockStatement") walk(h.body);
      for (const o of objs) for (const q of o.properties) if (q.type === "Property" && keyName(q) != null) fallback.add(keyName(q));
    }
    let p = node[PARENT];
    if (p.type === "MemberExpression" && p.object === node && memberName(p) === "then"
      && p[PARENT].type === "CallExpression" && p[PARENT].callee === p) {
      const fn = p[PARENT].arguments[0];
      if (fn && /Function/.test(fn.type) && readsArguments(fn)) cannot(fn, "an import().then() callback that reads `arguments`");
      else if (fn && /Function/.test(fn.type)) { if (fn.params[0]) takeFrom(fn.params[0], rel, 0); }
      else cannot(p[PARENT], "an import().then() whose callback this check can't read");
      continue;
    }
    if (p.type === "AwaitExpression") { node = p; p = p[PARENT]; }
    if (p.type === "VariableDeclarator" && p.init === node) takeFrom(p.id, rel, 0);
    else if (assignedImport.has(p.left)) {
      const binding = lookup(p.left.name, p.left[SCOPE]);
      if (!binding) cannot(p, "an import() assigned to a name this file doesn't declare");
      else if (exportedBinding(binding)) cannot(p, "a module namespace exported from this file, so its readers elsewhere can't be followed");
      else if (!assignedDone.has(binding)) { assignedDone.add(binding); readsOf(binding, rel, 0); }
      if (p[PARENT].type !== "ExpressionStatement") cannot(p, "an import() assigned inside an expression whose value goes on, so its reads can't be followed");
    } else if (p.type === "MemberExpression" && p.object === node) {
      const name = memberName(p);
      if (name == null) cannot(p, "a computed read of a module namespace");
      else need(p, name, rel);
    } else if (p.type !== "ExpressionStatement") cannot(node, "an import() whose result goes somewhere this check can't follow");
  }
  fallback = new Set();

  // When game.cairn's assembly couldn't be read, that one error is reported
  // and its reads aren't checked, rather than failing every one of them.
  // `n`, stepped out of the ChainExpression an optional read (`a?.b`) sits in,
  // and the parent beyond it: `const cg = game.cairn?.characterGenerator`.
  const unchain = (n) => { let p = n[PARENT]; while (p?.type === "ChainExpression") { n = p; p = n[PARENT]; } return [n, p]; };
  const roots = env.cairn.error ? [] : [...cairnRoots];
  const aliasReads = new Set(); // reads of `const gc = game.cairn`, followed one level deep

  /**
   * The expression around a whole use, so its report names the site: an
   * allowlist needle of `game` alone would also match every game.cairn miss.
   */
  const around = (n) => { let q = n[PARENT]; while (q[PARENT] && text(q) === text(n)) q = q[PARENT]; return q; };
  const KEYED = new Set(["defineProperty", "getOwnPropertyDescriptor", "hasOwn", "deleteProperty", "has"]);
  /**
   * `Object.defineProperty(game, "combat", …)` as a statement (core's `user`,
   * `combat` and `paused` are getters with no setter, so a stub has to go on
   * game itself), `Object.hasOwn(game, "user")`, `globalThis.game = stub;`,
   * `delete globalThis.game`: one named key that isn't cairn, or a write.
   */
  const keyedOrWritten = (w, wp) => (wp.type === "CallExpression" && wp.arguments[0] === w
      && wp.callee.type === "MemberExpression" && wp.callee.object.type === "Identifier"
      && ["Object", "Reflect"].includes(wp.callee.object.name) && KEYED.has(memberName(wp.callee))
      && wp.arguments[1] && ![null, "cairn"].includes(stringKey(wp.arguments[1]))
      && (wp.callee.object.name !== "Object" || memberName(wp.callee) !== "defineProperty" || wp[PARENT].type === "ExpressionStatement"))
    || (wp.type === "AssignmentExpression" && wp.operator === "=" && wp.left === w && wp[PARENT].type === "ExpressionStatement")
    || (wp.type === "UnaryExpression" && wp.operator === "delete");

  // `X.game` off any other X (`top.game`, a window handle's `w.game`): a
  // member read other than cairn is fine; anything else is reported.
  for (const g of otherGames) {
    const [w, wp] = unchain(g);
    const read = wp.type === "MemberExpression" && wp.object === w ? memberName(wp) : null;
    if (read === "cairn") cannot(wp, "a game.cairn read off a game this check doesn't know");
    else if (read == null && !testsOnly(w, wp)) cannot(around(w), "a game off an object this check doesn't know, used whole");
  }

  // `game` itself: a member read is fine (game.cairn is a root above), and one
  // alias of it (`const G = globalThis.game`, `const { cairn } = game`) is
  // followed. Any other use could carry game.cairn where this can't follow.
  const gameAliases = [];
  for (const g of gameUses) {
    const [w, wp] = unchain(g);
    if (g[PARENT].type === "MemberExpression" && g[PARENT].object === g) {
      if (memberName(g[PARENT]) == null) cannot(g[PARENT], "a computed read of game");
    } else if (wp.type === "VariableDeclarator" && wp.init === w) gameAliases.push(wp);
    else if (!testsOnly(w, wp) && !keyedOrWritten(w, wp)) cannot(around(w), "game used whole, so a game.cairn read behind it can't be followed");
  }
  if (!env.cairn.error) for (const d of gameAliases) {
    if (exportedBinding(bindingOf.get(boundIds(d.id)[0]))) { cannot(d.id, "game exported from this file, so its readers elsewhere can't be followed"); continue; }
    if (d.id.type === "Identifier") {
      if (takenOver(d.id)) { cannot(d.id, "game bound to a name that's declared again"); continue; }
      for (const ref of refs.get(bindingOf.get(d.id)) ?? []) {
        const p = ref[PARENT];
        const [w, wp] = unchain(ref);
        if (p.type === "MemberExpression" && p.object === ref) {
          const name = memberName(p);
          // An alias named game already makes its `.cairn` a root by name.
          if (name === "cairn" && !isGameCairn(p)) roots.push(p);
          else if (name == null) cannot(p, "a computed read of an alias of game");
        } else if (!testsOnly(w, wp) && !keyedOrWritten(w, wp)) cannot(around(w), "an alias of game used whole, so a game.cairn read behind it can't be followed");
      }
    } else if (d.id.type === "ObjectPattern") {
      for (const q of d.id.properties) {
        const name = q.type === "Property" ? keyName(q) : null;
        if (name == null) { cannot(q, "a rest element or computed key in a destructure of game"); continue; }
        if (name !== "cairn") continue;
        const v = q.value.type === "AssignmentPattern" ? q.value.left : q.value;
        if (v.type !== "Identifier") { cannot(q, "game.cairn taken by a pattern this check can't read"); continue; }
        if (takenOver(v)) { cannot(v, "game.cairn bound to a name that's declared again"); continue; }
        for (const ref of refs.get(bindingOf.get(v)) ?? []) { aliasReads.add(ref); roots.push(ref); }
      }
    } else cannot(d.id, "game taken by a pattern this check can't read");
  }

  for (let i = 0; i < roots.length; i++) {
    const gc = roots[i];
    const p = gc[PARENT];
    const member = (name, n, then) => {
      out.cairnReads++;
      const rel = env.cairn.namespaces.get(name);
      if (rel) then(rel);
      else if (!env.cairn.members.has(name)) out.misses.push({ site: at(n), file, text: `game.cairn#${name}`, what: `game.cairn.${name} — module/cairn.js puts no ${name} on game.cairn` });
      else out.cairnMembers.add(name);
    };
    const [whole, wp] = unchain(gc);
    if (p.type === "MemberExpression" && p.object === gc) {
      const name = memberName(p);
      if (name == null) { cannot(p, "a computed read of game.cairn"); continue; }
      member(name, p, (rel) => {
        const [pp, qq] = unchain(p);
        if (qq.type === "MemberExpression" && qq.object === pp) {
          const m = memberName(qq);
          if (m == null) cannot(qq, "a computed read of a game.cairn namespace");
          else need(qq, m, rel);
        } else if (qq.type === "VariableDeclarator" && qq.init === pp) takeFrom(qq.id, rel, 0);
        else if (inTest(pp, qq) != null) need(qq, inTest(pp, qq), rel);
        else if (!testsOnly(pp, qq)) cannot(p, "a game.cairn namespace passed or used whole, so the names it needs can't be read");
      });
    } else if (wp.type === "VariableDeclarator" && wp.init === whole && wp.id.type === "ObjectPattern") {
      for (const q of wp.id.properties) {
        const name = q.type === "Property" ? keyName(q) : null;
        if (name == null) { cannot(q, "a rest element or computed key in a destructure of game.cairn"); continue; }
        member(name, q, (rel) => takeFrom(q.value, rel, 0));
      }
    } else if (wp.type === "VariableDeclarator" && wp.init === whole && wp.id.type === "Identifier" && !aliasReads.has(gc)) {
      if (exportedBinding(bindingOf.get(wp.id))) cannot(wp.id, "game.cairn exported from this file, so its readers elsewhere can't be followed");
      else if (takenOver(wp.id)) cannot(wp.id, "game.cairn bound to a name that's declared again");
      else for (const ref of refs.get(bindingOf.get(wp.id)) ?? []) { aliasReads.add(ref); roots.push(ref); }
    } else if (inTest(whole, wp) != null) member(inTest(whole, wp), wp, () => {});
    else if (!testsOnly(whole, wp)) cannot(around(whole), "game.cairn used whole, so the members it needs can't be read");
  }
}

/**
 * Check every probe. `allow` is [file, needle, reason][]: an unresolved site
 * in `file` whose text includes `needle` is allowed, and so is a miss, but
 * only by a needle with a `#` (a miss's text is `<file>#<name>` or
 * `game.cairn#<name>`), so an entry written for an unreadable site never
 * passes a real miss. An entry that allows nothing is stale and reported.
 *
 * @returns {{ misses: string[], unresolved: string[], stale: string[], stats: object, checked: Set<string> }}
 */
export function checkProbeImports({ probes, readModule, moduleFiles, systemId, probeDir, moduleDir, allow = [] }) {
  const env = {
    readModule, moduleFiles, systemId, probeDir, exportCache: new Map(),
    moduleTarget(spec, file) {
      const clean = spec.replace(/[?#].*$/, "");
      const sys = /^\/systems\/([^/]+)\/module\/(.+)$/.exec(clean);
      if (sys) {
        const rel = path.posix.normalize(sys[2]);
        return sys[1] === systemId && !rel.startsWith("../") && rel.endsWith(".js") ? rel : null;
      }
      let abs = null;
      if (clean.startsWith("file:")) abs = fileURLToPath(clean);
      else if (/^\.\.?\//.test(clean)) abs = path.resolve(probeDir, path.dirname(file), clean);
      if (!abs) return null;
      const rel = path.relative(moduleDir, abs);
      return rel && !rel.startsWith("..") && !path.isAbsolute(rel) && rel.endsWith(".js") ? rel.split(path.sep).join("/") : null;
    },
  };
  const out = { sites: 0, cairnReads: 0, checks: [], unresolved: [], misses: [], cairnMembers: new Set() };
  env.cairn = cairnAssembly(env);
  const broken = env.cairn.error ? [env.cairn.error] : [];
  for (const { file, src } of probes) {
    try { scanProbe(file, src, env, out); }
    catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
      broken.push(`${file} doesn't parse (${e.message})`);
    }
  }

  const checked = new Set([...out.cairnMembers].map((m) => `game.cairn#${m}`));
  const badModule = new Set();
  for (const c of out.checks) {
    checked.add(`${c.rel}#${c.name}`);
    const ex = exportsOf(c.rel, env);
    if (ex.error && !ex.names.size) {
      if (!badModule.has(`${c.file}#${c.rel}`)) out.misses.push({ site: c.site, file: c.file, text: `${c.rel}#`, what: `imports module/${c.rel}, which ${ex.error}` });
      badModule.add(`${c.file}#${c.rel}`);
    } else if (!ex.names.has(c.name)) {
      out.misses.push({ site: c.site, file: c.file, text: `${c.rel}#${c.name}`, what: `${c.name} — module/${c.rel} doesn't export it${ex.error ? ` (and it ${ex.error})` : ""}` });
    }
  }
  for (const [rel, ex] of env.exportCache) if (ex.error && ex.names.size) broken.push(`module/${rel} ${ex.error}`);

  const used = new Set();
  let allowedSites = 0;
  const allowed = (item) => {
    const i = allow.findIndex(([file, needle]) => file === item.file && item.text.includes(needle)
      && (!("what" in item) || needle.includes("#")));
    if (i === -1) return false;
    used.add(i);
    allowedSites++;
    return true;
  };
  const misses = out.misses.filter((m) => !allowed(m)).map((m) => `${m.site}  ${m.what}`);
  const unresolved = out.unresolved.filter((u) => !allowed(u)).map((u) => `${u.site}  ${u.why}: ${u.text.slice(0, 100)}`);
  const stale = allow.filter((_, i) => !used.has(i)).map(([file, needle]) => `stale allowlist entry: ${file} "${needle}" matches nothing`);
  return {
    misses: [...broken, ...misses], unresolved, stale, checked,
    stats: { files: probes.length, sites: out.sites, names: out.checks.length, cairnReads: out.cairnReads, allowed: allowedSites },
  };
}

// ---------------------------------------------------------------------------
// Self-test: in-memory fixtures, run on every check:probes
// ---------------------------------------------------------------------------

const FIXTURE_MODULES = {
  "gen.js": [
    "export function generate() {}",
    // One name per game.cairn shape and per guard, read nowhere else in the
    // clean fixture, so a shape that stops being followed changes what it checks.
    "export function viaCairnAlias() {}",
    "export function viaCairnPick() {}",
    "export function viaChainAlias() {}",
    "export function viaChainPick() {}",
    "export function viaCairnRoot() {}",
    "export function inChecked() {}",
    "export function viaCatch() {}",
    "export function viaWindow() {}",
    "export function viaSelf() {}",
    "export function viaChainRoot() {}",
    "export function viaComputedGame() {}", "export function viaComputedGlobal() {}", "export function viaGameSpread() {}", "export function viaGameAlias() {}",
    "export function viaDefault() {}", "export function viaParenChain() {}", "export function viaAliasSpread() {}", "export function viaAliasNs() {}",
    "export function viaCacheBust() {}", "export function viaCacheConcat() {}", "export function viaChainGame() {}", "export function viaCairnDefault() {}",
    "export async function createNpc() {}",
    "export function* walkAll() {}",
    "export const A = 1, B = 2;",
    "export const { C, D: E } = globalThis.fixture;",
    "export class K {}",
    "let x, y;",
    "export { x, y as z };",
    "export { r1, r2 as r3 } from \"./re.js\";",
    "export * from \"./star.js\";",
    "export * as nsx from \"./star.js\";",
    "export default function () {}",
  ],
  "re.js": ["export const r1 = 1, r2 = 2;"],
  "star.js": ["export function starred() {}", "export default 1;"],
  "sub/deep.js": ["export * from \"../star.js\";", "export function deep() {}"],
  "mon.js": [
    "export function generateMonster() {}", "export function lateBound() {}", "export function inLate() {}",
    "export function viaCairnSpread() {}", "export const CATS = [];",
    "export function viaChainSpread() {}", "export function viaLetCatch() {}",
  ],
  "macros.js": ["export function rollItemMacro() {}", "game.cairn.extra = 1;"],
  "cairn.js": [
    "import * as characterGenerator from \"./gen.js\";",
    "import * as monsterGenerator from \"./mon.js\";",
    "import { rollItemMacro } from \"./macros.js\";",
    "class CairnItem {}",
    "const welcomeDue = () => false;",
    "Hooks.once(\"init\", () => {",
    "  game.cairn = { CairnItem, characterGenerator: characterGenerator, monsterGenerator, rollItemMacro, welcomeDue, probed: 1, aliasIn: 1 };",
    "});",
  ],
};

/** Every shape the check reads, all of them clean. */
const CLEAN_PROBE = [
  "const NS = \"air-bladder\";",
  "const GEN = \"/systems/air-bladder/module/gen.js\";",
  "const SYS = `/systems/${NS}/module`;",
  "await page.evaluate(async () => {",
  "  const { generate, createNpc: made } = await import(\"/systems/air-bladder/module/gen.js\");",
  "  const gen = await import(`/systems/${game.system.id}/module/gen.js`);",
  "  gen.A; gen.B?.(); typeof gen.walkAll;",
  "  const g = gen; g.C;",
  "  const { E, z } = gen;",
  "  const { K } = g;",
  "  (await import(\"/systems/air-bladder/module/gen.js\")).r1;",
  "  import(\"/systems/air-bladder/module/gen.js\").then((m) => m.r3);",
  "  import(\"/systems/air-bladder/module/gen.js\").then(({ starred }) => starred);",
  "  const ns = game.system.id;",
  "  const { deep, starred: s2 } = await import(`/systems/${ns}/module/sub/deep.js`);",
  "  const sys = \"/systems/air-bladder/module\";",
  "  const q = await import(`${sys}/gen.js`); q.default; q.nsx; q[\"x\"];",
  "  await import(\"/systems/air-bladder/module/re.js\");",
  "  const cg = game.cairn.characterGenerator; cg.viaCairnAlias();",
  "  game.cairn.characterGenerator.createNpc();",
  "  game.cairn?.monsterGenerator?.generateMonster();",
  "  const { viaCairnPick } = game.cairn.characterGenerator;",
  "  const cq = game.cairn?.characterGenerator; cq.viaChainAlias;",
  "  const { viaChainPick } = game.cairn?.characterGenerator;",
  "  const gcx = game.cairn; gcx.characterGenerator.viaCairnRoot;",
  "  if (\"inChecked\" in game.cairn.characterGenerator && \"probed\" in game.cairn && !!game.cairn?.monsterGenerator) {}",
  "  const { monsterGenerator: mg, rollItemMacro } = game.cairn; mg.viaCairnSpread;",
  "  game.cairn.CairnItem; game.cairn.extra;",
  "  globalThis.game?.cairn?.monsterGenerator?.CATS; globalThis.game?.cairn?.welcomeDue?.();",
  "  await page.waitForFunction(() => game.ready && !!game.cairn);",
  "  window.game.cairn.characterGenerator.viaWindow; self.game?.cairn?.characterGenerator?.viaSelf;",
  "  if (!game?.cairn || !(\"probed\" in game?.cairn)) {} const gco = game?.cairn; gco.characterGenerator.viaChainRoot;",
  "  const { monsterGenerator: mgo } = game?.cairn; mgo.viaChainSpread;",
  "  game[\"cairn\"].characterGenerator.viaComputedGame; globalThis[\"game\"].cairn.characterGenerator.viaComputedGlobal; const { cairn: gcz } = game; gcz.characterGenerator.viaGameSpread; const GG = globalThis.game; GG.cairn.characterGenerator.viaGameAlias;",
  "  const { characterGenerator: cgd = {} } = game.cairn; cgd.viaDefault; (game.cairn?.characterGenerator).viaParenChain;",
  "  const gcy = game.cairn; const { characterGenerator: cgy } = gcy; cgy.viaAliasSpread; const cgw = gcy.characterGenerator; cgw.viaAliasNs; if (\"aliasIn\" in gcy) {}",
  "  if (typeof game === \"undefined\" || !globalThis.game?.ready) {} const { settings: st } = game; const G2 = window.game; G2.ready; if (!G2) {}",
  "  Object.defineProperty(game, \"combat\", { get: () => null, configurable: true }); delete game.combat; const pd = Object.getOwnPropertyDescriptor(globalThis.game, \"paused\"); if (Object.hasOwn(game, \"user\")) {} Object.defineProperty(G2, \"user\", {});",
  "  const G3 = self?.game; G3.cairn.characterGenerator.viaChainGame; if (!window?.game) {} const { cairn: gce = {} } = game; gce.characterGenerator.viaCairnDefault;",
  "  document.evaluate(\"//div\", document); document.evaluate(\"//body[contains(@class,'game')]\", document); page.evaluate(\"1 + 1\");",
  "  const qb = await import(`/systems/air-bladder/module/gen.js?t=${Date.now()}`); qb.viaCacheBust; const qc = await import(\"/systems/air-bladder/module/gen.js?v=\" + Date.now()); qc.viaCacheConcat;",
  "  let late = null;",
  "  try { late = await import(\"/systems/air-bladder/module/mon.js\"); } catch { /* reported */ }",
  "  if (!late || !(\"inLate\" in late) || typeof late !== \"object\") return;",
  "  if (typeof late?.lateBound !== \"function\") return;",
  "  if (late === null || late !== undefined) {} late && 1; void late; late ? 1 : 0; while (late) break; do { break; } while (late);",
  "  let lc = null; lc = await import(\"/systems/air-bladder/module/mon.js\").catch(() => null); lc?.viaLetCatch;",
  "  const viaC = await import(\"/systems/air-bladder/module/gen.js\").catch(() => null); if (viaC) viaC.viaCatch;",
  "  await import(\"/systems/air-bladder/module/re.js\").finally(() => {});",
  "});",
  "await page.evaluate(async ({ GEN, NS }) => { const { generate } = await import(GEN); }, { GEN, NS });",
  "await page.evaluate(async ({ MOD }) => { const m = await import(MOD); m.createNpc; }, { MOD: GEN });",
  "await page.evaluate(async (GEN) => { const m = await import(GEN); m.A; }, GEN);",
  "await page.evaluate(async () => { const m = await import(SYS + \"/gen.js\"); m.B; });",
  "const { starred } = await import(new URL(\"../../module/star.js\", import.meta.url).href);",
  "const fsMod = await import(\"node:fs\"); fsMod.readFileSync;",
  "const man = await import(new URL(\"../../module/manifest.json\", import.meta.url).href, { with: { type: \"json\" } }); man.default;",
  "globalThis.game = { settings: { get: () => false } }; delete globalThis.game;",
];
const CLEAN_CHECKS = [
  "game.cairn#CairnItem", "game.cairn#aliasIn", "game.cairn#extra", "game.cairn#probed", "game.cairn#rollItemMacro", "game.cairn#welcomeDue",
  "gen.js#A", "gen.js#B", "gen.js#C", "gen.js#E", "gen.js#K", "gen.js#createNpc", "gen.js#default",
  "gen.js#generate", "gen.js#inChecked", "gen.js#nsx", "gen.js#r1", "gen.js#r3", "gen.js#starred",
  "gen.js#viaAliasNs", "gen.js#viaAliasSpread", "gen.js#viaCacheBust", "gen.js#viaCacheConcat", "gen.js#viaCairnAlias", "gen.js#viaCairnDefault", "gen.js#viaCairnPick", "gen.js#viaCairnRoot", "gen.js#viaCatch", "gen.js#viaChainAlias", "gen.js#viaChainGame",
  "gen.js#viaChainPick", "gen.js#viaChainRoot", "gen.js#viaComputedGame", "gen.js#viaComputedGlobal", "gen.js#viaDefault", "gen.js#viaGameAlias", "gen.js#viaGameSpread", "gen.js#viaParenChain", "gen.js#viaSelf", "gen.js#viaWindow", "gen.js#walkAll", "gen.js#x", "gen.js#z",
  "mon.js#CATS", "mon.js#generateMonster", "mon.js#inLate", "mon.js#lateBound", "mon.js#viaCairnSpread", "mon.js#viaChainSpread", "mon.js#viaLetCatch",
  "star.js#starred", "sub/deep.js#deep", "sub/deep.js#starred",
];

/**
 * Planted misses, each with the name the check has to report. Every module
 * export is judged by one loop over what was collected, so it's the clean
 * fixture's one-name-per-shape list that proves each shape is followed; these
 * prove each kind of name is judged.
 */
const PLANTED = [
  ["a missing destructured name", "nope1", [
    "await page.evaluate(async () => {",
    "  const { generate, nope1 } = await import(\"/systems/air-bladder/module/gen.js\");",
    "});",
  ]],
  ["a missing namespace member", "nope2", [
    "await page.evaluate(async () => {",
    "  const gen = await import(\"/systems/air-bladder/module/gen.js\");",
    "  gen.generate(); gen.nope2();",
    "});",
  ]],
  ["a missing game.cairn.characterGenerator member", "nope3", [
    "await page.evaluate(() => game.cairn.characterGenerator.nope3());",
  ]],
  ["a missing name behind a const path passed in page.evaluate's argument", "nope4", [
    "const GEN = \"/systems/air-bladder/module/gen.js\";",
    "await page.evaluate(async ({ GEN }) => { const { nope4 } = await import(GEN); }, { GEN });",
  ]],
  ["a missing name read through globalThis.game.cairn", "nope5", [
    "await page.evaluate(() => globalThis.game?.cairn?.characterGenerator?.nope5());",
  ]],
  ["a missing plain game.cairn member", "nope6", [
    "await page.evaluate(() => game.cairn.nope6);",
  ]],
  ["a missing name behind an optional-chained game.cairn alias", "nope7", [
    "await page.evaluate(() => { const cq = game.cairn?.characterGenerator; cq.nope7(); });",
  ]],
  ["a missing name after import().catch()", "nope8", [
    "await page.evaluate(async () => { const m = await import(\"/systems/air-bladder/module/gen.js\").catch(() => null); m?.nope8; });",
  ]],
  ["a missing name read after a guard (the clean fixture pins the guard itself)", "nope9", [
    "await page.evaluate(async () => { const m = await import(\"/systems/air-bladder/module/gen.js\"); if (!m) return; m.nope9; });",
  ]],
  ["a missing name in an `in` test", "nope10", [
    "await page.evaluate(async () => { const m = await import(\"/systems/air-bladder/module/gen.js\"); return \"nope10\" in m; });",
  ]],
  ["a missing name behind an alias of game.cairn", "nope11", [
    "await page.evaluate(() => { const gc = game.cairn; gc.characterGenerator.nope11(); });",
  ]],
];

/** Reads it can't follow: each has to be reported, never passed quietly. */
const GEN_IMPORT = "await import(\"/systems/air-bladder/module/gen.js\")";
const OPAQUE = [
  `const m = ${GEN_IMPORT}; m[k];`, `const m = ${GEN_IMPORT}; f(m);`, `const m = ${GEN_IMPORT}; k in m;`,
  `const m = ${GEN_IMPORT}; const n = m; const o = n; o.A;`, `const { A, ...rest } = ${GEN_IMPORT};`, `f(${GEN_IMPORT});`,
  "game.cairn[k];", "f(game.cairn);", "game.cairn.characterGenerator[k];", "f(game.cairn.characterGenerator);",
  "const { ...all } = game.cairn;", "const gc = game.cairn; const gd = gc; gd.CairnItem;",
  `const [A] = ${GEN_IMPORT};`, "import(\"/systems/air-bladder/module/gen.js\").then(handler);",
  `undeclared = ${GEN_IMPORT}; undeclared.A;`, `(${GEN_IMPORT})[k];`,
  `const m = ${GEN_IMPORT}; const n = m || {}; n.A;`, `const m = ${GEN_IMPORT}; const n = ok && m; n.A;`,
  "const m = await import(\"/systems/air-bladder/module/gen.js\").catch((e) => ({ A: e })); m.A;",
  // Where a guard stops: a namespace on the right of && / || / ??, or in a branch of ?:, goes on.
  `const m = ${GEN_IMPORT}; const y = m && m; y.A;`, `const m = ${GEN_IMPORT}; const y = m ?? null; y.A;`,
  `const m = ${GEN_IMPORT}; const y = c ? m : null; y.A;`, `const m = ${GEN_IMPORT}; const y = m ? null : m; y.A;`,
  "const y = game.cairn ?? null;", "const y = c ? game.cairn.characterGenerator : null;",
  // An import() assigned inside an expression whose value goes on.
  `let m; const a = (m = ${GEN_IMPORT}); a.A;`, `let m; f(m = ${GEN_IMPORT}.catch(() => null));`,
  // A name declared again, so its reads go to another binding.
  `var m = ${GEN_IMPORT}; var m; m.A;`, "var gc = game.cairn; var gc; gc.CairnItem;",
  "var G = game; var G; G.cairn.CairnItem;", "var { cairn: gq } = game; var gq; gq.CairnItem;",
  "import(\"/systems/air-bladder/module/gen.js\").then(function () { return arguments[0].A; });",
  // game itself, reached some way other than a member read or one alias.
  "f(game);", "game[k];", "const g = game; f(g);", "const g = game; g[k];", "window.top.game.cairn.CairnItem;",
  "const { ...all } = game;", "const { cairn: { characterGenerator } } = game;", "const [g] = game;",
  // Module code reached where this file's readers can't be followed, or by a path or a string it can't map.
  "export const G = game;", `export const gx = ${GEN_IMPORT};`, `const m = ${GEN_IMPORT}; export { m };`,
  `export let lm; lm = ${GEN_IMPORT};`, "export const gy = game.cairn;",
  "const m = await import(\"/systems/air-bladder/./module/gen.js\"); m.A;",
  "const m = await import(\"http://localhost:30000/systems/air-bladder/module/gen.js\"); m.A;",
  "const m = await import(\"./systems/air-bladder/module/gen.js\"); m.A;",
  "await page.evaluate(\"game.cairn.CairnItem\");", "await page.evaluate(`game.cairn.${k}`);",
  "await page.waitForFunction(\"game.ready\");", "await page.evaluateHandle(\"game\");",
  "await page.evaluate(\"import('/systems/air-bladder/module/gen.js')\");",
  "const CODE = \"game.cairn.CairnItem\"; await page.evaluate(CODE);", "await page.evaluate(String.raw`game.cairn.CairnItem`);",
  "const CODE = \"game.cairn.CairnItem\"; await page.evaluate(`${CODE}`);",
  // A key that could be cairn, a write whose value goes on, a stub's return (game itself).
  "Object.getOwnPropertyDescriptor(game, \"cairn\").value.CairnItem;", "Object.defineProperty(game, k, {});",
  "Object.defineProperty(game, \"combat\", {}).cairn.CairnItem;", "const g = game; f(Object.defineProperty(g, \"user\", {}));",
  "const G = (globalThis.game = stub);",
  // A binding named game, and game off an object this check doesn't know.
  "let game; await page.evaluate(() => f(game));", "const { cairn } = top.game;", "f(top.game);", "const { game: G } = window;",
  // A .catch() fallback returned from a block body; a path with a hole before its query.
  "const m = await import(\"/systems/air-bladder/module/gen.js\").catch((e) => { return { A: e }; }); m.A;",
  "const m = await import(\"/systems/air-bladder/module/gen.js\").catch(function (e) { if (e) return { A: e }; }); m.A;",
  "const m = await import(`/systems/${k}/module/gen.js?t=${k}`); m.A;", "const m = await import(\"/systems/air-bladder/\" + k); m.A;",
];

/** @returns {string[]} what the self-test caught the check getting wrong; empty when it's right. */
export function probeImportsSelfTest() {
  const root = path.resolve("/__probe-imports-self-test__");
  const modules = Object.fromEntries(Object.entries(FIXTURE_MODULES).map(([k, v]) => [k, v.join("\n")]));
  const run = (src, allow) => checkProbeImports({
    probes: [{ file: "e2e-fixture.mjs", src }],
    readModule: (rel) => modules[rel] ?? null,
    moduleFiles: Object.keys(modules),
    systemId: "air-bladder",
    probeDir: path.join(root, "tools", "dev"),
    moduleDir: path.join(root, "module"),
    allow,
  });
  const problems = [];
  const clean = run(CLEAN_PROBE.join("\n"));
  for (const line of [...clean.misses, ...clean.unresolved]) problems.push(`the clean fixture flagged ${line}`);
  const got = [...clean.checked].sort();
  if (got.join() !== CLEAN_CHECKS.join()) {
    problems.push(`the clean fixture checked ${got.join(", ")}, not ${CLEAN_CHECKS.join(", ")}`);
  }
  for (const [what, name, lines] of PLANTED) {
    const r = run(lines.join("\n"));
    if (!r.misses.some((m) => new RegExp(`[ .]${name} — `).test(m))) problems.push(`${what} (${name}) wasn't caught`);
  }
  for (const line of OPAQUE) if (!run(line).unresolved.length) problems.push(`${line} was passed quietly`);
  // An import() the check can't resolve is reported, never skipped, and the allowlist is what passes it.
  const opaque = "await page.evaluate(async (p) => { const m = await import(p); m.x; }, pathFromSomewhere());";
  if (!run(opaque).unresolved.length) problems.push("an import() with a path it can't resolve was skipped quietly");
  const passed = run(opaque, [["e2e-fixture.mjs", "p", "fixture"], ["e2e-fixture.mjs", "never-there", "fixture"]]);
  if (passed.unresolved.length || passed.stale.length !== 1) problems.push("the allowlist didn't pass its entry, or didn't report the stale one");
  // An entry for an unreadable site passes that site and never a game.cairn
  // miss beside it, and a whole use is reported with a needle of its own.
  for (const needle of ["f(game)", "game"]) {
    const r = run("f(game); game.cairn.nope6;", [["e2e-fixture.mjs", needle, "fixture"]]);
    if (needle === "f(game)" && r.unresolved.length) problems.push("an allowlist entry naming a whole use of game didn't pass it");
    if (!r.misses.some((m) => /[ .]nope6 — /.test(m))) problems.push(`an allowlist entry "${needle}" for a whole use of game passed a game.cairn miss too`);
  }
  return problems;
}
