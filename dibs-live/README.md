# Dibs Live

Watch your Dibs tasks move. Read only, no dependencies, no build step.

```bash
node dibs-live/server.mjs
```

Open http://localhost:4747. Needs Node 22+ and a working `dibs` CLI. Set `GITHUB_OWNER` to the account that owns the repos named in `repo:` labels to show PR state on a task. Without it no PR is read.

## Harbour

Open [Harbour locally](http://127.0.0.1:4747/harbour.html). Each boat is claimed work, named by repo and agent, with one sail colour per repo. A lit masthead means the task needs your answer. Select a boat for its details, a red life ring for a failure or a star for a closure in the last day. The totals open the same tasks as a list on small screens. The lighthouse opens Dibs requests. Only the selected task can trigger a read through the GitHub CLI. PRs must identify that exact task.

### Failures

A red life ring is an open task that reports something failing. Select it to see what failed, the error, who has it and a link to the source. The ring goes when the task closes. The line beside the name counts them and opens the full list.

Harbour runs no checks. It shows the tasks that ops-sync and the other hub jobs already file for the workflows, pull requests, monitors and hosts [you tell them to watch](../docs/beads-hub.md#where-the-watch-list-lives). Anything outside that list can fail without one showing. To add your own monitor, have it file a task with an external reference such as `pager:123` and set `HARBOUR_FAILURES=pager`. Separate several with commas.

"Nothing failing" appears only when ops-sync finished a complete pass on this host in the last 30 minutes. After that the line says the checks stopped. Without a record, such as on another host, it says only that Dibs is live. `OPS_LAST_RUN` moves the record, and both jobs need the same value.

### Private instance

A private instance runs as the systemd user unit `dibs-harbour.service` from the current Dibs release on the hub host. Install the unit once; each deploy then updates and restarts it if it is running. Its loopback listener on port 4747 sits behind Tailscale Serve HTTPS on the same port. The service requires `HARBOUR_HOST` and `HARBOUR_LOGIN`, the Serve hostname and existing owner login, in `~/.config/dibs-harbour.env`. Put `GITHUB_OWNER` there too. Keep those values on the host. The private feed contains current claims, open failures, recent closures and a request count. A shared task URL works while its task remains in this feed.

After a change deploys, check the HTTPS page, the live feed and a linked task from another device on the tailnet. Confirm that requests to the loopback port without an identity return 403. To retire the route, disable only Serve HTTPS port 4747, stop the user service and delete `dibs-harbour.env`.

The hub reads `HARBOUR_HOST` from that file to tell people and agents where Harbour is, so include the port, as in `<host>:4747`. The owner page then links to it, `dibs open harbour` opens it and `dibs health` prints it as `harbour_page=`. Only the address is shared: Harbour still admits only `HARBOUR_LOGIN`.

- `1`, `2` switch view. `r` replays the last 24 hours in 3 minutes. `Esc` closes the card.
- After 3 quiet minutes it replays by itself, and returns to live on the next real move.
- It asks Dibs for changes every 5 seconds, and only while a page is open.
- Replay uses created, started and closed times. Earlier claims, and when a task got blocked, are not recorded there.

## Make a new UI

Add one file to `public/views/`. It appears in the switcher and open pages reload on save.

```js
export default {
  theme: { ground: '#000', ink: '#fff', panel: '#111' },
  mount(root, world) {
    const draw = () => {
      root.textContent = `${world.beads.size} beads`;
    };
    draw();
    const offs = ['reset', 'move'].map((e) => world.on(e, draw));
    return () => offs.forEach((off) => off());
  }
};
```

The whole `world` API is listed at the top of `public/world.js`.
