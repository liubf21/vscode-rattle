; Tree-sitter document outline queries for Rattle (.rt)

(mod_item
  name: (identifier) @name) @item

(struct_item
  name: (identifier) @name) @item

(enum_item
  name: (identifier) @name) @item

(trait_item
  name: (identifier) @name) @item

(impl_item
  type: (_) @name) @item

(function_item
  name: (identifier) @name) @item

(contract_clause
  kind: _ @name) @item

(ghost_field
  name: (identifier) @name) @item

(ghost_member
  name: (identifier) @name) @item
