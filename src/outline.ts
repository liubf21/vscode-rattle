/**
 * Pure, testable DocumentSymbol outline extractor for Rattle (`.rt`) and AnTT (`.antt`).
 *
 * Design:
 * - Zero Node.js or VS Code runtime dependencies so unit tests execute directly
 *   in Vitest and M2 can trivially convert `OutlineSymbol` trees into
 *   `vscode.DocumentSymbol` instances.
 * - Masks comments and strings while preserving exact character offsets and
 *   newlines so nested comments (`/* ... *\/`, `{- ... -}`) and string literals
 *   never produce phantom symbols or corrupt brace depth tracking.
 */

import { ANTT_LANGUAGE_ID, RATTLE_LANGUAGE_ID } from './protocol.js';

export type OutlineLanguageId = typeof RATTLE_LANGUAGE_ID | typeof ANTT_LANGUAGE_ID;

export type OutlineSymbolKind =
  | 'module'
  | 'function'
  | 'method'
  | 'struct'
  | 'enum'
  | 'trait'
  | 'impl'
  | 'type'
  | 'constant'
  | 'field'
  | 'ghost'
  | 'contract'
  | 'data'
  | 'record'
  | 'constructor'
  | 'abbrev'
  | 'def'
  | 'axiom'
  | 'operator';

/** 0-based line and character position (matches VS Code `Position`). */
export interface OutlinePosition {
  readonly line: number;
  readonly character: number;
}

/** 0-based inclusive-start / exclusive-end range (matches VS Code `Range`). */
export interface OutlineRange {
  readonly start: OutlinePosition;
  readonly end: OutlinePosition;
}

export interface OutlineSymbol {
  readonly name: string;
  readonly detail?: string;
  readonly kind: OutlineSymbolKind;
  readonly range: OutlineRange;
  readonly selectionRange: OutlineRange;
  readonly children: readonly OutlineSymbol[];
}

// ---------------------------------------------------------------------------
// Shared line-index & offset conversion utilities
// ---------------------------------------------------------------------------

class LineIndex {
  private readonly lineStarts: number[];
  private readonly totalLength: number;

  constructor(text: string) {
    this.totalLength = text.length;
    const starts = [0];
    for (let i = 0; i < text.length; i += 1) {
      if (text[i] === '\n') {
        starts.push(i + 1);
      }
    }
    this.lineStarts = starts;
  }

  positionAt(offset: number): OutlinePosition {
    const clamped = Math.max(0, Math.min(offset, this.totalLength));
    let low = 0;
    let high = this.lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      const start = this.lineStarts[mid] ?? 0;
      if (start <= clamped) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    const lineStart = this.lineStarts[low] ?? 0;
    return { line: low, character: clamped - lineStart };
  }

  rangeFromOffsets(startOffset: number, endOffset: number): OutlineRange {
    const safeStart = Math.max(0, Math.min(startOffset, this.totalLength));
    const safeEnd = Math.max(safeStart, Math.min(endOffset, this.totalLength));
    return {
      start: this.positionAt(safeStart),
      end: this.positionAt(safeEnd),
    };
  }
}

function findMatchingBrace(masked: string, openOffset: number, limitOffset: number): number {
  let depth = 0;
  for (let i = openOffset; i < limitOffset; i += 1) {
    const ch = masked[i];
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return Math.max(openOffset, limitOffset - 1);
}

function compactWhitespace(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function truncateDetail(raw: string, maxLen = 80): string {
  const cleaned = compactWhitespace(raw);
  if (cleaned.length <= maxLen) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

// ---------------------------------------------------------------------------
// Rattle (.rt) masking and outline extraction
// ---------------------------------------------------------------------------

/**
 * Masks Rattle comments (`//`, nested `/* ... *\/`) and string/char literals
 * with spaces while preserving `\n` and exact byte/character offsets.
 */
function maskRattleSource(source: string): string {
  const out: string[] = new Array<string>(source.length);
  let i = 0;
  const n = source.length;

  while (i < n) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';

    // Line comment
    if (ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') {
        out[i] = ' ';
        i += 1;
      }
      continue;
    }

    // Nested block comment
    if (ch === '/' && next === '*') {
      let depth = 1;
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < n && depth > 0) {
        const cur = source[i] ?? '';
        const nxt = source[i + 1] ?? '';
        if (cur === '/' && nxt === '*') {
          depth += 1;
          out[i] = ' ';
          out[i + 1] = ' ';
          i += 2;
        } else if (cur === '*' && nxt === '/') {
          depth -= 1;
          out[i] = ' ';
          out[i + 1] = ' ';
          i += 2;
        } else {
          out[i] = cur === '\n' ? '\n' : ' ';
          i += 1;
        }
      }
      continue;
    }

    // Raw string: r"...", r#"..."#, br#"..."#
    if (
      (ch === 'r' || (ch === 'b' && next === 'r')) &&
      (i === 0 || !/[A-Za-z0-9_]/.test(source[i - 1] ?? ''))
    ) {
      let j = ch === 'b' ? i + 2 : i + 1;
      let hashes = 0;
      while (j < n && source[j] === '#') {
        hashes += 1;
        j += 1;
      }
      if (j < n && source[j] === '"') {
        for (let k = i; k <= j; k += 1) {
          out[k] = ' ';
        }
        i = j + 1;
        while (i < n) {
          const cur = source[i] ?? '';
          out[i] = cur === '\n' ? '\n' : ' ';
          if (cur === '"') {
            let closeHashes = 0;
            while (closeHashes < hashes && source[i + 1 + closeHashes] === '#') {
              closeHashes += 1;
            }
            if (closeHashes === hashes) {
              for (let k = 1; k <= hashes; k += 1) {
                out[i + k] = ' ';
              }
              i += 1 + hashes;
              break;
            }
          }
          i += 1;
        }
        continue;
      }
    }

    // Double-quoted string (keep ABI strings in `extern "C"` readable? No, mask content to avoid braces)
    if (ch === '"') {
      out[i] = ' ';
      i += 1;
      while (i < n) {
        const cur = source[i] ?? '';
        if (cur === '\\' && i + 1 < n) {
          out[i] = ' ';
          out[i + 1] = source[i + 1] === '\n' ? '\n' : ' ';
          i += 2;
          continue;
        }
        out[i] = cur === '\n' ? '\n' : ' ';
        i += 1;
        if (cur === '"') {
          break;
        }
      }
      continue;
    }

    // Character literal (avoid masking lifetimes like `'a` or `'static`)
    if (ch === "'") {
      if (next === '\\') {
        let j = i + 2;
        while (j < n && source[j] !== "'" && source[j] !== '\n' && j - i <= 10) {
          j += 1;
        }
        if (j < n && source[j] === "'") {
          for (let k = i; k <= j; k += 1) {
            out[k] = ' ';
          }
          i = j + 1;
          continue;
        }
      } else if (i + 2 < n && next !== '\n' && source[i + 2] === "'") {
        out[i] = ' ';
        out[i + 1] = ' ';
        out[i + 2] = ' ';
        i += 3;
        continue;
      }
    }

    out[i] = ch;
    i += 1;
  }

  return out.join('');
}

