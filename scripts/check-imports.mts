import { isBuiltin } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const allowed = new Set(['yaml', 'promptopack', 'promptobus']);
const publicModules = new Set([...allowed, 'promptobus/cli', 'promptobus/host', 'promptobus/integration']);
const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
if (Object.keys(manifest.dependencies).some((name) => !allowed.has(name)))
  throw Error('Unsupported runtime dependency');
for (const root of ['src', 'bin', 'dist']) {
  for (const rel of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) =>
    /\.[cm]?[jt]s$/.test(file),
  )) {
    const file = path.join(root, rel);
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    function check(node: ts.Node | undefined) {
      if (
        ['src/seams/extensions.ts', 'dist/seams/extensions.js'].includes(file) &&
        node &&
        ts.isIdentifier(node) &&
        node.text === 'verifiedEntry' &&
        ts.isCallExpression(node.parent) &&
        node.parent.expression.kind === ts.SyntaxKind.ImportKeyword
      )
        return;
      if (!node || !ts.isStringLiteralLike(node)) throw Error(`Computed import in ${file}`);
      const spec = node.text;
      if (publicModules.has(spec) || (spec.startsWith('node:') && isBuiltin(spec))) return;
      const resolved = path.resolve(path.dirname(file), spec);
      if (
        /^\.{1,2}\//.test(spec) &&
        !spec.includes('%') &&
        resolved.startsWith(path.resolve(root === 'bin' ? 'dist' : root) + path.sep)
      )
        return;
      throw Error(`Invalid runtime import in ${file}: ${spec}`);
    }
    function visit(node: ts.Node) {
      if (
        file === 'src/index.ts' &&
        ts.isExportDeclaration(node) &&
        (!node.exportClause || ts.isNamespaceExport(node.exportClause))
      )
        throw Error('Wildcard exports are forbidden');
      if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier))
        check(node.moduleSpecifier);
      if (ts.isImportTypeNode(node))
        check(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined);
      if (ts.isExternalModuleReference(node)) check(node.expression);
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          ['require', 'load', 'require.resolve', 'import.meta.resolve'].includes(node.expression.getText()))
      )
        check(node.arguments[0]);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
}
console.log('Runtime imports verified');
