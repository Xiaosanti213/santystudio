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

## How to invoke git (reliable, output captured)

Run git **directly** as the MSYS2 binary — this is the environment's git and
its stdout/stderr is captured by the host terminal normally.

Option A — prepend the MSYS2 `usr\bin` to PATH (use when running several git
commands in one shell):

```powershell
$env:PATH = "D:\msys\install\usr\bin;" + $env:PATH
git -C 'd:\santystudio' status --short
```

Option B — call the binary by full path (single command):

```powershell
& 'D:\msys\install\usr\bin\git.exe' -C 'd:\santystudio' log -n 5 --oneline
```

> Each new `RunCommand` may start in a fresh shell, so set `PATH` (Option A)
> inside the same command block as the git call, or always use the full path
> (Option B).

## Avoid for automation

`D:\msys\install\mingw32.exe -c "..."` spawns its own console window and its
output is **not** reliably captured by the host PowerShell. Use it only for an
interactive shell; for scripted git commands prefer Option A or B above.

## Reminder

Never type a bare `git` without first putting `D:\msys\install\usr\bin` on
`PATH` or using the full binary path.