const RATTLE_CONTRACT_RE =
  /\b(requires\*?|ensures\*?|always\s+io|total_if|panics_only_if|canceled|spec)(?:\s+(io|[A-Za-z_][A-Za-z0-9_]*))?\s*\{/g;

/**
 * Extracts `requires`, `ensures`, `panics_only_if`, `total_if`, etc. clauses
 * appearing in a function/method signature header slice before its body `{` or `;`.
 */
function extractFunctionContracts(
  source: string,
  masked: string,
  lineIndex: LineIndex,
  headerStart: number,
  headerEnd: number,
): OutlineSymbol[] {
  const contracts: OutlineSymbol[] = [];
  let cursor = headerStart;

  while (cursor < headerEnd) {
    RATTLE_CONTRACT_RE.lastIndex = cursor;
    const match = RATTLE_CONTRACT_RE.exec(masked);
    if (!match || match.index >= headerEnd) {
      break;
    }

    const keyword = compactWhitespace(match[1] ?? '');
    const qualifier = match[2];
    const openBraceOffset = match.index + match[0].length - 1;
    const closeBraceOffset = findMatchingBrace(masked, openBraceOffset, headerEnd);
    const bodyRaw = source.slice(openBraceOffset + 1, closeBraceOffset);
    const name = qualifier ? `${keyword} ${qualifier}` : keyword;
    const detail = truncateDetail(bodyRaw);

    const symbol: OutlineSymbol = {
      name,
      ...(detail.length > 0 ? { detail } : {}),
      kind: 'contract',
      range: lineIndex.rangeFromOffsets(match.index, closeBraceOffset + 1),
      selectionRange: lineIndex.rangeFromOffsets(match.index, match.index + name.length),
      children: [],
    };
    contracts.push(symbol);
    cursor = closeBraceOffset + 1;
  }

  return contracts;
}

/**
 * Finds the start of the function body `{` or terminating `;` after a `fn`
 * signature, skipping over any contract clause `{ ... }` blocks along the way.
 */
function locateFunctionBodyDelimiter(
  masked: string,
  afterFnName: number,
  limitOffset: number,
): { readonly kind: 'brace' | 'semi' | 'eof'; readonly offset: number } {
  let parenDepth = 0;
  let angleDepth = 0;
  let bracketDepth = 0;
  let i = afterFnName;

  while (i < limitOffset) {
    const ch = masked[i] ?? '';
    if (ch === '(') {
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      i += 1;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      i += 1;
      continue;
    }
    if (ch === '<' && parenDepth === 0) {
      angleDepth += 1;
      i += 1;
      continue;
    }
    if (ch === '>' && parenDepth === 0 && angleDepth > 0 && masked[i - 1] !== '-') {
      angleDepth -= 1;
      i += 1;
      continue;
    }

    if (parenDepth === 0 && bracketDepth === 0 && angleDepth === 0) {
      if (ch === ';') {
        return { kind: 'semi', offset: i };
      }
      if (ch === '{') {
        // Determine whether this `{` belongs to a contract clause (`requires {`, `ensures foo {`, etc.)
        const prefix = masked.slice(Math.max(afterFnName, i - 64), i);
        const isContractBrace =
          /\b(?:requires\*?|ensures\*?|always\s+io|total_if|panics_only_if|canceled|spec)(?:\s+(?:io|[A-Za-z_][A-Za-z0-9_]*))?\s*$/.test(
            prefix,
          );
        if (isContractBrace) {
          const closeBrace = findMatchingBrace(masked, i, limitOffset);
          i = closeBrace + 1;
          continue;
        }
        return { kind: 'brace', offset: i };
      }
    }

    i += 1;
  }

  return { kind: 'eof', offset: limitOffset };
}

function findNextTopLevelDelimiter(
  masked: string,
  startOffset: number,
  limitOffset: number,
): { readonly kind: 'brace' | 'semi' | 'eof'; readonly offset: number } {
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let i = startOffset; i < limitOffset; i += 1) {
    const ch = masked[i];
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (ch === '[') {
      bracketDepth += 1;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (parenDepth === 0 && bracketDepth === 0) {
      if (ch === '{') {
        return { kind: 'brace', offset: i };
      }
      if (ch === ';') {
        return { kind: 'semi', offset: i };
      }
    }
  }
  return { kind: 'eof', offset: limitOffset };
}

type RattleContainerMode = 'root' | 'mod' | 'impl' | 'trait' | 'struct' | 'enum';

const RATTLE_ITEM_RE =
  /(?:^|\n)[ \t]*(?:(?:pub(?:\s*\([^)]*\))?)\s+)?(?:(?:default|const|async|unsafe|asm|extern(?:\s+[^\s{;]+)?)\s+)*(fn|struct|enum|trait|impl|mod|type|const|static|ghost)\b/g;

function extractRattleContainer(
  source: string,
  masked: string,
  lineIndex: LineIndex,
  startOffset: number,
  endOffset: number,
  mode: RattleContainerMode,
): OutlineSymbol[] {
  if (mode === 'enum') {
    return extractEnumVariants(source, masked, lineIndex, startOffset, endOffset);
  }

  const symbols: OutlineSymbol[] = [];
  let cursor = startOffset;

  while (cursor < endOffset) {
    RATTLE_ITEM_RE.lastIndex = cursor;
    const match = RATTLE_ITEM_RE.exec(masked);
    if (!match || match.index >= endOffset) {
      break;
    }

    // Advance past leading newline/spaces for accurate symbol start offset.
    let declStart = match.index;
    while (declStart < endOffset && (masked[declStart] === '\n' || masked[declStart] === ' ' || masked[declStart] === '\t')) {
      declStart += 1;
    }

    const keyword = match[1] ?? '';
    const afterKeyword = match.index + match[0].length;

    if (mode === 'struct') {
      if (keyword === 'ghost') {
        const ghostResult = parseGhostMember(source, masked, lineIndex, declStart, afterKeyword, endOffset);
        if (ghostResult) {
          symbols.push(ghostResult.symbol);
          cursor = ghostResult.nextOffset;
          continue;
        }
      }
      cursor = afterKeyword;
      continue;
    }

    if (keyword === 'ghost') {
      // Skip file-level `ghost { from ... use ... };` imports; extract named ghost members.
      const restTrimmed = masked.slice(afterKeyword, endOffset).trimStart();
      if (restTrimmed.startsWith('{')) {
        const openBrace = masked.indexOf('{', afterKeyword);
        const closeBrace = openBrace >= 0 ? findMatchingBrace(masked, openBrace, endOffset) : afterKeyword;
        cursor = closeBrace + 1;
        continue;
      }
      const ghostResult = parseGhostMember(source, masked, lineIndex, declStart, afterKeyword, endOffset);
      if (ghostResult) {
        symbols.push(ghostResult.symbol);
        cursor = ghostResult.nextOffset;
        continue;
      }
      cursor = afterKeyword;
      continue;
    }

    if (keyword === 'fn') {
      const nameMatch = /^\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(masked.slice(afterKeyword, endOffset));
      if (!nameMatch) {
        cursor = afterKeyword;
        continue;
      }
      const fnName = nameMatch[1] ?? '';
      const nameStart = afterKeyword + nameMatch[0].length - fnName.length;
      const nameEnd = nameStart + fnName.length;
      const bodyDelim = locateFunctionBodyDelimiter(masked, nameEnd, endOffset);
      const contracts = extractFunctionContracts(source, masked, lineIndex, nameEnd, bodyDelim.offset);

      let declEnd: number;
      if (bodyDelim.kind === 'brace') {
        declEnd = findMatchingBrace(masked, bodyDelim.offset, endOffset) + 1;
      } else if (bodyDelim.kind === 'semi') {
        declEnd = bodyDelim.offset + 1;
      } else {
        declEnd = bodyDelim.offset;
      }

      const kind: OutlineSymbolKind = mode === 'impl' || mode === 'trait' ? 'method' : 'function';
      const detail = extractRattleFnDetail(source, declStart, nameStart, bodyDelim.offset);

      symbols.push({
        name: fnName,
        ...(detail.length > 0 ? { detail } : {}),
        kind,
        range: lineIndex.rangeFromOffsets(declStart, declEnd),
        selectionRange: lineIndex.rangeFromOffsets(nameStart, nameEnd),
        children: contracts,
      });
      cursor = Math.max(declEnd, nameEnd);
      continue;
    }

    if (keyword === 'impl') {
      const delim = findNextTopLevelDelimiter(masked, afterKeyword, endOffset);
      const headerRaw = compactWhitespace(source.slice(declStart, delim.offset));
      const headerName = truncateDetail(headerRaw, 64);
      const selEnd = Math.min(declStart + Math.max(4, headerName.length), delim.offset);

      if (delim.kind === 'brace') {
        const closeBrace = findMatchingBrace(masked, delim.offset, endOffset);
        const children = extractRattleContainer(
          source,
          masked,
          lineIndex,
          delim.offset + 1,
          closeBrace,
          'impl',
        );
        symbols.push({
          name: headerName,
          kind: 'impl',
          range: lineIndex.rangeFromOffsets(declStart, closeBrace + 1),
          selectionRange: lineIndex.rangeFromOffsets(declStart, selEnd),
          children,
        });
        cursor = closeBrace + 1;
      } else {
        cursor = delim.offset + 1;
      }
      continue;
    }

    if (keyword === 'struct' || keyword === 'enum' || keyword === 'trait' || keyword === 'mod') {
      const nameMatch = /^\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(masked.slice(afterKeyword, endOffset));
      if (!nameMatch) {
        cursor = afterKeyword;
        continue;
      }
      const itemName = nameMatch[1] ?? '';
      const nameStart = afterKeyword + nameMatch[0].length - itemName.length;
      const nameEnd = nameStart + itemName.length;
      const delim = findNextTopLevelDelimiter(masked, nameEnd, endOffset);

      const kindMap: Record<'struct' | 'enum' | 'trait' | 'mod', OutlineSymbolKind> = {
        struct: 'struct',
        enum: 'enum',
        trait: 'trait',
        mod: 'module',
      };

      if (delim.kind === 'brace') {
        const closeBrace = findMatchingBrace(masked, delim.offset, endOffset);
        const children = extractRattleContainer(
          source,
          masked,
          lineIndex,
          delim.offset + 1,
          closeBrace,
          keyword,
        );
        symbols.push({
          name: itemName,
          kind: kindMap[keyword],
          range: lineIndex.rangeFromOffsets(declStart, closeBrace + 1),
          selectionRange: lineIndex.rangeFromOffsets(nameStart, nameEnd),
          children,
        });
        cursor = closeBrace + 1;
      } else {
        const declEnd = delim.kind === 'semi' ? delim.offset + 1 : delim.offset;
        symbols.push({
          name: itemName,
          kind: kindMap[keyword],
          range: lineIndex.rangeFromOffsets(declStart, declEnd),
          selectionRange: lineIndex.rangeFromOffsets(nameStart, nameEnd),
          children: [],
        });
        cursor = Math.max(declEnd, nameEnd);
      }
      continue;
    }

    if (keyword === 'type' || keyword === 'const' || keyword === 'static') {
      const nameMatch = /^\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(masked.slice(afterKeyword, endOffset));
      if (!nameMatch) {
        cursor = afterKeyword;
        continue;
      }
      const itemName = nameMatch[1] ?? '';
      const nameStart = afterKeyword + nameMatch[0].length - itemName.length;
      const nameEnd = nameStart + itemName.length;
      const semi = masked.indexOf(';', nameEnd);
      const declEnd = semi >= 0 && semi < endOffset ? semi + 1 : nameEnd;
      symbols.push({
        name: itemName,
        kind: keyword === 'type' ? 'type' : 'constant',
        range: lineIndex.rangeFromOffsets(declStart, declEnd),
        selectionRange: lineIndex.rangeFromOffsets(nameStart, nameEnd),
        children: [],
      });
      cursor = Math.max(declEnd, nameEnd);
      continue;
    }

    cursor = afterKeyword;
  }

  return symbols;
}

function parseGhostMember(
  source: string,
  masked: string,
  lineIndex: LineIndex,
  declStart: number,
  afterGhost: number,
  limitOffset: number,
): { readonly symbol: OutlineSymbol; readonly nextOffset: number } | undefined {
  const memberMatch = /^\s+([A-Za-z_][A-Za-z0-9_]*)\s*([:=])\s*\{/.exec(
    masked.slice(afterGhost, limitOffset),
  );
  if (!memberMatch) {
    return undefined;
  }
  const name = memberMatch[1] ?? '';
  const nameOffsetInSlice = memberMatch[0].indexOf(name);
  const nameStart = afterGhost + nameOffsetInSlice;
  const nameEnd = nameStart + name.length;
  const openBrace = afterGhost + memberMatch[0].length - 1;
  const closeBrace = findMatchingBrace(masked, openBrace, limitOffset);
  let declEnd = closeBrace + 1;
  if (masked[declEnd] === ';' || masked[declEnd] === ',') {
    declEnd += 1;
  }
  const detail = truncateDetail(source.slice(openBrace + 1, closeBrace));
  return {
    symbol: {
      name: `ghost ${name}`,
      ...(detail.length > 0 ? { detail } : {}),
      kind: 'ghost',
      range: lineIndex.rangeFromOffsets(declStart, declEnd),
      selectionRange: lineIndex.rangeFromOffsets(nameStart, nameEnd),
      children: [],
    },
    nextOffset: declEnd,
  };
}

function extractEnumVariants(
  _source: string,
  masked: string,
  lineIndex: LineIndex,
  startOffset: number,
  endOffset: number,
): OutlineSymbol[] {
  const variants: OutlineSymbol[] = [];
  let i = startOffset;
  let depth = 0;

  while (i < endOffset) {
    // Skip whitespace & attributes
    while (i < endOffset && /\s/.test(masked[i] ?? '')) {
      i += 1;
    }
    if (i >= endOffset) {
      break;
    }
    if (masked[i] === '#' && masked[i + 1] === '[') {
      const closeBracket = masked.indexOf(']', i + 2);
      if (closeBracket < 0 || closeBracket >= endOffset) {
        break;
      }
      i = closeBracket + 1;
      continue;
    }

    const nameMatch = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(masked.slice(i, endOffset));
    if (!nameMatch) {
      i += 1;
      continue;
    }
    const name = nameMatch[1] ?? '';
    const nameStart = i;
    const nameEnd = i + name.length;
    i = nameEnd;

    // Scan to comma at depth 0 or endOffset
    while (i < endOffset) {
      const ch = masked[i];
      if (ch === '(' || ch === '{' || ch === '[') {
        depth += 1;
      } else if (ch === ')' || ch === '}' || ch === ']') {
        depth = Math.max(0, depth - 1);
      } else if (ch === ',' && depth === 0) {
        i += 1;
        break;
      }
      i += 1;
    }

    variants.push({
      name,
      kind: 'constructor',
      range: lineIndex.rangeFromOffsets(nameStart, i),
      selectionRange: lineIndex.rangeFromOffsets(nameStart, nameEnd),
      children: [],
    });
  }

  return variants;
}

function extractRattleFnDetail(
  source: string,
  declStart: number,
  nameStart: number,
  bodyOffset: number,
): string {
  const prefix = source.slice(declStart, nameStart);
  const tags: string[] = [];
  if (/\basm\b/.test(prefix)) {
    tags.push('asm');
  }
  if (/\bunsafe\b/.test(prefix)) {
    tags.push('unsafe');
  }
  if (/\bextern\b/.test(prefix)) {
    tags.push('extern');
  }

  // Extract parameter & return signature up to first contract clause or body
  const sigSlice = source.slice(nameStart, bodyOffset);
  const parenStart = sigSlice.indexOf('(');
  if (parenStart >= 0) {
    let depth = 0;
    let parenEnd = -1;
    for (let i = parenStart; i < sigSlice.length; i += 1) {
      if (sigSlice[i] === '(') {
        depth += 1;
      } else if (sigSlice[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          parenEnd = i;
          break;
        }
      }
    }
    if (parenEnd >= 0) {
      const afterParen = sigSlice.slice(parenEnd + 1);
      const retMatch = /^\s*(->\s*[^\n{;]+)/.exec(afterParen);
      const sig = `${sigSlice.slice(parenStart, parenEnd + 1)}${retMatch ? ` ${retMatch[1]}` : ''}`;
      const prefixLabel = tags.length > 0 ? `${tags.join(' ')} ` : '';
      return truncateDetail(`${prefixLabel}${sig}`);
    }
  }

  return tags.join(' ');
}

/**
 * Extracts a structured document outline for a Rattle (`.rt`) source file.
 */
export function extractRattleOutline(source: string): OutlineSymbol[] {
  const masked = maskRattleSource(source);
  const lineIndex = new LineIndex(source);
  return extractRattleContainer(source, masked, lineIndex, 0, source.length, 'root');
}

// ---------------------------------------------------------------------------
// AnTT (.antt) masking and outline extraction
// ---------------------------------------------------------------------------

const ANTT_LINE_COMMENT_PRECEDERS = new Set([
  ' ',
  '\t',
  '\r',
  '\n',
  '"',
  '(',
  ')',
  ',',
  '.',
  ';',
  '@',
  '{',
  '}',
  '«',
  '»',
  '⦃',
  '⦄',
]);

/**
 * Masks AnTT comments (nested `{- ... -}` and delimiter-preceded `-- ...`) and
 * string/byte literals with spaces while preserving `\n` and exact offsets.
 */
function maskAnttSource(source: string): string {
  const out: string[] = new Array<string>(source.length);
  let i = 0;
  const n = source.length;

  while (i < n) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';

    // Nested block comment `{- ... -}`
    if (ch === '{' && next === '-') {
      let depth = 1;
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < n && depth > 0) {
        const cur = source[i] ?? '';
        const nxt = source[i + 1] ?? '';
        if (cur === '{' && nxt === '-') {
          depth += 1;
          out[i] = ' ';
          out[i + 1] = ' ';
          i += 2;
        } else if (cur === '-' && nxt === '}') {
          depth -= 1;
          out[i] = ' ';
          out[i + 1] = ' ';
          i += 2;
        } else {
          out[i] = cur === '\n' ? '\n' : ' ';
          i += 1;
        }
      }
      continue;
    }

    // Delimiter-preceded line comment `-- ...`
    if (
      ch === '-' &&
      next === '-' &&
      (i === 0 || ANTT_LINE_COMMENT_PRECEDERS.has(source[i - 1] ?? ''))
    ) {
      while (i < n && source[i] !== '\n') {
        out[i] = ' ';
        i += 1;
      }
      continue;
    }

    // Double-quoted string
    if (ch === '"') {
      out[i] = ' ';
      i += 1;
      while (i < n) {
        const cur = source[i] ?? '';
        if (cur === '\\' && i + 1 < n) {
          out[i] = ' ';
          out[i + 1] = source[i + 1] === '\n' ? '\n' : ' ';
          i += 2;
          continue;
        }
        out[i] = cur === '\n' ? '\n' : ' ';
        i += 1;
        if (cur === '"') {
          break;
        }
      }
      continue;
    }

    // Byte literal `b'a'` / `b'\x7F'`
    if (ch === 'b' && next === "'") {
      let j = i + 2;
      if (source[j] === '\\') {
        j += 2;
        while (j < n && source[j] !== "'" && source[j] !== '\n' && j - i <= 8) {
          j += 1;
        }
      } else {
        j += 1;
      }
      if (j < n && source[j] === "'") {
        for (let k = i; k <= j; k += 1) {
          out[k] = ' ';
        }
        i = j + 1;
        continue;
      }
    }

    out[i] = ch;
    i += 1;
  }

  return out.join('');
}

interface LineSlice {
  readonly lineNumber: number;
  readonly raw: string;
  readonly masked: string;
  readonly indent: number;
  readonly trimmedMasked: string;
  readonly trimmedRaw: string;
  readonly startOffset: number;
  readonly endOffset: number;
}

function splitLinesWithOffsets(source: string, masked: string): LineSlice[] {
  const lines: LineSlice[] = [];
  let lineNumber = 0;
  let offset = 0;

  while (offset <= source.length) {
    const nl = source.indexOf('\n', offset);
    const endOffset = nl === -1 ? source.length : nl;
    const raw = source.slice(offset, endOffset);
    const maskedLine = masked.slice(offset, endOffset);
    const trimmedMasked = maskedLine.trim();
    const indent = maskedLine.length - maskedLine.trimStart().length;

    lines.push({
      lineNumber,
      raw,
      masked: maskedLine,
      indent,
      trimmedMasked,
      trimmedRaw: raw.trim(),
      startOffset: offset,
      endOffset,
    });

    if (nl === -1) {
      break;
    }
    offset = nl + 1;
    lineNumber += 1;
  }

  return lines;
}

const ANTT_IDENT = '«[^»]+»|[^\\s"(),.;@{}«»⦃⦄\\[\\]:=|]+';
const ANTT_MOD_RE = new RegExp(`^(mod|module)\\s+(${ANTT_IDENT})(.*)$`);
const ANTT_DATA_RE = new RegExp(`^data\\s+(${ANTT_IDENT})(.*)$`);
const ANTT_RECORD_DECL_RE = new RegExp(`^record\\s+(${ANTT_IDENT})(?=\\s)(.*)\\bwhere\\s*$`);
const ANTT_AXIOM_RE = new RegExp(`^axiom\\s+(${ANTT_IDENT})\\s*:(.*)$`);
const ANTT_ABBREV_RE = new RegExp(
  `^(?:(?:pattern|instance|unfoldable|pub)\\s+){0,3}abbrev\\s+(?:(?:pattern|instance|unfoldable|pub)\\s+){0,3}(${ANTT_IDENT})(?:\\s*(?:\\{|⦃|:)(.*))?$`,
);
const ANTT_DEF_KW_RE = new RegExp(`^(?:pub\\s+)?def\\s+(${ANTT_IDENT})(.*)$`);
const ANTT_INFIX_RE = new RegExp(`^(infixl|infixr|infix)\\s+(\\d+)\\s+(${ANTT_IDENT})\\s*$`);
const ANTT_TYPED_DECL_RE = new RegExp(
  `^((?:(?:pattern|instance|unfoldable|pub)\\s+){0,4})(${ANTT_IDENT})(?:\\s*(\\{[^}]*\\}|⦃[^⦄]*⦄))*\\s*:(.*)$`,
);
const ANTT_IND_MEMBER_RE = new RegExp(`^(${ANTT_IDENT})\\s*:(.*)$`);
const ANTT_RECORD_FIELD_RE = new RegExp(`^(${ANTT_IDENT})\\s*=(.*)$`);

const ANTT_NON_DECL_STARTERS = new Set([
  'from',
  'use',
  'open',
  'unfolding',
  'unfold',
  'where',
  'let',
  'in',
  'do',
  'elim',
  'mutual',
  'deriving',
  'ruleset',
  'package',
  'data',
  'record',
  'mod',
  'module',
  'axiom',
  'abbrev',
  'def',
  'infix',
  'infixl',
  'infixr',
]);

function extractIndentedTypeMembers(
  lines: readonly LineSlice[],
  startLineIdx: number,
  parentIndent: number,
  childKind: 'constructor' | 'field',
): { readonly children: OutlineSymbol[]; readonly lastLineIdx: number } {
  const children: OutlineSymbol[] = [];
  let lastLineIdx = startLineIdx - 1;

  for (let i = startLineIdx; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) {
      break;
    }
    if (line.trimmedMasked.length === 0) {
      continue;
    }
    if (line.indent <= parentIndent) {
      break;
    }

    const memberMatch = ANTT_IND_MEMBER_RE.exec(line.trimmedMasked);
    if (memberMatch) {
      const name = memberMatch[1] ?? '';
      const nameCol = line.indent;
      const typeRaw = line.raw.slice(nameCol + name.length).replace(/^\s*:\s*/, '');
      const detail = truncateDetail(typeRaw);
      children.push({
        name,
        ...(detail.length > 0 ? { detail } : {}),
        kind: childKind,
        range: {
          start: { line: line.lineNumber, character: nameCol },
          end: { line: line.lineNumber, character: line.raw.length },
        },
        selectionRange: {
          start: { line: line.lineNumber, character: nameCol },
          end: { line: line.lineNumber, character: nameCol + name.length },
        },
        children: [],
      });
    }
    lastLineIdx = i;
  }

  return { children, lastLineIdx };
}

