# Writing the documentation

The Markdown guides live in `docs/`. GitHub Pages publishes the project landing page from `pages/` alongside the read-only demo at `demo/`. The repository no longer has a root `mkdocs.yml`.

## Preview and build

Preview Markdown in your editor or on GitHub. Check relative links and heading anchors from the source files. The Pages build does not render the guides or expand [MkDocs](https://www.mkdocs.org/) directives.

## Layout

| Folder | Audience | Content |
| ------ | -------- | ------- |
| `getting-started/` | People hosting VeloTrace | Install, reverse proxy, updates, scaling, troubleshooting |
| `features/` | Users and administrators | What VeloTrace does and how to use it |
| `integrate/` | People building on the API | Authentication, errors, supported types |
| `developer-guide/` | Contributors | Module structure, ingestion, events, UX guidelines |
| `reference/` | Contributors | Python reference directives |

Name files with hyphens (`export-import.md`) and link to them from related guides.

## Moving or renaming a page

Keep paths and linked headings stable. If you move a page or rename a heading, search the repository for the old path or fragment and update its links, including any references in `README.md` and `AGENTS.md`.

## Diagrams

Mermaid diagrams are supported. Use a fenced block with the `mermaid` language:

````markdown
```mermaid
flowchart LR
    A[Upload] --> B[Parse] --> C[Store]
```
````

Keep diagrams small and explain them in the surrounding text for readers whose preview cannot render Mermaid.

## Tables generated from the code

The former documentation build used these markers to insert tables from the backend. They remain in the Markdown as comments.

| Marker | Fills in |
| ------ | -------- |
| `<!-- generated:scopes -->` | Every scope in `SCOPE_DICT` |
| `<!-- generated:api-key-scopes -->` | The scopes an API key may hold |
| `<!-- generated:api-key-endpoints -->` | The API key management routes |
| `<!-- generated:error-types -->` | The error types and their HTTP statuses |
| `<!-- generated:rate-limits -->` | The rate-limit tiers |

Check the backend source for current values when editing these sections.

## Python API reference

Pages under `reference/` use [mkdocstrings](https://mkdocstrings.github.io/). A section is a heading followed by a directive naming the module:

````markdown
## Service

::: backend.app.modules.followers.service
    handler: python
    options:
      docstring_style: google
````

Each directive must name an existing module or symbol. Check the target and its Google-style docstrings (`Args`, `Returns`, `Raises`) when updating a reference.
