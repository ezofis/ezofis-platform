# Step 1 of 2: prepare the Windows Server host for the companion VM (OCR + Office viewer).
# Run in an elevated PowerShell on the host. Safe to run again. It may ask for ONE reboot (when it installs Hyper-V):
# run it once, let it reboot, then run it a second time to finish the network setup.
#
# Rule of this design: every file that belongs to the viewer and OCR (the Linux guest's disks, its Docker images,
# the Collabora and OCR settings, the Paddle models, the viewer's documents) lives on the data drive. Nothing but
# Windows and the Hyper-V role itself is on C:.
[CmdletBinding()]
param(
    [string]$DataDrive = 'D',
    [string]$GuestIp = '192.168.100.10',
    [string]$HostIp = '192.168.100.1',
    [string]$NatPrefix = '192.168.100.0/24'
)
$ErrorActionPreference = 'Stop'
$root = "${DataDrive}:\vm"

Write-Host "== 1. Checking the data drive ${DataDrive}:"
$vol = Get-Volume -DriveLetter $DataDrive -ErrorAction SilentlyContinue
if (-not $vol) {
    $raw = Get-Disk | Where-Object { $_.PartitionStyle -eq 'RAW' }
    if (@($raw).Count -eq 1) {
        Write-Host "   No ${DataDrive}: drive. Initialising the one empty disk (number $($raw.Number), $([int]($raw.Size/1GB)) GB) as ${DataDrive}:"
        Initialize-Disk -Number $raw.Number -PartitionStyle GPT
        New-Partition -DiskNumber $raw.Number -UseMaximumSize -DriveLetter $DataDrive | Format-Volume -FileSystem NTFS -NewFileSystemLabel 'ezofis-data' -Confirm:$false | Out-Null
        $vol = Get-Volume -DriveLetter $DataDrive
    } else {
        throw "There is no ${DataDrive}: drive and I cannot tell which disk to use. Fix this first (Disk Management)."
    }
}
if ($vol.DriveType -ne 'Fixed') { throw "${DataDrive}: is a $($vol.DriveType) drive, not a data disk." }
if ($vol.FileSystemLabel -match 'Temporary') { throw "${DataDrive}: is Azure's temporary disk. It is wiped when the VM is deallocated. Use a data disk." }
$sizeGB = [int]($vol.Size / 1GB); $freeGB = [int]($vol.SizeRemaining / 1GB)
Write-Host "   ${DataDrive}: $($vol.FileSystem), $sizeGB GB, $freeGB GB free"
if ($freeGB -lt 150) { throw "Only $freeGB GB free on ${DataDrive}:. The guest needs about 150 GB." }

Write-Host "== 2. Folders on ${DataDrive}:"
foreach ($d in 'config', 'disks', 'iso', 'downloads', 'backup') { New-Item -ItemType Directory -Force -Path "$root\$d" | Out-Null }

Write-Host '== 3. Hyper-V'
$feature = Get-WindowsFeature -Name Hyper-V
if (-not $feature.Installed) {
    Write-Host '   Installing the Hyper-V role. The server will reboot. Run this script again afterwards.'
    Install-WindowsFeature -Name Hyper-V -IncludeManagementTools | Out-Null
    Restart-Computer -Force
    return
}
Import-Module Hyper-V
# New virtual machines and disks go to D: by default, so nothing lands on C: by accident.
Set-VMHost -VirtualMachinePath "$root\config" -VirtualHardDiskPath "$root\disks"
# Virus scanning of a running VM's disk file makes it slow; the guest holds only our own images and documents.
Add-MpPreference -ExclusionPath $root -ErrorAction SilentlyContinue

Write-Host '== 4. Private network for the guest, with port forwarding from the host'
if (-not (Get-VMSwitch -Name 'ezofis-nat' -ErrorAction SilentlyContinue)) { New-VMSwitch -Name 'ezofis-nat' -SwitchType Internal | Out-Null }
$adapter = Get-NetAdapter | Where-Object { $_.Name -like '*ezofis-nat*' }
if (-not (Get-NetIPAddress -InterfaceIndex $adapter.ifIndex -IPAddress $HostIp -ErrorAction SilentlyContinue)) {
    New-NetIPAddress -InterfaceIndex $adapter.ifIndex -IPAddress $HostIp -PrefixLength 24 | Out-Null
}
if (-not (Get-NetNat -Name 'ezofis-nat' -ErrorAction SilentlyContinue)) { New-NetNat -Name 'ezofis-nat' -InternalIPInterfaceAddressPrefix $NatPrefix | Out-Null }

# public port on the host -> port in the guest. 2222 is for SSH from the admin IP only (the Azure firewall decides who).
# Port 80 is NOT forwarded: this host already runs IIS (the V4 ECM sites) and IIS holds port 80, so Windows refuses the mapping.
# Caddy in the guest gets its certificates over port 443 (TLS-ALPN) instead, which needs no port 80.
$maps = @{ 443 = 443; 8443 = 8443; 2222 = 22 }
foreach ($ext in $maps.Keys) {
    if (-not (Get-NetNatStaticMapping -NatName 'ezofis-nat' -ErrorAction SilentlyContinue | Where-Object { $_.ExternalPort -eq $ext })) {
        Add-NetNatStaticMapping -NatName 'ezofis-nat' -Protocol TCP -ExternalIPAddress '0.0.0.0' -ExternalPort $ext -InternalIPAddress $GuestIp -InternalPort $maps[$ext] | Out-Null
    }
    if (-not (Get-NetFirewallRule -DisplayName "ezofis-guest-$ext" -ErrorAction SilentlyContinue)) {
        New-NetFirewallRule -DisplayName "ezofis-guest-$ext" -Direction Inbound -Protocol TCP -LocalPort $ext -Action Allow | Out-Null
    }
}

Write-Host ''
Write-Host "Host is ready. Everything for the guest will go under $root. Next: 02-create-guest.ps1"
