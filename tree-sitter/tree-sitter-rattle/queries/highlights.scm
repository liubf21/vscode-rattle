; Tree-sitter syntax highlight queries for Rattle (.rt)

(line_comment) @comment
(block_comment) @comment

(inner_attribute name: (identifier) @attribute)
(attribute_item name: (identifier) @attribute)

(function_item name: (identifier) @function)
(struct_item name: (identifier) @type)
(enum_item name: (identifier) @type)
(enum_variant name: (identifier) @constructor)
(trait_item name: (identifier) @type)
(mod_item name: (identifier) @module)
(type_alias name: (identifier) @type)

(ghost_field name: (identifier) @property)
(ghost_member name: (identifier) @property)
(ghost_parameter name: (identifier) @variable.parameter)

(contract_clause kind: _ @keyword.control)
(contract_clause label: (identifier) @label)
(prove_macro "prove!" @function.macro)

(primitive_type) @type.builtin
(lifetime) @storage.modifier.lifetime
(integer_literal) @number
(string_literal) @string
(boolean_literal) @constant.builtin

[
  "fn"
  "struct"
  "enum"
  "trait"
  "impl"
  "mod"
  "type"
  "const"
  "static"
  "let"
  "pub"
  "mut"
  "pin"
  "asm"
  "extern"
  "unsafe"
  "async"
  "use"
  "where"
  "if"
  "else"
  "while"
  "ghost"
  "for"
] @keyword
