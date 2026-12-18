# Build and release

## JavaScript bundle

```sh
bun install --os="*" --cpu="*" --libc="*"
bun run build
```

The OpenTUI platform packages must be installed before bundling. The output is
`dist/index.js`; `bin/ocdiff.js` runs it with Bun.

## Standalone executable

Build for the current platform:

```sh
bun run build -- --compile
```

Or select a Bun compile target:

```sh
bun run build -- --compile --target darwin-arm64
bun run build -- --compile --target linux-x64
bun run build -- --compile --target windows-x64
```

A selected target is written to `dist/<target>/`. The current-platform build is
written directly to `dist/`. The build first bundles the web viewer into
`dist/web/` and generates `src/server/embedded-assets.ts` so web assets are
embedded in the binary. Compiled binaries disable Bunfig, dotenv, tsconfig,
and package-json autoloading so development preloads are not required on user
machines.

Linux builds pin OpenTUI's native libc choice at compile time. Otherwise Bun
embeds both the glibc and musl `libopentui` libraries, which adds about 8 MiB to
every Linux executable. A build on a musl host also uses the musl Bun target.
After adding a Linux target, verify that only one library is embedded:

```sh
strings dist/linux-x64/ocdiff | grep -o 'libopentui-[^"]*\.so' | sort -u
```

Every release target should pass `--help`, `--version`, and a real renderer
smoke test. Help alone does not validate native OpenTUI and Tree-sitter assets.
On macOS, a local pseudo-TTY smoke test is:

```sh
(sleep 2; printf 'q') | script -q /dev/null ./dist/ocdiff --patch test/fixture.diff
```

## npm distribution

```sh
bun run pack
```

`script/pack.ts` collects every compiled binary in `dist/` (host build in
`dist/`, cross builds in `dist/<target>/`) and produces tarballs in `dist/npm`:

- `opencode-diffview-<target>`: one package per platform, restricted by `os`/`cpu`/`libc`
- `opencode-diffview`: a wrapper whose `optionalDependencies` pull in the matching
  platform package; its Node launcher execs the `ocdiff` binary with inherited stdio

Verify the install chain locally without publishing:

```sh
tmp=$(mktemp -d) && cd "$tmp"
npm install /path/to/dist/npm/opencode-diffview-0.1.0.tgz /path/to/dist/npm/opencode-diffview-darwin-arm64-0.1.0.tgz
./node_modules/.bin/ocdiff --version
```

Publish platform packages before the wrapper. Notarization and npm provenance
remain release-infrastructure work; no packages are published by the local build
scripts. Do not substitute a Node SEA build without also implementing OpenTUI
native asset extraction.

## Tag releases

Pushing a `v<version>` tag runs `.github/workflows/release.yml`:

```sh
git tag v0.1.0
git push origin v0.1.0
```

The tag must match the version in `package.json`. The workflow:

1. Builds every target on its matching OS.
2. Ad-hoc signs the macOS binaries and verifies that each Linux binary embeds
   only one `libopentui` library.
3. Smoke tests the native host binary, runs the full check suite, and packs the
   npm tarballs.
4. Creates a GitHub Release with the standalone `ocdiff-<target>` binaries, the
   npm tarballs, and `SHA256SUMS`.

The workflow creates a GitHub Release only; publishing to npm stays manual.
Re-running a failed workflow uploads the files again with `--clobber`.
