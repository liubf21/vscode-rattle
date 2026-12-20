; Tree-sitter syntax highlight queries for AnTT (.antt)

(line_comment) @comment
(block_comment) @comment

(module_declaration name: (identifier) @module)
(data_declaration name: (identifier) @type)
(constructor_declaration name: (identifier) @constructor)
(record_declaration name: (identifier) @type)
(record_field_declaration name: (identifier) @property)
(axiom_declaration name: (identifier) @function.builtin)
(abbrev_declaration name: (_) @function)
(def_declaration name: (_) @function)
(typed_declaration name: (_) @function)

(tactic) @function.builtin
(hole) @constant.builtin
(probe_expression) @constant.builtin
(sort) @type.builtin
(math_type) @type.builtin
(logic_constant) @constant.builtin
(type_primitive) @type.builtin
(mixfix_operator) @operator
(unicode_operator) @operator
(number_literal) @number
(string_literal) @string
(escaped_identifier) @variable

[
  "from"
  "use"
  "as"
  "mod"
  "module"
  "where"
  "data"
  "record"
  "abbrev"
  "pub"
  "unfoldable"
  "unfolding"
  "axiom"
  "def"
  "infix"
  "infixl"
  "infixr"
  "let"
  "in"
  "elim"
  "λ"
] @keyword
