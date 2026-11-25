# @mongodb/claude-agent-sdk

MongoDB integrations for the
[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview). Each
integration is published as a subpath of this package and documented in its
own folder.

> This package has not been published to npm yet.

## Integrations

| Import path                               | Purpose                                                                                                         | Documentation                                      |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `@mongodb/claude-agent-sdk/session-store` | Persists agent session transcripts in MongoDB so that sessions can be listed, resumed and deleted from any host | [session-store/README.md](session-store/README.md) |

The package name on its own exports nothing; import an integration's subpath.

## Installation

```sh
npm install @mongodb/claude-agent-sdk mongodb @anthropic-ai/claude-agent-sdk
```

`mongodb` and `@anthropic-ai/claude-agent-sdk` are peer dependencies, so the
integrations use the application's own copies.

| Requirement            | Supported versions                                       |
| ---------------------- | -------------------------------------------------------- |
| Node.js                | 22 or later                                              |
| MongoDB Node.js driver | 6.18 or later, including 7.x                             |
| Claude Agent SDK       | 0.3.318 or later 0.3.x                                   |
| MongoDB                | Self-managed server (standalone or replica set) or Atlas |

The package is ESM. It can also be loaded with `require()` on Node.js 22.12
or later.

## Development

Development needs Node.js and a MongoDB server; Docker and Python are not
required.

```sh
npm run setup:local   # install dependencies and find or start a local MongoDB
npm run test:all      # typecheck, format check, unit tests, build and live tests
```

Each integration keeps its source, tests and examples in one top-level
folder (`<integration>/src`, `<integration>/tests`, `<integration>/examples`).
The root holds only the package manifest, build configuration, local MongoDB
scripts and package-wide tests, which check that every integration is
exported, importable by name and published without extra files, and that no
integration imports another's internals.

To add an integration, create `<name>/src/index.ts` and `<name>/tests/`, add
`"./<name>"` to `exports` in `package.json`, and mark any peer dependency
used only by that integration as optional in `peerDependenciesMeta`. The
package-wide tests report anything missing.

## License

Apache License 2.0; see [LICENSE](LICENSE).
