import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractAnttOutline,
  extractDocumentOutline,
  extractRattleOutline,
  type OutlinePosition,
  type OutlineSymbol,
} from '../src/outline.js';

const REPO_ROOT = resolve(__dirname, '..');

function comparePos(a: OutlinePosition, b: OutlinePosition): number {
  if (a.line !== b.line) {
    return a.line - b.line;
  }
  return a.character - b.character;
}

function assertValidSymbolTree(symbols: readonly OutlineSymbol[], source: string): void {
  const lines = source.split('\n');

  function check(sym: OutlineSymbol): void {
    expect(sym.name.length, 'symbol name must be non-empty').toBeGreaterThan(0);
    expect(sym.range.start.line).toBeGreaterThanOrEqual(0);
    expect(sym.range.end.line).toBeLessThan(lines.length);
    expect(
      comparePos(sym.range.start, sym.range.end),
      `range inverted for ${sym.name}`,
    ).toBeLessThanOrEqual(0);
    expect(
      comparePos(sym.selectionRange.start, sym.selectionRange.end),
      `selectionRange inverted for ${sym.name}`,
    ).toBeLessThanOrEqual(0);
    expect(
      comparePos(sym.range.start, sym.selectionRange.start),
      `selectionRange starts before range for ${sym.name}`,
    ).toBeLessThanOrEqual(0);
    expect(
      comparePos(sym.selectionRange.end, sym.range.end),
      `selectionRange ends after range for ${sym.name}`,
    ).toBeLessThanOrEqual(0);

    for (const child of sym.children) {
      check(child);
    }
  }

  for (const sym of symbols) {
    check(sym);
  }
}

describe('src/outline.ts Rattle (.rt) extraction', () => {
  it('extracts functions and requires/ensures clauses from fixtures/rattle/max.rt', () => {
    const source = readFileSync(resolve(REPO_ROOT, 'fixtures/rattle/max.rt'), 'utf8');
    const symbols = extractDocumentOutline(source, 'rattle');
    assertValidSymbolTree(symbols, source);

    expect(symbols.map((s) => [s.kind, s.name])).toEqual([
      ['function', 'max'],
      ['function', 'midpoint'],
    ]);

    const maxFn = symbols[0]!;
    expect(maxFn.children.map((c) => [c.kind, c.name])).toEqual([['contract', 'ensures']]);
    expect(maxFn.children[0]?.detail).toContain('specs.larger x y');

    const midpointFn = symbols[1]!;
    expect(midpointFn.children.map((c) => [c.kind, c.name])).toEqual([
      ['contract', 'requires'],
      ['contract', 'ensures'],
    ]);
    expect(midpointFn.children[0]?.detail).toBe('a ≤ b');
  });

  it('extracts named contract clauses and ignores inner closure clauses in borrows_loop.rt', () => {
    const source = readFileSync(resolve(REPO_ROOT, 'fixtures/rattle/borrows_loop.rt'), 'utf8');
    const symbols = extractRattleOutline(source);
    assertValidSymbolTree(symbols, source);

    expect(symbols.map((s) => s.name)).toEqual(['swap', 'drain', 'step_with_closure']);

    expect(symbols[0]?.children.map((c) => c.name)).toEqual([
      'ensures first',
      'ensures second',
    ]);
    expect(symbols[1]?.children.map((c) => c.name)).toEqual(['ensures']);
    expect(symbols[2]?.children.map((c) => c.name)).toEqual([
      'requires',
      'ensures',
      'panics_only_if',
    ]);
  });

  it('extracts struct ghost invariants, impl Model, inherent impl, and trait members in even_model.rt', () => {
    const source = readFileSync(resolve(REPO_ROOT, 'fixtures/rattle/even_model.rt'), 'utf8');
    const symbols = extractRattleOutline(source);
    assertValidSymbolTree(symbols, source);

    expect(symbols.map((s) => [s.kind, s.name])).toEqual([
      ['struct', 'Even'],
      ['impl', 'impl Model for Even'],
      ['impl', 'impl Even'],
      ['trait', 'Score'],
    ]);

    expect(symbols[0]?.children.map((c) => [c.kind, c.name])).toEqual([
      ['ghost', 'ghost even'],
    ]);

    expect(symbols[1]?.children.map((c) => [c.kind, c.name])).toEqual([
      ['ghost', 'ghost Value'],
      ['ghost', 'ghost Even'],
    ]);

    expect(symbols[2]?.children.map((c) => [c.kind, c.name])).toEqual([
      ['method', 'zero'],
      ['method', 'value'],
    ]);
    expect(symbols[2]?.children[0]?.children.map((c) => c.name)).toEqual(['ensures']);
    expect(symbols[2]?.children[1]?.children.map((c) => c.name)).toEqual(['ensures']);

    expect(symbols[3]?.children.map((c) => [c.kind, c.name])).toEqual([
      ['ghost', 'ghost value'],
      ['method', 'score'],
    ]);
    expect(symbols[3]?.children[1]?.children.map((c) => c.name)).toEqual(['ensures']);
  });

  it('extracts extern and unsafe functions from fixtures/rattle/cheat_cases.rt', () => {
    const source = readFileSync(resolve(REPO_ROOT, 'fixtures/rattle/cheat_cases.rt'), 'utf8');
    const symbols = extractRattleOutline(source);
    assertValidSymbolTree(symbols, source);

    expect(symbols.map((s) => s.name)).toEqual([
      'external_hash',
      'vacuous_postcondition',
      'impossible_precondition',
      'raw_unchecked',
    ]);
    expect(symbols[3]?.detail).toContain('unsafe');
  });

  it('handles enum, mod, asm fn, separation-logic contracts, and ignores comments/strings', () => {
    const source = `
      // fn commented_out() {}
      /*
         /* nested comment: struct FakeStruct {} */
         trait FakeTrait {}
      */
      const FAKE_STR: &str = "fn inside_string() { requires { ⊤ } }";

      pub enum Outcome<T> {
          Ok(T),
          Err,
      }

      pub mod low_level {
          #[total]
          pub asm fn copy_pinned(dst: &pin mut u8) -> u8
              requires* mem { dst.old < 10 }
              ensures io { result ≡ dst.new }
              total_if { ⊤ }
          {
              *dst
          }
      }
    `;

    const symbols = extractRattleOutline(source);
    assertValidSymbolTree(symbols, source);

    expect(symbols.map((s) => [s.kind, s.name])).toEqual([
      ['constant', 'FAKE_STR'],
      ['enum', 'Outcome'],
      ['module', 'low_level'],
    ]);

    expect(symbols[1]?.children.map((c) => [c.kind, c.name])).toEqual([
      ['constructor', 'Ok'],
      ['constructor', 'Err'],
    ]);

    const copyFn = symbols[2]?.children[0];
    expect(copyFn?.kind).toBe('function');
    expect(copyFn?.name).toBe('copy_pinned');
    expect(copyFn?.detail).toContain('asm');
    expect(copyFn?.children.map((c) => c.name)).toEqual([
      'requires* mem',
      'ensures io',
      'total_if',
    ]);
  });
});

