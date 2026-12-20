/**
 * Backslash-to-Unicode math & logic input helpers for Rattle (`.rt`) and AnTT (`.antt`).
 *
 * Pure module with zero Node.js or VS Code runtime dependencies so it can be
 * tested directly in Vitest and wired into VS Code's `CompletionItemProvider`
 * during M2 integration.
 */

export type UnicodeCategory =
  | 'logic'
  | 'operator'
  | 'order'
  | 'set'
  | 'greek'
  | 'delimiter'
  | 'type-theory';

export interface UnicodeMapping {
  /** Canonical backslash trigger, e.g. `\\equiv`. */
  readonly trigger: string;
  /** Target Unicode character, e.g. `≡`. */
  readonly symbol: string;
  /** Human-readable description shown in completion details. */
  readonly description: string;
  /** Logical grouping for UI and filtering. */
  readonly category: UnicodeCategory;
  /** Optional alternate triggers (e.g. `\\->` for `→`). */
  readonly aliases?: readonly string[];
}

export interface UnicodeCompletionCandidate {
  /** Matched trigger (canonical or alias), e.g. `\\to`. */
  readonly trigger: string;
  /** Unicode replacement symbol, e.g. `→`. */
  readonly symbol: string;
  /** Description of the symbol. */
  readonly description: string;
  /** Category of the symbol. */
  readonly category: UnicodeCategory;
  /** True when `trigger` is the canonical spelling rather than an alias. */
  readonly isCanonical: boolean;
}

export interface BackslashPrefixMatch {
  /** 0-based start column of the leading backslash on the line. */
  readonly startColumn: number;
  /** 0-based exclusive end column (cursor column). */
  readonly endColumn: number;
  /** Extracted prefix including the leading backslash, e.g. `\\eq`. */
  readonly trigger: string;
}

export interface UnicodeCompletionDescriptor {
  readonly label: string;
  readonly insertText: string;
  readonly detail: string;
  readonly filterText: string;
  readonly sortText: string;
  readonly startColumn: number;
  readonly endColumn: number;
}

