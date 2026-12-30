# Check installed helpers as well as Electron. The probe runs before the first install.
param(
    [Parameter(Mandatory)][string]$Directory,
    [Parameter(Mandatory)][ValidateSet('probe', 'replace', 'cleanup')][string]$Phase
)
$ErrorActionPreference = 'Stop'

function Test-InstalledPath([string]$Path, [string]$Root) {
    # Expand 8.3 names even when only the TEMP prefix is short.
    return [IO.Path]::GetFullPath($Path).StartsWith($Root, [StringComparison]::OrdinalIgnoreCase)
}

function Get-InstalledProcess([string]$Root) {
    foreach ($process in Get-Process) {
        $path = $process.Path
        if ($path -and (Test-InstalledPath $path $Root)) {
            $process
        }
    }
}

$root = $Directory + [IO.Path]::DirectorySeparatorChar
if ($Phase -eq 'probe') {
    $alias = (New-Object -ComObject Scripting.FileSystemObject).GetFolder($Directory).ShortPath
    if (!$alias -or $alias -eq $Directory) {
        Write-Host 'desktop acceptance: 8.3 names unavailable on the temporary volume, skipping short path probe'
        return
    }
    $short = Join-Path $alias 'probe.exe'
    Copy-Item -LiteralPath $env:ComSpec -Destination $short
    $info = [Diagnostics.ProcessStartInfo]::new($short, '/D /Q /K echo ready')
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.CreateNoWindow = $true
    $child = [Diagnostics.Process]::Start($info)
    try {
        if ($child.StandardOutput.ReadLineAsync().WaitAsync([TimeSpan]::FromSeconds(5)).GetAwaiter().GetResult() -ne 'ready') {
            throw 'Short path probe failed to start'
        }
        $found = Get-InstalledProcess $root
        # Get-Process may already return a long path. Exercise the actual alias in either case.
        if ($child.Id -notin @($found.Id) -or !(Test-InstalledPath $short $root)) {
            throw "Missed short path process $short (PID $($child.Id))"
        }
        Write-Host "desktop acceptance: detected short path process $short (PID $($child.Id))"
    } finally {
        $child.StandardInput.Close()
        if (!$child.WaitForExit(10000)) { throw 'Short path probe did not exit on EOF' }
        $child.Dispose()
    }
    return
}

if ($Phase -eq 'cleanup') {
    $remaining = @(Get-InstalledProcess $root)
    Write-Host "desktop acceptance: $($remaining.Count) processes under $root before cleanup"
    foreach ($p in $remaining) { Write-Host "$($p.Path) (PID $($p.Id))" }
    return
}
$deadline = [Diagnostics.Stopwatch]::StartNew()
foreach ($p in Get-InstalledProcess $root) {
    Write-Host "desktop acceptance: waiting for $($p.Path) (PID $($p.Id))"
    if (!$p.WaitForExit([Math]::Max(0, 10000 - [int]$deadline.ElapsedMilliseconds))) {
        throw "Installed process still running: $($p.Path) (PID $($p.Id))"
    }
}
Write-Host 'desktop acceptance: no installed processes left before replacement'
