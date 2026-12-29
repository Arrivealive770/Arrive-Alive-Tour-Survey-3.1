# Running the Survey Server on Your Desktop

This replaces Railway. Your desktop becomes the server that the tablets and
phones sync to, and the admin website runs on it too.

Work through the steps in order. Steps 1–5 get the server running on your
desktop. Step 6 makes it reachable from the field. Step 7 points the tablets
at it.

---

## Step 1 — Put the project in the right folder

**Do not use OneDrive, Desktop, or Documents.** OneDrive syncing a live
database corrupts it, and you can lose survey data with no error message.

Use a plain folder: `C:\ArriveAlive`

If you have Git installed, open PowerShell and run:

```powershell
cd C:\
git clone https://github.com/Arrivealive770/Arrive-Alive-Tour-Survey-3.1.git ArriveAlive
```

No Git? Download the ZIP from the GitHub page (green **Code** button →
**Download ZIP**), then extract it to `C:\ArriveAlive`.

The installer in step 5 refuses to run if it detects OneDrive, so you can't
get this wrong silently.

---

## Step 2 — Install Bun

Bun is what runs the server. In PowerShell:

```powershell
powershell -c "irm bun.sh/install.ps1 | iex"
```

Close and reopen PowerShell afterwards, then check it worked:

```powershell
bun --version
```

You should see a version number.

---

## Step 3 — Decide about your existing data

Your survey database starts empty on the desktop. You'll create your teams
and events in the admin website once it's running.

If you want to carry over what's already in Vibecode, tell me and I'll export
it for you. Otherwise skip this step.

---

## Step 4 — Create the settings file

**Easiest way — paste this into PowerShell.** It writes the file correctly
and asks for your Resend key:

```powershell
$key = Read-Host "Paste your Resend API key (starts with re_)"
@"
DATABASE_URL="file:./prod.db"
BETTER_AUTH_SECRET="5e3f5c20969ea59bd52195d9722fe5cf252c4d93d49c9694d7517904eadf2f9a"
BACKEND_URL="http://localhost:3000"
NODE_ENV="production"
RESEND_API_KEY="$key"
"@ | Set-Content -Path C:\ArriveAlive\backend\.env -Encoding ascii -NoNewline:$false
Get-Content C:\ArriveAlive\backend\.env
```

It prints the file back so you can see it worked. Skip to step 5.

---

**Doing it by hand instead?** Create `C:\ArriveAlive\backend\.env` with these
five lines.

In Notepad, when saving, you **must** change **Save as type** to
**All Files**. Otherwise Notepad silently saves `.env.txt`, and because
Windows hides file extensions it still looks like `.env` in Explorer. That
one catches nearly everybody.

```
DATABASE_URL="file:./prod.db"
BETTER_AUTH_SECRET="5e3f5c20969ea59bd52195d9722fe5cf252c4d93d49c9694d7517904eadf2f9a"
BACKEND_URL="http://localhost:3000"
NODE_ENV="production"
RESEND_API_KEY="your-resend-key-here"
```

Replace the Resend key with yours — that's what sends the pledge emails.
Without it the server still runs, but no emails go out.

