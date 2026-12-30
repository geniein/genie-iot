#Requires -RunAsAdministrator
param([string]$PreviousBoot)
$ErrorActionPreference = 'Stop'
$boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o')
if ($boot -eq $PreviousBoot) { throw 'No reboot detected' }
function Get-FlowWorker {
    $svc = Get-CimInstance Win32_Service -Filter "Name='FlowAgent'"
    if ($svc.State -ne 'Running' -or $svc.StartMode -ne 'Auto') {
        throw 'FlowAgent is not running in automatic mode'
    }
    $workers = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($svc.ProcessId) AND Name='flow-agent.exe'")
    if ($workers.Count -ne 1 -or $workers[0].CommandLine -notmatch '--service') {
        throw 'Rust service worker not found'
    }
    $workers[0]
}
$first = Get-FlowWorker
Start-Sleep -Seconds 12
$last = Get-FlowWorker
if ($first.ProcessId -ne $last.ProcessId) { throw 'Agent restarted during probe' }
$digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $last.ExecutablePath).Hash
[pscustomobject]@{ SHA256=$digest; Boot=$boot; Worker=$last.ProcessId; Started=$last.CreationDate; Automatic=$true } | Format-List