export const UNICODE_MAPPINGS: readonly UnicodeMapping[] = [
  // Equality, arrows, and logic
  {
    trigger: '\\equiv',
    symbol: '≡',
    description: 'Path equality (AnTT ≡)',
    category: 'logic',
    aliases: ['\\=='],
  },
  {
    trigger: '\\nequiv',
    symbol: '≢',
    description: 'Not path-equal (≢)',
    category: 'logic',
    aliases: ['\\!=='],
  },
  {
    trigger: '\\neq',
    symbol: '≠',
    description: 'Not equal (≠)',
    category: 'logic',
    aliases: ['\\ne'],
  },
  {
    trigger: '\\to',
    symbol: '→',
    description: 'Function / implication arrow (→)',
    category: 'operator',
    aliases: ['\\->', '\\arrow', '\\r'],
  },
  {
    trigger: '\\iff',
    symbol: '↔',
    description: 'Logical equivalence / bi-implication (↔)',
    category: 'logic',
    aliases: ['\\lr', '\\<->'],
  },
  {
    trigger: '\\mapsto',
    symbol: '↦',
    description: 'Eliminator branch / maps-to arrow (↦)',
    category: 'operator',
    aliases: ['\\|->', '\\maps'],
  },
  {
    trigger: '\\times',
    symbol: '×',
    description: 'Product / conjunction (×)',
    category: 'operator',
    aliases: ['\\x', '\\prod'],
  },
  {
    trigger: '\\bot',
    symbol: '⊥',
    description: 'Empty type / falsehood (⊥)',
    category: 'logic',
    aliases: ['\\false', '\\bottom'],
  },
  {
    trigger: '\\top',
    symbol: '⊤',
    description: 'Unit type / truth (⊤)',
    category: 'logic',
    aliases: ['\\true', '\\unit'],
  },
  {
    trigger: '\\neg',
    symbol: '¬',
    description: 'Logical negation (¬)',
    category: 'logic',
    aliases: ['\\not'],
  },
  {
    trigger: '\\land',
    symbol: '∧',
    description: 'Logical conjunction (∧)',
    category: 'logic',
    aliases: ['\\and'],
  },
  {
    trigger: '\\lor',
    symbol: '∨',
    description: 'Logical disjunction (∨)',
    category: 'logic',
    aliases: ['\\or'],
  },
  {
    trigger: '\\forall',
    symbol: '∀',
    description: 'Universal quantifier (∀)',
    category: 'logic',
    aliases: ['\\all'],
  },
  {
    trigger: '\\exists',
    symbol: '∃',
    description: 'Existential quantifier (∃)',
    category: 'logic',
    aliases: ['\\ex'],
  },
  {
    trigger: '\\vdash',
    symbol: '⊢',
    description: 'Turnstile / goal judgment (⊢)',
    category: 'type-theory',
    aliases: ['\\|-', '\\entails'],
  },
  {
    trigger: '\\coloneq',
    symbol: '≔',
    description: 'Definitional binding (≔)',
    category: 'type-theory',
    aliases: ['\\:=', '\\defeq'],
  },

  // Ordering
  {
    trigger: '\\le',
    symbol: '≤',
    description: 'Less than or equal (≤)',
    category: 'order',
    aliases: ['\\leq', '\\<='],
  },
  {
    trigger: '\\ge',
    symbol: '≥',
    description: 'Greater than or equal (≥)',
    category: 'order',
    aliases: ['\\geq', '\\>='],
  },

  // Algebraic & list operators
  {
    trigger: '\\cons',
    symbol: '∷',
    description: 'List cons (∷)',
    category: 'operator',
    aliases: ['\\::', '\\dcolon'],
  },
  {
    trigger: '\\bullet',
    symbol: '∙',
    description: 'Path composition (∙)',
    category: 'operator',
    aliases: ['\\cdot', '\\comp'],
  },
  {
    trigger: '\\circ',
    symbol: '∘',
    description: 'Function composition (∘)',
    category: 'operator',
  },
  {
    trigger: '\\uplus',
    symbol: '⊎',
    description: 'Disjoint sum / coproduct (⊎)',
    category: 'operator',
    aliases: ['\\sum', '\\disj'],
  },
  {
    trigger: '\\sqcap',
    symbol: '⊓',
    description: 'Lattice meet (⊓)',
    category: 'operator',
    aliases: ['\\meet'],
  },
  {
    trigger: '\\sqcup',
    symbol: '⊔',
    description: 'Lattice join (⊔)',
    category: 'operator',
    aliases: ['\\join'],
  },

  // Number sets & cubical sorts
  {
    trigger: '\\nat',
    symbol: 'ℕ',
    description: 'Natural numbers (ℕ)',
    category: 'set',
    aliases: ['\\N', '\\Nat'],
  },
  {
    trigger: '\\int',
    symbol: 'ℤ',
    description: 'Integers (ℤ)',
    category: 'set',
    aliases: ['\\Z', '\\Int'],
  },
  {
    trigger: '\\rat',
    symbol: 'ℚ',
    description: 'Rational numbers (ℚ)',
    category: 'set',
    aliases: ['\\Q'],
  },
  {
    trigger: '\\real',
    symbol: 'ℝ',
    description: 'Real numbers (ℝ)',
    category: 'set',
    aliases: ['\\R'],
  },
  {
    trigger: '\\I',
    symbol: '𝕀',
    description: 'Cubical interval sort (𝕀)',
    category: 'type-theory',
    aliases: ['\\interval'],
  },
  {
    trigger: '\\F',
    symbol: '𝔽',
    description: 'Cofibration sort (𝔽)',
    category: 'type-theory',
    aliases: ['\\cof'],
  },

  // Greek letters & universe level variables
  {
    trigger: '\\lambda',
    symbol: 'λ',
    description: 'Lambda abstraction (λ)',
    category: 'greek',
    aliases: ['\\lam', '\\fun'],
  },
  {
    trigger: '\\ell',
    symbol: 'ℓ',
    description: 'Universe level variable (ℓ)',
    category: 'type-theory',
    aliases: ['\\level'],
  },
  {
    trigger: '\\lvl',
    symbol: '𝓁',
    description: 'Script universe level (𝓁)',
    category: 'type-theory',
    aliases: ['\\scrl'],
  },
  { trigger: '\\alpha', symbol: 'α', description: 'Greek alpha (α)', category: 'greek' },
  { trigger: '\\beta', symbol: 'β', description: 'Greek beta (β)', category: 'greek' },
  { trigger: '\\gamma', symbol: 'γ', description: 'Greek gamma (γ)', category: 'greek' },
  { trigger: '\\delta', symbol: 'δ', description: 'Greek delta (δ)', category: 'greek' },
  { trigger: '\\sigma', symbol: 'σ', description: 'Greek sigma (σ)', category: 'greek' },
  { trigger: '\\pi', symbol: 'π', description: 'Greek pi (π)', category: 'greek' },
  { trigger: '\\Sigma', symbol: 'Σ', description: 'Dependent sum / Sigma (Σ)', category: 'greek' },
  { trigger: '\\Pi', symbol: 'Π', description: 'Dependent product / Pi (Π)', category: 'greek' },
  { trigger: '\\Omega', symbol: 'Ω', description: 'Greek Omega (Ω)', category: 'greek' },

  // AnTT delimiters & mixfix placeholder
  {
    trigger: '\\hole',
    symbol: '◌',
    description: 'Mixfix operator placeholder (◌)',
    category: 'delimiter',
    aliases: ['\\mix', '\\placeholder', '\\o'],
  },
  {
    trigger: '\\lbrace',
    symbol: '⦃',
    description: 'Left instance argument brace (⦃)',
    category: 'delimiter',
    aliases: ['\\{{', '\\instl'],
  },
  {
    trigger: '\\rbrace',
    symbol: '⦄',
    description: 'Right instance argument brace (⦄)',
    category: 'delimiter',
    aliases: ['\\}}', '\\instr'],
  },
  {
    trigger: '\\guil',
    symbol: '«',
    description: 'Left escaped identifier guillemet («)',
    category: 'delimiter',
    aliases: ['\\<<'],
  },
  {
    trigger: '\\guir',
    symbol: '»',
    description: 'Right escaped identifier guillemet (»)',
    category: 'delimiter',
    aliases: ['\\>>'],
  },
];

