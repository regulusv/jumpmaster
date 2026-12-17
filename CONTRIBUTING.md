# Contributing

Thanks for helping. The most useful contributions right now:

1. **Benchmark runs** on models and hardware we don't have (`jumpmaster bench run`, then open a PR with the records folder).
2. **Adapters** and capability descriptors for more models (see [docs/adding-a-model.md](docs/adding-a-model.md)).
3. **Tasks** for the next harness version: a canvas page, a judge that reads end state, and a reference solution.
4. **The macOS helper**: testing on different macOS versions and display setups.

## Development

```sh
pnpm install
pnpm check        # import boundaries, typecheck, tests (needs Chrome for the canvas tests)
pnpm jumpmaster bench verify
```

- TypeScript runs directly through Node's type stripping: use `.ts` import extensions and only erasable syntax (no enums, no parameter properties).
- Keep the layering (`pnpm lint`): the core never imports vendor SDKs or devices; adapters never touch devices.
- New behaviour needs a test. Model adapters need replay fixtures; tasks need a reference solution that passes and an untouched page that fails.
- Swift: `cd native/macos-helper && swift build`. CI builds it on macOS.

By contributing you agree that your contributions are licensed under Apache-2.0.