describe('src/outline.ts AnTT (.antt) extraction', () => {
  it('extracts data, infix, mixfix def, record, abbrev, and theorem from fixtures/antt/Specs.antt', () => {
    const source = readFileSync(resolve(REPO_ROOT, 'fixtures/antt/Specs.antt'), 'utf8');
    const symbols = extractDocumentOutline(source, 'antt');
    assertValidSymbolTree(symbols, source);

    expect(symbols.map((s) => [s.kind, s.name])).toEqual([
      ['data', 'Nat'],
      ['operator', '◌+◌'],
      ['def', '◌+◌'],
      ['record', 'Pair'],
      ['abbrev', 'larger'],
      ['def', 'add_zero_right'],
    ]);

    expect(symbols[0]?.children.map((c) => [c.kind, c.name])).toEqual([
      ['constructor', 'zero'],
      ['constructor', 'suc'],
    ]);

    expect(symbols[3]?.children.map((c) => [c.kind, c.name])).toEqual([
      ['field', 'fst'],
      ['field', 'snd'],
    ]);
  });

  it('extracts module and proof record fields from fixtures/antt/Lib.antt', () => {
    const source = readFileSync(resolve(REPO_ROOT, 'fixtures/antt/Lib.antt'), 'utf8');
    const symbols = extractAnttOutline(source);
    assertValidSymbolTree(symbols, source);

    expect(symbols.map((s) => [s.kind, s.name])).toEqual([
      ['module', 'proofs'],
      ['def', 'max'],
      ['def', 'swap'],
      ['def', 'drain'],
    ]);

    expect(symbols[1]?.children.map((c) => c.name)).toEqual(['returns']);
    expect(symbols[2]?.children.map((c) => c.name)).toEqual([
      'returns-clause-first',
      'returns-clause-second',
    ]);
    expect(symbols[3]?.children.map((c) => c.name)).toEqual([
      'loop-count-init',
      'overflow_sub-count',
      'loop-count-preserved',
      'loop-count-smaller',
      'returns',
    ]);
  });

  it('extracts module, abbrev, and invariant fields from fixtures/antt/Invariants.antt', () => {
    const source = readFileSync(resolve(REPO_ROOT, 'fixtures/antt/Invariants.antt'), 'utf8');
    const symbols = extractAnttOutline(source);
    assertValidSymbolTree(symbols, source);

    expect(symbols.map((s) => [s.kind, s.name])).toEqual([
      ['module', 'invariants'],
      ['abbrev', 'drain'],
    ]);
    expect(symbols[1]?.children.map((c) => c.name)).toEqual([
      'loop-count',
      'loop-count-measure',
    ]);
  });

  it('extracts axioms and unfinished definitions from fixtures/antt/cheat_cases.antt', () => {
    const source = readFileSync(resolve(REPO_ROOT, 'fixtures/antt/cheat_cases.antt'), 'utf8');
    const symbols = extractAnttOutline(source);
    assertValidSymbolTree(symbols, source);

    expect(symbols.map((s) => [s.kind, s.name])).toEqual([
      ['axiom', 'trust_me'],
      ['def', 'unfinished_goal'],
      ['def', 'probed_goal'],
    ]);
  });

  it('supports explicit def keyword and ignores nested block comments and line comments', () => {
    const source = `
{-
  {- nested comment:
     record FakeRecord : Type 0 where
       a : ℕ
  -}
  mod fake_mod where
-}
-- axiom fake_axiom : ⊥

mod demo where

def helper : ℕ → ℕ
pub def exported_helper = λ x. x
    `.trim();

    const symbols = extractAnttOutline(source);
    assertValidSymbolTree(symbols, source);

    expect(symbols.map((s) => [s.kind, s.name])).toEqual([
      ['module', 'demo'],
      ['def', 'helper'],
      ['def', 'exported_helper'],
    ]);
  });
});
