import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { types as nodeTypes } from 'node:util';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  UNICODE_INPUT_MAP,
  UNICODE_MAPPINGS,
  expandUnicodeShortcuts,
  extractBackslashPrefix,
  findUnicodeCompletions,
  getUnicodeCompletionDescriptors,
  lookupUnicodeSymbol,
} from '../src/unicodeInput.js';

const REPO_ROOT = resolve(__dirname, '..');

interface TmRule {
  name?: string;
  contentName?: string;
  match?: string;
  begin?: string;
  end?: string;
  include?: string;
  captures?: Record<string, TmRule>;
  beginCaptures?: Record<string, TmRule>;
  endCaptures?: Record<string, TmRule>;
  patterns?: TmRule[];
}

interface TmGrammar {
  $schema?: string;
  name: string;
  scopeName: string;
  fileTypes?: string[];
  patterns: TmRule[];
  repository?: Record<string, TmRule>;
}

function readJson<T>(relPath: string): T {
  const raw = readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
  return JSON.parse(raw) as T;
}

function collectGrammarRegexes(grammar: TmGrammar): Array<{ path: string; pattern: string }> {
  const collected: Array<{ path: string; pattern: string }> = [];

  function walk(rule: TmRule, path: string): void {
    if (typeof rule.match === 'string') {
      collected.push({ path: `${path}.match`, pattern: rule.match });
    }
    if (typeof rule.begin === 'string') {
      collected.push({ path: `${path}.begin`, pattern: rule.begin });
    }
    if (typeof rule.end === 'string') {
      collected.push({ path: `${path}.end`, pattern: rule.end });
    }
    for (const [groupName, group] of [
      ['captures', rule.captures],
      ['beginCaptures', rule.beginCaptures],
      ['endCaptures', rule.endCaptures],
    ] as const) {
      if (group) {
        for (const [key, sub] of Object.entries(group)) {
          walk(sub, `${path}.${groupName}.${key}`);
        }
      }
    }
    if (Array.isArray(rule.patterns)) {
      rule.patterns.forEach((sub, idx) => walk(sub, `${path}.patterns[${idx}]`));
    }
  }

  grammar.patterns.forEach((rule, idx) => walk(rule, `patterns[${idx}]`));
  if (grammar.repository) {
    for (const [repoKey, rule] of Object.entries(grammar.repository)) {
      walk(rule, `repository.${repoKey}`);
    }
  }
  return collected;
}

function collectLocalIncludes(grammar: TmGrammar): string[] {
  const refs: string[] = [];

  function walk(rule: TmRule): void {
    if (typeof rule.include === 'string' && rule.include.startsWith('#')) {
      refs.push(rule.include.slice(1));
    }
    for (const group of [rule.captures, rule.beginCaptures, rule.endCaptures]) {
      if (group) {
        for (const sub of Object.values(group)) {
          walk(sub);
        }
      }
    }
    if (Array.isArray(rule.patterns)) {
      for (const sub of rule.patterns) {
        walk(sub);
      }
    }
  }

  for (const rule of grammar.patterns) {
    walk(rule);
  }
  if (grammar.repository) {
    for (const rule of Object.values(grammar.repository)) {
      walk(rule);
    }
  }
  return refs;
}

function compilePattern(pattern: string): RegExp {
  // Handle Oniguruma begin-to-end backreference (`"\\1`) for JS compilation checks.
  const normalized = pattern === '"\\1' ? '"' : pattern;
  return new RegExp(normalized, 'gu');
}

function findMatchesInGrammar(grammar: TmGrammar, repoKey: string, text: string): string[] {
  const entry = grammar.repository?.[repoKey];
  if (!entry) {
    throw new Error(`Missing repository key: ${repoKey}`);
  }
  const regexes: RegExp[] = [];
  function gather(rule: TmRule): void {
    if (typeof rule.match === 'string') {
      regexes.push(compilePattern(rule.match));
    }
    if (typeof rule.begin === 'string') {
      regexes.push(compilePattern(rule.begin));
    }
    if (Array.isArray(rule.patterns)) {
      for (const sub of rule.patterns) {
        gather(sub);
      }
    }
  }
  gather(entry);

  const hits: string[] = [];
  for (const re of regexes) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      hits.push(m[0]);
    }
  }
  return hits;
}

