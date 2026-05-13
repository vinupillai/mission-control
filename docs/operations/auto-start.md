# Auto-start at login

Mission Control's default install path (`python install.py`) **does not** set up auto-start. The dashboard runs when you run `mc serve` — close the terminal and it stops. This is deliberate: cross-platform service management is brittle, and "run it when you need it" is honest enough for a local-first developer tool.

If you want the dashboard to start automatically at login or boot, follow the section for your OS below. Each path is opt-in and reversible.

## macOS — launchd

Generate a launchd plist that runs the FastAPI server at user login:

```bash
cat > ~/Library/LaunchAgents/com.missioncontrol.server.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.missioncontrol.server</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(command -v python3)</string>
    <string>-m</string>
    <string>uvicorn</string>
    <string>server:app</string>
    <string>--app-dir</string>
    <string>$(pwd)/scripts</string>
    <string>--host</string>
    <string>127.0.0.1</string>
    <string>--port</string>
    <string>8765</string>
    <string>--log-level</string>
    <string>warning</string>
  </array>
  <key>WorkingDirectory</key><string>$(pwd)</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/tmp/mission-control-server.log</string>
  <key>StandardErrorPath</key><string>/tmp/mission-control-server.err</string>
</dict>
</plist>
EOF

launchctl load ~/Library/LaunchAgents/com.missioncontrol.server.plist
```

Run this from the repo root so `$(pwd)` resolves to your clone's path.

**Manage it:**

```bash
mc service status                              # is it running?
launchctl unload ~/Library/.../server.plist    # stop + disable auto-start
launchctl load ~/Library/.../server.plist      # re-enable
```

**Remove it:**

```bash
launchctl unload ~/Library/LaunchAgents/com.missioncontrol.server.plist
rm ~/Library/LaunchAgents/com.missioncontrol.server.plist
```

**Troubleshooting:** if `launchctl load` fails or the server doesn't come up, check `/tmp/mission-control-server.err`. Some macOS Python builds have known quirks with uvicorn's `--app-dir` when invoked by launchd; a wrapper script can side-step it. See the [GitHub Discussions](https://github.com/vinupillai/mission-control/discussions) for the current workaround if you hit this.

## Linux — systemd (user unit)

Create a user-scope systemd unit so the dashboard starts at login without root:

```bash
mkdir -p ~/.config/systemd/user

cat > ~/.config/systemd/user/mission-control.service <<EOF
[Unit]
Description=Mission Control dashboard
After=network.target

[Service]
Type=simple
WorkingDirectory=$(pwd)
ExecStart=$(command -v python3) -m uvicorn server:app --app-dir $(pwd)/scripts --host 127.0.0.1 --port 8765 --log-level warning
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now mission-control.service
```

**Manage it:**

```bash
systemctl --user status mission-control
systemctl --user stop mission-control
systemctl --user start mission-control
systemctl --user restart mission-control
journalctl --user -u mission-control -f
```

**Remove it:**

```bash
systemctl --user disable --now mission-control.service
rm ~/.config/systemd/user/mission-control.service
systemctl --user daemon-reload
```

**Note:** if the service should run when no user is logged in, run `loginctl enable-linger $USER` once. Otherwise it starts at first login and stops at last logout.

## Windows — Task Scheduler

Create a logon-triggered task that starts the dashboard hidden:

```powershell
# From PowerShell, in the repo root:
$python = (Get-Command python).Source
$repo = (Get-Location).Path
$action = New-ScheduledTaskAction `
    -Execute $python `
    -Argument "-m uvicorn server:app --app-dir `"$repo\scripts`" --host 127.0.0.1 --port 8765 --log-level warning" `
    -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopOnIdleEnd
Register-ScheduledTask -TaskName "MissionControl" -Action $action -Trigger $trigger -Settings $settings -RunLevel Limited
```

**Manage it:**

```powershell
Get-ScheduledTask -TaskName "MissionControl"
Start-ScheduledTask -TaskName "MissionControl"
Stop-ScheduledTask  -TaskName "MissionControl"
```

**Remove it:**

```powershell
Unregister-ScheduledTask -TaskName "MissionControl" -Confirm:$false
```

**Alternative:** for a proper Windows Service (visible in `services.msc`, survives logout), wrap `mc serve` with [NSSM](https://nssm.cc/) — that's a more involved setup and is documented in NSSM's own docs.

## What to expect after enabling auto-start

- The dashboard runs at `http://127.0.0.1:8765/` from login onward.
- `mc service status` (macOS only today) reports it as healthy.
- Server logs live at `/tmp/mission-control-server.{log,err}` on macOS, in `journalctl --user -u mission-control` on Linux, and in Event Viewer → "Task Scheduler" → "MissionControl" on Windows.
- Updates: after `git pull` in the repo, restart the service (`launchctl kickstart -k gui/<uid>/com.missioncontrol.server` on macOS, `systemctl --user restart mission-control` on Linux, restart the scheduled task on Windows).

## Why this isn't the default

Three reasons:

1. **Cross-platform service installers are brittle.** Different OSes use different daemon managers (launchd / systemd / Windows Service / scheduled task) with different permission models, environment-inheritance rules, and failure modes. A one-installer-fits-all approach hides those differences and surfaces obscure failures (e.g., `--app-dir` resolution under macOS launchd).
2. **A developer tool that runs persistently in the background is a surprising default.** Most developers prefer to `mc serve` when they need it and let it stop when they close the terminal.
3. **Auto-start is reversible but install-time decisions feel permanent.** Making it opt-in means new users don't accidentally end up with a background service they didn't ask for.
