# Start one installed server directly. A CI session need not have an Explorer desktop.
param([Parameter(Mandatory)][string]$Executable)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$encoding = [System.Text.UTF8Encoding]::new($false, $true)
$runtime = (Get-FileHash -LiteralPath $Executable -Algorithm SHA256).Hash.ToLowerInvariant()
# SharedRuntime.PipeName scopes each server to a Windows user, logon session and executable.
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$session = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
$scope = [Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData($encoding.GetBytes("${user}:$session"))).ToLowerInvariant()
$pipe = [System.IO.Pipes.NamedPipeClientStream]::new('.', "dsh-cua-$scope-$runtime", 'InOut', 'Asynchronous')

function Invoke-HuaCuaFrame([hashtable]$Frame) {
    $writer.WriteLine((ConvertTo-Json -InputObject $Frame -Depth 4 -Compress))
    $line = $reader.ReadLineAsync().WaitAsync([TimeSpan]::FromSeconds(20)).GetAwaiter().GetResult()
    if (!$line) { throw 'Computer Use closed the pipe before replying' }
    return ConvertFrom-Json -InputObject $line
}

$server = Start-Process -FilePath $Executable -ArgumentList @(
    '--shared-server', '--runtime-key', $runtime, '--connect-timeout-ms', '15000', '--grace-ms', '3000'
) -PassThru -NoNewWindow
try {
    $pipe.Connect(15000)
    $reader = [System.IO.StreamReader]::new($pipe, $encoding)
    $writer = [System.IO.StreamWriter]::new($pipe, $encoding)
    $writer.NewLine = "`n"
    $writer.AutoFlush = $true
    $ready = Invoke-HuaCuaFrame @{
        type = 'hello'
        protocol = 1
        runtimeKey = $runtime
        config = @{
            maxRequestBytes = 1048576
            maxResponseBytes = 33554432
            axTimeoutMs = 3000
            textEventIntervalMs = 0
            maxClickHoldMs = 5000
            screenshotTimeoutMs = 5000
            timeoutMs = 15000
            graceMs = 3000
            pollIntervalMs = 25
            launchWaitMs = 5000
        }
    }
    if ($ready.type -ne 'ready' -or $ready.runtimeKey -ne $runtime -or $ready.pid -ne $server.Id) {
        throw 'Unexpected Windows Computer Use server identity'
    }
    $reply = Invoke-HuaCuaFrame @{ id = 'status'; method = 'permissionStatus'; params = @{} }
    if ($reply.id -ne 'status' -or $reply.result.platform -ne 'windows' -or
        $reply.result.captureAvailable -isnot [bool] -or $reply.result.helper.path -ne $Executable) {
        throw 'Invalid Windows Computer Use permission status'
    }
    $shutdown = [Diagnostics.Stopwatch]::StartNew()
    $closed = Invoke-HuaCuaFrame @{ type = 'close' }
    if ($closed.type -ne 'closed') { throw 'Computer Use failed to acknowledge cleanup' }
    $pipe.Dispose()
    if (!$server.WaitForExit(20000) -or $server.ExitCode -ne 0) { throw 'Computer Use failed to exit cleanly' }
    if ($shutdown.ElapsedMilliseconds -ge 10000) {
        throw "Computer Use took $($shutdown.ElapsedMilliseconds)ms to exit after the last connection closed"
    }
} finally {
    $pipe.Dispose()
    if (!$server.HasExited) {
        $server.Kill()
        $server.WaitForExit()
    }
    $server.Dispose()
}
