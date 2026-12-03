import assert from 'node:assert/strict';
import {test} from 'node:test';
import {formatLocation, maxLocation, parseTarget, positive} from '../lib/preview/link.mjs';

test('a target is key=value pairs, percent-decoded, and the first of a repeated key wins', () => {
  assert.deepEqual([...parseTarget('table=orders&row=12&column=status')], [['table', 'orders'], ['row', '12'], ['column', 'status']]);
  assert.deepEqual([...parseTarget('a=1&a=2')], [['a', '1']]);
  assert.equal(parseTarget('name=a%26b%3Dc%20d').get('name'), 'a&b=c d');
  assert.equal(parseTarget('empty=').get('empty'), '');
});

test('a target that cannot be read is empty, so a view says it does not know the place', () => {
  for (const bad of [undefined, null, 42, '', 'novalue', '=x', 'a=%E0%A4%A', 'a=%00', 'a=1&b', 'k'.repeat(40) + '=1', 'a=' + 'v'.repeat(600)]) {
    assert.equal(parseTarget(bad).size, 0, String(bad));
  }
  assert.equal(parseTarget(Array.from({length: 17}, (_, n) => `k${n}=1`).join('&')).size, 0);
  assert.equal(parseTarget(Array.from({length: 16}, (_, n) => `k${n}=1`).join('&')).size, 16);
});

test('a location is written with every key and value encoded, and a place that does not fit is none', () => {
  assert.equal(formatLocation([['table', 'my orders'], ['row', 12]]), 'table=my%20orders&row=12');
  assert.equal(formatLocation([['a', 'x&y=z'], ['skip', undefined], ['skipped', null]]), 'a=x%26y%3Dz');
  assert.equal(formatLocation([]), null);
  assert.equal(formatLocation(undefined), null);
  assert.equal(formatLocation([['a', 'x'.repeat(maxLocation)]]), null);
  assert.equal(formatLocation([['a', '\n']]), 'a=%0A');
});

test('what a view writes is read back as the same place', () => {
  const pairs = [['sheet', '收入 & 支出'], ['cell', 'B7'], ['note', '100%']];
  assert.deepEqual([...parseTarget(formatLocation(pairs))], pairs);
});

test('a position is a whole number from 1', () => {
  assert.equal(positive('1'), 1);
  assert.equal(positive('123456789'), 123456789);
  for (const bad of ['0', '-1', '01', '1.5', '1e3', ' 1', '', 'x', undefined, '1234567890']) assert.equal(positive(bad), null, String(bad));
});
