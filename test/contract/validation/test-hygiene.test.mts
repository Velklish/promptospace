import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const files = globSync('test/**/*.test.mts').map((file) => file.split(path.sep).join('/'));

test('test modules live in a layer and domain', () => {
  assert(files.length);
  for (const file of files)
    assert.match(file, /^test\/(unit|contract|integration|e2e)\/[^/]+\/[^/]+\.test\.mts$/);
});

test('scripts and tests have no tracked JavaScript modules with the legacy extension', () => {
  const tracked = execFileSync('git', ['ls-files', '-z', 'scripts', 'test'], { encoding: 'utf8' });
  assert.deepEqual(
    tracked.split('\0').filter((file) => file.endsWith('.mjs')),
    [],
  );
});

test('test titles describe behavior without tracker IDs and bodies fit in sixty lines', () => {
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const line = (position: number) => source.getLineAndCharacterOfPosition(position).line + 1;
    function visit(node: ts.Node) {
      if (
        ts.isCallExpression(node) &&
        /^(?:t\.)?test(?:\.(?:only|skip|todo))?$/.test(node.expression.getText())
      ) {
        const at = `${file}:${line(node.getStart())}`;
        const title = node.arguments[0].getText();
        assert.doesNotMatch(title, /\b[A-Z][A-Z0-9]+-\d+\b/, at);
        const fn = node.arguments.at(-1);
        assert(fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)), `${at} needs an inline callback`);
        const length = line(fn.body.end) - line(fn.body.getStart()) + 1;
        assert(length <= 60, `${at} has ${length} lines in its test body`);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
});
