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

@description('App Service plan size. B1 matches Burgr and WatchFox; the V6 pilot runs B2. Change here to resize.')
@allowed([ 'B1', 'B2', 'B3' ])
param planSku string = 'B1'

@description('Postgres compute. Standard_B1ms matches Burgr, WatchFox and the V6 pilot.')
param postgresSku string = 'Standard_B1ms'

@description('Postgres storage in GB.')
param postgresStorageGb int = 32

@description('Postgres major version. Burgr and WatchFox run 16; the agents compose uses pgvector on 16.')
param postgresVersion string = '16'

@description('Postgres administrator login.')
param postgresAdminLogin string = 'ezofisadmin'

@description('Postgres administrator password. Pass it at deploy time; never commit a value.')
@secure()
param postgresAdminPassword string

@description('Public IPs (office, CI) allowed through the Postgres firewall, in addition to Azure services.')
param allowedClientIps array = []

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
    postgresSku: postgresSku
    postgresStorageGb: postgresStorageGb
    postgresVersion: postgresVersion
    postgresAdminLogin: postgresAdminLogin
    postgresAdminPassword: postgresAdminPassword
    allowedClientIps: allowedClientIps
    tags: tags
  }
}

output resourceGroup string = rg.name
output webAppHost string = stamp.outputs.webAppHost
output postgresHost string = stamp.outputs.postgresHost
output storageAccount string = stamp.outputs.storageAccount
output openAiEndpoint string = stamp.outputs.openAiEndpoint