/**
 * Checks if a declaration `name` is immediately followed by an equation
 * `name = record { field = ...; }` and extracts its record fields as children.
 */
function extractFollowingRecordLiteralFields(
  lines: readonly LineSlice[],
  startLineIdx: number,
  declName: string,
): { readonly children: OutlineSymbol[]; readonly lastLineIdx: number } | undefined {
  let idx = startLineIdx;
  while (idx < lines.length) {
    const line = lines[idx];
    if (!line) {
      return undefined;
    }
    if (line.trimmedMasked.length === 0 || line.trimmedMasked.startsWith('unfolding ')) {
      idx += 1;
      continue;
    }
    break;
  }

  const eqLine = lines[idx];
  if (!eqLine) {
    return undefined;
  }
  const expectedPrefix = `${declName} = record {`;
  if (!eqLine.trimmedMasked.startsWith(expectedPrefix)) {
    return undefined;
  }

  const children: OutlineSymbol[] = [];
  let braceDepth = 0;
  let fieldIndent: number | undefined;
  let lastLineIdx = idx;

  for (let i = idx; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) {
      break;
    }
    if (i > idx && braceDepth === 1 && line.trimmedMasked.length > 0 && !line.trimmedMasked.startsWith('}')) {
      const fieldMatch = ANTT_RECORD_FIELD_RE.exec(line.trimmedMasked);
      if (fieldMatch && (fieldIndent === undefined || line.indent === fieldIndent)) {
        const fieldName = fieldMatch[1] ?? '';
        if (!ANTT_NON_DECL_STARTERS.has(fieldName)) {
          if (fieldIndent === undefined) {
            fieldIndent = line.indent;
          }
          const col = line.indent;
          const rhsRaw = line.raw.slice(col + fieldName.length).replace(/^\s*=\s*/, '').replace(/;\s*$/, '');
          const detail = truncateDetail(rhsRaw);
          children.push({
            name: fieldName,
            ...(detail.length > 0 ? { detail } : {}),
            kind: 'field',
            range: {
              start: { line: line.lineNumber, character: col },
              end: { line: line.lineNumber, character: line.raw.length },
            },
            selectionRange: {
              start: { line: line.lineNumber, character: col },
              end: { line: line.lineNumber, character: col + fieldName.length },
            },
            children: [],
          });
        }
      }
    }

    for (const ch of line.masked) {
      if (ch === '{') {
        braceDepth += 1;
      } else if (ch === '}') {
        braceDepth -= 1;
      }
    }
    lastLineIdx = i;
    if (braceDepth <= 0) {
      break;
    }
  }

  return { children, lastLineIdx };
}

