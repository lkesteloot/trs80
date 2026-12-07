## Expressions

### Numbers

<!-- TODO: Every base and syntax (prefixes, suffixes, `0b`), with an example of each, and ambiguities like `CH` versus `0CH`. The introduction already shows one example per format; go deeper on edge cases (see readNumericLiteral in AsmTokenizer.ts). -->

### Characters and strings

<!-- TODO: Quotes, escapes, how a string is a number in an expression. Two-character constants (`'AB'` as 16 bits, which zmac allows) aren't supported: `dw 'AB'` gives "invalid character constant". Say so, with an `=> error:` example. -->

### Special symbols

<!-- TODO: `$` (current address) and any other special symbols. -->

### Operators

<!-- TODO: One precedence table, highest first, with every symbol and word form of each operator in the same row (`&` and `and`, `<<` and `shl`, `%` and `mod`). Associativity, unary operators, the value of true (1 or -1), the functions (`low()` and `high()` work; check for others), and square brackets as grouping if supported. -->

### Arithmetic

<!-- TODO: Width, signedness, overflow and truncation when a value goes into a byte or a relative jump, and the errors for out-of-range values. -->

### Forward references

<!-- TODO: Where forward references work and which directives need a value that is already defined. -->