**Getting the key right matters more than it looks.** Resend shows a key's
full text **once**, at the moment you create it — after that the dashboard
only ever shows the first few characters. So if you copy it from the list
later, or the copy gets cut short, you end up with something that looks like
a key and is rejected by Resend as `unauthorized`. There is no way to look an
existing key up again. If you are not certain the key you have is the
complete one you copied at creation time, don't try to repair it — go to
[resend.com/api-keys](https://resend.com/api-keys), create a new one, and
copy it straight into the settings file. Old keys can be deleted safely.

**Changing the key later, once the server is already set up.** Don't rebuild
the whole file from the block above — by then `BACKEND_URL` holds your real
address and you would wipe it. Replace only the key line:

```powershell
$key = (Read-Host "Paste your new Resend API key (starts with re_)").Trim()
$path = "C:\ArriveAlive\backend\.env"
$kept = Get-Content $path | Where-Object { $_ -notmatch '^\s*RESEND_API_KEY\s*=' }
$kept + "RESEND_API_KEY=`"$key`"" | Set-Content -Path $path -Encoding ascii
Get-Content $path
```

Then restart the server (the block in step 5) and press **Send Test** on the
admin website's Email tab again.

**Already saved it as `.env.txt`?** Don't recreate it — just rename it. In
PowerShell:

```powershell
cd C:\ArriveAlive\backend
Get-ChildItem -Force -Filter ".env*" | Select-Object Name
Rename-Item .env.txt .env
Get-ChildItem -Force -Filter ".env*" | Select-Object Name
```

The first listing shows what you actually have; the second should show `.env`
and nothing else. If the first listing shows **both** `.env` and `.env.txt`,
open each with `Get-Content .\.env.txt` to see which one has your real
settings, delete the empty one, then rename.

To stop Windows hiding extensions from you in future: in File Explorer, open
the **View** menu → **Show** → tick **File name extensions**.

`BACKEND_URL` becomes your real address in step 6, once you've picked a
domain. `localhost` is fine until then.

Do **not** add an email from-address here. Pledge emails already default to
`Arrive Alive Tour <noreply@arrivealivetour.com>`, and that stays correct no
matter which domain the survey server ends up on.

This file is never uploaded to GitHub.

---

## Step 5 — Turn on auto-start after boot

Right-click PowerShell → **Run as Administrator**, then:

```powershell
cd C:\ArriveAlive
powershell -ExecutionPolicy Bypass -File desktop\install-autostart.ps1
```

This sets up three things:

| What | Effect |
|---|---|
| `ArriveAliveServer` task | Starts the server at boot, before you log in |
| `ArriveAliveBackup` task | Backs up the survey database nightly at 2:37am |
| Firewall rule | Lets other computers on your network reach the admin site |
| Power settings | Stops the desktop sleeping while plugged in |

It survives Windows Update reboots — that's the whole point of using a
scheduled task rather than a startup shortcut.

**Start it now without rebooting:**

```powershell
Start-ScheduledTask -TaskName ArriveAliveServer
```

**Check it's alive** (wait ~30 seconds the first time — it installs
dependencies):

```powershell
curl http://localhost:3000/health
```

You want `{"status":"ok"}`.

Your admin website is now at **http://localhost:3000/admin**

### Using it from another computer in the office

The installer prints an address like `http://192.168.1.42:3000/admin` when it
finishes. Type that into a browser on any other computer, laptop, or phone on
the same wifi and you get the same admin site.

Two things to know:

- **That number can change** when the desktop reconnects to the network. If
  the address stops working, run `ipconfig` on the desktop and look for
  "IPv4 Address". (Ask your router to reserve a fixed address for the desktop
  if you'll be doing this a lot.)
- **Same network only.** From home, a coffee shop, or a venue, this address
  does nothing. That's step 6.

If other computers can't reach it, Windows probably has your network marked
as "Public". Go to **Settings → Network & Internet →** your connection **→**
set it to **Private**, then try again.

**If something's wrong,** the log tells you why:

```powershell
Get-Content C:\ArriveAlive\desktop\logs\server.log -Tail 30
```

---

## Step 6 — Make it reachable from the field

Right now the server only works on the desktop itself. Tablets at venues
need a real internet address, and Android refuses plain `http://`
connections — so you need `https`.

There are two ways to do this. Both are reliable. Pick one.

### First: do NOT put arrivealivetour.com on Cloudflare

Cloudflare only works if you hand it a whole domain's DNS, and
`arrivealivetour.com` currently runs:

| Record | What it does |
|---|---|
| MX → `outlook.com` | **Your company email (Microsoft 365)** |
| A → `192.124.249.114` | Your website |
| `resend._domainkey` TXT | Resend's email signature |
| `send.` MX + SPF | Resend's sending records |
| `google-site-verification` | Google tooling |

Move the nameservers and every one of those has to survive the migration.
If the MX record doesn't, company email stops. That is not a risk worth
taking for a survey server nobody ever types the address of.

Cloudflare does have a way to hand over just one subdomain, but it's an
Enterprise-plan feature, so it isn't available to you.

---

### Option A — Tailscale (free, no domain, nothing to buy)

Tailscale builds a small private network between your desktop and your
tablets. No domain, no DNS changes, no router settings, and it gives you a
real `https` address for free. Your existing domain is never touched.

The trade-off: the Tailscale app has to be installed and signed in on every
tablet.

**A1.** Sign up at [tailscale.com](https://tailscale.com) with your Google or
Microsoft account. The free plan covers 6 people and unlimited devices.

**A2.** Install Tailscale on the desktop, sign in. Then in the
[admin console](https://login.tailscale.com/admin/dns) → **DNS**, turn on
**MagicDNS**, then turn on **HTTPS Certificates**.

**A3.** On the desktop, in PowerShell:

```powershell
tailscale serve --bg 3000
```

It prints your address — something like
`https://desktop.tailXXXX.ts.net`. Write it down; that's what goes in the
tablets.

**A4.** Install the Tailscale app from the Play Store on each tablet and sign
in with the same account. In the admin console, find each tablet and set its
key expiry to **never**, or they'll drop off in six months mid-tour.

**A5.** Test from a tablet on cellular:

```
https://desktop.tailXXXX.ts.net/health
```

**A6.** Put that address into `backend\.env`, replacing the `localhost` line:

```
BACKEND_URL="https://desktop.tailXXXX.ts.net"
```

Then restart:

```powershell
Stop-ScheduledTask  -TaskName ArriveAliveServer
Start-ScheduledTask -TaskName ArriveAliveServer
```

**A7.** Tell me the address and I'll build the tablet app (step 7).

---

### Option B — Cloudflare Tunnel on a separate domain (~$11/year)

Buy `arrivealivesurvey.com` (or anything cheap) and give *that* to
Cloudflare. `arrivealivetour.com` stays exactly as it is. Nothing to install
on the tablets.

Below, **`<your-domain>`** is the new domain you bought.

**B1.** Add `<your-domain>` to Cloudflare at
[dash.cloudflare.com](https://dash.cloudflare.com) (free plan). It will ask
you to change your nameservers at the registrar — allow a few hours.

**B2.** Go to **Zero Trust → Networks → Tunnels → Create a tunnel**.
Choose **Cloudflared**, name it `arrivealive`.

**B3.** Cloudflare shows you a Windows install command with a long token in
it. Copy it and run it in PowerShell **as Administrator**. This installs the
tunnel as a Windows service, so it also auto-starts at boot.

**B4.** Still in Cloudflare, add a **Public Hostname** to the tunnel:

| Field | Value |
|---|---|
| Subdomain | `surveys` |
| Domain | `<your-domain>` |
| Service Type | `HTTP` |
| URL | `localhost:3000` |

**B5.** Test it from your phone on cellular (not your home wifi):

```
https://surveys.<your-domain>/health
```

---

### Option C — skip step 6 entirely (free, but read the catch)

The tablets already work with no internet at all. They store every survey and
pledge on the device and sync when they can reach the server.

So you *can* do nothing here, run on office wifi only, and let the tablets
sync when the team gets back.

The catch, and it's a real one: **pledge emails don't send until the tablet
syncs.** Someone who pledges on a Friday gets their photo email whenever the
tablets next reach the desktop. If the team is out for two weeks, that's two
weeks. And until they sync, that event's data exists only on the tablet — a
lost or broken tablet is lost data with no backup.

Fine for local events where tablets come home the same day. Not good for
touring. Option A costs nothing and removes both problems, so prefer it.

---

### Either way

`{"status":"ok"}` means you're live.

**6f.** Open the admin website and go to the **Email** tab. It says in plain
words whether this server can send at all, and there's a **Send Test** box —
type your own address and press it.

Do this before testing from a tablet. A tablet says "Sent!" the moment the
pledge is saved on the phone, which happens well before anything leaves the
server — so a tablet test can look perfectly successful while nothing is
actually going out. The Email tab is the only place that tells you the truth.

What you might see:

| Message | What to do |
|---|---|
| Emails are switched off on this server | Your `.env` file has no Resend key, or Windows saved it as `.env.txt`. Go back to step 4. |
| A key is set, but sending was not started | You added the key after starting the server. Restart it (step 5). |
| Emails can't go out right now | The box says why. Once that's sorted out, everything waiting goes out by itself. |
| Emails are switched on | Press **Send Test**. If the test says it did not send, the message underneath is Resend's own wording — send me that line. |
| The server is NOT using the key in your settings file | Read the rest of that red box — it names the cause. Either the server wasn't restarted after you saved the file, or a Windows environment variable of the same name is overriding it. |
| There is an extra settings file: `.env.txt` | Notepad saved your edit to the wrong file. Restart the server and it renames it for you (step 5). |
| The request never reached Resend | The key is not the problem — something on that network is intercepting the connection. See below. |

**"The request never reached Resend."** Resend always replies with JSON, so a
reply in any other shape did not come from Resend. Antivirus and security
suites that inspect secure connections, company firewalls, guest Wi-Fi login
pages, and stale proxy settings all do this, and the result reads exactly like
a rejected key — which sends you off replacing a key that was fine.

The Email tab has a **Check Connection** button for exactly this. It contacts
Resend *without using your key at all*, purely to see who answers, so the
result is safe to share with anyone. Press it when the key is known-good and
sending still fails:

- **Green** — Resend itself answered. The network is fine, and whatever the
  send test reports is genuinely coming from Resend.
- **"Something answered instead of Resend"** — the request never arrived. The
  box shows who replied. That is what has been stopping your email.
- **"This server is set to send traffic through a proxy"** — a proxy setting on
  this computer is redirecting everything the server sends. Remove it unless
  you set it up deliberately.

Quickest confirmation of all: put the desktop on a phone hotspot and press
**Check Connection** again. If it turns green, the original network is the
problem and `api.resend.com` needs to be allowed through it.

**If the key keeps being refused after you've corrected it**, the Email tab
answers the question directly. It shows the key the server is actually using
*and* the key sitting in your settings file. When those two disagree, the file
is not the problem — something is stopping your edit from reaching the server,
and the red box says which of the two causes it is. Correcting the key again
won't help until that's dealt with.

Nothing is lost while email is off or Resend can't be reached. Pledges keep
queueing, and everything waiting goes out on its own once sending works again.
There is one deadline: 24 hours after an event is ended its guests' addresses
are erased, sent or not.

**Resend's free plan stops at 100 emails a day.** The rest wait for the limit to
reset at midnight UTC, so a busy event can run into that deadline. A paid plan
has no daily limit.

Once the test email arrives, send yourself one real pledge from a tablet and
check the email arrives **and that the photo shows up in it**. If the email
arrives with no photo, tell me and I'll look at the log.

---

## Step 7 — Point the tablets at your desktop

**This step is required, and it needs a new APK.** The server address is
baked into the app when it's built, so the tablets will keep talking to the
old Railway address until you rebuild.

Tell me once step 6 works and I'll set the address and build you a fresh APK
to install on the tablets and phones.

---

## Everyday operation

**Nothing.** The server starts with the desktop and backs itself up nightly.

Worth knowing:

- **Leave the desktop on** when teams are out. If it's off or asleep, tablets
  hold their data and sync later — nothing is lost, just delayed.
- **Backups** land in `C:\ArriveAlive\backend\prisma\backups\`. The most
  recent 30 are kept. Copy them to a USB drive or OneDrive occasionally — a
  backup on the same machine doesn't help if the drive dies.
- **Deleting pledge data** after an event: admin website → Events →
  **Purge Now**. Removes the photos and participant emails, keeps every
  survey answer and how many pledges there were. This is the one you want after
  almost every event.
- **Deleting an event or a team outright**: admin website → Events or Teams →
  **Delete**. This is a different thing, and much bigger: it takes the survey
  answers with it. Deleting a *team* also deletes every event that team ever
  ran and every response from all of them, across every tour date. Both ask you
  to type DELETE, and both show you the exact counts first — read them. The
  only way back is last night's backup.
- **Counting picture pledges**: admin website → **Pledges** tab. It shows how
  many guests took one, how many were emailed, and how many are waiting or
  still on a tablet, for each event and in total. Pick a team or a period at the
  top. The numbers stay after an event's data is deleted. Events cleared before
  the tracker was added show how many guests took part, but "Not recorded" for
  the emails.
- **Checking pledge emails are going out**: admin website → **Email** tab. It
  shows how many were delivered, how many are waiting, and how many failed with
  the reason. A tablet saying "Sent!" is not proof — this tab is. Worth a glance
  after the first event of a tour, and any time somebody says they never got
  their photo. An address a guest mistyped is listed there as failed and never
  holds up anybody else's.
- **Photo overlays are per event.** Upload artwork on the **Overlays** tab, then
  pick it in the event. The Events table has an **Overlay** column showing which
  frame each event will really use — check it there rather than trusting the
  form, because "Standard frame" in that column means the phones will use the
  plain Arrive Alive frame no matter what the event was meant to have.
- **Phones download the overlay ahead of time.** It's fetched when the event is
  started and again whenever the phone has signal, then kept on the device. A
  phone that opened its event once with service will keep showing the right
  frame at a venue with no service at all. A phone that has *never* had signal
  for that event falls back to the plain frame — so start the event before
  leaving the office, or anywhere with a signal.

### Handy commands

```powershell
# Restart the server
Stop-ScheduledTask  -TaskName ArriveAliveServer
Start-ScheduledTask -TaskName ArriveAliveServer

# Watch the log live
Get-Content C:\ArriveAlive\desktop\logs\server.log -Tail 30 -Wait

# Back up right now
Start-ScheduledTask -TaskName ArriveAliveBackup

# Are the tasks registered?
Get-ScheduledTask -TaskName ArriveAlive*
```

**`Stop-ScheduledTask : The system cannot find the file specified`** means the
task doesn't exist yet — step 5 was never finished, so nothing is scheduled to
stop. Nothing is broken. Check with:

```powershell
Get-ScheduledTask -TaskName ArriveAlive*
```

Blank output confirms it. Go back and do step 5. Until then you can run the
server by hand any time by double-clicking
`C:\ArriveAlive\desktop\start-server.bat` — it just won't come back on its own
after a reboot.

If step 5's installer says the `-File` path **does not exist**, your project
folder is nested one level deeper (common with ZIP downloads — you get
`C:\ArriveAlive\Arrive-Alive-Tour-Survey-3.1\...`). Find the real location:

```powershell
Get-ChildItem C:\ArriveAlive -Recurse -Filter install-autostart.ps1 |
  Select-Object FullName
```

Then `cd` to the folder that contains `desktop\` and run the installer from
there. If it is nested, move the inner folder's contents up to `C:\ArriveAlive`
so every other command in this guide matches.

### Updating everything at once (the short way)

Double-click **`C:\ArriveAlive\desktop\update-all.bat`**.

That is the whole job. It pulls the latest code, restarts the server, and
publishes the tablet app over the air — the three things that used to be
three separate sets of commands, in the right order, with a summary at the
end saying which ones worked.

It refuses to publish anything if the code pull fails, because shipping
stale code is worse than shipping nothing: it looks like it worked.

Partway through, Windows asks **"Do you want to allow this app to make
changes?"** — click **Yes**. The server runs with administrator rights, and
without them the script cannot stop the old one: Windows refuses silently,
the old code keeps running, and the summary says `WRONG VERSION`. Clicking
No still usually works, it just takes a couple of minutes longer.

When it finishes it prints a short code, like `Tablets should show: 3f9a2c1`.
That is the same code that appears in small grey text at the bottom of each
tablet's menu screen — the way to check a tablet actually took the update
instead of assuming.

If you'd rather run it from PowerShell, or only want part of the job:

```powershell
cd C:\ArriveAlive
.\desktop\update-all.ps1                 # everything
.\desktop\update-all.ps1 -SkipTablets    # server only
.\desktop\update-all.ps1 -SkipServer     # tablets only
```

**One-time setup:** the tablet half needs you signed in to Expo on this
machine. Run `eas login` once, ever. If you're not signed in, the script
says so and the server half still completes.

**Have a backup computer?** Double-click `update-all.bat` on it too, after
the main desktop. It updates its code and server only — it knows it's the
backup and never publishes to the tablets. The main desktop's admin site
warns you if the two are on different versions.

The manual steps below still work and are worth reading once — they explain
what the script is doing and how to recover when something goes wrong.

---

### Updating the app later (the long way, step by step)

**Start here every time.** In PowerShell:

```powershell
git --version
```

- **You see a version number** (e.g. `git version 2.47.1`) → go to A below.
- **You see `git : The term 'git' is not recognized...`** → Git is not
  installed *on this computer*, or PowerShell hasn't picked it up yet. Go to
  B below.

Connecting the project to GitHub **on the GitHub website** does not put Git
on your desktop. Git is a program that has to be installed on the machine
you're typing on, separately, once.

#### A — Git is installed and this folder is already connected

```powershell
cd C:\ArriveAlive
git fetch origin
git checkout -B main origin/main
Stop-ScheduledTask -TaskName ArriveAliveServer
Get-Process bun -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 3
Start-ScheduledTask -TaskName ArriveAliveServer
Start-Sleep -Seconds 60
Invoke-RestMethod http://localhost:3000/health
```

That last line prints a `commit` value. It is the only honest answer to "did
my update actually land?" — compare it to the newest commit on GitHub. If it
says `unknown`, the folder is not a Git checkout (do B). If the `commit` line
is missing entirely, the server is running a version from before /health
reported it, which means the restart did not take.

**Why the `Stop-Process` line is there.** `Stop-ScheduledTask` only kills the
`cmd.exe` that start-server.bat runs in; the `bun.exe` underneath it survives
and keeps holding the port. The replacement server then cannot bind to that
port, gives up, and the machine carries on serving the old code while the
restart reports success. `start-server.bat` now clears the port itself at
startup, so this line is belt-and-braces — but leave it in, because it is
free and the failure it prevents is invisible.

**After the server is up, open the admin site and press Ctrl + Shift + R.** A
plain refresh is not always enough; the browser can keep serving the version
of the page it saved before the update.

**Why `checkout -B main` and not plain `git pull`.** All the work lives on a
branch called `main`. A desktop sitting on any other branch — `master`, most
often, because that is what old versions of Git named the first branch — gets
a `git pull` that succeeds, prints something reassuring, and changes nothing
at all, forever. That cost a full working day once. This form moves you onto
`main` and matches GitHub whatever branch you were on.

It discards local edits to tracked files. That is what you want here: nothing
in this folder should be hand-edited. `backend/.env`, `backend/prod.db` and
the backups are untracked and are not touched.

If it answers `fatal: not a git repository`, the folder came from a ZIP and
was never connected. Do B, starting at the `git init` block.

If it refuses with **`Your local changes to the following files would be
overwritten`** and names `backend/bun.lock`, that's just your Bun version
having rewritten the package list. It holds nothing of yours — throw it away
and pull again:

```powershell
git checkout -- backend/bun.lock
git pull
```

#### B — Install Git, then connect this folder once

```powershell
winget install --id Git.Git -e --source winget
```

**Now close PowerShell completely and open a new window.** A PowerShell
window only learns about newly installed programs when it starts, so the
window you ran the install in will keep saying `'git' is not recognized`
forever. Confirm in the new window:

```powershell
git --version
```

Then connect your existing folder in place — this keeps your database and
your `.env`:

```powershell
cd C:\ArriveAlive
git init
git remote add origin https://github.com/Arrivealive770/Arrive-Alive-Tour-Survey-3.1.git
git fetch origin
git reset --mixed origin/main
git checkout -- .
```

`git reset --mixed` then `checkout -- .` overwrites the project files with
the latest versions. It does **not** touch `backend\.env`, `backend\prisma\prod.db`,
or your backups — those are ignored by Git, which is exactly why they're
ignored. From then on, A is all you need.

If `winget` itself is not recognized (older Windows 10), download the
installer from <https://git-scm.com/download/win>, run it, accept every
default, then close and reopen PowerShell.

### What kind of change needs what

Three separate things can change, and they update in three different ways.
Check this list before assuming you need a new APK — most changes don't.

**Survey content, teams, events, photo overlays, admin accounts**
Change them in the admin site. Live immediately, on every tablet, no build
and no restart. The tablets read all of this from the server.

**The server and the admin site itself**
`git pull` on the desktop, then restart — section A above. The tablets need
no attention.

**The tablet app itself** (screens, wording on buttons, the survey flow, a new
feature)
Publish it over the air — `eas update`, see below. No APK and no touching the
tablets. A fresh APK is only needed for a new device permission, a new native
module, or an Expo SDK upgrade.

When you do need an APK, it installs over the old one and keeps each tablet's
saved setup and any surveys that haven't synced yet.

### Over-the-air app updates

Set up and ready. Instead of building an APK and touching every tablet, you
publish once from the desktop and each tablet picks the change up on its own.

**This only works on APKs built on or after 24 Aug 2026.** Anything installed
before that has no update system inside it and will never receive a push — those
tablets need one final APK install first. There is no way around that, and no
warning if you skip it: the publish will report success and reach nobody.

**The same goes for every Expo SDK upgrade.** An update built with a newer SDK
would crash an older APK, so tablets refuse it and keep running what they have.
The app moved from SDK 54 to SDK 58 on 3 Dec 2026: tablets with an older APK go
on working as they are, but need a new APK before they can take app updates
again. Server updates still reach them as usual.

**Publishing an update:** run `.\desktop\update-all.ps1`. It does this and the
server restart together, and it sets the server address for you — which the
by-hand version below does not do on its own.

```powershell
cd C:\ArriveAlive
git fetch origin
git checkout -B main origin/main
cd mobile
# Required. `eas update` does NOT read the env block in eas.json - that is
# only for `eas build`. Leave this line out and the published app has no
# server address in it, so every tablet that takes the update stops working.
$env:EXPO_PUBLIC_BACKEND_URL = "https://arrivealive.tail04a318.ts.net"
eas update --branch preview --message "what changed"
```

Takes about a minute. Then on each tablet: **open the app, close it fully,
open it again.** The first open downloads the update, the second one runs it.

(For a while in August the app tried to save that second reopen, first by
restarting itself mid-startup and then by waiting at the splash screen. Both
went out with the rollback to the last working version, so two reopens is
how it works on every tablet.)

**Checking a tablet actually took it.** At the bottom of the menu screen
there's a small grey line like `v1.0.0-sdk58 · 3f9a2c1 · preview`. The middle
part is the update it's running — compare it to the code the publish printed. A
line that starts `v1.0.0 ·`, with no `-sdk` part, is an APK from before the SDK
upgrade.
`built-in` means the tablet is still on the bundle that shipped inside the
APK and has never taken an update.

The line only reports; tapping it does nothing. A tablet that missed an
update picks it up with the same open, close, open.

`preview` is the branch because the tablets are built with the `preview`
profile. If you ever build with a different profile, publish to the matching
branch or the update goes nowhere.

**Check what's live:**

```powershell
eas update:list --branch preview
```

**One rule: never change `version` in `mobile\app.json`.** Updates only reach
tablets whose version matches, so bumping it silently cuts off every tablet in
the field until they get a new APK.

Some changes still need a fresh APK no matter what: a new device permission, a
new native module (camera, Bluetooth, printing), or an Expo SDK upgrade.
Wording, screens, layout and survey flow all go over the air.

---

## When the server is off

The tablets and phones keep working with the desktop switched off, asleep, or
unreachable. Everything they collect is saved on the device and sent by
itself once the server answers again. Nobody has to press anything.

With a backup computer set up (next section), the backup takes over after 3
minutes and everything below works as normal again until the desktop is back.

**Works with the server off:** surveys, email-only pledges, taking photos on
the phone, ending an event, and picking the next event area. The event list
comes from the last time the server answered.

**Needs the server:** the photo part of a picture pledge, because photos go
from the phone to the tablets through the server. Guests are offered
**Continue Without a Photo** instead, and still get a confirmation email. Also
first-time setup (typing a team code), and anything in Admin.

**Seeing what's waiting:** the tablet menu shows "Saved on this device,
waiting to send: 12 surveys · 3 pledges". The phone shows "Offline – N
waiting". Both count down to nothing once the server is back. They retry
every 15 seconds and never give up.

**Don't Reset Device or uninstall the app while things are waiting.** A reset
needs the server to set the device up again, and an uninstall deletes
anything not yet sent.

### One tablet says "Could Not Send" and its count won't go down

If the other tablets send fine, the connection is fine: that tablet is holding
something the server wouldn't take, and everything behind it is stuck too.

**Don't purge, reset or uninstall the app on that tablet.** What is waiting
exists nowhere else.

Update the server (`update-all.bat`). Since 28 Dec 2026 it accepts everything a
tablet can be holding, one item at a time: a mistyped email address, surveys and
pledges for an event that has since been deleted, or a tablet it has lost track
of. Then leave the tablet open on its menu with Tailscale on. It retries every 15
seconds by itself, and the count should start falling within a minute.

Surveys for a deleted event are filed under **No Event** on the admin site, and
can be moved to the right one there. Pledge emails that had been stuck go out as
they arrive, however old they are.

If the count still doesn't move, read out the line at the bottom of the tablet's
menu ("Saved on this device, waiting to send: …"). It says whether surveys,
pledges or photos are stuck.

---

## Backup computer (takes over automatically)

A second Windows computer that keeps a copy of everything and takes over by
itself if the main desktop stops answering — a Windows Update restart, a
power cut, a dead drive. Nobody has to be in the office.

**What happens, start to finish:**

1. **Every minute** the backup copies the main desktop's surveys, events,
   devices, photos and overlays. It does nothing else: it doesn't talk to
   the tablets and doesn't send emails.
2. **The main desktop stops answering for 3 minutes.** The backup takes
   over. Tablets and phones notice within seconds and switch to it on their
   own — the connection card on the tablet turns green and says **"Connected
   to the backup computer"**. Surveys, pledges, photos and pledge emails all
   carry on as normal.
3. **The main desktop comes back.** The tablets switch straight back to it.
   About a minute later the backup hands over everything it collected, and
   goes back to copying. Nothing is collected twice, and nothing the main
   desktop deleted on purpose (purged photos, deleted events) comes back.

For the 3 minutes before the backup takes over, the tablets keep working
offline as they always have, and send everything once a server answers.

**What it costs you:** at worst, the last minute of surveys that had
already reached the main desktop before its drive died — and only if the
drive really is dead. If the main desktop just restarts, nothing is lost.

### Setting it up

You need: a second Windows computer that can stay on and plugged in, and
the same Tailscale account (the free plan allows it).

**B1. On the main desktop**, update first, then make the backup's settings.
Double-click `C:\ArriveAlive\desktop\update-all.bat`, then double-click
`C:\ArriveAlive\desktop\prepare-backup-computer.bat`. It adds a shared
secret key to this computer's settings, restarts the server, and puts a file
called **`ArriveAlive-backup-settings.env`** on your Desktop.

**B2. On the backup computer, Tailscale.** Install Tailscale and sign in
with the same account. Then in the
[Tailscale admin page](https://login.tailscale.com/admin/machines), click
the **…** next to the new computer:

- **Edit machine name** → set it to exactly **`arrivealive-backup`**. The
  tablets look for that name; any other name and they can't find it.
- **Disable key expiry**, same as the tablets.

**B3. On the backup computer, the project and Bun.** Do steps 1 and 2 at
the top of this guide (put the project in `C:\ArriveAlive`, install Bun).

**B4. Copy the settings file** from the main desktop's Desktop to the
backup computer's Desktop — a USB stick is easiest.

**B5. Run the installer.** On the backup computer, right-click PowerShell →
**Run as Administrator**:

```powershell
cd C:\ArriveAlive
powershell -ExecutionPolicy Bypass -File desktop\install-backup-computer.ps1
```

It puts the settings in place, publishes the server on Tailscale, sets it
to start at boot (same as step 5), starts it, and waits until it has made
its first copy of the main desktop. It ends with **"Backup computer is
ready"**, or tells you exactly what's wrong.

**B6. Check from the main desktop.** Open the main admin site. A green line
at the top now says **"Backup computer: ready. Last copied this server …
seconds ago."** That line is the thing to glance at from now on.

**B7. Delete `ArriveAlive-backup-settings.env`** from both Desktops. It
holds your email key, and the backup has its own copy now.

The tablets need nothing — the backup's address went out with the update in
B1. (Tablets that haven't opened the app since then pick it up next time
they do: open, close fully, open again.)

### Reading the admin site

| Where | What it says | Meaning |
|---|---|---|
| Main admin site | Green **"Backup computer: ready"** | All good |
| Main admin site | Red **"Backup computer: not copying"** | The backup is off, asleep, or offline. If the main desktop fails now, nothing takes over |
| Main admin site | Yellow **"different version"** | Run `update-all.bat` on the backup computer |
| Backup's admin site | Blue **"on standby"** | All good. It's a read-only copy; nothing can be changed there |
| Backup's admin site | Red **"has taken over"** | The main desktop is down and the tablets are sending to the backup |

The backup's own admin site is `http://localhost:3000/admin` on the backup
computer, or `https://arrivealive-backup.tail04a318.ts.net/admin` from
anywhere on Tailscale. While it has taken over, you can use it exactly like
the main one.

### Test it once

Do this on a day with no events, with one tablet open on its main menu:

1. On the main desktop: `Stop-ScheduledTask -TaskName ArriveAliveServer`
   in an Administrator PowerShell, then
   `Get-Process bun | Stop-Process -Force`.
2. Wait 3–4 minutes. The tablet's connection card turns green with
   **"Connected to the backup computer"**, and the backup's admin site
   says **"has taken over"**.
3. Take a survey on the tablet.
4. Start the main desktop again: `Start-ScheduledTask -TaskName ArriveAliveServer`.
5. Within about 2 minutes the tablet goes back to **"Connected to
   Tailscale"**, the backup's admin site says **"on standby"** again, and
   the survey shows up in the main admin site.

### Things to know

- **Leave the backup computer on**, plugged in, with Tailscale running. The
  installer stops it sleeping while plugged in, same as the main desktop.
- **Make changes on the main admin site.** The backup's admin site refuses
  changes while on standby, because its copy is replaced every minute.
- **Pledge emails** go out from whichever computer is in charge, and never
  from both. The Resend key travels in the settings file.
- **If the main desktop dies for good**, the backup simply stays in charge.
  To make it the main desktop permanently, follow "Moving the server to a
  different computer" below, using the backup as the new computer.
- **Each takeover leaves a safety copy** on the backup computer in
  `backend\prisma\backups\takeover-<date>.db`, holding exactly what it had
  when it handed back. You never need it unless something went wrong.
- **The backup's log** is `desktop\logs\server.log` on the backup computer.
  Lines starting `[Backup]` say what it decided and why.
- **The test app** (`Arrive Alive TEST`) never fails over to the backup.

---

## Testing before the field

A second, separate copy of the whole system on the same desktop: its own
server, its own database, its own app on one spare tablet. Anything you try
there cannot reach a crew tablet or the real survey numbers.

| | Live (the crews) | Test (you) |
|---|---|---|
| Folder | `C:\ArriveAlive` | `C:\ArriveAliveTest` |
| Server | port 3000, `prod.db` | port 3001, `test.db` |
| Address | `https://arrivealive.tail04a318.ts.net` | `https://arrivealive.tail04a318.ts.net:8443` |
| App on the tablet | **Arrive Alive Survey** | **Arrive Alive TEST**, orange "TEST APP" bar on the menu |
| Update | `desktop\update-all.bat` | `desktop\update-testing.bat` |

The test app installs **next to** the real one rather than replacing it, so
the test tablet can be a spare crew tablet. It still needs Tailscale signed
in, like any other tablet.

### One-time setup

**T1. Make the test copy.** In PowerShell:

```powershell
cd C:\
git clone https://github.com/Arrivealive770/Arrive-Alive-Tour-Survey-3.1.git ArriveAliveTest
```

Then check the Expo tools are on the desktop. You need them to publish and
build the app. Run `eas --version`. If PowerShell says `eas` is not
recognized, install them once:

```powershell
winget install OpenJS.NodeJS.LTS
# close and reopen PowerShell, then:
npm install -g eas-cli
eas login
```

**T2. Its settings file.** Different port, different database, different
address. Paste this into PowerShell (press Enter at the Resend question to
leave test emails switched off):

```powershell
$key = Read-Host "Resend API key for test emails (Enter to skip)"
$secret = -join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
@"
DATABASE_URL="file:./test.db"
PORT=3001
BETTER_AUTH_SECRET="$secret"
BACKEND_URL="https://arrivealive.tail04a318.ts.net:8443"
NODE_ENV="production"
RESEND_API_KEY="$key"
"@ | Set-Content -Path C:\ArriveAliveTest\backend\.env -Encoding ascii
Get-Content C:\ArriveAliveTest\backend\.env
```

**T3. Start the test server.** Double-click
`C:\ArriveAliveTest\desktop\update-testing.bat`. The first run installs
everything, so give it a few minutes. It should end with the server up on
port 3001. (It also publishes to the test app, which nothing has installed
yet. That does no harm.)

**T4. Make it reachable from the tablet.** In PowerShell:

```powershell
tailscale serve --bg --https=8443 3001
```

Check it from your phone on cellular, with Tailscale on:
`https://arrivealive.tail04a318.ts.net:8443/health`. The live address
without `:8443` keeps working exactly as before.

**T5. Build the test app.** Once only. Updates after this go over the air.

```powershell
cd C:\ArriveAliveTest\mobile
bun install
eas build --profile testing --platform android
```

The first time, it asks whether to generate a new Android keystore. Answer
**Yes**. The test app is a separate app, so it gets its own, and the real
app's keystore isn't touched. The build runs on Expo's servers and takes about
10–20 minutes. It ends with a download link.

**Save the APK file itself** on the desktop (e.g. `C:\ArriveAliveAPKs\`).
Expo deletes old builds after a while, and the link stops working. A saved
file means you can always install on another tablet without rebuilding.

Install the APK on the test tablet. Open it and check you see
the orange **TEST APP** bar and `· testing` at the end of the grey line at
the bottom of the menu.

**T6. Give the test server something to work with.** It starts empty. Open
`https://arrivealive.tail04a318.ts.net:8443/admin`, then create a test team,
an event and surveys, the same way as on the live one. Pair the test tablet
with that team's code.

### Every change, from then on

1. **Test it.** Double-click `C:\ArriveAliveTest\desktop\update-testing.bat`.
   On the test tablet: open, close fully, open again. Check the grey line
   shows the code the script printed, then run through what changed.
2. **Ship it.** Only when it's right, double-click
   `C:\ArriveAlive\desktop\update-all.bat`. That's the same code going to
   the crews, as before.

Both pull the same code from GitHub. So what you tested is exactly what
ships, as long as nothing new lands on GitHub between the two steps.

Changes that need a new APK work the same way: build with
`--profile testing` from `C:\ArriveAliveTest\mobile` first, try it on the
test tablet, then build `--profile preview` from `C:\ArriveAlive\mobile`
for the crews.

**Things to know:**

- `update-testing.bat` refuses to run from `C:\ArriveAlive`. It checks the
  settings file, so you can't publish the real thing by accident.
- The test server does **not** start by itself when the desktop reboots. That
  is on purpose. Run `update-testing.bat` again when you need it.
- Running the live `update-all.bat` also stops the test server, because it
  stops every server on the machine to free the live port. Run
  `update-testing.bat` again afterwards if you were still testing.
- The "never change `version`" rule applies here too. Both apps are 1.0.0.

---

## When a tablet closes on its own

Two places to look, cheapest first.

**1. The menu screen.** If the app caught the error itself, there's a red box
near the bottom of the menu saying "An error was recorded on this tablet". Tap
it for the full detail. That box is the answer whenever it's there — read it
out and no cable is needed.

**2. The tablet's own log.** If the app vanished without leaving that box, the
error happened below the app, where it can't catch it. Android still wrote it
down. To get it out you need the tablet, a USB cable, and Developer options:

- On the tablet: **Settings → About tablet → tap "Build number" seven times**
- Then **Settings → System → Developer options → USB debugging → on**
- Plug it into the desktop and tap **Allow** on the prompt that appears

Then:

```powershell
cd C:\ArriveAlive
.\desktop\get-crash.ps1
```

(or double-click `desktop\get-crash.bat`)

It clears the log, waits while you make the app crash, then saves everything
to `desktop\logs\tablet-crash.txt` and prints the interesting lines on screen.
Send that file on.

The first run downloads Google's Android tools (~15 MB) into `C:\ArriveAlive\tools`.
After that it's instant.

If the crash already happened and nobody has rebooted the tablet since, skip
the waiting:

```powershell
.\desktop\get-crash.ps1 -NoWait
```

---

## Restoring a backup

If the database is ever damaged:

```powershell
Stop-ScheduledTask -TaskName ArriveAliveServer
cd C:\ArriveAlive\backend\prisma
Copy-Item prod.db prod.db.broken
Copy-Item backups\survey-backup-<newest>.db prod.db
Start-ScheduledTask -TaskName ArriveAliveServer
```

Keep the `.broken` copy until you've confirmed the restore looks right in the
admin website.

---

## Moving the server to a different computer

Nothing here is tied to one machine. On the new computer, do steps 1–5 of this
guide (Git, Bun, `.env`, auto-start), then handle the two things that are easy
to get wrong.

**Bring the database, not just the code.** `backend\prisma\prod.db` holds every
survey response and pledge email ever collected; a fresh checkout starts empty.
Stop the server on the old computer first, or you'll copy a half-written file:

```powershell
Stop-ScheduledTask -TaskName ArriveAliveServer
```

Then copy `prod.db` — along with `prod.db-wal` and `prod.db-shm` if they exist —
into `backend\prisma\` on the new computer. A file from `backend\prisma\backups\`
works too, renamed to `prod.db`. Copy `backend\.env` across as well.

**Keep the Tailscale name.** The tablets have the old machine's address baked
into them, so if the new computer comes up under a different name, every tablet
needs a new APK. Avoid that entirely: in the
[Tailscale admin console](https://login.tailscale.com/admin/machines), remove
the old machine (or rename it), then rename the new one to the **same** name
the tablets already know. Run `tailscale serve --bg 3000` on the new machine and
the address answers exactly as before — the tablets never notice.

Verify with the step 4 and 5 checks (`/health` from the desktop, then from a
tablet) before the old computer goes away.

---

## Adding or replacing tablets and phones

Install the same APK, open it, type the team code, choose **Tablet** or
**Phone**. That's the whole process, and there's no limit on how many.

Each device needs the Tailscale app installed and signed in to the same
account, and its key expiry set to **never** in the Tailscale admin console.

Nothing is stored only on a device except survey responses that haven't synced
yet, so a dead tablet costs you nothing as long as it had signal at the venue.
Replacing one is: install, team code, back in service.

iPhones and iPads are a different matter — Apple does not allow installing an
app from a file. That route needs an Apple Developer account and TestFlight, so
plan for it rather than assuming a spare iPad can fill in.
