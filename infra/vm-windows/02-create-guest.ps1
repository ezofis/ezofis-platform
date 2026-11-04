# Step 2 of 2: create the Linux guest that runs Collabora, the viewer host, OCR and Caddy (infra/vm).
# Run in an elevated PowerShell on the host, after 01-host-setup.ps1. Safe to run again: it stops if the guest exists.
#
#   .\02-create-guest.ps1 -SshPublicKey "ssh-ed25519 AAAA... comment"
#
# What it builds: an Ubuntu 24.04 server with Docker, 4 CPUs, a fixed share of memory, and a growable disk of up to 150 GB.
# The disk, the install files and the seed image are all on the data drive (D:\vm), and Docker's images and volumes live
# inside that disk. So the Paddle models, Collabora's files and the viewer's documents never touch C:.
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string]$SshPublicKey,
    [string]$DataDrive = 'D',
    [string]$VmName = 'ezofis-companion',
    [int]$MemoryGB = 16,        # of the host's 32 GB; OCR is capped at 9 GB, Collabora uses 2 to 3 GB. SQL Server and IIS (V4) share this host
    [int]$Cpu = 4,
    [int]$DiskGB = 150,
    [string]$GuestIp = '192.168.100.10',
    [string]$HostIp = '192.168.100.1'
)
$ErrorActionPreference = 'Stop'
$root = "${DataDrive}:\vm"
$dl = "$root\downloads"
if (-not (Test-Path "$root\config")) { throw 'Run 01-host-setup.ps1 first.' }
if (Get-VM -Name $VmName -ErrorAction SilentlyContinue) { throw "The guest '$VmName' already exists. Remove it first if you want to rebuild it." }
if ($SshPublicKey -notmatch '^ssh-(ed25519|rsa) ') { throw 'Pass the public key text (it starts with ssh-ed25519 or ssh-rsa).' }

function Get-File($url, $dest) {
    if (-not (Test-Path $dest)) { Write-Host "   downloading $url"; Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing }
}

Write-Host '== 1. Ubuntu image (checked against the published checksum)'
$base = 'https://cloud-images.ubuntu.com/releases/noble/release'
$imgName = 'ubuntu-24.04-server-cloudimg-amd64.img'
Get-File "$base/$imgName" "$dl\$imgName"
Invoke-WebRequest -Uri "$base/SHA256SUMS" -OutFile "$dl\SHA256SUMS" -UseBasicParsing
$expected = ((Get-Content "$dl\SHA256SUMS") | Where-Object { $_ -match [regex]::Escape($imgName) } | Select-Object -First 1) -split '\s+' | Select-Object -First 1
$actual = (Get-FileHash "$dl\$imgName" -Algorithm SHA256).Hash
if ($expected.ToLower() -ne $actual.ToLower()) { Remove-Item "$dl\$imgName"; throw 'The Ubuntu image checksum does not match. Deleted it; run again.' }

Write-Host '== 2. Convert to a Hyper-V disk on the data drive'
Get-File 'https://cloudbase.it/downloads/qemu-img-win-x64-2_3_0.zip' "$dl\qemu-img.zip"
if (-not (Test-Path "$dl\qemu-img\qemu-img.exe")) { Expand-Archive "$dl\qemu-img.zip" -DestinationPath "$dl\qemu-img" -Force }
$qemu = (Get-ChildItem "$dl\qemu-img" -Recurse -Filter qemu-img.exe | Select-Object -First 1).FullName
$vhdx = "$root\disks\$VmName.vhdx"
& $qemu convert -O vhdx -o subformat=dynamic "$dl\$imgName" $vhdx
if ($LASTEXITCODE -ne 0) { throw 'qemu-img failed.' }
Resize-VHD -Path $vhdx -SizeBytes ($DiskGB * 1GB)

Write-Host '== 3. First-boot settings (a small CD image the guest reads once)'
$seed = "$dl\seed"; Remove-Item $seed -Recurse -Force -ErrorAction SilentlyContinue; New-Item -ItemType Directory -Force -Path $seed | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding($false)
function Write-Lf($path, $text) { [IO.File]::WriteAllText($path, ($text -replace "`r`n", "`n"), $utf8) }
Write-Lf "$seed\meta-data" "instance-id: $VmName-1`nlocal-hostname: $VmName`n"
Write-Lf "$seed\user-data" @"
#cloud-config
users:
  - name: ezofis
    shell: /bin/bash
    sudo: ALL=(ALL) NOPASSWD:ALL
    lock_passwd: true
    ssh_authorized_keys:
      - $SshPublicKey
