# Dibs Live

Watch your Dibs tasks move. Read only, no dependencies, no build step.

```bash
node dibs-live/server.mjs
```

Open http://localhost:4747. Needs Node 22+ and a working `dibs` CLI. Set `GITHUB_OWNER` to the account that owns the repos named in `repo:` labels to show PR state on a task. Without it no PR is read.

## Harbour

Open [Harbour locally](http://127.0.0.1:4747/harbour.html). It leads with what needs you: every open request, with the time it takes and the first step when recorded. Select one for all its steps and the link that answers it. Requests written as plain text show only their title and that link.

The most urgent request comes first: overdue or due within a week by date, then by priority, then the longest wait. A request takes the earliest date and the highest priority of itself and the open tasks it blocks. Every request starts at P2, so its own priority counts only if someone raised it to P0 or P1.

Each boat is claimed work, with one sail colour per repo. A large lit boat, named by its task, needs your answer. The rest stay small; hover over or select one for its details. Select a star for a task closed in the last day. The totals open the same tasks as lists. The lighthouse opens the owner page. Only the selected task can trigger a read through the GitHub CLI. PRs must identify that exact task.

### Failures

One red life ring counts the problems that open tasks report. A workflow in one repo is one problem and so is a PR, however many tasks report it. Only the recorded external reference decides that, never similar wording.

The ring says agents are fixing a problem only when one has it, or when it comes back by itself: for another try, or for ops-sync to check again. It counts the rest as needing an agent, and a task put off to a date as postponed. "Nothing for you to do" means that no failure has an open request for you. The ring pulses only when one does. When Dibs is offline or the checks have stopped, it says so and claims nothing about now.

Select the ring for the list. Each entry says what is failing and what happens next, from recorded facts only, so some say that no cause is recorded. It opens the error and a link to the source, or first the tasks that report it when there are several. Harbour never predicts whether dispatch will take a new task. It reads what the failures say in one call, and only when one of them changes.

Harbour runs no checks. It shows the tasks that ops-sync and the other hub jobs already file for the workflows, pull requests, monitors and hosts [you tell them to watch](../docs/beads-hub.md#where-the-watch-list-lives). Anything outside that list can fail without one showing. To add your own monitor, have it file a task with an external reference such as `pager:123` and set `HARBOUR_FAILURES=pager`. Separate several with commas.

"Nothing failing" appears only when ops-sync finished a complete pass on this host in the last 30 minutes. After that the line says the checks stopped. Without a record, such as on another host, it says only that Dibs is live. `OPS_LAST_RUN` moves the record, and both jobs need the same value.

### Private instance

A private instance runs as the systemd user unit `dibs-harbour.service` from the current Dibs release on the hub host. Install the unit once; each deploy then updates and restarts it if it is running. Its loopback listener on port 4747 sits behind Tailscale Serve HTTPS on the same port. The service requires `HARBOUR_HOST` and `HARBOUR_LOGIN`, the Serve hostname and existing owner login, in `~/.config/dibs-harbour.env`. Put `GITHUB_OWNER` there too. Keep those values on the host. The private feed contains current claims, open failures, recent closures and open requests with their steps and the title of the waiting task. A shared task URL works while its task remains in this feed.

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