interface TriggerEntry {
  readonly trigger: string;
  readonly mapping: UnicodeMapping;
  readonly isCanonical: boolean;
}

const ALL_ENTRIES: readonly TriggerEntry[] = (() => {
  const entries: TriggerEntry[] = [];
  for (const mapping of UNICODE_MAPPINGS) {
    entries.push({ trigger: mapping.trigger, mapping, isCanonical: true });
    if (mapping.aliases) {
      for (const alias of mapping.aliases) {
        entries.push({ trigger: alias, mapping, isCanonical: false });
      }
    }
  }
  return entries;
})();

const TRIGGER_LOOKUP: ReadonlyMap<string, UnicodeMapping> = (() => {
  const map = new Map<string, UnicodeMapping>();
  for (const entry of ALL_ENTRIES) {
    if (!map.has(entry.trigger)) {
      map.set(entry.trigger, entry.mapping);
    }
  }
  return map;
})();

/** Flat map from every canonical and alias backslash trigger to its Unicode symbol. */
export const UNICODE_INPUT_MAP: Readonly<Record<string, string>> = (() => {
  const obj: Record<string, string> = {};
  for (const entry of ALL_ENTRIES) {
    obj[entry.trigger] = entry.mapping.symbol;
  }
  return Object.freeze(obj);
})();

const SHORTCUT_CHAR_RE = /^[A-Za-z0-9_<>=|:\-!{}]$/;

/**
 * Looks up a Unicode mapping by exact canonical or alias trigger
 * (with or without a leading backslash).
 */
export function lookupUnicodeSymbol(trigger: string): UnicodeMapping | undefined {
  const normalized = trigger.startsWith('\\') ? trigger : `\\${trigger}`;
  return TRIGGER_LOOKUP.get(normalized);
}

/**
 * Extracts an active `\\...` completion prefix immediately preceding `cursorColumn`
 * on `lineText`, or `undefined` if the cursor is not inside a backslash shortcut.
 */
export function extractBackslashPrefix(
  lineText: string,
  cursorColumn: number,
): BackslashPrefixMatch | undefined {
  const clampedEnd = Math.max(0, Math.min(cursorColumn, lineText.length));
  let pos = clampedEnd;
  while (pos > 0) {
    const ch = lineText[pos - 1];
    if (ch === undefined) {
      break;
    }
    if (ch === '\\') {
      // Ignore an escaped backslash (`\\`) immediately before the trigger.
      if (pos >= 2 && lineText[pos - 2] === '\\') {
        return undefined;
      }
      return {
        startColumn: pos - 1,
        endColumn: clampedEnd,
        trigger: lineText.slice(pos - 1, clampedEnd),
      };
    }
    if (!SHORTCUT_CHAR_RE.test(ch)) {
      return undefined;
    }
    pos -= 1;
  }
  return undefined;
}

