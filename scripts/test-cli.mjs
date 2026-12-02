import assert from 'node:assert/strict';
import test from 'node:test';
import { boolArg, parseArgs } from '../src/cli.mjs';

test('boolArg preserves booleans and parses only strict true/false strings', () => {
  assert.equal(boolArg(undefined, 'flag'), undefined);
  assert.equal(boolArg(true, 'flag'), true);
  assert.equal(boolArg(false, 'flag'), false);
  assert.equal(boolArg('true', 'flag'), true);
  assert.equal(boolArg('false', 'flag'), false);
  assert.equal(boolArg(' FALSE ', 'flag'), false);
});

test('boolArg rejects empty, numeric, and arbitrary truthy-looking strings', () => {
  for (const value of ['', '0', 'yes']) {
    assert.throws(() => boolArg(value, 'flag'), /--flag expects true or false/);
  }
});

test('parseArgs keeps an explicit false value available for strict parsing', () => {
  assert.equal(parseArgs(['--force', 'false']).force, 'false');
  assert.equal(parseArgs(['--force']).force, true);
});
