# Publishing to the MCP Registry

[`publish-mcp-registry.yml`](../.github/workflows/publish-mcp-registry.yml) is a reusable GitHub Actions workflow that publishes an MCP server's listing, its `server.json`, to the [official MCP Registry](https://registry.modelcontextprotocol.io/). Each server repository calls it when a release ships, so every listing is published the same way.

It reads the listing at a release tag, refusing a tag whose commit isn't on `main`, and sets its version to the one the tag names, so the listing always matches the release whatever the file says. It refuses a listing whose name isn't the one the caller expects, downloads `mcp-publisher` and checks its signature, validates the listing, signs in with DNS authentication and publishes. A published version can't be changed or deleted. Publishing it again with the same metadata succeeds and changes nothing, so retries are safe.

## Set up a server repository

1. Add a `server.json` that follows the [registry schema](https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json). Its `version` doesn't matter, since the workflow replaces it. In a private repository, leave out `repository`: the registry would link people to a page they can't open.
2. Create an environment named `mcp-registry`, restrict its deployment branches to `main`, and add the secret `MCP_PRIVATE_KEY`: the signing key for the domain, as [Rotate the signing key](#rotate-the-signing-key) describes.
3. Add a workflow that calls this one, and call it from the release workflow, as below.

### Calling the workflow

The server repository keeps a small workflow of its own at `.github/workflows/publish-mcp-registry.yml`, the path the release workflow below calls. The release workflow calls it after a release, and it can be run by hand to retry:

```yaml
name: Publish to MCP Registry

on:
    workflow_call:
        inputs:
            tag:
                required: true
                type: string
        secrets:
            MCP_PRIVATE_KEY:
                required: true
    workflow_dispatch:
        inputs:
            tag:
                description: Release tag to publish, such as v1.2.3
                required: true
                type: string

permissions:
    contents: read

jobs:
    publish:
        name: Publish
        uses: todoist/mcp-core/.github/workflows/publish-mcp-registry.yml@<commit SHA> # v<version>
        with:
            name: com.example/mcp
            tag: ${{ inputs.tag }}
        secrets:
            MCP_PRIVATE_KEY: ${{ secrets.MCP_PRIVATE_KEY }}
```

In the release workflow, have the release job output the tag it pushed (empty when nothing was released), then:

```yaml
mcp-registry:
    name: MCP Registry
    needs: release
    if: ${{ !cancelled() && needs.release.outputs.tag != '' }}
    permissions:
        contents: read
    uses: ./.github/workflows/publish-mcp-registry.yml
    with:
        tag: ${{ needs.release.outputs.tag }}
    secrets:
        MCP_PRIVATE_KEY: ${{ secrets.MCP_PRIVATE_KEY }}
```

| Input         | Default       | Meaning                                                                                                                                                     |
| ------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`        | required      | The listing's registry name. The listing must carry it, and the sign-in proves the domain its namespace reverses to: `com.example/mcp` needs `example.com`. |
| `tag`         | required      | The release tag. The listing is read at this tag and published as the version after `tag-prefix`.                                                           |
| `tag-prefix`  | `v`           | What comes before the version in the release tags, such as `@example/mcp-v` in a monorepo.                                                                  |
| `server-json` | `server.json` | The listing's path, such as `apps/mcp/server.json` in a monorepo.                                                                                           |

- **Pass `MCP_PRIVATE_KEY` by name**, at each level of the call. The calling job can't see the environment, but GitHub hands the environment's value to the job here, which sets `environment: mcp-registry`. Don't use `secrets: inherit`: it would give this workflow every secret the caller has, release bot keys included. If the environment has no key, the sign-in step stops with an error saying so.
- **Pin a full commit SHA**, with the release as a comment. The workflow runs with the signing key, so a branch or tag that can move would let a later change use it unreviewed. Move the pin by hand to pick up a newer release.
- The job runs only when the calling workflow runs from `main`, the one branch the environment deploys from. A run on `main` can still be handed any tag, so the job also checks the tagged commit is on `main`: a tag pushed on an unmerged commit would otherwise publish a listing nobody reviewed. The check reads the repository through the GitHub API, so the calling job needs `contents: read`.

## Publish by hand

If a release's registry job failed or was skipped, run the server repository's **Publish to MCP Registry** workflow from `main` with the release tag. If the registry already has that version with different metadata, the publish fails: the change goes out with the next release.

Then check the [listing's latest version](https://registry.modelcontextprotocol.io/v0.1/servers?search=com.example) (use the listing's namespace in place of `com.example`): its version, endpoint and transport.

## Rotate the signing key

The repositories that publish under a domain share its key. The registry accepts any key the domain publishes in a TXT record, so a routine rotation keeps both keys working during the switch. If the old key is compromised, remove its record at once.

1. Generate an ECDSA P-384 key, following the [DNS authentication guide](https://modelcontextprotocol.io/registry/authentication). Keep the PEM in the team's password manager.
2. Add a `v=MCPv1` TXT record for the new public key on the domain. Leave the other TXT records in place.
3. Once DNS has propagated, check the new key signs in with the commands under [Publish from a local checkout](#publish-from-a-local-checkout), then run `mcp-publisher logout`.
4. In every repository that publishes under the domain, set `MCP_PRIVATE_KEY` in the `mcp-registry` environment to the private key as 96 hexadecimal characters, which this prints:

    ```sh
    openssl ec -in key.pem -noout -text | sed -n '/priv:/,/pub:/p' | sed '1d;$d' | tr -d ' :\n'
    ```

5. [Publish by hand](#publish-by-hand) from one of them. Once its sign-in succeeds, remove the old key's TXT record.

## Publish from a local checkout

If GitHub Actions is unavailable, check out the release tag, set `version` in `server.json` to the release's, and install [`mcp-publisher`](https://modelcontextprotocol.io/registry/quickstart) v1.8.33 or later. With the signing key at `key.pem`, from the folder holding `server.json`:

```sh
mcp-publisher validate server.json
MCP_PRIVATE_KEY="$(openssl ec -in key.pem -noout -text | sed -n '/priv:/,/pub:/p' | sed '1d;$d' | tr -d ' :\n')" \
  mcp-publisher login dns --algorithm ecdsap384 --domain example.com
mcp-publisher publish --skip-existing server.json
mcp-publisher logout
```

## Changing the workflow

A server picks up a change only when its pin moves to a release that has it. Title the pull request `fix:` or `feat:` so it is released, and mark it breaking (`!`) if callers must change their inputs or what they pass. `src/mcp-registry-workflow.test.ts` runs the workflow's checks on the listing, tag and key; the download and the registry itself are proven only by a real run.
