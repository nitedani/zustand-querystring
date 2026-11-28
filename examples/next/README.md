# Next.js example

A Next.js App Router app that keeps a zustand store in the query string with `zustand-querystring`.

- `/` and `/about` share one client store (`src/store.tsx`, provided in `src/use-store.tsx`). `count` and `someNestedState.nestedCount` are synced on every page, `someNestedState.hello` only on `/about`, and `ticks` never.
- `/rsc` creates the store on the server from the request's search params and renders its state.

## Running it

From the repository root:

```bash
pnpm install
pnpm build
pnpm --filter next dev
```

Then open http://localhost:3000. The example uses the workspace build of `zustand-querystring`, so `pnpm build` (or `pnpm --filter zustand-querystring build`) has to run after library changes.