const ADVERSARIAL_INPUTS: readonly string[] = [
  `${' '.repeat(2000)}${'pub '.repeat(500)}foo`,
  `requires ${'a'.repeat(3000)}`,
  `${'x--'.repeat(1200)}--end`,
  `${'('.repeat(1500)}${'a'.repeat(1500)}`,
  `/*${'*'.repeat(2500)}`,
  `{-${'-'.repeat(2500)}`,
  `${'0x'.repeat(1000)}${'f_'.repeat(1000)}`,
  `${'◌+'.repeat(1500)}`,
];

const TEXTMATE_AND_TS_SCALING_INPUTS: readonly string[] = [
  ...ADVERSARIAL_INPUTS,
  '«'.repeat(16_000),
  '«a'.repeat(8_000),
  `a${' '.repeat(16_000)}!`,
  'a'.repeat(16_000),
];

describe('TextMate grammars schema, references, and ReDoS safety', () => {
  const rattleGrammar = readJson<TmGrammar>('syntaxes/rattle.tmLanguage.json');
  const anttGrammar = readJson<TmGrammar>('syntaxes/antt.tmLanguage.json');

  it('validates top-level TextMate JSON metadata and repository references', () => {
    expect(rattleGrammar.scopeName).toBe('source.rattle');
    expect(rattleGrammar.fileTypes).toContain('rt');
    expect(rattleGrammar.patterns.length).toBeGreaterThan(5);
    expect(rattleGrammar.repository).toBeDefined();

    expect(anttGrammar.scopeName).toBe('source.antt');
    expect(anttGrammar.fileTypes).toContain('antt');
    expect(anttGrammar.patterns.length).toBeGreaterThan(5);
    expect(anttGrammar.repository).toBeDefined();

    for (const [label, grammar] of [
      ['rattle', rattleGrammar],
      ['antt', anttGrammar],
    ] as const) {
      const repoKeys = new Set(Object.keys(grammar.repository ?? {}));
      const includes = collectLocalIncludes(grammar);
      expect(includes.length, `${label} grammar should reference repository rules`).toBeGreaterThan(0);
      for (const ref of includes) {
        expect(repoKeys.has(ref), `${label} grammar missing repository rule #${ref}`).toBe(true);
      }
    }

    // Rattle embedded contracts must delegate to source.antt.
    const serializedRattle = JSON.stringify(rattleGrammar);
    expect(serializedRattle).toContain('"include":"source.antt"');
  });

  it('compiles every grammar regex cleanly and avoids catastrophic backtracking', () => {
    for (const [label, grammar] of [
      ['rattle', rattleGrammar],
      ['antt', anttGrammar],
    ] as const) {
      const regexEntries = collectGrammarRegexes(grammar);
      expect(regexEntries.length, `${label} should define regex patterns`).toBeGreaterThan(15);

      for (const entry of regexEntries) {
        let compiled: RegExp;
        expect(() => {
          compiled = compilePattern(entry.pattern);
        }, `${label}:${entry.path} failed to compile`).not.toThrow();

        const re = compiled!;
        for (const input of TEXTMATE_AND_TS_SCALING_INPUTS) {
          const started = performance.now();
          re.lastIndex = 0;
          re.exec(input);
          const elapsed = performance.now() - started;
          expect(
            elapsed,
            `${label}:${entry.path} took ${elapsed.toFixed(1)}ms on adversarial input`,
          ).toBeLessThan(50);
        }
      }
    }
  });

  it('covers Rattle-specific constructs and all fixtures/rattle/*.rt files', () => {
    const rattleFixturesDir = resolve(REPO_ROOT, 'fixtures/rattle');
    const rtFiles = readdirSync(rattleFixturesDir).filter((f) => f.endsWith('.rt'));
    expect(rtFiles.length).toBeGreaterThanOrEqual(4);

    for (const file of rtFiles) {
      const text = readFileSync(resolve(rattleFixturesDir, file), 'utf8');
      const keywordHits = findMatchesInGrammar(rattleGrammar, 'keywords', text);
      expect(keywordHits.length, `expected keyword matches in ${file}`).toBeGreaterThan(0);
    }

    const maxSource = readFileSync(resolve(rattleFixturesDir, 'max.rt'), 'utf8');
    expect(findMatchesInGrammar(rattleGrammar, 'embedded-contracts', maxSource).join(' ')).toContain('requires {');
    expect(findMatchesInGrammar(rattleGrammar, 'embedded-contracts', maxSource).join(' ')).toContain('ensures {');
    expect(findMatchesInGrammar(rattleGrammar, 'embedded-contracts', maxSource).join(' ')).toContain('prove! {');
    expect(findMatchesInGrammar(rattleGrammar, 'embedded-contracts', maxSource).join(' ')).toContain('ghost {');
    expect(findMatchesInGrammar(rattleGrammar, 'attributes', maxSource)).toContain('#[');

    const synthetic = `
      #[total]
      pub asm fn fast_copy<'a>(dst: &pin mut Simd<u8, 16>, src: &'a [u8])
        requires* mem { src.now ≡ dst.old }
        ensures { result ≡ dst.new }
      where Drop
      {
        prove! { ⊤ };
      }
    `;
    expect(findMatchesInGrammar(rattleGrammar, 'rattle-special-forms', synthetic)).toContain('asm fn fast_copy');
    expect(findMatchesInGrammar(rattleGrammar, 'rattle-special-forms', synthetic)).toContain('&pin mut');
    expect(findMatchesInGrammar(rattleGrammar, 'lifetimes', synthetic)).toContain("'a");
    expect(findMatchesInGrammar(rattleGrammar, 'types-and-traits', synthetic)).toContain('Simd');
    expect(findMatchesInGrammar(rattleGrammar, 'types-and-traits', synthetic)).toContain('Drop');
    expect(findMatchesInGrammar(rattleGrammar, 'embedded-contracts', synthetic).join(' ')).toContain('requires* mem {');
    expect(findMatchesInGrammar(rattleGrammar, 'antt-embedded-block', synthetic)).toContain('result');
    expect(findMatchesInGrammar(rattleGrammar, 'antt-embedded-block', synthetic)).toContain('now');
    expect(findMatchesInGrammar(rattleGrammar, 'antt-embedded-block', synthetic)).toContain('old');
    expect(findMatchesInGrammar(rattleGrammar, 'antt-embedded-block', synthetic)).toContain('new');
    expect(findMatchesInGrammar(rattleGrammar, 'functions', 'foo::<u8>(1) bar (2)')).toEqual([
      'foo',
      'bar',
    ]);
  });

  it('covers AnTT lexical samples from fixtures/grammar/antt-words.json and all fixtures/antt/*.antt files', () => {
    const words = readJson<{
      keywords: string[];
      sorts: string[];
      tactics: string[];
      samples: Array<[string, Array<[string, string]>]>;
    }>('fixtures/grammar/antt-words.json');

    // Delimiter-aware `--` comments: no comment inside `x=--y a--b →--c [--d :--e`
    expect(findMatchesInGrammar(anttGrammar, 'line-comment', 'x=--y a--b →--c [--d :--e')).toEqual([]);
    expect(findMatchesInGrammar(anttGrammar, 'line-comment', '"x"-- c')).toEqual(['-- c']);
    expect(findMatchesInGrammar(anttGrammar, 'line-comment', '«in» -- c')).toEqual(['-- c']);

    // Numerals sample
    expect(findMatchesInGrammar(anttGrammar, 'numbers', '0 31 1_000 0x1f 0o37 0b1_1111')).toEqual(
      expect.arrayContaining(['0', '31', '1_000', '0x1f', '0o37', '0b1_1111']),
    );

    // Holes & probes samples
    expect(findMatchesInGrammar(anttGrammar, 'probes-and-holes', '? ?h ?12 ?ℓ3')).toEqual([
      '?',
      '?h',
      '?12',
      '?ℓ3',
    ]);
    expect(findMatchesInGrammar(anttGrammar, 'probes-and-holes', '{! a !} {!!}')).toEqual([
      '{!',
      '{!',
    ]);

    // Every AnTT tactic from words.json matches
    for (const tactic of words.tactics) {
      expect(
        findMatchesInGrammar(anttGrammar, 'tactics', `  ${tactic}  `),
        `expected tactic ${tactic} to match`,
      ).toContain(tactic);
    }

    // Every AnTT sort matches
    for (const sort of words.sorts) {
      expect(findMatchesInGrammar(anttGrammar, 'sorts-and-primitives', sort)).toContain(sort);
    }

    // Required Unicode operators & mixfix forms
    const unicodeSample = '≡ ≢ → ↔ × ⊥ ⊤ ℕ ℤ ∷ ≤ ≥ λ ◌+◌';
    expect(findMatchesInGrammar(anttGrammar, 'unicode-math-and-operators', unicodeSample)).toEqual(
      expect.arrayContaining(['≡', '≢', '→', '↔', '×', '∷', '≤', '≥']),
    );
    expect(findMatchesInGrammar(anttGrammar, 'sorts-and-primitives', unicodeSample)).toEqual(
      expect.arrayContaining(['⊥', '⊤', 'ℕ', 'ℤ']),
    );
    expect(findMatchesInGrammar(anttGrammar, 'keywords', unicodeSample)).toContain('λ');
    expect(findMatchesInGrammar(anttGrammar, 'mixfix-operators', unicodeSample)).toContain('◌+◌');

    // All fixtures/antt/*.antt files tokenize non-trivially
    const anttFixturesDir = resolve(REPO_ROOT, 'fixtures/antt');
    const anttFiles = readdirSync(anttFixturesDir).filter((f) => f.endsWith('.antt'));
    expect(anttFiles.length).toBeGreaterThanOrEqual(4);

    for (const file of anttFiles) {
      const text = readFileSync(resolve(anttFixturesDir, file), 'utf8');
      const imports = findMatchesInGrammar(anttGrammar, 'imports', text);
      expect(imports.length, `expected import keywords in ${file}`).toBeGreaterThan(0);
    }

    // Hyphenated identifiers like `loop-count-init` must not falsely match `in`
    expect(findMatchesInGrammar(anttGrammar, 'keywords', 'loop-count-init')).toEqual([]);
  });
});

