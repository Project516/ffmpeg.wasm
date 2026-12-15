# Contributing

## Set up

Install a Node.js that matches `.nvmrc` and pnpm, then:

```sh
pnpm install
pnpm build
```

## Check a change

```sh
pnpm lint
pnpm run test:node:helpers:args
node --test scripts/baseline/compare.test.mjs
```

The other tests need built cores. A core build needs Docker and takes about
an hour the first time (`make prd`, `make prd-mt`, `make prd-jspi`), so CI
builds the cores and runs these tests on pull requests.

## Make a change

Open a pull request against `master` and fill in the template. Keep one
change per pull request.

Maintainer runbooks are in [docs/operations](docs/operations), including
[releasing](docs/operations/releasing.md).