/**
 * Extracts a structured document outline for an AnTT (`.antt`) source file.
 */
export function extractAnttOutline(source: string): OutlineSymbol[] {
  const masked = maskAnttSource(source);
  const lines = splitLinesWithOffsets(source, masked);
  const symbols: OutlineSymbol[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || line.trimmedMasked.length === 0) {
      continue;
    }
    // Only top-level declarations (indent === 0)
    if (line.indent > 0) {
      continue;
    }

    const trimmed = line.trimmedMasked;

    // 1. `mod <name> ...` / `module <name> ...`
    const modMatch = ANTT_MOD_RE.exec(trimmed);
    if (modMatch) {
      const name = modMatch[2] ?? '';
      const nameCol = line.masked.indexOf(name, (modMatch[1] ?? '').length);
      const rest = truncateDetail(line.raw.slice(nameCol + name.length));
      symbols.push({
        name,
        ...(rest.length > 0 ? { detail: rest } : {}),
        kind: 'module',
        range: {
          start: { line: line.lineNumber, character: 0 },
          end: { line: line.lineNumber, character: line.raw.length },
        },
        selectionRange: {
          start: { line: line.lineNumber, character: Math.max(0, nameCol) },
          end: { line: line.lineNumber, character: Math.max(0, nameCol) + name.length },
        },
        children: [],
      });
      continue;
    }

    // 2. `data <name> ... where`
    const dataMatch = ANTT_DATA_RE.exec(trimmed);
    if (dataMatch) {
      const name = dataMatch[1] ?? '';
      const nameCol = line.masked.indexOf(name, 4);
      const members = extractIndentedTypeMembers(lines, i + 1, line.indent, 'constructor');
      const endLine = lines[Math.max(i, members.lastLineIdx)] ?? line;
      const detail = truncateDetail(line.raw.slice(nameCol + name.length));
      symbols.push({
        name,
        ...(detail.length > 0 ? { detail } : {}),
        kind: 'data',
        range: {
          start: { line: line.lineNumber, character: 0 },
          end: { line: endLine.lineNumber, character: endLine.raw.length },
        },
        selectionRange: {
          start: { line: line.lineNumber, character: Math.max(0, nameCol) },
          end: { line: line.lineNumber, character: Math.max(0, nameCol) + name.length },
        },
        children: members.children,
      });
      i = Math.max(i, members.lastLineIdx);
      continue;
    }

    // 3. `record <name> ... where`
    const recordMatch = ANTT_RECORD_DECL_RE.exec(trimmed);
    if (recordMatch) {
      const name = recordMatch[1] ?? '';
      const nameCol = line.masked.indexOf(name, 6);
      const members = extractIndentedTypeMembers(lines, i + 1, line.indent, 'field');
      const endLine = lines[Math.max(i, members.lastLineIdx)] ?? line;
      const detail = truncateDetail(line.raw.slice(nameCol + name.length));
      symbols.push({
        name,
        ...(detail.length > 0 ? { detail } : {}),
        kind: 'record',
        range: {
          start: { line: line.lineNumber, character: 0 },
          end: { line: endLine.lineNumber, character: endLine.raw.length },
        },
        selectionRange: {
          start: { line: line.lineNumber, character: Math.max(0, nameCol) },
          end: { line: line.lineNumber, character: Math.max(0, nameCol) + name.length },
        },
        children: members.children,
      });
      i = Math.max(i, members.lastLineIdx);
      continue;
    }

    // 4. `axiom <name> : <type>`
    const axiomMatch = ANTT_AXIOM_RE.exec(trimmed);
    if (axiomMatch) {
      const name = axiomMatch[1] ?? '';
      const nameCol = line.masked.indexOf(name, 5);
      const colonIdx = line.raw.indexOf(':', nameCol + name.length);
      const detail = colonIdx >= 0 ? truncateDetail(line.raw.slice(colonIdx + 1)) : '';
      symbols.push({
        name,
        ...(detail.length > 0 ? { detail } : {}),
        kind: 'axiom',
        range: {
          start: { line: line.lineNumber, character: 0 },
          end: { line: line.lineNumber, character: line.raw.length },
        },
        selectionRange: {
          start: { line: line.lineNumber, character: Math.max(0, nameCol) },
          end: { line: line.lineNumber, character: Math.max(0, nameCol) + name.length },
        },
        children: [],
      });
      continue;
    }

    // 5. `abbrev [pub] <name> ...`
    const abbrevMatch = ANTT_ABBREV_RE.exec(trimmed);
    if (abbrevMatch) {
      const name = abbrevMatch[1] ?? '';
      const abbrevIdx = line.masked.indexOf('abbrev');
      const nameCol = line.masked.indexOf(name, abbrevIdx + 6);
      const colonIdx = line.raw.indexOf(':', Math.max(0, nameCol) + name.length);
      const detail = colonIdx >= 0 ? truncateDetail(line.raw.slice(colonIdx + 1)) : '';
      const recordBody = extractFollowingRecordLiteralFields(lines, i + 1, name);
      const endLine = recordBody ? (lines[recordBody.lastLineIdx] ?? line) : line;

      symbols.push({
        name,
        ...(detail.length > 0 ? { detail } : {}),
        kind: 'abbrev',
        range: {
          start: { line: line.lineNumber, character: 0 },
          end: { line: endLine.lineNumber, character: endLine.raw.length },
        },
        selectionRange: {
          start: { line: line.lineNumber, character: Math.max(0, nameCol) },
          end: { line: line.lineNumber, character: Math.max(0, nameCol) + name.length },
        },
        children: recordBody?.children ?? [],
      });
      if (recordBody) {
        i = recordBody.lastLineIdx;
      }
      continue;
    }

    // 6. Explicit `def <name> ...`
    const defKwMatch = ANTT_DEF_KW_RE.exec(trimmed);
    if (defKwMatch) {
      const name = defKwMatch[1] ?? '';
      const defIdx = line.masked.indexOf('def');
      const nameCol = line.masked.indexOf(name, defIdx + 3);
      const detail = truncateDetail(line.raw.slice(Math.max(0, nameCol) + name.length));
      symbols.push({
        name,
        ...(detail.length > 0 ? { detail } : {}),
        kind: 'def',
        range: {
          start: { line: line.lineNumber, character: 0 },
          end: { line: line.lineNumber, character: line.raw.length },
        },
        selectionRange: {
          start: { line: line.lineNumber, character: Math.max(0, nameCol) },
          end: { line: line.lineNumber, character: Math.max(0, nameCol) + name.length },
        },
        children: [],
      });
      continue;
    }

    // 7. `infix` / `infixl` / `infixr`
    const infixMatch = ANTT_INFIX_RE.exec(trimmed);
    if (infixMatch) {
      const fixity = infixMatch[1] ?? 'infix';
      const prec = infixMatch[2] ?? '';
      const name = infixMatch[3] ?? '';
      const nameCol = line.masked.lastIndexOf(name);
      symbols.push({
        name,
        detail: `${fixity} ${prec}`,
        kind: 'operator',
        range: {
          start: { line: line.lineNumber, character: 0 },
          end: { line: line.lineNumber, character: line.raw.length },
        },
        selectionRange: {
          start: { line: line.lineNumber, character: Math.max(0, nameCol) },
          end: { line: line.lineNumber, character: Math.max(0, nameCol) + name.length },
        },
        children: [],
      });
      continue;
    }

    // 8. Idiomatic AnTT typed definition: `[modifiers] <name> [{𝓁}] : <type>`
    const typedMatch = ANTT_TYPED_DECL_RE.exec(trimmed);
    if (typedMatch) {
      const modifiers = (typedMatch[1] ?? '').trim();
      const name = typedMatch[2] ?? '';
      if (ANTT_NON_DECL_STARTERS.has(name)) {
        continue;
      }
      const searchFrom = modifiers.length > 0 ? modifiers.length : 0;
      const nameCol = line.masked.indexOf(name, searchFrom);
      const colonIdx = line.raw.indexOf(':', Math.max(0, nameCol) + name.length);
      const typeSig = colonIdx >= 0 ? truncateDetail(line.raw.slice(colonIdx + 1)) : '';
      const detail = modifiers.length > 0 && typeSig.length > 0
        ? truncateDetail(`${modifiers} : ${typeSig}`)
        : typeSig || modifiers;

      const recordBody = extractFollowingRecordLiteralFields(lines, i + 1, name);
      const endLine = recordBody ? (lines[recordBody.lastLineIdx] ?? line) : line;

      symbols.push({
        name,
        ...(detail.length > 0 ? { detail } : {}),
        kind: 'def',
        range: {
          start: { line: line.lineNumber, character: 0 },
          end: { line: endLine.lineNumber, character: endLine.raw.length },
        },
        selectionRange: {
          start: { line: line.lineNumber, character: Math.max(0, nameCol) },
          end: { line: line.lineNumber, character: Math.max(0, nameCol) + name.length },
        },
        children: recordBody?.children ?? [],
      });
      if (recordBody) {
        i = recordBody.lastLineIdx;
      }
    }
  }

  return symbols;
}

/**
 * Extracts a document outline for either Rattle (`rattle`) or AnTT (`antt`).
 */
export function extractDocumentOutline(
  source: string,
  languageId: OutlineLanguageId,
): OutlineSymbol[] {
  if (languageId === RATTLE_LANGUAGE_ID) {
    return extractRattleOutline(source);
  }
  return extractAnttOutline(source);
}