describe('Language configurations and snippets', () => {
  it('validates language-configuration-rattle.json and language-configuration-antt.json', () => {
    interface LangConfig {
      comments: { lineComment: string; blockComment: [string, string] };
      brackets: Array<[string, string]>;
      wordPattern: string;
      folding: { markers: { start: string; end: string } };
      indentationRules: { increaseIndentPattern: string; decreaseIndentPattern: string };
      onEnterRules?: Array<{ beforeText: string; afterText?: string }>;
    }

    const rattleCfg = readJson<LangConfig>('language-configuration-rattle.json');
    const anttCfg = readJson<LangConfig>('language-configuration-antt.json');

    expect(rattleCfg.comments.lineComment).toBe('//');
    expect(rattleCfg.comments.blockComment).toEqual(['/*', '*/']);
    expect(anttCfg.comments.lineComment).toBe('--');
    expect(anttCfg.comments.blockComment).toEqual(['{-', '-}']);

    for (const cfg of [rattleCfg, anttCfg]) {
      const patterns = [
        cfg.wordPattern,
        cfg.folding.markers.start,
        cfg.folding.markers.end,
        cfg.indentationRules.increaseIndentPattern,
        cfg.indentationRules.decreaseIndentPattern,
        ...(cfg.onEnterRules ?? []).flatMap((r) => [r.beforeText, ...(r.afterText ? [r.afterText] : [])]),
      ];
      for (const pat of patterns) {
        const re = new RegExp(pat, 'u');
        for (const input of ADVERSARIAL_INPUTS) {
          const started = performance.now();
          re.exec(input);
          expect(performance.now() - started).toBeLessThan(50);
        }
      }
    }
  });

  it('validates Rattle and AnTT snippet schemas and key templates', () => {
    interface SnippetDef {
      prefix: string | string[];
      body: string[];
      description: string;
    }

    const rattleSnippets = readJson<Record<string, SnippetDef>>('snippets/rattle.code-snippets');
    const anttSnippets = readJson<Record<string, SnippetDef>>('snippets/antt.code-snippets');

    for (const snippets of [rattleSnippets, anttSnippets]) {
      const entries = Object.entries(snippets);
      expect(entries.length).toBeGreaterThanOrEqual(8);
      for (const [name, def] of entries) {
        expect(def.body.length, `snippet "${name}" must have non-empty body`).toBeGreaterThan(0);
        expect(def.description.trim().length, `snippet "${name}" must have description`).toBeGreaterThan(0);
        const prefixes = Array.isArray(def.prefix) ? def.prefix : [def.prefix];
        expect(prefixes.length).toBeGreaterThan(0);
      }
    }

    const rattleBodyAll = Object.values(rattleSnippets).flatMap((s) => s.body).join('\n');
    expect(rattleBodyAll).toContain('#[total]');
    expect(rattleBodyAll).toContain('requires {');
    expect(rattleBodyAll).toContain('ensures {');
    expect(rattleBodyAll).toContain('prove! {');

    const anttBodyAll = Object.values(anttSnippets).flatMap((s) => s.body).join('\n');
    expect(anttBodyAll).toContain('mod invariants ⦃this_target : ThisTarget⦄ where');
    expect(anttBodyAll).toContain('-measure');
    expect(anttBodyAll).toContain('from std.Path use');
  });
});

