param(
    [Parameter(Mandatory = $true)]
    [string]$SettingsFile
)

# Per-user startup for the PC holding the Codex subscription. Keep the pairing
# token in the operator's private settings file, outside the scheduled task.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$settings = (Resolve-Path -LiteralPath $SettingsFile).Path
$node = (Get-Command node.exe -ErrorAction Stop).Source
$worker = Join-Path $repo 'scripts/ax-manager-judgment-worker.ts'
$loader = Join-Path $repo 'node_modules/tsx/package.json'
if (!(Test-Path -LiteralPath $loader)) { throw 'Install the repository dependencies on this PC first.' }
$arguments = '--env-file="' + $settings + '" --import tsx "' + $worker + '"'
$action = New-ScheduledTaskAction -Execute $node -Argument $arguments -WorkingDirectory $repo
$user = [Security.Principal.WindowsIdentity]::GetCurrent()
$taskName = 'AX-Team-Judgment-' + $user.User.Value
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing -and ($existing.Actions.Execute -ne $node -or $existing.Actions.Arguments -ne $arguments)) {
    throw 'An AX judgment startup task uses a different configuration. Review it before switching.'
}
if (!$existing) {
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user.Name
    $principal = New-ScheduledTaskPrincipal -UserId $user.Name -LogonType Interactive -RunLevel Limited
    $options = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $options | Out-Null
}
Start-ScheduledTask -TaskName $taskName
Write-Output 'AX team judgment worker starts at sign-in for this Windows user.'
