#Requires -RunAsAdministrator
$ErrorActionPreference='Stop'
Set-Location -LiteralPath $PSScriptRoot
$data=Join-Path $env:ProgramData 'FlowAgent'
if ((Test-Path $data) -or (Get-Service FlowAgent -ErrorAction SilentlyContinue)) { throw 'Existing service or data' }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form=New-Object Windows.Forms.Form
$form.Text='Flow Device Agent'
$form.ClientSize=New-Object Drawing.Size(410,210)
$form.StartPosition='CenterScreen'
function New-InputRow([string]$label,[int]$y) {
 $l=New-Object Windows.Forms.Label
 $l.Text=$label
 $l.SetBounds(20,$y,370,20)
 $form.Controls.Add($l)
 $t=New-Object Windows.Forms.TextBox
 $t.SetBounds(20,($y+22),370,26)
 $form.Controls.Add($t)
 return $t
}
$server=New-InputRow 'DNS / IPv4 (leave blank for FP1)' 18
$code=New-InputRow 'FP1 setup key or one-time registration code' 83
$code.UseSystemPasswordChar=$true
$form.ActiveControl=$code
$ok=New-Object Windows.Forms.Button
$ok.Text='Connect'
$ok.SetBounds(280,155,110,34)
$ok.DialogResult='OK'
$form.AcceptButton=$ok
$form.Controls.Add($ok)
function Set-FlowPermissions($dir,$right) {
 & icacls.exe $dir '/inheritance:r' '/grant:r' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*S-1-5-19:(OI)(CI)$right" | Out-Null
 if($LASTEXITCODE){throw 'ACL failed'}
}
Set-FlowPermissions $PSScriptRoot 'RX'
do {
 if($form.ShowDialog() -ne 'OK'){exit 1}
 ($server.Text.Trim()+"`n"+$code.Text.Trim()) | & '.\agent\target\release\flow-agent.exe' --enroll
 $status=$LASTEXITCODE
 $code.Clear()
 if($status){[void][Windows.Forms.MessageBox]::Show('Registration failed. Check the server and code.')}
} while ($status)
New-Item -ItemType Directory -Path $data | Out-Null
Set-FlowPermissions $data 'M'
[xml]$xml='<service><id>FlowAgent</id><name>Flow Device Agent</name><executable/><arguments>--service</arguments><workingdirectory/><startmode>Automatic</startmode><serviceaccount><username>NT AUTHORITY\LocalService</username></serviceaccount><onfailure action="restart" delay="10 sec"/><logpath/><log mode="roll"/></service>'
$xml.service.executable=Join-Path $PSScriptRoot 'agent\target\release\flow-agent.exe'
$xml.service.workingdirectory=$PSScriptRoot
$xml.service.logpath=$data
$xml.Save((Join-Path $PSScriptRoot 'FlowAgent.xml'))
& '.\FlowAgent.exe' install
if ($LASTEXITCODE){throw 'Service registration failed'}
Start-Service FlowAgent
if ((Get-Service FlowAgent).Status -ne 'Running'){throw 'Startup failed'}
