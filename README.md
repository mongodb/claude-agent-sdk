# Claude Agent SDK integrations

MongoDB integration development for the Claude Agent SDK.

## Session store

The [`session-store/`](session-store/) directory contains the TypeScript
package: a MongoDB SessionStore and an SDK conversation CLI with local/MongoDB
modes. Optional Python interoperability checks live in
[`session-store/interop/`](session-store/interop/).

```sh
cd session-store
npm ci
npm run check
npm run db:check
npm run chat
```

To test everything locally (Node.js and MongoDB only):

```sh
npm run setup:local
npm run test:all
```

See `session-store/docs/testing.md` for the test matrix, and
`session-store/interop/README.md` to also test against the released Python
adapter.

Use `npm run chat -- --storage mongodb` to mirror conversations to MongoDB,
and `--resume SESSION_ID` from the same project directory to resume.
Local-only storage remains the default. See the package README for the
single Python-compatible storage layout, authentication and validation gates.

The final npm package name and publication configuration remain undecided.
