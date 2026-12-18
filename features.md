# Features

Single source of truth for all proposed features, and ideas.

- Allow write commands to the selected project root, with bounded inspection and mutation tools, with undo (upto 10 states) and redo, and with clear truncation metadata for all outputs.
  - Able to update whole files, append or edit them in place, a line range, or a character range.
  - Add a function, class and others to a file.
- Not able to run commands or shell in the selected project root, this also adds risk of arbitrary code execution.
