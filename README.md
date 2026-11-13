# Claude Agent SDK integrations

MongoDB integration development for the Claude Agent SDK.

## Session store

The [`session-store/`](session-store/) directory contains the TypeScript
development baseline: a real SDK conversation CLI, local session resume,
an application-owned MongoDB client, and development checks.

```sh
cd session-store
npm ci
npm run check
npm run db:check
npm run chat
```

The MongoDB session-store adapter is not implemented yet. Conversations
currently use the SDK's local transcript storage. The intended adapter will
mirror transcripts to MongoDB and support resume through the SDK's
`sessionStore` option.

The final npm package name and publication configuration remain undecided.
