/**
 * Tree-sitter grammar for the AnTT (.antt) proof assistant language.
 *
 * Covers AnTT surface syntax derived from upstream `anthropics/rattle`:
 * - `from ... use ... as`, `mod ... where`, `data ... where`, `record ... where`
 * - `abbrev pub`, `unfoldable pub`, `axiom`, `def`, `infix` / `infixl` / `infixr`
 * - `λ`, `elim [ ... ↦ ... ]`, `record { ... }`, `unfolding`, built-in tactics
 * - Unicode operators (`≡`, `≢`, `→`, `↔`, `×`, `⊥`, `⊤`, `ℕ`, `ℤ`, `∷`, `≤`, `≥`, `◌+◌`)
 * - Holes (`?`, `?name`) and probes (`{! ... !}`)
 * - Comments (`-- ...` and `{- ... -}`)
 */

module.exports = grammar({
  name: 'antt',

  extras: ($) => [
    /[ \t\r]/,
    $.line_comment,
    $.block_comment,
  ],

  conflicts: ($) => [
    [$.import_declaration, $.abbrev_declaration, $.typed_declaration],
    [$.module_path, $.telescope_binder],
    [$.data_declaration],
    [$.record_declaration],
  ],

  rules: {
    source_file: ($) => repeat(choice($._declaration, '\n')),

    _declaration: ($) =>
      choice(
        $.import_declaration,
        $.module_declaration,
        $.data_declaration,
        $.record_declaration,
        $.axiom_declaration,
        $.infix_declaration,
        $.unfolding_clause,
        $.abbrev_declaration,
        $.def_declaration,
        $.typed_declaration,
        $.equation_declaration,
      ),

    line_comment: (_) => token(seq('--', /[^\n]*/)),

    block_comment: (_) => token(seq('{-', /[^-]*-+(?:[^}-][^-]*-+)*/, '}')),

    modifier: (_) =>
      choice('pub', 'unfoldable', 'abbrev', 'instance', 'instances', 'pattern'),

    import_declaration: ($) =>
      seq(
        optional('pub'),
        optional('unfoldable'),
        'from',
        field('module', $.module_path),
        'use',
        $.import_item,
        repeat(seq(',', $.import_item)),
      ),

    module_path: ($) => seq($.identifier, repeat(seq('.', $.identifier))),

    import_item: ($) =>
      seq(
        field('name', choice($.mixfix_operator, $.identifier)),
        optional(seq('as', field('alias', $.identifier))),
      ),

    module_declaration: ($) =>
      seq(
        choice('mod', 'module'),
        field('name', $.identifier),
        repeat($.instance_binder),
        'where',
      ),

    instance_binder: ($) =>
      seq('⦃', $.identifier, optional(seq(':', $._expression)), '⦄'),

    implicit_binder: ($) =>
      seq('{', repeat1(choice($.identifier, ':', ',', '_')), '}'),

    data_declaration: ($) =>
      seq(
        'data',
        field('name', $.identifier),
        repeat($.telescope_binder),
        ':',
        field('type', $._expression),
        'where',
        repeat(choice('\n', $.constructor_declaration)),
      ),

    constructor_declaration: ($) =>
      seq(field('name', $.identifier), ':', field('type', $._expression)),

    record_declaration: ($) =>
      seq(
        'record',
        field('name', $.identifier),
        repeat($.telescope_binder),
        ':',
        field('type', $._expression),
        'where',
        repeat(choice('\n', $.record_field_declaration)),
      ),

    record_field_declaration: ($) =>
      seq(field('name', $.identifier), ':', field('type', $._expression)),

    telescope_binder: ($) =>
      choice(
        seq('(', repeat1($.identifier), ':', $._expression, ')'),
        prec(1, $.implicit_binder),
        $.instance_binder,
      ),

    axiom_declaration: ($) =>
      seq('axiom', field('name', $.identifier), ':', field('type', $._expression)),

    infix_declaration: ($) =>
      seq(
        choice('infix', 'infixl', 'infixr'),
        field('precedence', $.number_literal),
        field('operator', $.mixfix_operator),
      ),

    unfolding_clause: ($) =>
      prec.right(seq('unfolding', repeat1(choice($.mixfix_operator, $.module_path)))),

    abbrev_declaration: ($) =>
      seq(
        repeat(choice('pattern', 'instance', 'unfoldable', 'pub')),
        'abbrev',
        repeat(choice('pattern', 'instance', 'unfoldable', 'pub')),
        field('name', choice($.mixfix_operator, $.identifier)),
        repeat(choice($.implicit_binder, $.instance_binder)),
        ':',
        field('type', $._expression),
      ),

    def_declaration: ($) =>
      seq(
        optional('pub'),
        'def',
        field('name', choice($.mixfix_operator, $.identifier)),
        repeat(choice($.implicit_binder, $.instance_binder)),
        optional(seq(':', field('type', $._expression))),
        optional(seq('=', field('body', $._expression))),
      ),

    typed_declaration: ($) =>
      seq(
        repeat1(choice('pattern', 'instance', 'unfoldable', 'pub')),
        field('name', choice($.mixfix_operator, $.identifier)),
        repeat(choice($.implicit_binder, $.instance_binder)),
        ':',
        field('type', $._expression),
      ),

    equation_declaration: ($) =>
      seq(
        field(
          'lhs',
          repeat1(
            choice(
              $.identifier,
              $.mixfix_operator,
              $.unicode_operator,
              $.parenthesized_expression,
              '_',
            ),
          ),
        ),
        '=',
        field('rhs', $._expression),
      ),

    _expression: ($) =>
      choice(
        $.lambda_expression,
        $.elim_expression,
        $.record_literal,
        $.let_expression,
        $.arrow_expression,
        $.product_expression,
        $.operator_expression,
        $.application_expression,
        $.parenthesized_expression,
        $.implicit_binder,
        $.probe_expression,
        $.hole,
        $.tactic,
        $.sort,
        $.math_type,
        $.logic_constant,
        $.type_primitive,
        $.mixfix_operator,
        $.number_literal,
        $.string_literal,
        $.escaped_identifier,
        $.module_path,
        '_',
      ),

    lambda_expression: ($) =>
      prec.right(
        1,
        seq('λ', repeat1(choice($.identifier, '_')), '.', $._expression),
      ),

    elim_expression: ($) =>
      seq(
        'elim',
        optional(field('scrutinee', $._expression)),
        '[',
        repeat(choice('\n', $.elim_branch)),
        ']',
      ),

    elim_branch: ($) =>
      seq(
        optional('|'),
        field('pattern', repeat1(choice($.identifier, $.parenthesized_expression, '_'))),
        '↦',
        field('body', $._expression),
      ),

    record_literal: ($) =>
      seq(
        'record',
        '{',
        repeat(choice('\n', $.record_field_assignment)),
        '}',
      ),

    record_field_assignment: ($) =>
      seq(
        field('name', $.identifier),
        '=',
        field('value', $._expression),
        optional(';'),
      ),

    let_expression: ($) =>
      prec.right(
        1,
        seq('let', $.identifier, '=', $._expression, 'in', $._expression),
      ),

    arrow_expression: ($) =>
      prec.right(
        2,
        seq(
          choice($.telescope_binder, $._expression),
          choice('→', '↔'),
          $._expression,
        ),
      ),

    product_expression: ($) =>
      prec.right(3, seq($._expression, '×', $._expression)),

    operator_expression: ($) =>
      choice(
        prec.left(
          4,
          seq(
            $._expression,
            field('operator', alias($._relation_operator, $.unicode_operator)),
            $._expression,
          ),
        ),
        prec.left(
          5,
          seq(
            $._expression,
            field('operator', alias($._math_operator, $.unicode_operator)),
            $._expression,
          ),
        ),
      ),

    application_expression: ($) =>
      prec.left(6, seq($._expression, $._expression)),

    parenthesized_expression: ($) =>
      seq('(', $._expression, repeat(seq(',', $._expression)), ')'),

    probe_expression: ($) =>
      seq('{!', optional($._expression), '!}'),

    hole: (_) => /\?[A-Za-z0-9_ℓ𝓁-]*/,

    tactic: (_) =>
      choice(
        'omega',
        'cc',
        'grind',
        'grind_qf',
        'hlevel',
        'assumption',
        'first_of',
        'reify',
        'rw',
        'simp',
        'grw',
        'auto',
      ),

    sort: (_) => choice('𝕀', '𝔽'),

    math_type: (_) => choice('ℕ', 'ℤ', 'ℚ', 'ℝ'),

    logic_constant: (_) => choice('⊥', '⊤'),

    type_primitive: (_) => choice('Type', 'coe', 'fcoe', 'tcoe', 'hcom', 'com'),

    _relation_operator: (_) => choice('≡', '≢', '≠', '≤', '≥', '≔', '⊢'),

    _math_operator: (_) => choice('∙', '∷', '⊎', '⊓', '⊔', '+', '-', '*', '/'),

    unicode_operator: ($) => choice($._relation_operator, $._math_operator),

    mixfix_operator: (_) => /[^\s"(),.;@{}«»⦃⦄\[\]:=|]*◌[^\s"(),.;@{}«»⦃⦄\[\]:=|]*/,

    escaped_identifier: (_) => /«[^«»\n]*»/,

    number_literal: (_) =>
      choice(
        /0x[0-9a-fA-F][0-9a-fA-F_]*/,
        /0o[0-7][0-7_]*/,
        /0b[01][01_]*/,
        /[0-9][0-9_]*/,
      ),

    string_literal: (_) => /"(?:[^"\\]|\\.)*"/,

    identifier: (_) => /[A-Za-z_ℓ𝓁][A-Za-z0-9_ℓ𝓁'-]*/,
  },
});