describe('Tree-sitter grammars, queries, and corpus files', () => {
  interface MockGrammarDef {
    name: string;
    extras?: (s: Record<string, unknown>) => unknown[];
    word?: (s: Record<string, unknown>) => unknown;
    conflicts?: (s: Record<string, unknown>) => unknown[];
    rules: Record<string, (s: Record<string, unknown>) => unknown>;
  }

  function evaluateTreeSitterGrammar(relPath: string): {
    def: MockGrammarDef;
    referencedRules: Set<string>;
    regexes: RegExp[];
  } {
    const code = readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
    const referencedRules = new Set<string>();
    const regexes: RegExp[] = [];

    function inspectArg(arg: unknown): unknown {
      if (nodeTypes.isRegExp(arg)) {
        regexes.push(new RegExp(arg.source, arg.flags));
      } else if (Array.isArray(arg)) {
        for (const item of arg) {
          inspectArg(item);
        }
      }
      return arg;
    }

    const wrapFn =
      (kind: string) =>
      (...args: unknown[]) => ({ kind, args: args.map(inspectArg) });

    const precFn = Object.assign(
      (p: number, rule: unknown) => ({ kind: 'prec', p, rule: inspectArg(rule) }),
      {
        left: (p: number, rule?: unknown) => ({
          kind: 'prec.left',
          p,
          rule: inspectArg(rule ?? p),
        }),
        right: (p: number, rule?: unknown) => ({
          kind: 'prec.right',
          p,
          rule: inspectArg(rule ?? p),
        }),
        dynamic: (p: number, rule: unknown) => ({
          kind: 'prec.dynamic',
          p,
          rule: inspectArg(rule),
        }),
      },
    );

    const tokenFn = Object.assign((rule: unknown) => ({ kind: 'token', rule: inspectArg(rule) }), {
      immediate: (rule: unknown) => ({ kind: 'token.immediate', rule: inspectArg(rule) }),
    });

    const sandboxModule: { exports: unknown } = { exports: undefined };
    const context = vm.createContext({
      module: sandboxModule,
      exports: sandboxModule.exports,
      require: createRequire(resolve(REPO_ROOT, relPath)),
      grammar: (def: MockGrammarDef) => def,
      seq: wrapFn('seq'),
      choice: wrapFn('choice'),
      repeat: wrapFn('repeat'),
      repeat1: wrapFn('repeat1'),
      optional: wrapFn('optional'),
      field: wrapFn('field'),
      alias: wrapFn('alias'),
      prec: precFn,
      token: tokenFn,
    });

    vm.runInContext(code, context, { filename: relPath });
    const def = sandboxModule.exports as MockGrammarDef;

    const ruleProxy = new Proxy<Record<string, unknown>>(
      {},
      {
        get(_target, prop: string) {
          referencedRules.add(prop);
          return { kind: 'symbol', name: prop };
        },
      },
    );

    inspectArg(def.extras?.(ruleProxy));
    inspectArg(def.word?.(ruleProxy));
    inspectArg(def.conflicts?.(ruleProxy));
    for (const builder of Object.values(def.rules)) {
      inspectArg(builder(ruleProxy));
    }

    return { def, referencedRules, regexes };
  }

  function assertBalancedSExpressions(scmText: string, fileLabel: string): void {
    let paren = 0;
    let bracket = 0;
    let inString = false;
    for (const line of scmText.split('\n')) {
      const stripped = line.replace(/;.*$/, '');
      for (let i = 0; i < stripped.length; i += 1) {
        const ch = stripped[i];
        if (ch === '"' && stripped[i - 1] !== '\\') {
          inString = !inString;
          continue;
        }
        if (inString) {
          continue;
        }
        if (ch === '(') paren += 1;
        else if (ch === ')') paren -= 1;
        else if (ch === '[') bracket += 1;
        else if (ch === ']') bracket -= 1;
        expect(paren, `negative paren depth in ${fileLabel}`).toBeGreaterThanOrEqual(0);
        expect(bracket, `negative bracket depth in ${fileLabel}`).toBeGreaterThanOrEqual(0);
      }
    }
    expect(paren, `unbalanced parens in ${fileLabel}`).toBe(0);
    expect(bracket, `unbalanced brackets in ${fileLabel}`).toBe(0);
  }

  it('loads both Tree-sitter grammars with zero dangling rule references and safe regexes', () => {
    for (const [expectedName, relPath] of [
      ['rattle', 'tree-sitter/tree-sitter-rattle/grammar.js'],
      ['antt', 'tree-sitter/tree-sitter-antt/grammar.js'],
    ] as const) {
      const { def, referencedRules, regexes } = evaluateTreeSitterGrammar(relPath);
      expect(def.name).toBe(expectedName);
      const definedRules = new Set(Object.keys(def.rules));
      expect(definedRules.has('source_file')).toBe(true);

      for (const ref of referencedRules) {
        expect(definedRules.has(ref), `${relPath} references undefined rule $.${ref}`).toBe(true);
      }
      expect(regexes.length).toBeGreaterThan(3);
      for (const re of regexes) {
        // Tree-sitter's regex engine does not support look-around assertions.
        expect(
          re.source,
          `${relPath} regex /${re.source}/ must not use look-around`,
        ).not.toMatch(/\(\?[<!=]/);
        const anchored = new RegExp(re.source, 'y');
        for (const input of TEXTMATE_AND_TS_SCALING_INPUTS) {
          const started = performance.now();
          anchored.lastIndex = 0;
          anchored.exec(input);
          expect(performance.now() - started).toBeLessThan(50);
        }
      }
    }
  });

  it('validates Tree-sitter query S-expressions and corpus test files', () => {
    const queryFiles = [
      'tree-sitter/tree-sitter-rattle/queries/highlights.scm',
      'tree-sitter/tree-sitter-rattle/queries/outline.scm',
      'tree-sitter/tree-sitter-antt/queries/highlights.scm',
      'tree-sitter/tree-sitter-antt/queries/outline.scm',
    ];
    for (const relPath of queryFiles) {
      const content = readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
      expect(content.trim().length).toBeGreaterThan(0);
      assertBalancedSExpressions(content, relPath);
    }

    const corpusFiles = [
      'tree-sitter/tree-sitter-rattle/test/corpus/contracts.txt',
      'tree-sitter/tree-sitter-rattle/test/corpus/models_and_traits.txt',
      'tree-sitter/tree-sitter-antt/test/corpus/declarations.txt',
      'tree-sitter/tree-sitter-antt/test/corpus/proofs_and_holes.txt',
    ];
    for (const relPath of corpusFiles) {
      const content = readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
      expect(content).toContain('===');
      expect(content).toContain('---');
      expect(content).toContain('(source_file');
      // Verify the S-expression expectations in each corpus block are balanced
      const sections = content.split(/={3,}\n[^\n]+\n={3,}\n/).slice(1);
      expect(sections.length, `expected corpus sections in ${relPath}`).toBeGreaterThanOrEqual(1);
      for (const section of sections) {
        const parts = section.split(/\n-{3,}\n/);
        expect(parts.length, `corpus section in ${relPath} missing --- separator`).toBe(2);
        assertBalancedSExpressions(parts[1] ?? '', `${relPath} expected AST`);
      }
    }
  });
});

describe('src/unicodeInput.ts backslash-to-Unicode helpers', () => {
  it('maps core Rattle and AnTT Unicode operators and types', () => {
    expect(UNICODE_INPUT_MAP['\\equiv']).toBe('≡');
    expect(UNICODE_INPUT_MAP['\\nequiv']).toBe('≢');
    expect(UNICODE_INPUT_MAP['\\to']).toBe('→');
    expect(UNICODE_INPUT_MAP['\\iff']).toBe('↔');
    expect(UNICODE_INPUT_MAP['\\times']).toBe('×');
    expect(UNICODE_INPUT_MAP['\\bot']).toBe('⊥');
    expect(UNICODE_INPUT_MAP['\\top']).toBe('⊤');
    expect(UNICODE_INPUT_MAP['\\nat']).toBe('ℕ');
    expect(UNICODE_INPUT_MAP['\\int']).toBe('ℤ');
    expect(UNICODE_INPUT_MAP['\\lambda']).toBe('λ');
    expect(UNICODE_INPUT_MAP['\\le']).toBe('≤');
    expect(UNICODE_INPUT_MAP['\\ge']).toBe('≥');
    expect(UNICODE_INPUT_MAP['\\cons']).toBe('∷');
    expect(UNICODE_INPUT_MAP['\\hole']).toBe('◌');
    expect(UNICODE_MAPPINGS.length).toBeGreaterThanOrEqual(30);

    expect(lookupUnicodeSymbol('\\equiv')?.symbol).toBe('≡');
    expect(lookupUnicodeSymbol('to')?.symbol).toBe('→');
    expect(lookupUnicodeSymbol('\\->')?.symbol).toBe('→');
    expect(lookupUnicodeSymbol('\\unknown_xyz')).toBeUndefined();
  });

  it('extracts active backslash prefixes and produces ranked completions', () => {
    const line = 'ensures { a \\le b \\to result \\eq';
    const match = extractBackslashPrefix(line, line.length);
    expect(match).toEqual({
      startColumn: line.lastIndexOf('\\eq'),
      endColumn: line.length,
      trigger: '\\eq',
    });

    // Escaped double backslash should not trigger completion
    expect(extractBackslashPrefix('let s = "\\\\eq', 13)).toBeUndefined();

    const candidates = findUnicodeCompletions('\\eq');
    expect(candidates[0]?.symbol).toBe('≡');

    const exact = findUnicodeCompletions('\\to');
    expect(exact[0]?.trigger).toBe('\\to');
    expect(exact[0]?.symbol).toBe('→');

    const descriptors = getUnicodeCompletionDescriptors(line, line.length);
    expect(descriptors.length).toBeGreaterThan(0);
    expect(descriptors[0]?.insertText).toBe('≡');
    expect(descriptors[0]?.startColumn).toBe(match?.startColumn);
  });

  it('expands backslash shortcuts in contract and AnTT expressions', () => {
    const input = 'requires { a \\le b \\times b \\to a \\equiv b \\nequiv \\bot }';
    expect(expandUnicodeShortcuts(input)).toBe('requires { a ≤ b × b → a ≡ b ≢ ⊥ }');

    const anttInput = '\\lambda x. (x : \\nat) \\to x \\cons \\int';
    expect(expandUnicodeShortcuts(anttInput)).toBe('λ x. (x : ℕ) → x ∷ ℤ');
  });
});