/**
 * Returns ranked Unicode completion candidates for a given backslash prefix
 * (e.g. `\\`, `\\eq`, `\\lam`).
 */
export function findUnicodeCompletions(prefix: string): readonly UnicodeCompletionCandidate[] {
  const normalized = prefix.startsWith('\\') ? prefix : `\\${prefix}`;
  const lower = normalized.toLowerCase();

  if (normalized === '\\') {
    return UNICODE_MAPPINGS.map((mapping) => ({
      trigger: mapping.trigger,
      symbol: mapping.symbol,
      description: mapping.description,
      category: mapping.category,
      isCanonical: true,
    }));
  }

  interface ScoredCandidate {
    readonly score: number;
    readonly candidate: UnicodeCompletionCandidate;
  }

  const scored: ScoredCandidate[] = [];
  const seenSymbolTriggers = new Set<string>();

  for (const entry of ALL_ENTRIES) {
    const entryLower = entry.trigger.toLowerCase();
    let score: number | undefined;
    if (entry.trigger === normalized) {
      score = 0;
    } else if (entryLower === lower) {
      score = 1;
    } else if (entry.trigger.startsWith(normalized)) {
      score = entry.isCanonical ? 2 : 3;
    } else if (entryLower.startsWith(lower)) {
      score = entry.isCanonical ? 4 : 5;
    } else if (entry.isCanonical && entryLower.includes(lower.slice(1))) {
      score = 6;
    }

    if (score !== undefined) {
      const dedupeKey = `${entry.trigger}\0${entry.mapping.symbol}`;
      if (!seenSymbolTriggers.has(dedupeKey)) {
        seenSymbolTriggers.add(dedupeKey);
        scored.push({
          score,
          candidate: {
            trigger: entry.trigger,
            symbol: entry.mapping.symbol,
            description: entry.mapping.description,
            category: entry.mapping.category,
            isCanonical: entry.isCanonical,
          },
        });
      }
    }
  }

  scored.sort((a, b) => {
    if (a.score !== b.score) {
      return a.score - b.score;
    }
    if (a.candidate.trigger.length !== b.candidate.trigger.length) {
      return a.candidate.trigger.length - b.candidate.trigger.length;
    }
    return a.candidate.trigger.localeCompare(b.candidate.trigger);
  });

  return scored.map((item) => item.candidate);
}

/**
 * Produces editor-agnostic completion descriptors for the backslash trigger at
 * `(lineText, cursorColumn)`. Ready for thin wrapping in a VS Code
 * `CompletionItemProvider` during M2.
 */
export function getUnicodeCompletionDescriptors(
  lineText: string,
  cursorColumn: number,
): readonly UnicodeCompletionDescriptor[] {
  const match = extractBackslashPrefix(lineText, cursorColumn);
  if (!match) {
    return [];
  }
  const candidates = findUnicodeCompletions(match.trigger);
  return candidates.map((candidate, index) => ({
    label: `${candidate.trigger} → ${candidate.symbol}`,
    insertText: candidate.symbol,
    detail: candidate.description,
    filterText: candidate.trigger,
    sortText: String(index).padStart(4, '0'),
    startColumn: match.startColumn,
    endColumn: match.endColumn,
  }));
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const EXPAND_RE: RegExp = (() => {
  const sortedTriggers = [...TRIGGER_LOOKUP.keys()].sort((a, b) => b.length - a.length);
  const pattern = sortedTriggers.map(escapeRegExp).join('|');
  // Match a trigger when not immediately followed by an ASCII identifier char
  // (for alphabetic triggers) to avoid corrupting longer unknown words.
  return new RegExp(`(?<!\\\\)(?:${pattern})(?![A-Za-z0-9_])`, 'g');
})();

/**
 * Expands known backslash shortcuts in `text` into their Unicode symbols
 * (e.g. `"a \\le b \\to a \\equiv b"` -> `"a ≤ b → a ≡ b"`).
 */
export function expandUnicodeShortcuts(text: string): string {
  return text.replace(EXPAND_RE, (matched) => TRIGGER_LOOKUP.get(matched)?.symbol ?? matched);
}
