# choirfriend MCP server

Lets an AI assistant (Claude Code, Claude Desktop, etc.) read the repertoire and set lists, and, if you allow it, build set lists.

It is a small local program that calls the choirfriend API over HTTPS with an API token. It is not part of the deployed app.

## Setup

```sh
cd mcp
npm install
```

## Getting a token

A token acts as one member, with the roles identity gave them the last time they signed in to choirfriend. An admin's token can edit choir set lists; a member's can only make personal ones.

On the server, from `server/`:

```sh
node --env-file=../.env src/tools/api-token.ts create you@example.org "laptop MCP"
node --env-file=../.env src/tools/api-token.ts list
node --env-file=../.env src/tools/api-token.ts revoke <id>
```

The token is shown once. Only a hash is stored. Keep the token out of the repo.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `CHOIRFRIEND_URL` | `https://music.sgmc.org.uk` | Server to talk to. |
| `CHOIRFRIEND_TOKEN` | none | API token (`cf_…`). Required. |
| `CHOIRFRIEND_ALLOW_WRITES` | off | Set to `1` to add `create_set_list`, `update_set_list` and `create_piece`. |

## Using it with Claude Code

```sh
claude mcp add choirfriend --env CHOIRFRIEND_TOKEN=cf_… --env CHOIRFRIEND_ALLOW_WRITES=1 -- node /absolute/path/to/choirfriend/mcp/server.mjs
```

## Tools

Always: `whoami`, `list_pieces`, `get_piece`, `list_set_lists`, `get_set_list`, `match_titles` (matches pasted song titles to pieces).

With writes: `create_set_list`, `update_set_list`, `create_piece`.
