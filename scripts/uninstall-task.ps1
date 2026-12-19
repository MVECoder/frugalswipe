# Stops the service and removes the logon task. Data and saved secrets stay.
[CmdletBinding(SupportsShouldProcess)]
param([string]$TaskName = 'Offers Aggregator')
$ErrorActionPreference = 'Stop'
if ($PSCmdlet.ShouldProcess("scheduled task '$TaskName'", 'stop and remove')) {
    Stop-ScheduledTask -TaskName $TaskName
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host 'Removed.'
}
