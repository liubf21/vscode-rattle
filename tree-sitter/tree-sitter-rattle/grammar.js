/**
 * Tree-sitter grammar for the Rattle (.rt) programming language.
 *
 * Covers Rust-like core items alongside Rattle verification extensions:
 * - attributes (`#[total]`, `#[never_panics]`, `#![dialect(Rust)]`, etc.)
 * - contract clauses (`requires`, `ensures`, `requires*`, `ensures*`,
 *   `requires io`, `always io`, `ensures io`, `total_if`, `panics_only_if`,
 *   `canceled`, `spec`)
 * - ghost blocks, ghost struct/trait/impl members, and `prove! { ... }`
 * - `asm fn`, `extern "Rattle"` / `extern "C"`, `&pin mut`, `Drop`, `Simd`
 */

module.exports = grammar({
  name: 'rattle',

  extras: ($) => [
    /\s/,
    $.line_comment,
    $.block_comment,
  ],

  word: ($) => $.identifier,

  conflicts: ($) => [
    [$._expression, $.struct_expression],
  ],

  rules: {
    source_file: ($) => repeat($._item),

    _item: ($) =>
      choice(
        $.inner_attribute,
        $.ghost_import_item,
        $.use_declaration,
        $.mod_item,
        $.function_item,
        $.struct_item,
        $.enum_item,
        $.trait_item,
        $.impl_item,
        $.extern_block,
        $.type_alias,
        $.const_item,
      ),

    line_comment: (_) => token(seq('//', /[^\n]*/)),

    block_comment: (_) => token(seq('/*', /[^*]*\*+(?:[^/*][^*]*\*+)*/, '/')),

    inner_attribute: ($) =>
      seq('#![', field('name', $.identifier), optional($.attribute_arguments), ']'),

    attribute_item: ($) =>
      seq('#[', field('name', $.identifier), optional($.attribute_arguments), ']'),

    attribute_arguments: ($) =>
      seq('(', repeat(choice($.identifier, $.string_literal, ',', '=')), ')'),

    visibility_modifier: ($) =>
      seq('pub', optional(seq('(', choice('crate', 'super', 'self'), ')'))),

    ghost_import_item: ($) =>
      seq('ghost', field('body', $.antt_block), optional(';')),

    use_declaration: ($) =>
      seq(
        optional($.visibility_modifier),
        'use',
        field('path', $.use_path),
        ';',
      ),

    use_path: ($) =>
      seq(
        $.identifier,
        repeat(seq('::', choice($.identifier, '*'))),
      ),

    mod_item: ($) =>
      seq(
        optional($.visibility_modifier),
        'mod',
        field('name', $.identifier),
        choice(';', $.declaration_list),
      ),

    extern_block: ($) =>
      seq(
        optional('unsafe'),
        'extern',
        optional(field('abi', $.string_literal)),
        '{',
        repeat($.function_item),
        '}',
      ),

    function_item: ($) =>
      seq(
        repeat($.attribute_item),
        optional($.visibility_modifier),
        optional('const'),
        optional('async'),
        optional('unsafe'),
        optional('asm'),
        optional(seq('extern', optional($.string_literal))),
        'fn',
        field('name', $.identifier),
        optional($.type_parameters),
        field('parameters', $.parameters),
        optional(seq('->', field('return_type', $.type_expression))),
        optional($.where_clause),
        repeat($.contract_clause),
        choice(field('body', $.block), ';'),
      ),

    type_parameters: ($) =>
      seq(
        '<',
        optional(
          seq(
            $._type_parameter,
            repeat(seq(',', $._type_parameter)),
            optional(','),
          ),
        ),
        '>',
      ),

    _type_parameter: ($) =>
      choice(
        $.lifetime,
        seq('level', $.identifier),
        $.identifier,
      ),

    where_clause: ($) =>
      seq(
        'where',
        repeat1(choice($.identifier, $.integer_literal, ',', ':', '>=', '<=', '+', 'logic')),
      ),

    parameters: ($) =>
      seq(
        '(',
        optional(
          seq(
            $._parameter,
            repeat(seq(',', $._parameter)),
            optional(','),
          ),
        ),
        ')',
      ),

    _parameter: ($) =>
      choice(
        $.self_parameter,
        $.ghost_parameter,
        $.parameter,
      ),

    self_parameter: ($) =>
      seq(
        optional(seq('&', optional($.lifetime), optional('pin'), optional('mut'))),
        'self',
        optional(seq(':', $.type_expression)),
      ),

    ghost_parameter: ($) =>
      seq('ghost', field('name', $.identifier), ':', field('type', $.antt_block)),

    parameter: ($) =>
      seq(
        optional('mut'),
        field('pattern', $.identifier),
        ':',
        field('type', $.type_expression),
      ),

    contract_clause: ($) =>
      choice(
        seq(
          field('kind', choice('requires', 'requires*', 'ensures', 'ensures*')),
          optional(field('label', choice('io', $.identifier))),
          field('body', $.antt_block),
        ),
        seq(
          field('kind', choice('always io', 'total_if', 'panics_only_if', 'canceled', 'spec')),
          field('body', $.antt_block),
        ),
      ),

    struct_item: ($) =>
      seq(
        repeat($.attribute_item),
        optional($.visibility_modifier),
        'struct',
        field('name', $.identifier),
        optional($.type_parameters),
        choice($.field_declaration_list, ';'),
      ),

    field_declaration_list: ($) =>
      seq(
        '{',
        repeat(seq(choice($.ghost_field, $.field_declaration), optional(','))),
        '}',
      ),

    field_declaration: ($) =>
      seq(
        optional($.visibility_modifier),
        field('name', $.identifier),
        ':',
        field('type', $.type_expression),
      ),

    ghost_field: ($) =>
      seq(
        'ghost',
        field('name', $.identifier),
        ':',
        field('body', $.antt_block),
      ),

    enum_item: ($) =>
      seq(
        repeat($.attribute_item),
        optional($.visibility_modifier),
        'enum',
        field('name', $.identifier),
        optional($.type_parameters),
        '{',
        repeat(seq($.enum_variant, optional(','))),
        '}',
      ),

    enum_variant: ($) =>
      seq(
        field('name', $.identifier),
        optional(choice($.parameters, $.field_declaration_list)),
      ),

    trait_item: ($) =>
      seq(
        repeat($.attribute_item),
        optional($.visibility_modifier),
        'trait',
        field('name', $.identifier),
        optional($.type_parameters),
        $.declaration_list,
      ),

    impl_item: ($) =>
      seq(
        repeat($.attribute_item),
        optional('unsafe'),
        'impl',
        optional($.type_parameters),
        optional(seq(field('trait', $.type_expression), 'for')),
        field('type', $.type_expression),
        $.declaration_list,
      ),

    declaration_list: ($) =>
      seq(
        '{',
        repeat(
          choice(
            $.function_item,
            $.ghost_member,
            $.type_alias,
            $.const_item,
          ),
        ),
        '}',
      ),

    ghost_member: ($) =>
      seq(
        'ghost',
        field('name', $.identifier),
        choice(':', '='),
        field('body', $.antt_block),
        ';',
      ),

    type_alias: ($) =>
      seq(
        optional($.visibility_modifier),
        'type',
        field('name', $.identifier),
        '=',
        field('type', $.type_expression),
        ';',
      ),

    const_item: ($) =>
      seq(
        optional($.visibility_modifier),
        choice('const', 'static'),
        field('name', $.identifier),
        ':',
        field('type', $.type_expression),
        optional(seq('=', $._expression)),
        ';',
      ),

    type_expression: ($) =>
      choice(
        $.primitive_type,
        $.reference_type,
        $.pointer_type,
        $.generic_type,
        $.type_identifier,
      ),

    reference_type: ($) =>
      seq(
        '&',
        optional($.lifetime),
        optional('pin'),
        optional('mut'),
        $.type_expression,
      ),

    pointer_type: ($) =>
      seq('*', choice('const', 'mut'), $.type_expression),

    generic_type: ($) =>
      seq(
        $.type_identifier,
        '<',
        $.type_expression,
        repeat(seq(',', $.type_expression)),
        optional(','),
        '>',
      ),

    primitive_type: (_) =>
      choice(
        'u8', 'u16', 'u32', 'u64', 'u128', 'usize',
        'i8', 'i16', 'i32', 'i64', 'i128', 'isize',
        'f32', 'f64', 'bool', 'char', 'str',
      ),

    type_identifier: ($) => choice('Self', 'Drop', 'Simd', 'Pin', 'Model', $.identifier),

    block: ($) =>
      seq(
        '{',
        repeat($._statement),
        optional($._expression),
        '}',
      ),

    _statement: ($) =>
      choice(
        $.prove_macro,
        $.let_statement,
        $.while_expression,
        $.if_expression,
        seq($._expression, ';'),
      ),

    prove_macro: ($) =>
      seq('prove!', field('body', $.antt_block), optional(';')),

    let_statement: ($) =>
      seq(
        'let',
        optional('mut'),
        choice($.identifier, seq('(', $.identifier, repeat(seq(',', $.identifier)), ')')),
        optional(seq(':', $.type_expression)),
        optional(seq('=', $._expression)),
        ';',
      ),

    while_expression: ($) =>
      seq('while', field('condition', $._expression), field('body', $.block)),

    if_expression: ($) =>
      seq(
        'if',
        field('condition', $._expression),
        field('consequence', $.block),
        optional(seq('else', choice($.if_expression, $.block))),
      ),

    _expression: ($) =>
      choice(
        $.closure_expression,
        $.struct_expression,
        $.call_expression,
        $.field_expression,
        $.binary_expression,
        $.unary_expression,
        $.tuple_expression,
        $.block,
        $.identifier,
        $.integer_literal,
        $.string_literal,
        $.boolean_literal,
        'self',
      ),

    closure_expression: ($) =>
      seq(
        '|',
        optional(seq($.parameter, repeat(seq(',', $.parameter)))),
        '|',
        optional(seq('->', $.type_expression)),
        repeat($.contract_clause),
        $.block,
      ),

    struct_expression: ($) =>
      seq(
        $.identifier,
        '{',
        optional(
          seq(
            $.identifier, ':', $._expression,
            repeat(seq(',', $.identifier, ':', $._expression)),
            optional(','),
          ),
        ),
        '}',
      ),

    call_expression: ($) =>
      prec(
        10,
        seq(
          field('function', $.identifier),
          '(',
          optional(seq($._expression, repeat(seq(',', $._expression)), optional(','))),
          ')',
        ),
      ),

    field_expression: ($) =>
      prec.left(9, seq($._expression, '.', $.identifier)),

    unary_expression: ($) =>
      prec(8, seq(choice('*', '&', '!', '-'), $._expression)),

    binary_expression: ($) =>
      prec.left(
        5,
        seq(
          $._expression,
          choice('+', '-', '*', '/', '%', '<', '>', '<=', '>=', '==', '!=', '=', '+=', '-='),
          $._expression,
        ),
      ),

    tuple_expression: ($) =>
      seq('(', $._expression, ',', optional(seq($._expression, repeat(seq(',', $._expression)))), ')'),

    antt_block: ($) =>
      seq('{', repeat(choice($.antt_block, $.antt_token)), '}'),

    antt_token: (_) => /[^\{\}]+/,

    lifetime: (_) => /'(?:static|_|[A-Za-z_][A-Za-z0-9_]*)/,

    identifier: (_) => /[A-Za-z_][A-Za-z0-9_]*/,

    integer_literal: (_) =>
      /(?:0x[0-9a-fA-F_]+|0o[0-7_]+|0b[01_]+|[0-9][0-9_]*)(?:[ui](?:8|16|32|64|128|size))?/,

    string_literal: (_) => /"(?:[^"\\]|\\.)*"/,

    boolean_literal: (_) => choice('true', 'false'),
  },
});
