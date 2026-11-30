# Installs that can't start recover by themselves, on a real Windows install.
#
# A local repository stands in for the published app source, with the history installs saw:
# #50 (works on Windows), #55 (stops before ready on Windows), #56 (works again), each a
# child of the one before as published versions are. A local server answers the launcher's
# bootstrap with it and serves a launcher update channel with the launcher just built.
#
#   stuck  An install on #55 with a published launcher (-Old) shows "couldn't start". #56 is
#          published; opening Stella again takes the new launcher from the channel, which
#          moves to #56 and starts it with no choice made: HEAD is #56 itself.
#   undo   An install on #55 pressed "Undo last change" with launcher 146 (-Old), which added
#          a "Return to the last working version" commit with #50's files. #56 is published;
#          the new launcher brings back what that commit took out and takes #56: the files
#          are #56's.
#   reset  The new launcher on #55 with nothing newer published shows "couldn't start";
#          Undo goes back to #50 itself (no new commit) and #50 starts.
param(
    [Parameter(Mandatory)][ValidateSet('stuck', 'undo', 'reset')][string]$Scenario,
    [Parameter(Mandatory)][string]$NewExe,
    [Parameter(Mandatory)][string]$NewVersion,
    [string]$Old = '',
    [Parameter(Mandatory)][string]$Out
)
$ErrorActionPreference = 'Stop'
$ws = $env:GITHUB_WORKSPACE
$work = Join-Path $env:RUNNER_TEMP "recovery-$Scenario"
$root = "$work\root"
$install = "$work\programs"
$channel = "$work\channel"
$published = "$work\published.git"
New-Item -ItemType Directory -Force $root, $install, $channel, $Out | Out-Null
$log = "$root\logs\launcher.log"
$port = 47000 + (Get-Random -Maximum 900)

function Step([string]$text) { Write-Host "::group::$text"; Add-Content "$Out\result.txt" "== $text" }
function EndStep { Write-Host '::endgroup::' }
function Note([string]$text) { Write-Host $text; Add-Content "$Out\result.txt" $text }
function Fail([string]$text) { Note "FAIL: $text"; throw $text }
function Git([string[]]$GitArgs) {
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $output = & git.exe @GitArgs 2>&1 | ForEach-Object { "$_" }
    $code = $LASTEXITCODE
    $ErrorActionPreference = $saved
    if ($code -ne 0) { throw "git $($GitArgs -join ' ') failed: $output" }
    return ($output | Out-String).Trim()
}

# The published history.
Git @('-C', $ws, 'fetch', '--quiet', '--no-tags', '--depth', '1', 'origin',
    '+refs/heads/release-only/stella-50:refs/recovery/50',
    '+refs/heads/release-only/stella-55:refs/recovery/55',
    '+refs/heads/release-only/stella-56:refs/recovery/56') | Out-Null
$env:GIT_AUTHOR_NAME = 'Stella'; $env:GIT_AUTHOR_EMAIL = 'publish@stella.sh'
$env:GIT_COMMITTER_NAME = 'Stella'; $env:GIT_COMMITTER_EMAIL = 'publish@stella.sh'
$env:GIT_AUTHOR_DATE = '2026-11-30T10:00:00Z'; $env:GIT_COMMITTER_DATE = '2026-11-30T10:00:00Z'
$c50 = Git @('-C', $ws, 'commit-tree', 'refs/recovery/50^{tree}', '-m', 'Stella #50')
$c55 = Git @('-C', $ws, 'commit-tree', 'refs/recovery/55^{tree}', '-p', $c50, '-m', 'Stella #55')
$c56 = Git @('-C', $ws, 'commit-tree', 'refs/recovery/56^{tree}', '-p', $c55, '-m', 'Stella #56')
foreach ($name in 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_AUTHOR_DATE', 'GIT_COMMITTER_DATE') {
    Remove-Item "env:$name"
}
$t56 = Git @('-C', $ws, 'rev-parse', "$c56^{tree}")
Git @('init', '--quiet', '--bare', $published) | Out-Null
function Publish([string]$commit, [string]$name) {
    Git @('-C', $ws, 'push', '--quiet', '--force', $published, "${commit}:refs/heads/main") | Out-Null
    Note "published $name as $commit"
}
Note "history: #50 $c50, #55 $c55, #56 $c56 (tree $t56)"

