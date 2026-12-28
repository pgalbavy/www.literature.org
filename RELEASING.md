# Releasing the site

## Version numbers

The site is numbered `vMAJOR.MINOR.PATCH`, starting at `v2.1.0` (28 December 2026).

| Part | Bump when | Readers are told |
|---|---|---|
| Major | A redesign, or a change to what is kept on readers' devices (Settings, bookmarks, saved books) that they would notice or that cannot be undone | Yes |
| Minor | A new feature, or a change in behaviour | Yes |
| Patch | Fixes only | No |

Bumping a part sets those after it to 0. Adding or correcting books does not change the version: record those in [CHANGES.md](CHANGES.md).

## Making a release

1. Add an entry at the top of [hugo/data/releases.json](hugo/data/releases.json): `version`, `date` and `notes`, in words a reader would use. Patch releases need one too, or "Check for updates" says an old copy is current.
2. Compile any changed TypeScript and commit it with the entry.
3. Tag that commit and push both (Cloudflare builds from the push):

       git tag -a v2.1.0 -m v2.1.0
       git push origin master v2.1.0
