---
name: "msys2-git"
description: "Provides the MSYS2 git binary location and reliable invocation for this Windows machine, where git is absent from the default PATH. Invoke whenever you need to run any git command."
---

# MSYS2 Git for this Environment

On this Windows machine `git` is **not** on the default `PATH`, so a bare
`git ...` command fails with "git : The term 'git' is not recognized".
Git is installed inside the MSYS2 environment rooted at
`D:\msys\install` (launched interactively by `D:\msys\install\mingw32.exe`).

## Facts

- MSYS2 root: `D:\msys\install`
- Git binary: `D:\msys\install\usr\bin\git.exe` (version 2.49.0), depends on
  `msys-2.0.dll` in the same directory.
- Interactive MinGW32 shell launcher: `D:\msys\install\mingw32.exe`
  (inside that shell, Windows paths map to `/d/santystudio/...`).
- Main repo work tree: `d:\santystudio`.
- **`HOME` must point to the MSYS2 home** `D:\msys\install\home\Administrator`.
  PowerShell leaves `HOME` empty by default, so MSYS2 git then cannot find the
  global `.gitconfig` (user.name/email, insteadOf rules) or the SSH keys under
  `~/.ssh`. Without it, pushes over SSH fail ("Repository not found" / could
  not read Username) even though the key exists.

## Mandatory environment setup (before any git call)

Every PowerShell command block that runs git must set **both** of these:

```powershell
$env:HOME = "D:\msys\install\home\Administrator"
$env:PATH = "D:\msys\install\usr\bin;" + $env:PATH
```

`HOME` gives git its global config and SSH identity; `PATH` lets the bare
`git` command resolve. Set them inside the same `RunCommand` block as the git
call, since each invocation may start in a fresh shell.

## How to invoke git (reliable, output captured)

Run git **directly** as the MSYS2 binary — this is the environment's git and
its stdout/stderr is captured by the host terminal normally.

Option A — prepend the MSYS2 `usr\bin` to PATH (use when running several git
commands in one shell). Always include the `HOME` line too:

```powershell
$env:HOME = "D:\msys\install\home\Administrator"
$env:PATH = "D:\msys\install\usr\bin;" + $env:PATH
git -C 'd:\santystudio' status --short
```

Option B — call the binary by full path (single command); `HOME` is still
required for config/SSH:

```powershell
$env:HOME = "D:\msys\install\home\Administrator"
& 'D:\msys\install\usr\bin\git.exe' -C 'd:\santystudio' log -n 5 --oneline
```

> Each new `RunCommand` may start in a fresh shell, so set `HOME` and `PATH`
> inside the same command block as the git call.

## If output is not captured / "Bad file descriptor"

In the hosted PowerShell terminal the MSYS2 git binary sometimes fails with
`fatal: write failure on standard output: Bad file descriptor` and produces no
visible output, even though the command actually succeeded. This is a known
MSYS2 runtime issue with non-standard console pipes. Workaround: redirect the
output to a temp file and read it back:

```powershell
$env:HOME = "D:\msys\install\home\Administrator"
$env:PATH = "D:\msys\install\usr\bin;" + $env:PATH
$log = "$env:TEMP\git.log"
cd 'd:\santystudio'
git -c core.pager=cat log --oneline -n 5 *> $log 2>&1
Get-Content $log
```

Use `git -c core.pager=cat` so git never spawns `less` (which also misbehaves
under these pipes).

## Avoid for automation

`D:\msys\install\mingw32.exe -c "..."` spawns its own console window and its
output is **not** reliably captured by the host PowerShell. Use it only for an
interactive shell; for scripted git commands prefer Option A or B above.

## Reminder

Before running git in PowerShell, always set **both** `HOME` to
`D:\msys\install\home\Administrator` and put `D:\msys\install\usr\bin` on
`PATH`. Never type a bare `git` without first doing both.