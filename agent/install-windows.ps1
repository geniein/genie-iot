#Requires -RunAsAdministrator
param(
 [Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$Instance,
 [Parameter(Mandatory)][string]$Config,
 [Parameter(Mandatory)][string]$WinSW
)
$ErrorActionPreference='Stop'
$Config=(Resolve-Path $Config).Path
$WinSW=(Resolve-Path $WinSW).Path
$root=Split-Path $PSScriptRoot
$svc="flow-agent-$Instance"
$dest=Join-Path $env:ProgramFiles $svc
$data=Join-Path $env:ProgramData $svc

if ((Test-Path $dest) -or (Test-Path $data) -or (Get-Service $svc -ErrorAction SilentlyContinue)){throw "Instance already exists"}
if (!(Test-Path "$root\agent\target\release\flow-agent.exe")){throw "Windows binary missing"}
if ((Get-Content -Raw "$Config\device.token").Trim() -notmatch '^[0-9a-fA-F]{48}$'){throw "Invalid token"}
[xml]$xml='<service><id/><name/><executable/><arguments>--supervise</arguments><workingdirectory/><startmode>Automatic</startmode><serviceaccount><username>NT AUTHORITY\LocalService</username></serviceaccount><onfailure action="restart" delay="10 sec"/><log mode="roll"/></service>'
$xml.service.id=$svc
$xml.service.name=$svc
$xml.service.executable="$dest\agent\target\release\flow-agent.exe"
$xml.service.workingdirectory=$dest
$vars=@{STATE=$data;UPDATE_HOME="$data\updates";DEVICE_TOKEN_FILE="$dest\device.token";UPDATE_PUBLIC_KEY="$dest\update.pub";MQTT_CA="$dest\ca.pem"}
foreach($line in Get-Content "$Config\agent.env"){
 if($line -match '^\s*(#.*)?$'){continue}
 if($line -notmatch '^(MQTT_HOST|MQTT_TLS_PORT|EDITOR_TLS_PORT|RED_PORT|OFFLINE_START|UPDATE_SOURCE)=(.+)$'){throw "Invalid config"}
 $vars[$Matches[1]]=$Matches[2]
}
if(!$vars.MQTT_HOST -or !$vars.UPDATE_SOURCE){throw "Missing MQTT_HOST or UPDATE_SOURCE"}
if(Test-Path "$Config\device.pem"){
 $vars.DEVICE_CERT="$dest\device.pem"
 $vars.DEVICE_KEY="$dest\device.key"
}
if(Test-Path "$Config\field.json"){$vars.FIELD_CONFIG="$dest\field.json"}
foreach($k in $vars.Keys){
 $item=$xml.CreateElement('env')
 $item.SetAttribute('name',$k)
 $item.SetAttribute('value',$vars[$k])
 [void]$xml.DocumentElement.AppendChild($item)
}
$log=$xml.CreateElement('logpath')
$log.InnerText=$data
[void]$xml.DocumentElement.AppendChild($log)
New-Item -ItemType Directory -Path $dest,$data | Out-Null
foreach($dir in $dest,$data){
 $right=if($dir -eq $data){'M'}else{'RX'}
 & icacls.exe $dir '/inheritance:r' '/grant:r' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "*S-1-5-19:(OI)(CI)$right" | Out-Null
 if($LASTEXITCODE){throw "ACL failed"}
}
Copy-Item -Recurse "$root\agent" $dest
if(Test-Path "$Config\runtime.sha256"){Copy-Item "$Config\runtime.sha256" $dest}
foreach($f in 'ca.pem','device.token','update.pub'){Copy-Item "$Config\$f" $dest}
if($vars.DEVICE_CERT){foreach($f in 'device.pem','device.key'){Copy-Item "$Config\$f" $dest}}
if($vars.FIELD_CONFIG){Copy-Item "$Config\field.json" $dest}
Copy-Item $WinSW "$dest\$svc.exe"
$xml.Save("$dest\$svc.xml")
Push-Location $dest
try{
 & ".\$svc.exe" install
 if($LASTEXITCODE){throw "WinSW install failed"}
 Start-Service $svc
 Get-Service $svc
}finally{Pop-Location}