ssh_pwauth: false
package_update: true
packages:
  - docker.io
  - docker-compose-v2
  - linux-cloud-tools-virtual
runcmd:
  - [ systemctl, enable, --now, docker ]
  - [ usermod, -aG, docker, ezofis ]
  - [ mkdir, -p, /opt/ezofis ]
  - [ chown, 'ezofis:ezofis', /opt/ezofis ]
"@
Write-Lf "$seed\network-config" @"
version: 2
ethernets:
  nic0:
    match:
      name: "e*"
    addresses: [ $GuestIp/24 ]
    routes:
      - to: default
        via: $HostIp
    nameservers:
      addresses: [ 168.63.129.16, 1.1.1.1 ]
"@

$cp = New-Object System.CodeDom.Compiler.CompilerParameters; $cp.CompilerOptions = '/unsafe'
Add-Type -CompilerParameters $cp -TypeDefinition @'
using System; using System.IO; using System.Runtime.InteropServices.ComTypes;
public class IsoWriter {
  public static unsafe void Write(string path, object stream, int blockSize, int totalBlocks) {
    int bytes = 0; byte[] buf = new byte[blockSize]; var ptr = (IntPtr)(&bytes);
    using (var o = File.OpenWrite(path)) { var s = stream as IStream;
      while (totalBlocks-- > 0) { s.Read(buf, blockSize, ptr); o.Write(buf, 0, bytes); } }
  }
}
'@
$fsi = New-Object -ComObject IMAPI2FS.MsftFileSystemImage
$fsi.VolumeName = 'cidata'; $fsi.FileSystemsToCreate = 3   # ISO 9660 + Joliet
$fsi.Root.AddTree($seed, $false)
$res = $fsi.CreateResultImage()
$iso = "$root\iso\$VmName-seed.iso"; Remove-Item $iso -ErrorAction SilentlyContinue
[IsoWriter]::Write($iso, $res.ImageStream, $res.BlockSize, $res.TotalBlocks)

Write-Host '== 4. Create and start the guest'
New-VM -Name $VmName -Generation 2 -MemoryStartupBytes ($MemoryGB * 1GB) -VHDPath $vhdx -SwitchName 'ezofis-nat' -Path "$root\config" | Out-Null
Set-VMMemory -VMName $VmName -DynamicMemoryEnabled $false
Set-VMProcessor -VMName $VmName -Count $Cpu
Set-VMFirmware -VMName $VmName -EnableSecureBoot On -SecureBootTemplate 'MicrosoftUEFICertificateAuthority'
Set-VM -Name $VmName -CheckpointType Disabled -AutomaticStartAction Start -AutomaticStartDelay 30 -AutomaticStopAction ShutDown
Add-VMDvdDrive -VMName $VmName -Path $iso
Start-VM -Name $VmName

Write-Host '== 5. Waiting for the guest to answer on SSH (first boot installs Docker; this can take 5 to 10 minutes)'
$deadline = (Get-Date).AddMinutes(20)
while ((Get-Date) -lt $deadline) {
    if ((Test-NetConnection -ComputerName $GuestIp -Port 22 -WarningAction SilentlyContinue).TcpTestSucceeded) { break }
    Start-Sleep -Seconds 15
}
if (-not (Test-NetConnection -ComputerName $GuestIp -Port 22 -WarningAction SilentlyContinue).TcpTestSucceeded) {
    throw "The guest did not answer on $GuestIp:22. Open Hyper-V Manager, connect to '$VmName' and read the boot messages."
}
Write-Host ''
Write-Host "Guest is up at $GuestIp. From your Mac: ssh -p 2222 -i <key> ezofis@<host name>, then run infra/vm/deploy.sh (see README)."
Write-Host 'Wait until "cloud-init status" says "done" on the guest before deploying (Docker is installed by it).'