# The update channel holds the launcher just built.
Copy-Item $NewExe "$channel\Stella.exe"
Set-Content "$channel\VERSION" $NewVersion -NoNewline
$hash = (Get-FileHash "$channel\Stella.exe" -Algorithm SHA256).Hash.ToLower()
Set-Content "$channel\SHA256SUMS" "$hash  Stella.exe`n" -NoNewline

$server = Start-Process python -PassThru -NoNewWindow -RedirectStandardError "$Out\server.log" -ArgumentList @(
    "`"$ws\.github\scripts\launcher-recovery-server.py`"", $port, "`"$published`"", "`"$channel`"")
Start-Sleep 2

$env:STELLA_LAUNCHER_ROOT = $root
$env:STELLA_LAUNCHER_INSTALL_DIR = $install
$env:STELLA_LAUNCHER_KEY_FILE = "$work\key\signing.pem"
$env:STELLA_LAUNCHER_BACKEND_URL = "http://127.0.0.1:$port"
$env:STELLA_LAUNCHER_STABLE_SECONDS = '20'
Remove-Item env:STELLA_LAUNCHER_UPDATE_URL -ErrorAction SilentlyContinue

function LogLines { if (Test-Path $log) { @(Get-Content $log) } else { @() } }
function AppDir {
    foreach ($dir in @("$root\app") + @(Get-ChildItem "$root\servers" -Directory -ErrorAction SilentlyContinue | ForEach-Object { "$($_.FullName)\app" })) {
        if (Test-Path "$dir\.git") { return $dir }
    }
    Fail "no install under $root"
}
function Head { Git @('-C', (AppDir), 'rev-parse', 'HEAD') }
function Launcher([string]$exe, [string[]]$launcherArgs, [switch]$Wait) {
    $from = (LogLines).Count
    $argList = @($launcherArgs | ForEach-Object { if ($_ -match '\s') { "`"$_`"" } else { $_ } })
    if ($argList.Count -gt 0) {
        $p = Start-Process -FilePath $exe -PassThru -ArgumentList $argList
    } else {
        $p = Start-Process -FilePath $exe -PassThru
    }
    if ($Wait) {
        if (-not $p.WaitForExit(40 * 60 * 1000)) { Fail "$exe $launcherArgs did not finish" }
        Note "exit code $($p.ExitCode)"
    }
    return $from
}
function Since([int]$from) { @(LogLines | Select-Object -Skip $from) }
function Show([int]$from) { Since $from | ForEach-Object { Write-Host $_ } }
function Screenshot([string]$path) {
    try {
        Add-Type -AssemblyName System.Windows.Forms, System.Drawing
        $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
        $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
        $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
        $graphics.Dispose(); $bitmap.Dispose()
    } catch { Note "screenshot failed: $_" }
}
function StopInstall {
    Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($work, 'OrdinalIgnoreCase') } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep 3
}

try {
    if ($Scenario -eq 'stuck' -or $Scenario -eq 'undo') {
        Step "install #55 with launcher $Old"
        Invoke-WebRequest "https://dl.stella.sh/launcher/releases/$Old/Stella.exe" -OutFile "$install\Stella.exe"
        Publish $c55 '#55'
        $from = Launcher "$install\Stella.exe" @('--self-test', '--recovery-choice', 'quit', '--capture-dir', "$Out\stuck") -Wait
        Show $from
        if (-not (Since $from | Select-String -SimpleMatch 'recovery: shown')) { Fail "launcher $Old did not show couldn't start on #55" }
        $head = Head
        if ($head -ne $c55) { Fail "install is at $head, not #55" }
        # It ran #50 for a while before the update.
        Git @('-C', (AppDir), 'update-ref', 'refs/stella/known-good', $c50) | Out-Null
        Note "stuck on #55 ($head) with launcher $Old; last working version #50"
        EndStep
    }

    if ($Scenario -eq 'stuck') {
        Step 'publish #56 and open Stella again'
        Publish $c56 '#56'
        $env:STELLA_LAUNCHER_UPDATE_URL = "http://127.0.0.1:$port/launcher"
        $env:STELLA_LAUNCHER_UPDATE_SKIP_SIGNATURE = '1'
        $from = Launcher "$install\Stella.exe" @()
        $deadline = (Get-Date).AddMinutes(30)
        $ready = $false
        while ((Get-Date) -lt $deadline) {
            $lines = Since $from
            if ($lines | Select-String -SimpleMatch 'recovery: shown') { Show $from; Fail 'the couldn''t start window showed' }
            $moved = $lines | Select-String -SimpleMatch 'start-failure: moved'
            if ($moved -and ($lines | Select-Object -Skip ($moved[0].LineNumber) | Select-String -SimpleMatch 'supervisor: ready')) { $ready = $true; break }
            Start-Sleep 3
        }
        Start-Sleep 5
        Screenshot "$Out\running-56.png"
        StopInstall
        Show $from
        if (-not $ready) { Fail 'Stella was not ready on a newer version in time' }
        $lines = Since $from
        if (-not ($lines | Select-String -Pattern 'handed over|handing over|exit 0 \(handed over')) { Note 'note: no handover line found' }
        $head = Head
        Note "HEAD $head"
        if ($head -ne $c56) { Fail "HEAD is $head, not #56 $c56" }
        if ($lines | Select-String -SimpleMatch 'Return to the last working version') { Fail 'a return commit was made' }
        Note "PASS: launcher $Old stuck on #55 took launcher $NewVersion on reopen and runs #56 itself, no choice"
        EndStep
    }

    if ($Scenario -eq 'undo') {
        Step "Undo last change with launcher $Old"
        $from = Launcher "$install\Stella.exe" @('--self-test', '--recovery-choice', 'return', '--hold', '5', '--capture-dir', "$Out\undo") -Wait
        Show $from
        $subject = Git @('-C', (AppDir), 'log', '-1', '--format=%s')
        Note "after Undo: HEAD $(Head) '$subject'"
        if ($subject -ne 'Return to the last working version') { Fail "launcher $Old's Undo did not add a return commit" }
        EndStep

        Step 'publish #56; the new launcher starts'
        Publish $c56 '#56'
        Copy-Item -Force $NewExe "$install\Stella.exe"
        $from = Launcher "$install\Stella.exe" @('--self-test', '--hold', '5', '--capture-dir', "$Out\healed") -Wait
        Show $from
        $lines = Since $from
        $tree = Git @('-C', (AppDir), 'rev-parse', 'HEAD^{tree}')
        Note "HEAD $(Head) tree $tree"
        if (-not ($lines | Select-String -SimpleMatch 'heal: brought back')) { Fail 'the return was not brought back' }
        if ($tree -ne $t56) { Fail "files are tree $tree, not #56's $t56" }
        if (-not ($lines | Select-String -SimpleMatch 'supervisor: ready')) { Fail 'Stella was not ready' }
        if ($lines | Select-String -SimpleMatch 'recovery: shown') { Fail 'the couldn''t start window showed' }
        Note "PASS: an install that pressed Undo with launcher $Old runs #56's files again"
        EndStep
    }

    if ($Scenario -eq 'reset') {
        Step 'the new launcher on #55 with nothing newer published'
        Copy-Item -Force $NewExe "$install\Stella.exe"
        Publish $c55 '#55'
        $from = Launcher "$install\Stella.exe" @('--self-test', '--recovery-choice', 'quit', '--capture-dir', "$Out\nothing-newer") -Wait
        Show $from
        $lines = Since $from
        if (-not ($lines | Select-String -SimpleMatch 'start-failure: nothing newer is published')) { Fail 'no check for a newer version' }
        if (-not ($lines | Select-String -SimpleMatch 'recovery: shown')) { Fail 'couldn''t start did not show' }
        Git @('-C', (AppDir), 'update-ref', 'refs/stella/known-good', $c50) | Out-Null
        EndStep

        Step 'Undo last change'
        $from = Launcher "$install\Stella.exe" @('--self-test', '--recovery-choice', 'return', '--hold', '5', '--capture-dir', "$Out\reset") -Wait
        Show $from
        $lines = Since $from
        $head = Head
        $fled = Git @('-C', (AppDir), 'rev-parse', 'refs/stella/returned-from')
        Note "HEAD $head, returned-from $fled"
        if ($head -ne $c50) { Fail "HEAD is $head, not #50 $c50" }
        if ($fled -ne $c55) { Fail "returned-from is $fled, not #55" }
        if (-not ($lines | Select-String -SimpleMatch 'start-failure: the published')) { Note 'note: no second check line (expected after Undo only if it fails again)' }
        if (-not ($lines | Select-String -SimpleMatch 'supervisor: ready')) { Fail 'Stella was not ready on #50' }
        Note 'PASS: Undo went back to #50 itself, no new commit'
        EndStep
    }
} finally {
    StopInstall
    if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
    if (Test-Path $log) { Copy-Item $log "$Out\launcher.log" }
}
