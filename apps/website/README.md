# Website

The documentation site and Playground, built with Docusaurus. The API pages
are generated from the packages, so build them first from the repository
root with `pnpm build`.

```sh
pnpm install
pnpm start       # dev server
pnpm run build   # static site in build/
```

`.github/workflows/website.yml` builds the site on pull requests and deploys
it from `master`.
