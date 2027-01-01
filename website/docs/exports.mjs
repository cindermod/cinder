// Every name that Cinder's modules export, read from the code itself with TypeScript's parser.
//   node docs/exports.mjs [folder of the modules]  ->  {"@api/Badges": ["BadgePosition", ...], ...}
// An export this file doesn't understand is an error. Otherwise it would be missing on /docs and nobody would notice.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { FOR_PLUGINS } from '../../runtime/tools/core_facts.mjs';

export const modules = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../runtime/js');

function names(binding) {
  if (ts.isIdentifier(binding)) return [binding.text];
  return binding.elements.flatMap((one) => (ts.isOmittedExpression(one) ? [] : names(one.name)));
}

// namesOf(module): what another module exports, for `export * from`.
export function exportsOf(code, file = 'module.js', namesOf) {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const unknown = (node, what) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    throw new Error(`${file}:${line + 1}: ${what}`);
  };
  const found = [];
  for (const node of source.statements) {
    if (ts.isExportAssignment(node)) found.push('default');
    else if (ts.isExportDeclaration(node)) {
      if (!node.exportClause) {
        if (!namesOf) unknown(node, 'export * can’t be listed');
        found.push(...namesOf(node.moduleSpecifier.text).filter((name) => name !== 'default'));
      } else found.push(...(ts.isNamedExports(node.exportClause) ? node.exportClause.elements.map((one) => one.name.text) : [node.exportClause.name.text]));
    } else if (ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((one) => one.kind === ts.SyntaxKind.ExportKeyword)) {
      const isDefault = ts.getModifiers(node).some((one) => one.kind === ts.SyntaxKind.DefaultKeyword);
      if (isDefault) found.push('default');
      else if (ts.isVariableStatement(node)) found.push(...node.declarationList.declarations.flatMap((one) => names(one.name)));
      else if (node.name) found.push(node.name.text);
      else unknown(node, 'unknown kind of export');
    }
  }
  const twice = found.find((name, i) => found.indexOf(name) !== i);
  if (twice) throw new Error(`${file}: exports ${twice} twice`);
  return found.sort();
}

export function allExports(root = modules) {
  const all = {};
  const namesOf = (module) => exportsOf(readFileSync(path.join(root, `${module}.js`), 'utf8'), `${module}.js`, namesOf);
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
    const file = path.relative(root, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/');
    if (file === 'cinder.js') continue; // the core itself, which runs before any module
    all[file.slice(0, -3)] = namesOf(file.slice(0, -3));
  }
  // The user's own plugins get more under some names, and the docs are for them.
  for (const [module, more] of Object.entries(FOR_PLUGINS)) if (all[more]) all[module] = all[more];
  return Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1)));
}

// What an exported thing takes or has, as far as its source says it: { params: "channelId, message" } or { has: ["getUser(id)", ...] }.
export function shapes(code, file = 'module.js') {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const params = (fn) => fn.parameters.map((one) => one.getText(source).replace(/\s+/g, ' ')).join(', ');
  const found = {};
  const from = {}; // name -> [module, its name there]
  function look(name, node) {
    if (node && ts.isCallExpression(node) && node.expression.getText(source) === 'Object.freeze') node = node.arguments[0];
    if (!node) return;
    if (ts.isFunctionLike(node)) found[name] = { params: params(node) };
    else if (ts.isClassDeclaration(node)) {
      const constructor = node.members.find(ts.isConstructorDeclaration);
      const has = node.members.filter((one) => ts.isMethodDeclaration(one) && !one.name.getText(source).startsWith('_')).map((one) => `${one.name.getText(source)}(${params(one)})`);
      found[name] = { params: constructor ? params(constructor) : '', has };
    } else if (ts.isObjectLiteralExpression(node)) {
      found[name] = {
        has: node.properties.flatMap((one) => {
          if (ts.isSpreadAssignment(one)) return one.getText(source) === '...listeners()' ? ['addChangeListener(fn)', 'removeChangeListener(fn)'] : [];
          const key = one.name.getText(source).replace(/^"(.*)"$/, '$1');
          if (key.startsWith('_') || key === 'getName') return [];
          const fn = ts.isMethodDeclaration(one) ? one : ts.isPropertyAssignment(one) && ts.isFunctionLike(one.initializer) ? one.initializer : undefined;
          return [fn ? `${key}(${params(fn)})` : key];
        }),
      };
    }
  }
  for (const node of source.statements) {
    if (ts.isImportDeclaration(node) && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings))
      for (const one of node.importClause.namedBindings.elements) from[one.name.text] = [node.moduleSpecifier.text, (one.propertyName ?? one.name).text];
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause))
      for (const one of node.exportClause.elements) from[one.name.text] = [node.moduleSpecifier.text, (one.propertyName ?? one.name).text];
    if (ts.isVariableStatement(node))
      for (const one of node.declarationList.declarations) if (ts.isIdentifier(one.name)) look(one.name.text, one.initializer);
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) look(node.name.text, node);
  }
  return { found, from };
}

export function shapeOf(module, name, root = modules, read = {}) {
  const file = path.join(root, `${module}.js`);
  if (!existsSync(file)) return {};
  read[module] ??= shapes(readFileSync(file, 'utf8'), `${module}.js`);
  const { found, from } = read[module];
  if (found[name]) return found[name];
  const [next, there] = from[name] ?? [FOR_PLUGINS[module], name];
  return next ? shapeOf(next, there, root, read) : {};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(JSON.stringify(allExports(process.argv[2]), null, 1));
