# ditto-ci

The steps that the apps' workflows share. It holds no secret and no setting of any app: a caller hands over what a step
needs, by name.

| Action | What it does |
|---|---|
| [`main-build`](main-build/action.yml) | Gets what main's own push already built for this commit, so a release doesn't build it again |
| [`publish-site`](publish-site/action.yml) | Publishes a built site to Firebase Hosting, live or preview, and checks that it is served |

[`google-sign-in/setup.py`](google-sign-in/setup.py) is run once for each app, by hand: it adds the preview site and lets the
app's `preview.yml` and `release.yml` sign in to Google with no key stored.

## How an app uses them

- `web.yml` builds the site for the preview and for releases. It asks `main-build` first and builds only if that found
  nothing. It uploads the site as the artifact `web` at its end, after its checks, so an unchecked site is never used again.
- `preview.yml` runs on a push to main: `web.yml`, then `publish-site` with `preview: true`.
- `release.yml` runs on a tag `release-<x.y.z>`: `web.yml`, then `publish-site`.

`web.yml` runs under the concurrency group `web-<commit>`, so a release that starts while main is still building that commit
waits for the build and uses it.

## Rules

- Name an action by its full commit id: `isycat/ditto-ci/main-build@<40 characters>`. Whoever can change this repository then
  changes no app's deploy until that app takes the new commit.
- Never call `publish-site` from a workflow that a pull request can start.
