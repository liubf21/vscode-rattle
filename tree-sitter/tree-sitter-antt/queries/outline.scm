; Tree-sitter document outline queries for AnTT (.antt)

(module_declaration
  name: (identifier) @name) @item

(data_declaration
  name: (identifier) @name) @item

(constructor_declaration
  name: (identifier) @name) @item

(record_declaration
  name: (identifier) @name) @item

(record_field_declaration
  name: (identifier) @name) @item

(abbrev_declaration
  name: (_) @name) @item

(def_declaration
  name: (_) @name) @item

(typed_declaration
  name: (_) @name) @item

(axiom_declaration
  name: (identifier) @name) @item

(infix_declaration
  operator: (mixfix_operator) @name) @item
