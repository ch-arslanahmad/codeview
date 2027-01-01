# MCP tools

Codeview exposes a read-only MCP server over HTTP at `/mcp` (Streamable HTTP, JSON responses enabled). Tools are project-scoped: every path is resolved relative to the configured project root.

Every MCP request requires an OAuth bearer token with the `codeview:read`
scope. Unauthenticated requests receive a `401` bearer challenge and protected
resource metadata URL. OAuth endpoints and storage boundaries are described in
`docs/auth-design.md`.

## Safety and bounds

- **Path safety:** rejects traversal, encoded traversal, absolute/out-of-root paths, NUL bytes, and symlink escapes. Denied names/paths (for example `.git`, `.env*`, key files, common build/dependency dirs) are blocked.
- **Ignore rules:** Git ignore rules are applied only when the selected root contains a `.git` marker (`git check-ignore`). If ignore evaluation fails, the request fails safely (no fail-open).
- **Read limits:** text files only (UTF-8). Binary and invalid UTF-8 reads are rejected. Max readable file size is 512 KB.
- **Redaction:** returned text redacts common `password` / `secret` / `token` / `api_key` assignments while keeping safe placeholders like `${NAME}`.
- **Traversal/search bounds:** max depth 12, max limit 1000, max discovered files 10,000, `read_range` max 200 lines, search context max 5 lines, subprocess output cap 8 MB.

## Result metadata

Tools that return structured collections include:

```json
{ "results": [], "truncated": false, "total": 0, "returned": 0 }
```

- `results`: returned rows/items.
- `returned`: number of rows/items in `results`.
- `total`: number of matching/eligible items found before limit truncation.
- `truncated`: `true` when results were cut by a limit/cap.

`read_range` uses the same metadata shape with numbered line rows. `read_file` returns `path`, `content`, and `size`.

## Tools

### `ping`

Confirms the server is responsive.

- **Input:** `{}`
- **Output (text):** `pong`

### `config`

Returns safe project config (no absolute machine path).

- **Input:** `{}`
- **Output (text):**
  ```text
  projectName: <folder-name>
  port: 17860
  ```

### `tree`

Lists a bounded directory tree.

- **Input:** `{ "path"?: string, "depth"?: number, "limit"?: number }`
- **Defaults:** `path="."`, `depth=1`, `limit=100`
- **Depth meaning:** `0` = project header only (no entries). `1` = immediate children (default). `2` = children + one more level, etc. (max 12).
- **Output (text):** project name and an ASCII tree. When truncated, includes a `[truncated]` line with counts.

Example request:

```json
{ "path": ".", "depth": 2, "limit": 100 }
```

Example output (`depth=0`):

```text
Project: my-project
```

Example output (`depth=1`):

```text
Project: my-project
├── docs/
├── src/
├── tests/
├── package.json
└── README.md
```

Example output (`depth=2`):

```text
Project: my-project
├── docs/
│   ├── mcp-tools.md
│   └── setup.md
├── src/
│   ├── server/
│   ├── tools/
│   ├── cli.ts
│   └── config.ts
├── tests/
│   └── tree-tool.test.ts
├── package.json
└── README.md
```

### `list_dir`

Lists directory entries with depth/limit.

- **Input:** `{ "path": string, "depth"?: number, "limit"?: number }`
- **Defaults:** `depth=1`, `limit=100`
- **Output (JSON):**
  ```json
  {
    "path": "src",
    "results": [{ "path": "src/index.ts", "type": "file", "depth": 1 }],
    "truncated": false,
    "total": 1,
    "returned": 1
  }
  ```

### `find_files`

Finds files by glob pattern.

- **Input:** `{ "pattern": string, "limit"?: number }`
- **Defaults:** `limit=100`
- **Notes:** matches dotfiles and basenames; pattern is matched against project-relative paths.
- **Output (JSON):**
  ```json
  {
    "pattern": "**/*.ts",
    "results": [{ "path": "src/index.ts" }],
    "truncated": false,
    "total": 1,
    "returned": 1
  }
  ```

### `read_file`

Reads a full UTF-8 text file.

- **Input:** `{ "path": string }`
- **Limit:** 512 KB max.
- **Output (JSON):**
  ```json
  {
    "path": "src/index.ts",
    "content": "export const x = 1;\n",
    "size": 20
  }
  ```
- **Errors:** missing path, denied/ignored path, binary file, invalid UTF-8, too large.

### `read_range`

Reads a bounded line range.

- **Input:** `{ "path": string, "start"?: number, "end"?: number, "tail"?: number }`
- **Rules:** line numbers are 1-based positive integers; `end >= start`; `tail` is mutually exclusive with `start`/`end`; request is capped at 200 returned lines.
- **Defaults:** whole file (bounded by max range cap).
- **Output (JSON):**
  ```json
  {
    "path": "src/index.ts",
    "results": [{ "number": 1, "text": "export const x = 1;" }],
    "truncated": false,
    "total": 1,
    "returned": 1
  }
  ```

Examples:

```json
{ "path": "src/index.ts", "start": 1, "end": 40 }
```

```json
{ "path": "src/index.ts", "tail": 40 }
```

### `search_text`

Searches text using ripgrep.

- **Input:** `{ "query": string, "glob"?: string, "context"?: number, "limit"?: number }`
- **Defaults:** `context=0`, `limit=50`
- **Notes:** `query` is passed as an ripgrep pattern; optional `glob` filters matching files; context is clamped to 0-5.
- **Output (JSON):**
  ```json
  {
    "query": "TODO",
    "results": [{ "path": "src/index.ts", "line": 12, "snippet": "const x = 1;" }],
    "truncated": false,
    "total": 1,
    "returned": 1
  }
  ```
- **Errors:** missing `rg`, invalid pattern, ignore-check failure.

### `search_symbol`

Finds symbols using Universal Ctags.

- **Input:** `{ "name"?: string, "kind"?: string, "language"?: string, "limit"?: number }`
- **Defaults:** `limit=100`
- **Supported languages:** TypeScript, TSX, Python (case-insensitive filter).
- **Output (JSON):**
  ```json
  {
    "results": [
      {
        "path": "src/index.ts",
        "name": "run",
        "kind": "function",
        "language": "typescript",
        "line": 10,
        "parent": null
      }
    ],
    "truncated": false,
    "total": 1,
    "returned": 1
  }
  ```

### `heading`

Extracts Markdown headings or supported source declarations.

- **Input:** `{ "path": string, "limit"?: number }`
- **Defaults:** `limit=100`
- **Supported:** Markdown (`.md`, `.markdown`) ATX headings levels 1-6; source declarations (`class`, `method`, `function`) for TypeScript/TSX/Python.
- **Output (JSON):** includes `kind` (`markdown` or `source`) and result rows.
  Markdown row: `{ "path", "level", "title", "line" }`
  Source row: `{ "path", "name", "kind", "line", "parent" }`

## Not implemented yet

- Authentication/authorization (OAuth/PKCE, router-wide protection) is not implemented in the current server slice.
- Call logs, client management, revoke/log CLI commands, and remote connect flow are planned.
