// The lean EZOFIS stamp: the same small footprint as Burgr and WatchFox.
// One resource group per environment holding a Postgres flexible server, an App Service plan with one web app, a storage
// account and one Azure OpenAI account. Nothing else (no registry, Key Vault, VNet, managed identity or Container Apps).
//
// Preview (creates nothing):  see infra/azure/lean/README.md
targetScope = 'subscription'

@description('nonprod or prod. Used in every resource name.')
@allowed([ 'nonprod', 'prod' ])
param environment string

@description('Short product prefix used in every resource name.')
param prefix string = 'ezofis'

@description('Azure region for everything except where noted. Canada Central is the primary region.')
param location string = 'canadacentral'

@description('App Service plan size. Nonprod runs B2 (no slots). Prod runs P1v3 (2 vCPU, 8 GB) because a staging slot needs Standard or higher. Change here to resize.')
@allowed([ 'B1', 'B2', 'B3', 'S1', 'S2', 'P1v3', 'P2v3' ])
param planSku string = 'B1'

@description('Postgres compute. Standard_B1ms matches Burgr, WatchFox and the V6 pilot.')
param postgresSku string = 'Standard_B1ms'

@description('Postgres storage in GB.')
param postgresStorageGb int = 32

@description('Postgres major version. Nonprod was upgraded in place from 16 to 18 on 2026-11-11 and prod is being upgraded to 18; keep this at 18 so a redeploy never tries to downgrade. See docs/devops/POSTGRES-UPGRADE-PLAN.md.')
param postgresVersion string = '18'

@description('Postgres administrator login.')
param postgresAdminLogin string = 'ezofisadmin'

@description('Postgres administrator password. Pass it at deploy time; never commit a value.')
@secure()
param postgresAdminPassword string

@description('Public IPs (office, CI) allowed through the Postgres firewall, in addition to Azure services.')
param allowedClientIps array = []

@description('Create a "staging" deployment slot on the web app (needs a Standard or Premium plan). Prod only.')
param deploySlot bool = false

@description('Also create the optional VM for OCR and the Office viewer. It can be stopped outside test hours.')
param deployVm bool = false

@description('Set false once the real compose and App Settings are on the web app, so re-running this template cannot reset them.')
param manageWebAppConfig bool = true

@description('VM size. The burstable B-series is not available to this subscription in Canada Central, so these are the AMD v7 sizes that are: D2as_v7 (2 vCPU, 8 GB), E2as_v7 (2 vCPU, 16 GB), D4as_v7 (4 vCPU, 16 GB). They can be switched later: stop the VM, change this value, start it.')
@allowed([ 'Standard_D2as_v7', 'Standard_E2as_v7', 'Standard_D4as_v7' ])
param vmSku string = 'Standard_E2as_v7'

@description('SSH public key for the VM administrator (a public key is not a secret).')
param vmSshPublicKey string = ''

@description('Public IPs allowed to SSH into the VM. Empty means no SSH rule.')
param vmAdminSourceIps array = []

@description('The web app outbound addresses (comma list from `az webapp show -g <rg> -n <app> --query possibleOutboundIpAddresses -o tsv`, as an array). Only these may reach the OCR port.')
param vmWebAppOutboundIps array = []

@description('false keeps the VM running all day. Use false for the shared production VM, true (default) for a nonprod test VM.')
param vmAutoShutdown bool = true

@description('When the VM stops every evening (HHmm) and in which time zone.')
param vmShutdownTime string = '1900'
param vmShutdownTimeZone string = 'Eastern Standard Time'

var rgName = '${prefix}-${environment}-rg'
var tags = {
  product: 'ezofis-v6'
  environment: environment
  stamp: 'lean'
  owner: 'seth@ezofis.com'
}

resource rg 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: rgName
  location: location
  tags: tags
}

module stamp 'stamp.bicep' = {
  name: 'stamp-${environment}'
  scope: rg
  params: {
    prefix: prefix
    environment: environment
    location: location
    planSku: planSku
    deploySlot: deploySlot
    postgresSku: postgresSku
    postgresStorageGb: postgresStorageGb
    postgresVersion: postgresVersion
    postgresAdminLogin: postgresAdminLogin
    postgresAdminPassword: postgresAdminPassword
    allowedClientIps: allowedClientIps
    tags: tags
    deployVm: deployVm
    manageWebAppConfig: manageWebAppConfig
    vmSku: vmSku
    vmSshPublicKey: vmSshPublicKey
    vmAdminSourceIps: vmAdminSourceIps
    vmWebAppOutboundIps: vmWebAppOutboundIps
    vmAutoShutdown: vmAutoShutdown
    vmShutdownTime: vmShutdownTime
    vmShutdownTimeZone: vmShutdownTimeZone
  }
}

output resourceGroup string = rg.name
output webAppHost string = stamp.outputs.webAppHost
output postgresHost string = stamp.outputs.postgresHost
output storageAccount string = stamp.outputs.storageAccount
output openAiEndpoint string = stamp.outputs.openAiEndpoint
output vmHost string = stamp.outputs.vmHost
