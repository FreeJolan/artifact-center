# Releasing

Releases are automated with [release-please](https://github.com/googleapis/release-please).

1. Every pull request is squash-merged with a Conventional Commits title.
2. On each push to `main`, release-please opens or updates a release pull request. It bumps the version in `package.json`, updates `CHANGELOG.md`, and lists the changes since the last release.
3. Merging the release pull request creates the Git tag and the GitHub Release. The release workflow then builds the Docker image, attaches the skill archive, and deploys the reference instance.

Pull requests opened by GitHub Actions do not trigger other workflows, so CI does not run on the release pull request. It only changes the version and the changelog; a maintainer merges it with administrator rights after checking that `main` is green.

Before 1.0, `feat` commits bump the minor version and `fix` commits bump the patch version. A breaking change (`feat!:` or a `BREAKING CHANGE:` footer) also bumps the minor version.
