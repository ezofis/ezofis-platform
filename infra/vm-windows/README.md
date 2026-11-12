# Companion services on the Windows VM (Hyper-V, everything on D:)

The prod VM `vm-ezofis-prod-cnc-01` (Windows Server 2025, `Standard_E4s_v5`, 4 vCPU, 32 GB) runs OCR and the Office viewer for **both** nonprod and prod. Collabora and our OCR image are Linux software, so they run in a small Linux guest under Hyper-V. The guest runs the same `infra/vm` compose file (Caddy, Collabora, the viewer host, OCR) as the nonprod Linux VM.

## Where the files are
Rule: **only Windows and the Hyper-V role are on C:. Everything we own is on D:** (the 256 GB data disk, which stays when the VM stops).

| What | Where |
|---|---|
| The guest's disk (`ezofis-companion.vhdx`, grows to 150 GB) | `D:\vm\disks\` |
| Inside that disk: Docker images, Collabora and Caddy settings and certificates, OCR code, **Paddle and Tesseract models**, the viewer's documents, the `.env` with the OCR keys | `/var/lib/docker` and `/opt/ezofis` in the guest, so on D: |
| Guest configuration files of Hyper-V | `D:\vm\config\` |
| First-boot seed image, downloads (Ubuntu image, qemu-img) | `D:\vm\iso\`, `D:\vm\downloads\` |
| Space for exported backups | `D:\vm\backup\` |

`01-host-setup.ps1` also sets Hyper-V's default VM and disk paths to D:, so a VM created by hand later does not land on C: either.

**This host is not empty.** It already runs the V4 ECM sites (IIS on ports 80, 81 and 82, files in `D:\V4`, about 29 GB) and SQL Server. Do not touch those. Consequences: IIS holds port 80, so the guest is reached on **443, 8443 and 2222 only** (certificates are issued over 443), and the guest gets a fixed **16 GB** of the 32 GB, leaving 16 GB for Windows, SQL Server and IIS. D: is shared with V4, so heavy V4 disk use and OCR will compete for the same StandardSSD disk.

## Order of work
1. **Azure first** (see "Firewall and DNS" below), so the guest can be reached and certificates can be issued.
2. On the host (RDP, elevated PowerShell), copy this folder to `D:\vm\scripts` and run `01-host-setup.ps1`. It checks that D: is the data disk (it refuses the temporary disk and refuses when under 150 GB free), installs Hyper-V (**one reboot**, then run it again), and creates the private network with port forwarding for 443, 8443 and SSH (public 2222).
3. Run `02-create-guest.ps1 -SshPublicKey "<contents of infra/azure/lean/.prod-vm-key.pub>"`. It downloads and checks Ubuntu 24.04, builds the disk on D:, and starts the guest. First boot installs Docker (5 to 10 minutes).
4. From your Mac, once `cloud-init status` on the guest says `done`:
```bash
VM_FQDN=<public name of the VM> SSH_PORT=2222 infra/vm/deploy.sh prod infra/azure/lean/.prod-vm-key \
  "https://dev.ezofis.com https://ezofis-nonprod-app.azurewebsites.net https://<prod web app>.azurewebsites.net"
```
   The first run builds the OCR image (15 to 25 minutes), creates two OCR keys (one per environment), and writes the address and keys to `infra/vm/.prod-vm-secrets.txt` (git-excluded: move them to your password manager).
5. Point nonprod at it: `OCR_EXTRACT_URL` and `OCR_API_KEY` in the web app's settings, and rebuild the web image with the new viewer address (`NONPROD_VIEWER` in `.github/workflows/build-images-nonprod.yml`). Retire the nonprod VM only after this works.

## Firewall and DNS (Azure, prod subscription): review before applying
Found on 4 Nov 2026 in `nsg-ezofis-prod-cnc`: RDP (3389) is open to the whole internet, ports 80 and 443 are open, 8443 is closed, and the public IP has no DNS name. Needed:
```bash
S=3dd01d44-7e06-4ad3-9fb9-1f0dfe1a918e; RG=RG-EZOFIS-PROD-CNC; NSG=nsg-ezofis-prod-cnc
# 1. RDP only from the admin IP (replace the address). Do this first.
az network nsg rule update -g $RG --nsg-name $NSG -n default-allow-rdp --source-address-prefixes <ADMIN_IP>/32 --subscription $S
# 2. SSH to the guest (public 2222) only from the admin IP
az network nsg rule create -g $RG --nsg-name $NSG -n ssh-guest --priority 1030 --access Allow --protocol Tcp \
  --destination-port-ranges 2222 --source-address-prefixes <ADMIN_IP>/32 --subscription $S
# 3. OCR (8443) only from the web apps' outbound IPs: nonprod and prod, plus the agents' own if they differ
az network nsg rule create -g $RG --nsg-name $NSG -n ocr-from-web-apps --priority 1040 --access Allow --protocol Tcp \
  --destination-port-ranges 8443 --source-address-prefixes <NONPROD_OUTBOUND_IPS> <PROD_OUTBOUND_IPS> --subscription $S
# 4. A DNS name for the public IP (certificates and the viewer need it)
az network public-ip update -g $RG -n pip-vnet-ezofis-prod-cnc-01-canadacentral-snet-canadacentral-1 --dns-name ezofis-prod-vm --subscription $S
```
Port 443 stays open to everyone (browsers use it for the viewer). Port 80 belongs to IIS on this host and is not used by the guest.

## Known limits (unchanged from `infra/vm/README.md`, and now they matter more)
- **The viewer host is dev-grade** (in-memory document list, ids are counters, `/files/<id>/pdf` has no token). On nonprod that was acceptable. **On the prod VM it needs real authentication before any customer document goes through it.** Until then, point only nonprod at this VM.
- Collabora's CODE build has document limits and is not meant for production use.
- Hyper-V needs nested virtualisation, which `Standard_E4s_v5` supports. If the Hyper-V role fails to start, check the VM size and that the security type is Standard (it is).
- The guest starts by itself when Windows starts. When the VM is deallocated, OCR and the viewer are down.

## Backup
D: is one Azure disk: snapshot it before changes (`az snapshot create` from `disk-ezofis-prod-cnc-01`). To copy the guest alone, shut it down and copy `D:\vm\disks\ezofis-companion.vhdx`.

## Not tested yet
These scripts were written on 4 Nov 2026 without access to the VM and have not been run. Run step 2 and 3 with someone watching, and fix the script in this folder if anything differs.
