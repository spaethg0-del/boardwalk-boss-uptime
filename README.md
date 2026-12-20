# Boardwalk Boss uptime check

Once an hour, a GitHub Actions job requests two public pages:

| Page | Passes when |
|---|---|
| `https://boardwalkboss.com/` | HTTP 200, no redirect |
| `https://boardwalkboss.com/client-version.json` | HTTP 200 and its `commit` is the expected one |

It only reads. It does not sign in, play, or write anything. A pass means both pages were served. It does not prove that sign-in, saves, multiplayer or payments work.

## Emails
- Two failed checks in a row send one email, then one more when both pages pass again. A single failure sends nothing.
- Runs started by hand with `dry_run` off, and re-runs, count as checks too. With those, "two in a row" can be minutes apart.
- Expect the first email one to two hours after an outage starts, or later if GitHub delays or skips a run.
- If an email is not accepted, the job ends as failed and the next check sends the same email again.
- If the site is back before the email was accepted, nothing more is sent. Two failures with no email are then visible only in the job history.
- A failed job is the only sign that an email could not be sent. Turn on GitHub's own notices: your GitHub Settings > Notifications > Actions. GitHub sends them to the person who created or last changed the schedule.

## Settings
In the repository: Settings > Secrets and variables > Actions. Never put these in a file, an issue or a commit.

| Name | Kind | Value |
|---|---|---|
| `RESEND_KEY` | Secret | Resend key with sending access only, limited to `notify.boardwalkboss.com` |
| `ALERT_EMAIL` | Secret | The one address that gets the emails |
| `EXPECTED_VERSION` | Variable | Release name, a space, then the full commit. Today: `v308 994f9c0415523fc0fb76c034849cf3fe0861ee19` |

Everything else here is public: the files, the commit history with each author's name and email address, the job history and the logs. The logs show whether the site passed, and never the key or the address.

## After every release or rollback
1. Open `https://boardwalkboss.com/client-version.json` and check that its `commit` matches the release record. Don't just copy it: the point is to catch a wrong version.
2. Set `EXPECTED_VERSION` to the new release name and that commit, for example `v309 <40-character commit>`. For a rollback, use the release you went back to.
3. Actions > Uptime check > Run workflow, with `dry_run` on. Open the run and find the line that starts with `PASSED`.

**A green tick is not enough.** A run is also green when the site fails the check. Always read the line that starts with `PASSED` or `FAILED`.

Do this right after the release. If it waits through two checks, you get an email saying the version is not the expected one. A missing or mistyped value makes the job fail, and the site is not checked until it is fixed.

## Schedules pause after 60 days
GitHub turns off scheduled jobs in a public repository after 60 days without repository activity. **The check then stops, and this job cannot warn you.** A passing check does not count as activity, and don't rely on a variable change counting either.

- To keep it going, commit a small change at least every 60 days, such as the date on the last line of this file.
- If it has paused: Actions > Uptime check > Enable workflow.

## Set up (only after review and the owner's approval)
1. **Keep your email address out of the public history.** In GitHub: Settings > Emails, turn on "Keep my email addresses private" and "Block command line pushes that expose my email". Copy the `noreply` address shown there. In this folder, before the first commit, run `git init -b main`, then `git config user.email "<that noreply address>"` and `git config user.name "<a name you are happy to show publicly>"`.
2. Commit, then run `git log --format="%an %ae %cn %ce"`. Continue only if it shows the `noreply` address. Use it for every later commit too, including the 60-day ones.
3. Create the public repository and push these files to its default branch.
4. The owner adds the two secrets and the variable.
5. Run the job with `dry_run` on. The log must say `PASSED`, and no email is sent.
6. **Prove that email works.** This sends two real emails, so it needs the owner's approval:
   1. Set `EXPECTED_VERSION` to `v308 0000000000000000000000000000000000000000`.
   2. Run the job twice with `dry_run` off. The email "Boardwalk Boss is up, but the version is not the expected one" must arrive.
   3. Set `EXPECTED_VERSION` back to the correct value.
   4. Run the job once more with `dry_run` off. The email "Boardwalk Boss has recovered" must arrive.
7. Open the first two hourly runs and confirm that both say `PASSED`.

To stop: Actions > Uptime check > Disable workflow.

## Limits
- The last result is kept in the GitHub Actions cache. If it is lost, counting restarts. An alert can then come one check late, a second alert can arrive for the same outage, or a recovery email can be missed.
- If saving fails, the job ends as failed and the next check starts from the older result. If that happens right after a recovery email, a new outage that starts before the next passing check sends no email.
- Tests: `node --test`. They use local fake servers and send nothing.

Last kept active: 2026-12-20
